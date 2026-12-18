import type { Response } from 'express';
import type { ActiveRunSummaryDTO } from '@teachcub/shared';
import { newId } from './crypto.js';

export interface BufferedSseEvent {
  seq: number;
  event: string;
  data: unknown;
}

export interface ManagedRunContext {
  runId: string;
  emit: (event: string, data: unknown) => void;
  isAborted: () => boolean;
}

export interface StartManagedRunOptions {
  tenantId: string;
  userId: string;
  scopeType: 'channel' | 'session';
  scopeId: string;
  initialResponse?: Response;
  /** Runs immediately BEFORE concurrency wait (e.g. emitting user_message / messages_replaced). */
  onBeforeQueue?: (emit: (event: string, data: unknown) => void) => void;
  /** Executes once a concurrency slot is acquired. */
  execute: (ctx: ManagedRunContext) => Promise<void>;
  /** Triggered only on explicit user abort (never on HTTP disconnect). */
  onAbort?: () => void;
}

interface ManagedRunRecord {
  runId: string;
  tenantId: string;
  userId: string;
  userKey: string;
  scopeType: 'channel' | 'session';
  scopeId: string;
  scopeKey: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'aborted';
  queuePosition: number;
  startedAt: number;
  finishedAt?: number;
  activeBotName?: string;
  latestStep?: string;
  seqCounter: number;
  events: BufferedSseEvent[];
  subscribers: Set<Response>;
  aborted: boolean;
  onAbort?: () => void;
  execute: (ctx: ManagedRunContext) => Promise<void>;
  cleanupTimer?: NodeJS.Timeout;
}

const MAX_BUFFERED_EVENTS = 500;
const FINISHED_RUN_TTL_MS = 90_000;

export class BackgroundRunManager {
  private readonly maxConcurrentPerUser: number;
  private readonly runsById = new Map<string, ManagedRunRecord>();
  /** Latest run per scope (`channel:<id>` or `session:<id>`) */
  private readonly latestRunByScope = new Map<string, ManagedRunRecord>();
  private readonly activeRunIdsByUser = new Map<string, Set<string>>();
  private readonly queuedRunsByUser = new Map<string, ManagedRunRecord[]>();

  constructor(options?: { maxConcurrentPerUser?: number }) {
    const envMax = Number(process.env.TELO_MAX_CONCURRENT_RUNS_PER_USER || '');
    this.maxConcurrentPerUser =
      options?.maxConcurrentPerUser ??
      (Number.isFinite(envMax) && envMax >= 1 && envMax <= 10 ? Math.floor(envMax) : 3);
  }

  private writeSse(res: Response, seq: number, event: string, data: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(`id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // Ignore broken pipe from disconnected client
    }
  }

  private setupSseHeaders(res: Response): void {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
    }
  }

  private attachSubscriberToRun(run: ManagedRunRecord, res: Response, afterSeq: number): void {
    this.setupSseHeaders(res);
    // Replay buffered events newer than afterSeq
    for (const ev of run.events) {
      if (ev.seq > afterSeq) {
        this.writeSse(res, ev.seq, ev.event, ev.data);
      }
    }
    if (run.status === 'done' || run.status === 'error' || run.status === 'aborted') {
      if (!res.writableEnded) res.end();
      return;
    }
    run.subscribers.add(res);
    const onClose = () => {
      run.subscribers.delete(res);
    };
    res.on('close', onClose);
  }

  private emitToRun(run: ManagedRunRecord, event: string, data: unknown): void {
    const seq = ++run.seqCounter;

    // Update lightweight status metadata for active-runs polling
    if (event === 'bot_start' && data && typeof data === 'object') {
      const botName = (data as { botName?: string }).botName;
      if (botName) run.activeBotName = botName;
    } else if (event === 'tool_start' && data && typeof data === 'object') {
      const summary = (data as { summary?: string }).summary;
      if (summary) run.latestStep = summary;
    } else if (event === 'delegate_progress' && data && typeof data === 'object') {
      const step = (data as { step?: string }).step;
      const botName = (data as { botName?: string }).botName;
      if (step) run.latestStep = botName ? `${botName}：${step}` : step;
    } else if (event === 'approval_required') {
      run.latestStep = '等待你确认操作权限…';
    } else if (event === 'clarity_required') {
      run.latestStep = '等待你在澄清卡片中确认…';
    }

    // Coalesce consecutive streaming text/thinking deltas inside the replay buffer
    // while sending raw incremental chunks to all live subscribers.
    const last = run.events[run.events.length - 1];
    if (
      last &&
      (event === 'delta' || event === 'thinking') &&
      last.event === event &&
      data &&
      typeof data === 'object' &&
      typeof (data as { text?: unknown }).text === 'string' &&
      last.data &&
      typeof last.data === 'object' &&
      typeof (last.data as { text?: unknown }).text === 'string'
    ) {
      const mergedText = (last.data as { text: string }).text + (data as { text: string }).text;
      // Keep buffered chunk under 120k chars for safety
      last.data = { text: mergedText.slice(-120_000) };
      last.seq = seq;
    } else {
      run.events.push({ seq, event, data });
      if (run.events.length > MAX_BUFFERED_EVENTS) {
        // Prefer preserving early structural events like user_message / bot_start
        const dropIdx = run.events.findIndex(
          (e) => e.event === 'delta' || e.event === 'thinking' || e.event === 'delegate_progress'
        );
        run.events.splice(dropIdx >= 0 ? dropIdx : 0, 1);
      }
    }

    for (const sub of Array.from(run.subscribers)) {
      if (sub.writableEnded || sub.destroyed) {
        run.subscribers.delete(sub);
        continue;
      }
      this.writeSse(sub, seq, event, data);
    }
  }

  private finalizeRun(run: ManagedRunRecord, finalStatus: 'done' | 'error' | 'aborted'): void {
    if (run.status === 'done' || run.status === 'error' || run.status === 'aborted') {
      return;
    }
    run.status = finalStatus;
    run.queuePosition = 0;
    run.finishedAt = Date.now();

    const activeSet = this.activeRunIdsByUser.get(run.userKey);
    if (activeSet) {
      activeSet.delete(run.runId);
      if (activeSet.size === 0) this.activeRunIdsByUser.delete(run.userKey);
    }

    for (const sub of Array.from(run.subscribers)) {
      if (!sub.writableEnded) {
        try {
          sub.end();
        } catch {
          // ignore
        }
      }
    }
    run.subscribers.clear();

    // Schedule retention cleanup
    run.cleanupTimer = setTimeout(() => {
      this.runsById.delete(run.runId);
      if (this.latestRunByScope.get(run.scopeKey)?.runId === run.runId) {
        this.latestRunByScope.delete(run.scopeKey);
      }
    }, FINISHED_RUN_TTL_MS);
    run.cleanupTimer.unref?.();

    this.pumpQueue(run.userKey);
  }

  private pumpQueue(userKey: string): void {
    const queue = this.queuedRunsByUser.get(userKey);
    if (!queue || queue.length === 0) return;

    let activeSet = this.activeRunIdsByUser.get(userKey);
    if (!activeSet) {
      activeSet = new Set<string>();
      this.activeRunIdsByUser.set(userKey, activeSet);
    }

    while (queue.length > 0 && activeSet.size < this.maxConcurrentPerUser) {
      const next = queue.shift()!;
      if (next.aborted) continue;
      activeSet.add(next.runId);
      next.status = 'running';
      next.queuePosition = 0;
      next.latestStep = '轮到执行，正在启动助手…';
      this.emitToRun(next, 'run_started', {
        runId: next.runId,
        scopeType: next.scopeType,
        scopeId: next.scopeId,
        ...(next.scopeType === 'channel' ? { channelId: next.scopeId } : { sessionId: next.scopeId })
      });
      this.launchExecution(next);
    }

    // Update remaining queue positions
    queue.forEach((item, idx) => {
      item.queuePosition = idx + 1;
      item.latestStep = `排队中（第 ${idx + 1} 位）…`;
      this.emitToRun(item, 'run_queued', {
        runId: item.runId,
        scopeType: item.scopeType,
        scopeId: item.scopeId,
        queuePosition: idx + 1,
        maxConcurrent: this.maxConcurrentPerUser,
        message: `已有 ${this.maxConcurrentPerUser} 个后台任务运行中，当前排队第 ${idx + 1} 位，空出后自动开始…`
      });
    });

    if (queue.length === 0) {
      this.queuedRunsByUser.delete(userKey);
    }
  }

  private launchExecution(run: ManagedRunRecord): void {
    const ctx: ManagedRunContext = {
      runId: run.runId,
      emit: (event, data) => this.emitToRun(run, event, data),
      isAborted: () => run.aborted
    };

    void run
      .execute(ctx)
      .then(() => {
        this.finalizeRun(run, run.aborted ? 'aborted' : 'done');
      })
      .catch((err) => {
        if (!run.aborted) {
          this.emitToRun(run, 'error', {
            message: err instanceof Error ? err.message : '任务执行失败，请稍后重试'
          });
        }
        this.finalizeRun(run, run.aborted ? 'aborted' : 'error');
      });
  }

  startRun(opts: StartManagedRunOptions): string {
    const runId = newId('bgrun');
    const userKey = `${opts.tenantId}:${opts.userId}`;
    const scopeKey = `${opts.scopeType}:${opts.scopeId}`;

    const run: ManagedRunRecord = {
      runId,
      tenantId: opts.tenantId,
      userId: opts.userId,
      userKey,
      scopeType: opts.scopeType,
      scopeId: opts.scopeId,
      scopeKey,
      status: 'running',
      queuePosition: 0,
      startedAt: Date.now(),
      seqCounter: 0,
      events: [],
      subscribers: new Set<Response>(),
      aborted: false,
      onAbort: opts.onAbort,
      execute: opts.execute
    };

    this.runsById.set(runId, run);
    this.latestRunByScope.set(scopeKey, run);

    if (opts.initialResponse) {
      this.attachSubscriberToRun(run, opts.initialResponse, 0);
    }

    if (opts.onBeforeQueue) {
      opts.onBeforeQueue((event, data) => this.emitToRun(run, event, data));
    }

    let activeSet = this.activeRunIdsByUser.get(userKey);
    if (!activeSet) {
      activeSet = new Set<string>();
      this.activeRunIdsByUser.set(userKey, activeSet);
    }

    if (activeSet.size < this.maxConcurrentPerUser) {
      activeSet.add(runId);
      run.status = 'running';
      this.emitToRun(run, 'run_started', {
        runId,
        scopeType: opts.scopeType,
        scopeId: opts.scopeId,
        ...(opts.scopeType === 'channel' ? { channelId: opts.scopeId } : { sessionId: opts.scopeId })
      });
      this.launchExecution(run);
    } else {
      let queue = this.queuedRunsByUser.get(userKey);
      if (!queue) {
        queue = [];
        this.queuedRunsByUser.set(userKey, queue);
      }
      queue.push(run);
      run.status = 'queued';
      run.queuePosition = queue.length;
      run.latestStep = `排队中（第 ${queue.length} 位）…`;
      this.emitToRun(run, 'run_queued', {
        runId,
        scopeType: opts.scopeType,
        scopeId: opts.scopeId,
        queuePosition: queue.length,
        maxConcurrent: this.maxConcurrentPerUser,
        message: `已有 ${this.maxConcurrentPerUser} 个后台任务运行中，当前排队第 ${queue.length} 位，空出后自动开始…`
      });
    }

    return runId;
  }

  attachToScopeStream(
    tenantId: string,
    userId: string,
    scopeType: 'channel' | 'session',
    scopeId: string,
    res: Response,
    afterSeq = 0
  ): boolean {
    const scopeKey = `${scopeType}:${scopeId}`;
    const run = this.latestRunByScope.get(scopeKey);
    if (!run || run.tenantId !== tenantId || run.userId !== userId) {
      this.setupSseHeaders(res);
      this.writeSse(res, 0, 'stream_idle', { active: false, scopeType, scopeId });
      res.end();
      return false;
    }
    this.attachSubscriberToRun(run, res, Math.max(0, afterSeq));
    return true;
  }

  abortScope(tenantId: string, userId: string, scopeType: 'channel' | 'session', scopeId: string): boolean {
    let abortedAny = false;
    const scopeKey = `${scopeType}:${scopeId}`;
    for (const run of this.runsById.values()) {
      if (
        run.scopeKey === scopeKey &&
        run.tenantId === tenantId &&
        run.userId === userId &&
        (run.status === 'running' || run.status === 'queued')
      ) {
        run.aborted = true;
        abortedAny = true;
        if (run.status === 'queued') {
          const queue = this.queuedRunsByUser.get(run.userKey);
          if (queue) {
            const idx = queue.indexOf(run);
            if (idx >= 0) queue.splice(idx, 1);
          }
          this.emitToRun(run, 'error', { message: '已取消排队中的任务' });
          this.finalizeRun(run, 'aborted');
        } else {
          try {
            run.onAbort?.();
          } catch {
            // ignore
          }
        }
      }
    }
    return abortedAny;
  }

  listActiveRunsForUser(
    tenantId: string,
    userId: string,
    scopeType?: 'channel' | 'session'
  ): ActiveRunSummaryDTO[] {
    const out: ActiveRunSummaryDTO[] = [];
    for (const run of this.runsById.values()) {
      if (run.tenantId !== tenantId || run.userId !== userId) continue;
      if (scopeType && run.scopeType !== scopeType) continue;
      if (run.status !== 'running' && run.status !== 'queued') continue;
      out.push({
        runId: run.runId,
        scopeType: run.scopeType,
        scopeId: run.scopeId,
        status: run.status,
        queuePosition: run.queuePosition,
        activeBotName: run.activeBotName,
        latestStep: run.latestStep,
        startedAt: run.startedAt
      });
    }
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }

  getActiveRunCountForUser(tenantId: string, userId: string): { running: number; queued: number } {
    const key = `${tenantId}:${userId}`;
    return {
      running: this.activeRunIdsByUser.get(key)?.size || 0,
      queued: this.queuedRunsByUser.get(key)?.length || 0
    };
  }

  closeAll(): void {
    for (const run of this.runsById.values()) {
      if (run.cleanupTimer) clearTimeout(run.cleanupTimer);
      if (run.status === 'running' || run.status === 'queued') {
        run.aborted = true;
        try {
          run.onAbort?.();
        } catch {
          // ignore
        }
      }
      for (const sub of run.subscribers) {
        if (!sub.writableEnded) {
          try {
            sub.end();
          } catch {
            // ignore
          }
        }
      }
      run.subscribers.clear();
    }
    this.runsById.clear();
    this.latestRunByScope.clear();
    this.activeRunIdsByUser.clear();
    this.queuedRunsByUser.clear();
  }
}
