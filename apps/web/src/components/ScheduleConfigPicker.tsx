import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ScheduleConfigDTO, ScheduleIntervalUnit, ScheduleRepeatKind } from '@teachcub/shared';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  X
} from 'lucide-react';

const REPEAT_OPTIONS: Array<{ value: ScheduleRepeatKind; label: string }> = [
  { value: 'interval', label: '间隔' },
  { value: 'once', label: '单次' },
  { value: 'daily', label: '每天' },
  { value: 'weekdays', label: '仅工作日' },
  { value: 'weekly', label: '每周' },
  { value: 'biweekly', label: '每双周' },
  { value: 'monthly', label: '每月' },
  { value: 'yearly', label: '每年' }
];

const WEEKDAYS: Array<{ value: number; short: string }> = [
  { value: 1, short: '一' },
  { value: 2, short: '二' },
  { value: 3, short: '三' },
  { value: 4, short: '四' },
  { value: 5, short: '五' },
  { value: 6, short: '六' },
  { value: 7, short: '日' }
];

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function toLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function fmtSlash(ymd?: string | null): string {
  return ymd ? ymd.replace(/-/g, '/') : '';
}

function parseHm(time?: string): { hh: string; mm: string } {
  const m = /^(\d{1,2}):(\d{1,2})$/.exec(String(time || '').trim());
  const h = m ? Math.min(23, Math.max(0, Number(m[1]))) : 9;
  const mi = m ? Math.min(59, Math.max(0, Number(m[2]))) : 0;
  return {
    hh: String(h).padStart(2, '0'),
    mm: String(mi).padStart(2, '0')
  };
}

export function formatSchedulePreview(cfg: ScheduleConfigDTO): string {
  const { hh, mm } = parseHm(cfg.time);
  const t = `${hh}:${mm}`;
  let base = '';
  switch (cfg.repeat) {
    case 'interval': {
      const unitLabel =
        cfg.intervalUnit === 'hours' ? '小时' : cfg.intervalUnit === 'days' ? '天' : '分钟';
      base = `每 ${cfg.intervalValue || 30} ${unitLabel}${cfg.intervalUnit === 'days' ? ` ${t}` : ''}`;
      break;
    }
    case 'once':
      base = `单次 ${fmtSlash(cfg.onceDate || toLocalYmd(new Date()))} ${t}`;
      break;
    case 'daily':
      base = `每天 ${t}`;
      break;
    case 'weekdays':
      base = `仅工作日 ${t}`;
      break;
    case 'weekly': {
      const days = (cfg.daysOfWeek?.length ? cfg.daysOfWeek : [1])
        .map((d) => WEEKDAYS.find((w) => w.value === d)?.short || String(d))
        .join('、');
      base = `每周${days} ${t}`;
      break;
    }
    case 'biweekly': {
      const days = (cfg.daysOfWeek?.length ? cfg.daysOfWeek : [1])
        .map((d) => WEEKDAYS.find((w) => w.value === d)?.short || String(d))
        .join('、');
      base = `每双周${days} ${t}`;
      break;
    }
    case 'monthly':
      base = `每月 ${cfg.dayOfMonth || 1} 日 ${t}`;
      break;
    case 'yearly':
      base = `每年 ${cfg.monthOfYear || 1} 月 ${cfg.dayOfMonth || 1} 日 ${t}`;
      break;
  }
  if (cfg.repeat !== 'once' && (cfg.validFrom || cfg.validUntil)) {
    const f = cfg.validFrom ? fmtSlash(cfg.validFrom) : '即日起';
    const u = cfg.validUntil ? fmtSlash(cfg.validUntil) : '长期';
    return `${base} · 有效期 ${f} – ${u}`;
  }
  return base;
}

interface CalCell {
  ymd: string;
  day: number;
  inMonth: boolean;
}

function buildMonthGrid(year: number, month0: number): CalCell[] {
  const first = new Date(year, month0, 1);
  const firstDow = first.getDay() === 0 ? 7 : first.getDay(); // 1=Mon .. 7=Sun
  const start = new Date(year, month0, 1 - (firstDow - 1));
  const cells: CalCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({
      ymd: toLocalYmd(d),
      day: d.getDate(),
      inMonth: d.getMonth() === month0
    });
  }
  return cells;
}

interface PopoverPos {
  left: number;
  top?: number;
  bottom?: number;
  minWidth?: number;
}

function computePopoverPosition(
  anchor: HTMLElement | null,
  estWidth: number,
  estHeight: number
): PopoverPos {
  if (!anchor) return { left: 24, top: 80 };
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;
  let left = rect.left;
  if (left + estWidth > vw - 12) {
    left = Math.max(12, rect.right - estWidth);
  }
  if (left + estWidth > vw - 12) {
    left = Math.max(12, vw - estWidth - 12);
  }
  const spaceAbove = rect.top - 12;
  const spaceBelow = vh - rect.bottom - 12;
  if (spaceAbove >= estHeight || spaceAbove > spaceBelow) {
    return {
      left: Math.round(left),
      bottom: Math.round(vh - rect.top + gap),
      minWidth: Math.round(rect.width)
    };
  }
  return {
    left: Math.round(left),
    top: Math.round(rect.bottom + gap),
    minWidth: Math.round(rect.width)
  };
}

interface ScheduleConfigPickerProps {
  value: ScheduleConfigDTO;
  onChange: (next: ScheduleConfigDTO) => void;
}

export const ScheduleConfigPicker: React.FC<ScheduleConfigPickerProps> = ({ value, onChange }) => {
  const todayYmd = useMemo(() => toLocalYmd(new Date()), []);
  const [openMenu, setOpenMenu] = useState<'repeat' | 'time' | 'validity' | null>(null);
  const [popoverPos, setPopoverPos] = useState<PopoverPos>({ left: 0, top: 0 });

  const repeatBtnRef = useRef<HTMLButtonElement | null>(null);
  const timeBtnRef = useRef<HTMLButtonElement | null>(null);
  const validityBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hourColRef = useRef<HTMLDivElement | null>(null);
  const minColRef = useRef<HTMLDivElement | null>(null);

  // Dual-month calendar state
  const initCalBase = useMemo(() => {
    const baseStr = value.validFrom || todayYmd;
    const [y, m] = baseStr.split('-').map(Number);
    return { year: y || new Date().getFullYear(), month0: (m || 1) - 1 };
  }, [value.validFrom, todayYmd]);

  const [calYear, setCalYear] = useState(initCalBase.year);
  const [calMonth0, setCalMonth0] = useState(initCalBase.month0);
  const [draftStart, setDraftStart] = useState<string | null>(value.validFrom || null);
  const [draftEnd, setDraftEnd] = useState<string | null>(value.validUntil || null);
  const [hoverYmd, setHoverYmd] = useState<string | null>(null);

  const { hh, mm } = parseHm(value.time);
  const repeatLabel = REPEAT_OPTIONS.find((o) => o.value === value.repeat)?.label || '每天';
  const showTimePicker =
    value.repeat !== 'interval' || (value.intervalUnit || 'minutes') === 'days';

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current?.contains(target) ||
        repeatBtnRef.current?.contains(target) ||
        timeBtnRef.current?.contains(target) ||
        validityBtnRef.current?.contains(target)
      ) {
        return;
      }
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  // Auto-scroll active hour/minute into view when time picker opens
  useEffect(() => {
    if (openMenu !== 'time') return;
    const timer = window.setTimeout(() => {
      const hEl = hourColRef.current?.querySelector('.telo-time-cell.active') as HTMLElement | null;
      const mEl = minColRef.current?.querySelector('.telo-time-cell.active') as HTMLElement | null;
      hEl?.scrollIntoView({ block: 'center' });
      mEl?.scrollIntoView({ block: 'center' });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [openMenu]);

  const toggleMenu = (kind: 'repeat' | 'time' | 'validity') => {
    if (openMenu === kind) {
      setOpenMenu(null);
      return;
    }
    if (kind === 'repeat') {
      setPopoverPos(computePopoverPosition(repeatBtnRef.current, 168, 300));
    } else if (kind === 'time') {
      setPopoverPos(computePopoverPosition(timeBtnRef.current, 212, 268));
    } else {
      const refStr = value.validFrom || todayYmd;
      const [y, m] = refStr.split('-').map(Number);
      setCalYear(y || new Date().getFullYear());
      setCalMonth0((m || 1) - 1);
      setDraftStart(value.validFrom || null);
      setDraftEnd(value.validUntil || null);
      setHoverYmd(null);
      setPopoverPos(computePopoverPosition(validityBtnRef.current, 530, 310));
    }
    setOpenMenu(kind);
  };

  const handleSelectRepeat = (repeat: ScheduleRepeatKind) => {
    const base: ScheduleConfigDTO = {
      repeat,
      time: `${hh}:${mm}`,
      validFrom: repeat === 'once' ? null : value.validFrom ?? null,
      validUntil: repeat === 'once' ? null : value.validUntil ?? null
    };
    if (repeat === 'interval') {
      base.intervalValue = value.intervalValue || 30;
      base.intervalUnit = value.intervalUnit || 'minutes';
      base.anchorDate = value.anchorDate || todayYmd;
    } else if (repeat === 'once') {
      base.onceDate = value.onceDate || todayYmd;
    } else if (repeat === 'weekly' || repeat === 'biweekly') {
      base.daysOfWeek = value.daysOfWeek?.length ? value.daysOfWeek : [1];
      if (repeat === 'biweekly') base.anchorDate = value.anchorDate || todayYmd;
    } else if (repeat === 'monthly') {
      base.dayOfMonth = value.dayOfMonth || 1;
    } else if (repeat === 'yearly') {
      base.monthOfYear = value.monthOfYear || 9;
      base.dayOfMonth = value.dayOfMonth || 1;
    }
    onChange(base);
    setOpenMenu(null);
  };

  const handleToggleWeekday = (day: number) => {
    const cur = value.daysOfWeek?.length ? value.daysOfWeek : [1];
    const has = cur.includes(day);
    if (has && cur.length === 1) return; // keep at least 1 weekday
    const next = has ? cur.filter((d) => d !== day) : [...cur, day].sort((a, b) => a - b);
    onChange({ ...value, daysOfWeek: next });
  };

  const shiftCalMonths = (delta: number) => {
    const dt = new Date(calYear, calMonth0 + delta, 1);
    setCalYear(dt.getFullYear());
    setCalMonth0(dt.getMonth());
  };

  const handleClickCalDay = (ymd: string) => {
    if (ymd < todayYmd) return;
    if (!draftStart || (draftStart && draftEnd)) {
      setDraftStart(ymd);
      setDraftEnd(null);
      onChange({ ...value, validFrom: ymd, validUntil: null });
    } else {
      const [start, end] = ymd < draftStart ? [ymd, draftStart] : [draftStart, ymd];
      setDraftStart(start);
      setDraftEnd(end);
      onChange({ ...value, validFrom: start, validUntil: end });
      setOpenMenu(null);
    }
  };

  const handleClearValidity = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDraftStart(null);
    setDraftEnd(null);
    onChange({ ...value, validFrom: null, validUntil: null });
  };

  const rightMonthDate = new Date(calYear, calMonth0 + 1, 1);
  const leftMonthCells = useMemo(() => buildMonthGrid(calYear, calMonth0), [calYear, calMonth0]);
  const rightMonthCells = useMemo(
    () => buildMonthGrid(rightMonthDate.getFullYear(), rightMonthDate.getMonth()),
    [calYear, calMonth0]
  );

  const previewRangeStart = draftStart;
  const previewRangeEnd = draftEnd || (draftStart && hoverYmd ? hoverYmd : null);
  const [normRangeStart, normRangeEnd] =
    previewRangeStart && previewRangeEnd && previewRangeEnd < previewRangeStart
      ? [previewRangeEnd, previewRangeStart]
      : [previewRangeStart, previewRangeEnd];

  const hasValidityRange = Boolean(value.validFrom || value.validUntil);
  const validityText =
    value.repeat === 'once'
      ? '单次执行后结束'
      : value.validFrom && value.validUntil
        ? `${fmtSlash(value.validFrom)} – ${fmtSlash(value.validUntil)}`
        : value.validFrom
          ? `${fmtSlash(value.validFrom)} 起`
          : value.validUntil
            ? `至 ${fmtSlash(value.validUntil)}`
            : '长期有效';

  const renderCalendarPane = (year: number, month0: number, cells: CalCell[], side: 'left' | 'right') => (
    <div className="telo-cal-month">
      <div className="telo-cal-head">
        <div className="telo-cal-nav">
          <button
            type="button"
            className="telo-cal-nav-btn"
            title="上一年"
            onClick={() => shiftCalMonths(-12)}
          >
            <ChevronsLeft size={13} />
          </button>
          <button
            type="button"
            className="telo-cal-nav-btn"
            title="上个月"
            onClick={() => shiftCalMonths(-1)}
          >
            <ChevronLeft size={13} />
          </button>
        </div>
        <span className="telo-cal-title">
          {year}年 {month0 + 1}月
        </span>
        <div className="telo-cal-nav">
          <button
            type="button"
            className="telo-cal-nav-btn"
            title="下个月"
            onClick={() => shiftCalMonths(1)}
          >
            <ChevronRight size={13} />
          </button>
          <button
            type="button"
            className="telo-cal-nav-btn"
            title="下一年"
            onClick={() => shiftCalMonths(12)}
          >
            <ChevronsRight size={13} />
          </button>
        </div>
      </div>

      <div className="telo-cal-weekdays">
        {WEEKDAYS.map((w) => (
          <span key={`${side}-${w.value}`}>{w.short}</span>
        ))}
      </div>

      <div className="telo-cal-grid">
        {cells.map((cell) => {
          const disabled = cell.ymd < todayYmd;
          const isToday = cell.ymd === todayYmd;
          const isStart = Boolean(cell.inMonth && normRangeStart && cell.ymd === normRangeStart);
          const isEnd = Boolean(cell.inMonth && normRangeEnd && cell.ymd === normRangeEnd);
          const inRange = Boolean(
            cell.inMonth &&
              normRangeStart &&
              normRangeEnd &&
              cell.ymd > normRangeStart &&
              cell.ymd < normRangeEnd
          );
          const isHoveredEnd = Boolean(
            cell.inMonth && draftStart && !draftEnd && hoverYmd === cell.ymd && !disabled
          );
          return (
            <button
              key={`${side}-${cell.ymd}`}
              type="button"
              disabled={disabled}
              className={[
                'telo-cal-day',
                !cell.inMonth ? 'outside' : '',
                disabled ? 'disabled' : '',
                isToday ? 'today' : '',
                inRange ? 'in-range' : '',
                isStart ? 'range-start' : '',
                isEnd ? 'range-end' : '',
                isHoveredEnd ? 'hover-end' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              onMouseEnter={() => {
                if (!disabled && draftStart && !draftEnd) setHoverYmd(cell.ymd);
              }}
              onClick={() => handleClickCalDay(cell.ymd)}
            >
              <span>{cell.day}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="telo-sched-picker">
      {/* Main 3-slot bar matching modern Repeat / Time / Validity layout */}
      <div className="telo-sched-bar">
        {/* 1. Repeat selector */}
        <button
          ref={repeatBtnRef}
          type="button"
          className={`telo-sched-trigger ${openMenu === 'repeat' ? 'open' : ''}`}
          onClick={() => toggleMenu('repeat')}
        >
          <span className="telo-sched-prefix">重复：</span>
          <span className="telo-sched-val">{repeatLabel}</span>
          <span className="telo-sched-caret">
            {openMenu === 'repeat' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        </button>

        {/* 2. Time or Interval selector */}
        {value.repeat === 'interval' ? (
          <div className="telo-sched-interval-box">
            <span className="telo-sched-prefix">每隔</span>
            <input
              type="number"
              className="telo-sched-interval-num"
              min={(value.intervalUnit || 'minutes') === 'minutes' ? 5 : 1}
              max={(value.intervalUnit || 'minutes') === 'minutes' ? 720 : 365}
              value={value.intervalValue ?? 30}
              onChange={(e) => {
                const raw = Number(e.target.value) || 1;
                const min = (value.intervalUnit || 'minutes') === 'minutes' ? 5 : 1;
                onChange({ ...value, intervalValue: Math.max(min, Math.floor(raw)) });
              }}
            />
            <select
              className="telo-sched-interval-unit"
              value={value.intervalUnit || 'minutes'}
              onChange={(e) => {
                const unit = e.target.value as ScheduleIntervalUnit;
                const nextVal =
                  unit === 'minutes'
                    ? Math.max(5, value.intervalValue || 30)
                    : Math.max(1, value.intervalValue || 1);
                onChange({
                  ...value,
                  intervalUnit: unit,
                  intervalValue: nextVal,
                  time: unit === 'days' ? value.time || '09:00' : undefined
                });
              }}
            >
              <option value="minutes">分钟</option>
              <option value="hours">小时</option>
              <option value="days">天</option>
            </select>
          </div>
        ) : (
          <button
            ref={timeBtnRef}
            type="button"
            className={`telo-sched-trigger ${openMenu === 'time' ? 'open' : ''}`}
            onClick={() => toggleMenu('time')}
          >
            <span className="telo-sched-prefix">时间：</span>
            <span className="telo-sched-val mono">{hh}:{mm}</span>
            <span className="telo-sched-caret">
              {openMenu === 'time' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </span>
          </button>
        )}

        {/* 3. Validity range selector */}
        <div
          className={`telo-sched-trigger validity ${openMenu === 'validity' ? 'open' : ''} ${
            value.repeat === 'once' ? 'disabled' : ''
          }`}
          role="button"
          tabIndex={value.repeat === 'once' ? -1 : 0}
          ref={(el) => {
            validityBtnRef.current = el as unknown as HTMLButtonElement | null;
          }}
          onClick={() => {
            if (value.repeat === 'once') return;
            toggleMenu('validity');
          }}
          onKeyDown={(e) => {
            if (value.repeat === 'once') return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleMenu('validity');
            }
          }}
        >
          <span className="telo-sched-prefix">有效期：</span>
          <span className="telo-sched-val" title={validityText}>
            {validityText}
          </span>
          {value.repeat !== 'once' && hasValidityRange ? (
            <button
              type="button"
              className="telo-sched-clear-btn"
              title="清除有效期，恢复为长期有效"
              aria-label="清除有效期"
              onClick={handleClearValidity}
            >
              <X size={11} />
            </button>
          ) : (
            <span className="telo-sched-caret">
              {openMenu === 'validity' ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </span>
          )}
        </div>
      </div>

      {/* Contextual compact detail row only for schedules that need extra date/day selection */}
      {value.repeat === 'interval' && value.intervalUnit === 'days' && showTimePicker && (
        <div className="telo-sched-subrow">
          <span className="telo-sched-sublabel">当天执行时间</span>
          <button
            ref={timeBtnRef}
            type="button"
            className={`telo-sched-mini-trigger ${openMenu === 'time' ? 'open' : ''}`}
            onClick={() => toggleMenu('time')}
          >
            <span>{hh}:{mm}</span>
            <ChevronDown size={13} />
          </button>
        </div>
      )}

      {value.repeat === 'once' && (
        <div className="telo-sched-subrow">
          <span className="telo-sched-sublabel">执行日期</span>
          <input
            type="date"
            className="field-input sm telo-sched-date-input"
            min={todayYmd}
            value={value.onceDate || todayYmd}
            onChange={(e) => onChange({ ...value, onceDate: e.target.value || todayYmd })}
          />
          <span className="telo-sched-hint">到点自动执行一次后即结束</span>
        </div>
      )}

      {(value.repeat === 'weekly' || value.repeat === 'biweekly') && (
        <div className="telo-sched-subrow">
          <span className="telo-sched-sublabel">
            {value.repeat === 'biweekly' ? '每双周星期' : '重复星期'}
          </span>
          <div className="telo-weekday-pills" role="group" aria-label="选择星期">
            {WEEKDAYS.map((w) => {
              const active = (value.daysOfWeek?.length ? value.daysOfWeek : [1]).includes(w.value);
              return (
                <button
                  key={w.value}
                  type="button"
                  className={`telo-weekday-pill ${active ? 'active' : ''}`}
                  onClick={() => handleToggleWeekday(w.value)}
                >
                  {w.short}
                </button>
              );
            })}
          </div>
          {value.repeat === 'biweekly' && (
            <span className="telo-sched-hint">从本周起隔周触发</span>
          )}
        </div>
      )}

      {value.repeat === 'monthly' && (
        <div className="telo-sched-subrow">
          <span className="telo-sched-sublabel">每月日期</span>
          <select
            className="field-select sm telo-sched-compact-select"
            value={value.dayOfMonth || 1}
            onChange={(e) => onChange({ ...value, dayOfMonth: Number(e.target.value) || 1 })}
          >
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                每月 {d} 日
              </option>
            ))}
          </select>
          <span className="telo-sched-hint">若当月不足该天数，自动在月末执行</span>
        </div>
      )}

      {value.repeat === 'yearly' && (
        <div className="telo-sched-subrow">
          <span className="telo-sched-sublabel">每年日期</span>
          <select
            className="field-select sm telo-sched-compact-select"
            value={value.monthOfYear || 9}
            onChange={(e) => onChange({ ...value, monthOfYear: Number(e.target.value) || 1 })}
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>
                {m} 月
              </option>
            ))}
          </select>
          <select
            className="field-select sm telo-sched-compact-select"
            value={value.dayOfMonth || 1}
            onChange={(e) => onChange({ ...value, dayOfMonth: Number(e.target.value) || 1 })}
          >
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>
                {d} 日
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Auto-generated readable preview */}
      <div className="telo-sched-summary-line">
        <span>执行计划：</span>
        <strong>{formatSchedulePreview(value)}</strong>
      </div>

      {/* Viewport-clamped Popover Portal so modal overflow never clips dropdowns / calendar */}
      {openMenu &&
        createPortal(
          <div
            ref={popoverRef}
            className={`telo-sched-popover kind-${openMenu}`}
            style={{
              left: popoverPos.left,
              top: popoverPos.top,
              bottom: popoverPos.bottom,
              minWidth: openMenu === 'repeat' ? Math.max(156, popoverPos.minWidth || 156) : undefined
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {openMenu === 'repeat' && (
              <div className="telo-repeat-menu" role="listbox" aria-label="重复周期">
                {REPEAT_OPTIONS.map((opt) => {
                  const selected = value.repeat === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`telo-repeat-opt ${selected ? 'selected' : ''}`}
                      onClick={() => handleSelectRepeat(opt.value)}
                    >
                      <span>{opt.label}</span>
                      {selected && <Check size={14} className="telo-repeat-check" />}
                    </button>
                  );
                })}
              </div>
            )}

            {openMenu === 'time' && (
              <div className="telo-time-picker" aria-label="选择执行时间">
                <div className="telo-time-col" ref={hourColRef}>
                  {HOURS.map((h) => (
                    <button
                      key={h}
                      type="button"
                      className={`telo-time-cell ${h === hh ? 'active' : ''}`}
                      onClick={() => onChange({ ...value, time: `${h}:${mm}` })}
                    >
                      {h}
                    </button>
                  ))}
                </div>
                <div className="telo-time-col" ref={minColRef}>
                  {MINUTES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`telo-time-cell ${m === mm ? 'active' : ''}`}
                      onClick={() => {
                        onChange({ ...value, time: `${hh}:${m}` });
                        setOpenMenu(null);
                      }}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {openMenu === 'validity' && (
              <div className="telo-cal-range-wrap" aria-label="选择有效期范围">
                <div className="telo-cal-dual">
                  {renderCalendarPane(calYear, calMonth0, leftMonthCells, 'left')}
                  {renderCalendarPane(
                    rightMonthDate.getFullYear(),
                    rightMonthDate.getMonth(),
                    rightMonthCells,
                    'right'
                  )}
                </div>
                <div className="telo-cal-foot">
                  <span className="telo-cal-foot-hint">
                    {draftStart && !draftEnd
                      ? `已选开始 ${fmtSlash(draftStart)}，请继续点选结束日期`
                      : hasValidityRange
                        ? `当前有效期：${validityText}`
                        : '点选起止日期限定有效期，或保持长期有效'}
                  </span>
                  {hasValidityRange && (
                    <button
                      type="button"
                      className="btn xs ghost"
                      onClick={() => {
                        setDraftStart(null);
                        setDraftEnd(null);
                        onChange({ ...value, validFrom: null, validUntil: null });
                        setOpenMenu(null);
                      }}
                    >
                      恢复长期有效
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
