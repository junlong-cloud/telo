import React, { useEffect, useState } from 'react';
import type { DelegateTraceItemDTO, ToolEventDTO } from '@teachcub/shared';
import { ChevronDown, ChevronRight, Loader2, PauseCircle } from 'lucide-react';
import { isSteerToolEvent } from './PromptQueueBar';
import { parseMessageAttachments } from '../utils/attachments';

const LIVELY_WORKING_PHRASES: readonly string[] = [
  '脑筋高速运转中，马上给你端上来…',
  '正在翻材料理头绪，好饭不怕晚…',
  '别急，正在把细节和数字掰扯清楚…',
  '一步步稳扎稳打推进中，喝口水等我一下…',
  '正在逐项核对，绝不糊弄交差…',
  '正在打磨结构和排版，快出锅啦…',
  '正在做最后一遍复查，马上就好…'
];

export function formatWorkingElapsed(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getActiveWorkingActionLabel(
  toolEvents: ToolEventDTO[],
  delegates?: DelegateTraceItemDTO[]
): string | null {
  if (delegates && delegates.length > 0) {
    const runningDelegate = [...delegates].reverse().find((d) => d.status === 'running');
    if (runningDelegate) {
      const step = (runningDelegate.currentStep || '').trim();
      const raw = step ? `委派 ${runningDelegate.botName}：${step}` : `委派 ${runningDelegate.botName} 处理中`;
      return raw.length > 38 ? `${raw.slice(0, 37)}…` : raw;
    }
  }
  const runningTool = [...toolEvents]
    .reverse()
    .find((ev) => !isSteerToolEvent(ev) && ev.status === 'running');
  if (runningTool) {
    const summary = (runningTool.summary || runningTool.toolName || '').trim();
    if (summary) {
      return summary.length > 38 ? `${summary.slice(0, 37)}…` : summary;
    }
  }
  return null;
}

export interface WorkingStatusBarProps {
  active: boolean;
  paused?: boolean;
  pausedReason?: 'clarity' | 'approval' | null;
  activeActionLabel?: string | null;
  compact?: boolean;
}

export const WorkingStatusBar: React.FC<WorkingStatusBarProps> = ({
  active,
  paused = false,
  pausedReason = null,
  activeActionLabel = null,
  compact = false
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [phraseIdx, setPhraseIdx] = useState(0);

  // Reset elapsed counter & pick a fresh starting phrase whenever a new run becomes active
  useEffect(() => {
    if (!active) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(0);
    setPhraseIdx(0);
  }, [active]);

  // Live 1-second timer (pauses cleanly when waiting for user confirmation/approval)
  useEffect(() => {
    if (!active || paused) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [active, paused]);

  // Rotate WorkBuddy-style lively phrases every 3.2s while actively working
  useEffect(() => {
    if (!active || paused) return;
    const id = window.setInterval(() => {
      setPhraseIdx((prev) => (prev + 1) % LIVELY_WORKING_PHRASES.length);
    }, 3200);
    return () => window.clearInterval(id);
  }, [active, paused]);

  if (!active) return null;

  const pausedText =
    pausedReason === 'approval'
      ? '等你确认一下操作权限，放行我就接着干'
      : '等你点一下下方确认卡片，定完我就继续';

  const currentPhrase = paused ? pausedText : LIVELY_WORKING_PHRASES[phraseIdx] || LIVELY_WORKING_PHRASES[0];

  return (
    <div
      className={`telo-working-bar ${paused ? 'is-paused' : ''} ${compact ? 'is-compact' : ''}`}
      role="status"
      aria-live="polite"
      data-testid="working-status-bar"
    >
      <div className="telo-working-left">
        {paused ? (
          <PauseCircle size={14} strokeWidth={2.2} className="telo-working-pause-ico" />
        ) : (
          <Loader2 size={14} strokeWidth={2.2} className="spin telo-working-spin" />
        )}
        <span key={paused ? 'paused' : phraseIdx} className="telo-working-phrase">
          {currentPhrase}
        </span>
        {!paused && activeActionLabel && (
          <span className="telo-working-action" title={activeActionLabel}>
            · {activeActionLabel}
          </span>
        )}
      </div>
      <span className="telo-working-timer" data-testid="working-status-timer">
        {paused ? `已暂停 · ${formatWorkingElapsed(elapsedSec)}` : formatWorkingElapsed(elapsedSec)}
      </span>
    </div>
  );
};

export interface SplitVisibleToolEventsResult {
  visibleEvents: ToolEventDTO[];
  totalRegular: number;
  hiddenCount: number;
  hiddenErrorCount: number;
}

export function splitVisibleToolEvents(
  events: ToolEventDTO[],
  expanded: boolean,
  keepLast = 3
): SplitVisibleToolEventsResult {
  const regular = events.filter((ev) => !isSteerToolEvent(ev));
  if (regular.length <= keepLast) {
    return {
      visibleEvents: events,
      totalRegular: regular.length,
      hiddenCount: 0,
      hiddenErrorCount: 0
    };
  }
  const hiddenRegular = regular.slice(0, regular.length - keepLast);
  const hiddenIds = new Set(hiddenRegular.map((ev) => ev.toolCallId));
  const hiddenErrorCount = hiddenRegular.filter(
    (ev) => ev.status === 'error' || ev.status === 'rejected'
  ).length;
  return {
    visibleEvents: expanded ? events : events.filter((ev) => !hiddenIds.has(ev.toolCallId)),
    totalRegular: regular.length,
    hiddenCount: hiddenRegular.length,
    hiddenErrorCount
  };
}

export interface ToolStepsCollapseBarProps {
  totalCount: number;
  hiddenCount: number;
  hiddenErrorCount: number;
  expanded: boolean;
  onToggle: () => void;
  compact?: boolean;
}

export const ToolStepsCollapseBar: React.FC<ToolStepsCollapseBarProps> = ({
  totalCount,
  hiddenCount,
  hiddenErrorCount,
  expanded,
  onToggle,
  compact = false
}) => {
  if (hiddenCount <= 0) return null;
  return (
    <button
      type="button"
      className={`telo-steps-fold-bar ${expanded ? 'is-expanded' : ''} ${compact ? 'is-compact' : ''}`}
      onClick={onToggle}
      aria-expanded={expanded}
      data-testid="tool-steps-fold-toggle"
    >
      <span className="telo-steps-fold-left">
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span>
          {expanded
            ? `收起前面 ${hiddenCount} 个执行步骤`
            : `已折叠前面 ${hiddenCount} 个执行步骤`}
        </span>
        {!expanded && hiddenErrorCount > 0 && (
          <span className="telo-steps-fold-err">含 {hiddenErrorCount} 项异常</span>
        )}
        {!expanded && hiddenErrorCount === 0 && (
          <span className="telo-steps-fold-ok">全部完成</span>
        )}
      </span>
      <span className="telo-steps-fold-right">
        {expanded ? '仅看最后 3 步' : `展开全部（共 ${totalCount} 步）`}
      </span>
    </button>
  );
};

export async function copyCleanMessageText(rawContent: string): Promise<boolean> {
  const { text } = parseMessageAttachments(rawContent || '');
  const clean = text.trim() || (rawContent || '').trim();
  if (!clean) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
