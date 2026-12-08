import { Router } from 'express';
import type {
  CreateScheduledTaskRequest,
  ScheduleConfigDTO,
  ScheduledTaskDTO,
  ScheduledTaskRunDTO,
  ScheduleIntervalUnit,
  ScheduleRepeatKind,
  UpdateScheduledTaskRequest,
  UserDTO,
  UserRole
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { newId } from './crypto.js';
import { getUserSettings } from './settings.js';
import { dispatchScheduledNotificationToIm } from './im.js';
import { getBotByIdOrSlug } from './bots.js';
import { postScheduledReportToTeloDm } from './channels.js';
import type { PiRuntimeManager } from './pi-runtime.js';

interface TaskRow {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  cron_expr: string;
  schedule_config_json?: string;
  schedule_label: string;
  prompt: string;
  project_id: string | null;
  project_name?: string | null;
  expert_id: string | null;
  selected_kb_ids_json: string;
  model: string;
  enabled: number;
  last_run_at: string | null;
  last_status: string;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  tenant_id: string;
  user_id: string;
  task_id: string;
  trigger_type: string;
  status: string;
  output: string;
  error_message: string;
  session_id: string | null;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

interface UserLookupRow {
  id: string;
  tenant_id: string;
  username: string;
  display_name: string;
  role: string;
  auth_source: string;
  disabled?: number;
  created_at: string;
}

function matchCronField(field: string, value: number): boolean {
  const parts = field.trim().split(',');
  for (const part of parts) {
    if (part === '*') return true;
    if (part.startsWith('*/')) {
      const step = Number(part.slice(2));
      if (step > 0 && value % step === 0) return true;
    } else if (part.includes('-')) {
      const [s, e] = part.split('-').map(Number);
      if (!Number.isNaN(s) && !Number.isNaN(e) && value >= s && value <= e) return true;
    } else {
      const exact = Number(part);
      if (!Number.isNaN(exact) && exact === value) return true;
    }
  }
  return false;
}

export function matchesCronExpression(cronExpr: string, date: Date): boolean {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields;
  return (
    matchCronField(minF, date.getMinutes()) &&
    matchCronField(hourF, date.getHours()) &&
    matchCronField(domF, date.getDate()) &&
    matchCronField(monF, date.getMonth() + 1) &&
    matchCronField(dowF, date.getDay())
  );
}

function validateCronField(field: string, min: number, max: number): boolean {
  const parts = field.trim().split(',');
  if (parts.length === 0) return false;
  for (const part of parts) {
    if (!part) return false;
    if (part === '*') continue;
    if (part.startsWith('*/')) {
      const stepStr = part.slice(2);
      if (!/^\d+$/.test(stepStr)) return false;
      const step = Number(stepStr);
      if (step <= 0 || step > max) return false;
      continue;
    }
    if (part.includes('-')) {
      const segs = part.split('-');
      if (segs.length !== 2 || !/^\d+$/.test(segs[0]!) || !/^\d+$/.test(segs[1]!)) return false;
      const s = Number(segs[0]);
      const e = Number(segs[1]);
      if (s < min || e > max || s > e) return false;
      continue;
    }
    if (!/^\d+$/.test(part)) return false;
    const exact = Number(part);
    if (exact < min || exact > max) return false;
  }
  return true;
}

export function isValidFiveFieldCron(cronExpr: string): boolean {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = fields;
  return (
    validateCronField(minF!, 0, 59) &&
    validateCronField(hourF!, 0, 23) &&
    validateCronField(domF!, 1, 31) &&
    validateCronField(monF!, 1, 12) &&
    validateCronField(dowF!, 0, 7)
  );
}

const VALID_REPEAT_KINDS = new Set<ScheduleRepeatKind>([
  'interval',
  'once',
  'daily',
  'weekdays',
  'weekly',
  'biweekly',
  'monthly',
  'yearly'
]);

const WEEKDAY_CN: Record<number, string> = {
  1: '一',
  2: '二',
  3: '三',
  4: '四',
  5: '五',
  6: '六',
  7: '日'
};

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidYmd(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(y!, m! - 1, d!);
  return dt.getFullYear() === y && dt.getMonth() + 1 === m && dt.getDate() === d;
}

function parseYmdLocal(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y!, m! - 1, d!, 0, 0, 0, 0);
}

function parseTimeHm(time?: string): { hour: number; minute: number; normalized: string } {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(time || '').trim());
  const hour = m ? Math.min(23, Math.max(0, Number(m[1]))) : 9;
  const minute = m ? Math.min(59, Math.max(0, Number(m[2]))) : 0;
  return {
    hour,
    minute,
    normalized: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

function isoDayOfWeek(date: Date): number {
  const d = date.getDay();
  return d === 0 ? 7 : d;
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(year, month1Based, 0).getDate();
}

function mondayStartOfWeekMs(date: Date): number {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = isoDayOfWeek(d) - 1;
  d.setDate(d.getDate() - offset);
  return d.getTime();
}

export function normalizeScheduleConfig(
  raw?: Partial<ScheduleConfigDTO> | null,
  fallbackAnchorDate?: string
): ScheduleConfigDTO {
  const repeat: ScheduleRepeatKind =
    raw?.repeat && VALID_REPEAT_KINDS.has(raw.repeat) ? raw.repeat : 'daily';
  const today = isValidYmd(fallbackAnchorDate) ? fallbackAnchorDate : toLocalYmd(new Date());
  const { normalized: time } = parseTimeHm(raw?.time);

  let validFrom: string | null = isValidYmd(raw?.validFrom) ? raw!.validFrom : null;
  let validUntil: string | null = isValidYmd(raw?.validUntil) ? raw!.validUntil : null;
  if (validFrom && validUntil && validFrom > validUntil) {
    const tmp = validFrom;
    validFrom = validUntil;
    validUntil = tmp;
  }

  if (repeat === 'once') {
    const onceDate = isValidYmd(raw?.onceDate) ? raw!.onceDate : today;
    return {
      repeat: 'once',
      onceDate,
      time,
      validFrom: null,
      validUntil: null
    };
  }

  if (repeat === 'interval') {
    const unit: ScheduleIntervalUnit =
      raw?.intervalUnit === 'hours' || raw?.intervalUnit === 'days' ? raw.intervalUnit : 'minutes';
    const rawVal = Math.floor(Number(raw?.intervalValue) || (unit === 'minutes' ? 30 : 1));
    const minVal = unit === 'minutes' ? 5 : 1;
    const maxVal = unit === 'minutes' ? 720 : unit === 'hours' ? 168 : 365;
    const intervalValue = Math.min(maxVal, Math.max(minVal, rawVal));
    const anchorDate = isValidYmd(raw?.anchorDate) ? raw!.anchorDate : today;
    return {
      repeat: 'interval',
      intervalValue,
      intervalUnit: unit,
      time: unit === 'days' ? time : undefined,
      anchorDate,
      validFrom,
      validUntil
    };
  }

  if (repeat === 'daily' || repeat === 'weekdays') {
    return { repeat, time, validFrom, validUntil };
  }

  if (repeat === 'weekly' || repeat === 'biweekly') {
    const rawDays = Array.isArray(raw?.daysOfWeek) ? raw!.daysOfWeek : [];
    const cleaned = Array.from(
      new Set(
        rawDays
          .map((d) => {
            const n = Math.floor(Number(d));
            return n === 0 ? 7 : n;
          })
          .filter((n) => n >= 1 && n <= 7)
      )
    ).sort((a, b) => a - b);
    const daysOfWeek = cleaned.length > 0 ? cleaned : [1];
    const anchorDate = isValidYmd(raw?.anchorDate) ? raw!.anchorDate : today;
    return {
      repeat,
      time,
      daysOfWeek,
      ...(repeat === 'biweekly' ? { anchorDate } : {}),
      validFrom,
      validUntil
    };
  }

  if (repeat === 'monthly') {
    const dayOfMonth = Math.min(31, Math.max(1, Math.floor(Number(raw?.dayOfMonth) || 1)));
    return { repeat: 'monthly', time, dayOfMonth, validFrom, validUntil };
  }

  // yearly
  const monthOfYear = Math.min(12, Math.max(1, Math.floor(Number(raw?.monthOfYear) || 1)));
  const dayOfMonth = Math.min(31, Math.max(1, Math.floor(Number(raw?.dayOfMonth) || 1)));
  return { repeat: 'yearly', time, monthOfYear, dayOfMonth, validFrom, validUntil };
}

export function parseCronToScheduleConfig(cronExpr: string, fallbackAnchorDate?: string): ScheduleConfigDTO {
  const trimmed = String(cronExpr || '').trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length === 5) {
    const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
    if (minF.startsWith('*/') && hourF === '*' && domF === '*' && monF === '*' && dowF === '*') {
      const step = Math.max(5, Number(minF.slice(2)) || 30);
      return normalizeScheduleConfig(
        { repeat: 'interval', intervalValue: step, intervalUnit: 'minutes' },
        fallbackAnchorDate
      );
    }
    if (/^\d+$/.test(minF) && hourF.startsWith('*/') && domF === '*' && monF === '*' && dowF === '*') {
      const step = Math.max(1, Number(hourF.slice(2)) || 1);
      return normalizeScheduleConfig(
        { repeat: 'interval', intervalValue: step, intervalUnit: 'hours' },
        fallbackAnchorDate
      );
    }
    if (/^\d+$/.test(minF) && /^\d+$/.test(hourF)) {
      const time = `${String(Number(hourF)).padStart(2, '0')}:${String(Number(minF)).padStart(2, '0')}`;
      if (domF === '*' && monF === '*' && dowF === '*') {
        return normalizeScheduleConfig({ repeat: 'daily', time }, fallbackAnchorDate);
      }
      if (domF === '*' && monF === '*' && dowF === '1-5') {
        return normalizeScheduleConfig({ repeat: 'weekdays', time }, fallbackAnchorDate);
      }
      if (domF === '*' && monF === '*' && dowF !== '*') {
        const days: number[] = [];
        for (const part of dowF.split(',')) {
          if (part.includes('-')) {
            const [s, e] = part.split('-').map(Number);
            if (!Number.isNaN(s) && !Number.isNaN(e)) {
              for (let d = s!; d <= e!; d++) days.push(d === 0 ? 7 : d);
            }
          } else {
            const n = Number(part);
            if (!Number.isNaN(n)) days.push(n === 0 ? 7 : n);
          }
        }
        return normalizeScheduleConfig({ repeat: 'weekly', time, daysOfWeek: days }, fallbackAnchorDate);
      }
      if (/^\d+$/.test(domF) && monF === '*' && dowF === '*') {
        return normalizeScheduleConfig({ repeat: 'monthly', time, dayOfMonth: Number(domF) }, fallbackAnchorDate);
      }
      if (/^\d+$/.test(domF) && /^\d+$/.test(monF) && dowF === '*') {
        return normalizeScheduleConfig(
          { repeat: 'yearly', time, monthOfYear: Number(monF), dayOfMonth: Number(domF) },
          fallbackAnchorDate
        );
      }
    }
  }
  return normalizeScheduleConfig({ repeat: 'weekly', time: '09:00', daysOfWeek: [1] }, fallbackAnchorDate);
}

export function scheduleConfigToCronExpr(cfg: ScheduleConfigDTO): string {
  const c = normalizeScheduleConfig(cfg);
  const { hour, minute } = parseTimeHm(c.time);
  switch (c.repeat) {
    case 'interval':
      if (c.intervalUnit === 'minutes') return `*/${c.intervalValue || 30} * * * *`;
      if (c.intervalUnit === 'hours') return `0 */${c.intervalValue || 1} * * *`;
      return `${minute} ${hour} */${c.intervalValue || 1} * *`;
    case 'once': {
      const [, m, d] = (c.onceDate || toLocalYmd(new Date())).split('-').map(Number);
      return `${minute} ${hour} ${d || 1} ${m || 1} *`;
    }
    case 'daily':
      return `${minute} ${hour} * * *`;
    case 'weekdays':
      return `${minute} ${hour} * * 1-5`;
    case 'weekly':
    case 'biweekly': {
      const dow = (c.daysOfWeek || [1]).map((d) => (d === 7 ? 0 : d)).join(',');
      return `${minute} ${hour} * * ${dow}`;
    }
    case 'monthly':
      return `${minute} ${hour} ${c.dayOfMonth || 1} * *`;
    case 'yearly':
      return `${minute} ${hour} ${c.dayOfMonth || 1} ${c.monthOfYear || 1} *`;
  }
}

export function formatScheduleLabel(cfg: ScheduleConfigDTO): string {
  const c = normalizeScheduleConfig(cfg);
  const t = parseTimeHm(c.time).normalized;
  let core = '';
  switch (c.repeat) {
    case 'interval': {
      const u = c.intervalUnit === 'hours' ? '小时' : c.intervalUnit === 'days' ? '天' : '分钟';
      core = `每 ${c.intervalValue || 30} ${u}${c.intervalUnit === 'days' ? ` ${t}` : ''}`;
      break;
    }
    case 'once':
      core = `单次 ${(c.onceDate || '').replace(/-/g, '/')} ${t}`;
      break;
    case 'daily':
      core = `每天 ${t}`;
      break;
    case 'weekdays':
      core = `仅工作日 ${t}`;
      break;
    case 'weekly': {
      const days = (c.daysOfWeek || [1]).map((d) => WEEKDAY_CN[d] || String(d)).join('、');
      core = `每周${days} ${t}`;
      break;
    }
    case 'biweekly': {
      const days = (c.daysOfWeek || [1]).map((d) => WEEKDAY_CN[d] || String(d)).join('、');
      core = `每双周${days} ${t}`;
      break;
    }
    case 'monthly':
      core = `每月 ${c.dayOfMonth || 1} 日 ${t}`;
      break;
    case 'yearly':
      core = `每年 ${c.monthOfYear || 1} 月 ${c.dayOfMonth || 1} 日 ${t}`;
      break;
  }
  if (c.repeat !== 'once' && (c.validFrom || c.validUntil)) {
    const f = c.validFrom ? c.validFrom.replace(/-/g, '/') : '即日起';
    const u = c.validUntil ? c.validUntil.replace(/-/g, '/') : '长期';
    return `${core} · ${f}–${u}`;
  }
  return core;
}

export function resolveTaskScheduleConfig(row: Pick<TaskRow, 'cron_expr' | 'schedule_config_json' | 'created_at'>): {
  config: ScheduleConfigDTO;
  hasExplicitConfig: boolean;
} {
  const fallbackAnchor = row.created_at ? toLocalYmd(new Date(row.created_at)) : toLocalYmd(new Date());
  if (row.schedule_config_json && row.schedule_config_json.trim()) {
    try {
      const parsed = JSON.parse(row.schedule_config_json) as Partial<ScheduleConfigDTO>;
      if (parsed && parsed.repeat && VALID_REPEAT_KINDS.has(parsed.repeat)) {
        return { config: normalizeScheduleConfig(parsed, fallbackAnchor), hasExplicitConfig: true };
      }
    } catch {
      // fall through to cron parse
    }
  }
  return { config: parseCronToScheduleConfig(row.cron_expr, fallbackAnchor), hasExplicitConfig: false };
}

export function matchesScheduleConfig(cfg: ScheduleConfigDTO, date: Date): boolean {
  const c = normalizeScheduleConfig(cfg);
  const ymd = toLocalYmd(date);
  if (c.validFrom && ymd < c.validFrom) return false;
  if (c.validUntil && ymd > c.validUntil) return false;

  const { hour, minute } = parseTimeHm(c.time);
  const h = date.getHours();
  const m = date.getMinutes();

  switch (c.repeat) {
    case 'once':
      return ymd === c.onceDate && h === hour && m === minute;
    case 'daily':
      return h === hour && m === minute;
    case 'weekdays': {
      const dow = isoDayOfWeek(date);
      return dow >= 1 && dow <= 5 && h === hour && m === minute;
    }
    case 'weekly': {
      const dow = isoDayOfWeek(date);
      return (c.daysOfWeek || [1]).includes(dow) && h === hour && m === minute;
    }
    case 'biweekly': {
      const dow = isoDayOfWeek(date);
      if (!(c.daysOfWeek || [1]).includes(dow) || h !== hour || m !== minute) return false;
      const anchor = parseYmdLocal(c.anchorDate || ymd);
      const weekDiff = Math.round((mondayStartOfWeekMs(date) - mondayStartOfWeekMs(anchor)) / (7 * 86_400_000));
      return Math.abs(weekDiff) % 2 === 0;
    }
    case 'monthly': {
      const targetDay = Math.min(c.dayOfMonth || 1, daysInMonth(date.getFullYear(), date.getMonth() + 1));
      return date.getDate() === targetDay && h === hour && m === minute;
    }
    case 'yearly': {
      if (date.getMonth() + 1 !== (c.monthOfYear || 1)) return false;
      const targetDay = Math.min(c.dayOfMonth || 1, daysInMonth(date.getFullYear(), date.getMonth() + 1));
      return date.getDate() === targetDay && h === hour && m === minute;
    }
    case 'interval': {
      const step = Math.max(1, c.intervalValue || 30);
      if (c.intervalUnit === 'minutes') {
        const minsOfDay = h * 60 + m;
        return minsOfDay % Math.max(5, step) === 0;
      }
      if (c.intervalUnit === 'hours') {
        if (m !== 0) return false;
        const anchor = parseYmdLocal(c.anchorDate || ymd);
        const diffHours = Math.floor((date.getTime() - anchor.getTime()) / 3_600_000);
        return diffHours >= 0 && diffHours % step === 0;
      }
      // days
      if (h !== hour || m !== minute) return false;
      const anchor = parseYmdLocal(c.anchorDate || ymd);
      const curDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const diffDays = Math.round((curDay.getTime() - anchor.getTime()) / 86_400_000);
      return diffDays >= 0 && diffDays % step === 0;
    }
  }
}

export function describeSchedule(cronExpr: string, customLabel?: string, cfg?: ScheduleConfigDTO): string {
  if (customLabel && customLabel.trim()) return customLabel.trim();
  if (cfg) return formatScheduleLabel(cfg);
  const c = cronExpr.trim();
  if (c === '30 8 * * 1-5') return '仅工作日 08:30';
  if (c === '0 9 * * 1') return '每周一 09:00';
  if (c === '0 18 * * 5') return '每周五 18:00';
  if (c === '*/30 * * * *') return '每 30 分钟';
  if (c === '0 8 * * *') return '每天 08:00';
  return formatScheduleLabel(parseCronToScheduleConfig(c));
}

function formatRunHintDate(dt: Date, now: Date): string {
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  if (dt.getFullYear() !== now.getFullYear()) {
    return `${dt.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
  }
  return `${mm}-${dd} ${hh}:${mi}`;
}

export function computeNextRunHintFromConfig(
  cfg: ScheduleConfigDTO,
  enabled: boolean,
  now: Date = new Date()
): string {
  const c = normalizeScheduleConfig(cfg);
  if (!enabled) return c.repeat === 'once' ? '已完成 / 暂停' : '已暂停';
  const todayYmd = toLocalYmd(now);
  if (c.validUntil && todayYmd > c.validUntil) return '已过有效期';

  if (c.repeat === 'once') {
    if (!c.onceDate) return '已过期';
    const { hour, minute } = parseTimeHm(c.time);
    const dt = parseYmdLocal(c.onceDate);
    dt.setHours(hour, minute, 0, 0);
    return dt.getTime() > now.getTime() ? formatRunHintDate(dt, now) : '已过期';
  }

  if (c.repeat === 'interval' && (c.intervalUnit === 'minutes' || c.intervalUnit === 'hours')) {
    const probe = new Date(now.getTime());
    probe.setSeconds(0, 0);
    probe.setMinutes(probe.getMinutes() + 1);
    if (c.validFrom && toLocalYmd(probe) < c.validFrom) {
      const start = parseYmdLocal(c.validFrom);
      probe.setTime(start.getTime());
    }
    const maxSteps = c.intervalUnit === 'hours' ? 24 * 60 : 60 * 24 * 14;
    const stepMinutes = c.intervalUnit === 'hours' ? 1 : 1;
    for (let i = 0; i < maxSteps; i++) {
      if (c.validUntil && toLocalYmd(probe) > c.validUntil) return '已过有效期';
      if (matchesScheduleConfig(c, probe)) {
        return formatRunHintDate(probe, now);
      }
      probe.setMinutes(probe.getMinutes() + stepMinutes);
    }
    return '按计划周期执行';
  }

  // Day-level scan up to 400 days (covers daily, weekdays, weekly, biweekly, monthly, yearly, interval-days)
  const { hour, minute } = parseTimeHm(c.time);
  const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (c.validFrom && toLocalYmd(startDay) < c.validFrom) {
    startDay.setTime(parseYmdLocal(c.validFrom).getTime());
  }
  for (let i = 0; i <= 400; i++) {
    const candidate = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + i, hour, minute, 0, 0);
    const candYmd = toLocalYmd(candidate);
    if (c.validUntil && candYmd > c.validUntil) return '已过有效期';
    if (candidate.getTime() <= now.getTime()) continue;
    if (matchesScheduleConfig(c, candidate)) {
      return formatRunHintDate(candidate, now);
    }
  }
  return '按计划周期执行';
}

export function computeNextRunHint(cronExpr: string, enabled: boolean): string {
  if (!enabled) return '已暂停';
  const probe = new Date();
  probe.setSeconds(0, 0);
  probe.setMinutes(probe.getMinutes() + 1);
  // Look ahead up to 7 days in 1-minute steps (bounded at 10080 iterations — ~1ms)
  for (let i = 0; i < 10080; i++) {
    if (matchesCronExpression(cronExpr, probe)) {
      return formatRunHintDate(probe, new Date());
    }
    probe.setMinutes(probe.getMinutes() + 1);
  }
  return '按计划周期执行';
}

function mapTaskRow(row: TaskRow): ScheduledTaskDTO {
  let kbIds: string[] = [];
  try {
    kbIds = JSON.parse(row.selected_kb_ids_json) as string[];
  } catch {
    kbIds = [];
  }
  const enabled = Boolean(row.enabled);
  const { config, hasExplicitConfig } = resolveTaskScheduleConfig(row);
  return {
    id: row.id,
    name: row.name,
    cronExpr: row.cron_expr,
    scheduleConfig: config,
    scheduleLabel: hasExplicitConfig
      ? formatScheduleLabel(config)
      : describeSchedule(row.cron_expr, row.schedule_label, config),
    prompt: row.prompt,
    projectId: row.project_id,
    projectName: row.project_name ?? null,
    expertId: row.expert_id,
    selectedKbIds: kbIds,
    model: row.model,
    enabled,
    lastRunAt: row.last_run_at,
    lastStatus: (['idle', 'running', 'success', 'error'].includes(row.last_status)
      ? row.last_status
      : 'idle') as ScheduledTaskDTO['lastStatus'],
    nextRunHint: hasExplicitConfig
      ? computeNextRunHintFromConfig(config, enabled)
      : computeNextRunHint(row.cron_expr, enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapRunRow(row: RunRow): ScheduledTaskRunDTO {
  return {
    id: row.id,
    taskId: row.task_id,
    triggerType: row.trigger_type === 'cron' ? 'cron' : 'manual',
    status: (['running', 'success', 'error'].includes(row.status)
      ? row.status
      : 'success') as ScheduledTaskRunDTO['status'],
    output: row.output,
    errorMessage: row.error_message || undefined,
    sessionId: row.session_id,
    durationMs: row.duration_ms,
    startedAt: row.started_at,
    finishedAt: row.finished_at
  };
}

function loadTaskRow(appDb: AppDatabase, taskId: string): TaskRow | undefined {
  return appDb.db
    .prepare(
      `SELECT t.*, p.name AS project_name
       FROM scheduled_tasks t
       LEFT JOIN projects p ON p.id = t.project_id
       WHERE t.id = ?`
    )
    .get(taskId) as unknown as TaskRow | undefined;
}

export async function executeScheduledTask(
  appDb: AppDatabase,
  runtime: PiRuntimeManager,
  taskId: string,
  triggerType: 'manual' | 'cron'
): Promise<{ run: ScheduledTaskRunDTO; task: ScheduledTaskDTO } | null> {
  const row = loadTaskRow(appDb, taskId);
  if (!row) return null;

  const userRow = appDb.db
    .prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?')
    .get(row.user_id, row.tenant_id) as unknown as UserLookupRow | undefined;
  if (!userRow || userRow.disabled) return null;

  const user: UserDTO = {
    id: userRow.id,
    tenantId: userRow.tenant_id,
    username: userRow.username,
    displayName: userRow.display_name,
    role: userRow.role as UserRole,
    authSource: userRow.auth_source === 'sso' ? 'sso' : 'local',
    createdAt: userRow.created_at
  };

  const runId = newId('srun');
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  appDb.db
    .prepare(
      `INSERT INTO scheduled_task_runs
       (id, tenant_id, user_id, task_id, trigger_type, status, output, error_message, session_id, duration_ms, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, 'running', '', '', NULL, 0, ?, NULL)`
    )
    .run(runId, row.tenant_id, row.user_id, row.id, triggerType, startedAt);

  appDb.db
    .prepare("UPDATE scheduled_tasks SET last_status = 'running', last_run_at = ?, updated_at = ? WHERE id = ?")
    .run(startedAt, startedAt, row.id);

  // Create a dedicated session so the user can inspect or continue the scheduled run output in chat
  const sessionId = newId('sess');
  const settings = getUserSettings(appDb, user.id);
  const modelId = row.model || settings.defaultModel;
  let selectedKbIds: string[] = [];
  try {
    selectedKbIds = JSON.parse(row.selected_kb_ids_json) as string[];
  } catch {
    selectedKbIds = [];
  }

  appDb.db
    .prepare(
      `INSERT INTO chat_sessions
       (id, tenant_id, user_id, project_id, title, mode, permission, model, thinking_level, selected_kb_ids_json, selected_expert_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'agent', 'plan', ?, ?, ?, ?, ?, ?)`
    )
    .run(
      sessionId,
      user.tenantId,
      user.id,
      row.project_id,
      `[定时] ${row.name}`,
      modelId,
      settings.thinkingLevel,
      JSON.stringify(selectedKbIds),
      row.expert_id,
      startedAt,
      startedAt
    );

  appDb.db
    .prepare(
      `INSERT INTO chat_messages (id, tenant_id, user_id, session_id, role, content, created_at)
       VALUES (?, ?, ?, ?, 'user', ?, ?)`
    )
    .run(newId('msg'), user.tenantId, user.id, sessionId, row.prompt, startedAt);

  try {
    const bot = row.expert_id ? getBotByIdOrSlug(appDb, user.tenantId, row.expert_id) : null;
    const outcome = await runtime.runSessionTurn({
      user,
      sessionId,
      projectId: row.project_id,
      selectedExpertId: row.expert_id,
      selectedKbIds,
      mode: 'plan', // Scheduled automated runs default to read-safe plan mode unless explicitly interactive
      permission: 'ask',
      modelId,
      thinkingLevel: settings.thinkingLevel,
      history: [],
      userContent: row.prompt,
      bot,
      sourceType: 'scheduled',
      sourceTitle: `定时 · ${row.name}`,
      emit: () => {
        // Headless scheduled execution
      }
    });

    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;

    appDb.db
      .prepare(
        `INSERT INTO chat_messages
         (id, tenant_id, user_id, session_id, role, content, thinking, model, token_stats_json, tool_events_json, created_at)
         VALUES (?, ?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        newId('msg'),
        user.tenantId,
        user.id,
        sessionId,
        outcome.content || '',
        outcome.thinking || '',
        outcome.model || '',
        JSON.stringify(outcome.tokenStats),
        JSON.stringify(outcome.toolEvents),
        finishedAt
      );

    appDb.db
      .prepare(
        `UPDATE scheduled_task_runs
         SET status = 'success', output = ?, session_id = ?, duration_ms = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(outcome.content, sessionId, durationMs, finishedAt, runId);

    const { config: resolvedCfg } = resolveTaskScheduleConfig(row);
    const shouldAutoDisableOnce = triggerType === 'cron' && resolvedCfg.repeat === 'once';
    appDb.db
      .prepare(
        shouldAutoDisableOnce
          ? "UPDATE scheduled_tasks SET last_status = 'success', last_run_at = ?, enabled = 0, updated_at = ? WHERE id = ?"
          : "UPDATE scheduled_tasks SET last_status = 'success', last_run_at = ?, updated_at = ? WHERE id = ?"
      )
      .run(finishedAt, finishedAt, row.id);

    void dispatchScheduledNotificationToIm(
      appDb,
      user.tenantId,
      user.id,
      row.name,
      outcome.content,
      'success'
    ).catch(() => {});

    try {
      postScheduledReportToTeloDm(appDb, user, {
        taskName: row.name,
        status: 'success',
        summaryText: outcome.content,
        sessionId,
        durationMs
      });
    } catch {
      // Non-fatal in-app DM report
    }
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;
    const errMsg = err instanceof Error ? err.message : '定时任务执行异常';
    appDb.db
      .prepare(
        `UPDATE scheduled_task_runs
         SET status = 'error', error_message = ?, session_id = ?, duration_ms = ?, finished_at = ?
         WHERE id = ?`
      )
      .run(errMsg, sessionId, durationMs, finishedAt, runId);

    appDb.db
      .prepare("UPDATE scheduled_tasks SET last_status = 'error', last_run_at = ?, updated_at = ? WHERE id = ?")
      .run(finishedAt, finishedAt, row.id);

    void dispatchScheduledNotificationToIm(appDb, user.tenantId, user.id, row.name, errMsg, 'error').catch(() => {});

    try {
      postScheduledReportToTeloDm(appDb, user, {
        taskName: row.name,
        status: 'error',
        summaryText: errMsg,
        sessionId,
        durationMs
      });
    } catch {
      // Non-fatal in-app DM report
    }
  }

  const finalRun = appDb.db.prepare('SELECT * FROM scheduled_task_runs WHERE id = ?').get(runId) as unknown as RunRow;
  const finalTask = loadTaskRow(appDb, row.id)!;
  return { run: mapRunRow(finalRun), task: mapTaskRow(finalTask) };
}

export function startSchedulerLoop(appDb: AppDatabase, runtime: PiRuntimeManager): { stop(): void } {
  let lastMinuteStamp = '';
  const timer = setInterval(() => {
    const now = new Date();
    const minuteStamp = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (minuteStamp === lastMinuteStamp) return;
    lastMinuteStamp = minuteStamp;

    try {
      const todayYmd = toLocalYmd(now);
      const rows = appDb.db
        .prepare('SELECT id, cron_expr, schedule_config_json, created_at FROM scheduled_tasks WHERE enabled = 1')
        .all() as unknown as Array<{
        id: string;
        cron_expr: string;
        schedule_config_json?: string;
        created_at: string;
      }>;
      for (const task of rows) {
        const { config, hasExplicitConfig } = resolveTaskScheduleConfig(task);
        if (hasExplicitConfig) {
          if (config.validUntil && todayYmd > config.validUntil) {
            appDb.db
              .prepare('UPDATE scheduled_tasks SET enabled = 0, updated_at = ? WHERE id = ?')
              .run(now.toISOString(), task.id);
            continue;
          }
          if (matchesScheduleConfig(config, now)) {
            void executeScheduledTask(appDb, runtime, task.id, 'cron');
          }
        } else if (matchesCronExpression(task.cron_expr, now)) {
          void executeScheduledTask(appDb, runtime, task.id, 'cron');
        }
      }
    } catch {
      // Ignore transient scheduler tick errors
    }
  }, 30_000);

  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
    }
  };
}

export function createScheduledTasksRouter(appDb: AppDatabase, runtime: PiRuntimeManager): Router {
  const router = Router();

  router.get('/scheduled-tasks', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        `SELECT t.*, p.name AS project_name
         FROM scheduled_tasks t
         LEFT JOIN projects p ON p.id = t.project_id
         WHERE t.tenant_id = ? AND t.user_id = ?
         ORDER BY t.updated_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as TaskRow[];
    res.json({ tasks: rows.map(mapTaskRow) });
  });

  router.post('/scheduled-tasks', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Partial<CreateScheduledTaskRequest>;
    const name = String(body.name || '').trim();
    const prompt = String(body.prompt || '').trim();
    const hasConfig = Boolean(body.scheduleConfig && typeof body.scheduleConfig === 'object');
    let cronExpr = String(body.cronExpr || '').trim();
    let scheduleConfigJson = '';
    let normalizedConfig: ScheduleConfigDTO;

    if (!name || !prompt || (!hasConfig && !cronExpr)) {
      res.status(400).json({ error: '请填写任务名称、执行周期和执行指令' });
      return;
    }

    if (hasConfig) {
      normalizedConfig = normalizeScheduleConfig(body.scheduleConfig);
      scheduleConfigJson = JSON.stringify(normalizedConfig);
      cronExpr = scheduleConfigToCronExpr(normalizedConfig);
    } else {
      if (cronExpr.split(/\s+/).length !== 5) {
        res.status(400).json({ error: 'Cron 表达式需为标准 5 段格式（分 时 日 月 周）' });
        return;
      }
      normalizedConfig = parseCronToScheduleConfig(cronExpr);
    }

    const settings = getUserSettings(appDb, user.id);
    const id = newId('stask');
    const now = new Date().toISOString();
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : 1;
    const scheduleLabel = hasConfig
      ? formatScheduleLabel(normalizedConfig)
      : describeSchedule(cronExpr, body.scheduleLabel, normalizedConfig);
    const kbIds = Array.isArray(body.selectedKbIds) ? body.selectedKbIds.map(String) : [];

    appDb.db
      .prepare(
        `INSERT INTO scheduled_tasks
         (id, tenant_id, user_id, name, cron_expr, schedule_config_json, schedule_label, prompt, project_id, expert_id, selected_kb_ids_json, model, enabled, last_run_at, last_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        name,
        cronExpr,
        scheduleConfigJson,
        scheduleLabel,
        prompt,
        body.projectId || null,
        body.expertId || null,
        JSON.stringify(kbIds),
        body.model || settings.defaultModel,
        enabled,
        now,
        now
      );

    const created = loadTaskRow(appDb, id)!;
    res.status(201).json({ task: mapTaskRow(created) });
  });

  router.patch('/scheduled-tasks/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadTaskRow(appDb, req.params.id);
    if (!existing || existing.tenant_id !== user.tenantId || existing.user_id !== user.id) {
      res.status(404).json({ error: '未找到该定时任务' });
      return;
    }

    const body = (req.body || {}) as UpdateScheduledTaskRequest;
    const name = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    let cronExpr = existing.cron_expr;
    let scheduleConfigJson = existing.schedule_config_json || '';
    let scheduleLabel = existing.schedule_label;

    if (body.scheduleConfig && typeof body.scheduleConfig === 'object') {
      const normalizedConfig = normalizeScheduleConfig(body.scheduleConfig);
      scheduleConfigJson = JSON.stringify(normalizedConfig);
      cronExpr = scheduleConfigToCronExpr(normalizedConfig);
      scheduleLabel = formatScheduleLabel(normalizedConfig);
    } else if (body.cronExpr !== undefined) {
      cronExpr = body.cronExpr.trim() || existing.cron_expr;
      if (cronExpr.split(/\s+/).length !== 5) {
        res.status(400).json({ error: 'Cron 表达式需为标准 5 段格式' });
        return;
      }
      scheduleConfigJson = '';
      scheduleLabel =
        body.scheduleLabel !== undefined ? describeSchedule(cronExpr, body.scheduleLabel) : describeSchedule(cronExpr);
    } else if (body.scheduleLabel !== undefined) {
      scheduleLabel = describeSchedule(cronExpr, body.scheduleLabel);
    }

    const prompt = body.prompt !== undefined ? body.prompt.trim() || existing.prompt : existing.prompt;
    const projectId = body.projectId !== undefined ? body.projectId : existing.project_id;
    const expertId = body.expertId !== undefined ? body.expertId : existing.expert_id;
    const kbJson =
      body.selectedKbIds !== undefined ? JSON.stringify(body.selectedKbIds.map(String)) : existing.selected_kb_ids_json;
    const model = body.model !== undefined ? body.model || existing.model : existing.model;
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `UPDATE scheduled_tasks
         SET name = ?, cron_expr = ?, schedule_config_json = ?, schedule_label = ?, prompt = ?, project_id = ?, expert_id = ?,
             selected_kb_ids_json = ?, model = ?, enabled = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        name,
        cronExpr,
        scheduleConfigJson,
        scheduleLabel,
        prompt,
        projectId,
        expertId,
        kbJson,
        model,
        enabled,
        now,
        existing.id
      );

    const updated = loadTaskRow(appDb, existing.id)!;
    res.json({ task: mapTaskRow(updated) });
  });

  router.delete('/scheduled-tasks/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadTaskRow(appDb, req.params.id);
    if (!existing || existing.tenant_id !== user.tenantId || existing.user_id !== user.id) {
      res.status(404).json({ error: '未找到该定时任务' });
      return;
    }
    appDb.db.prepare('DELETE FROM scheduled_task_runs WHERE task_id = ?').run(existing.id);
    appDb.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(existing.id);
    res.json({ ok: true });
  });

  router.post('/scheduled-tasks/:id/run', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadTaskRow(appDb, req.params.id);
    if (!existing || existing.tenant_id !== user.tenantId || existing.user_id !== user.id) {
      res.status(404).json({ error: '未找到该定时任务' });
      return;
    }
    const result = await executeScheduledTask(appDb, runtime, existing.id, 'manual');
    if (!result) {
      res.status(500).json({ error: '触发定时任务失败' });
      return;
    }
    res.json(result);
  });

  router.get('/scheduled-tasks/:id/runs', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = loadTaskRow(appDb, req.params.id);
    if (!existing || existing.tenant_id !== user.tenantId || existing.user_id !== user.id) {
      res.status(404).json({ error: '未找到该定时任务' });
      return;
    }
    const rows = appDb.db
      .prepare('SELECT * FROM scheduled_task_runs WHERE task_id = ? ORDER BY started_at DESC LIMIT 30')
      .all(existing.id) as unknown as RunRow[];
    res.json({ runs: rows.map(mapRunRow) });
  });

  return router;
}
