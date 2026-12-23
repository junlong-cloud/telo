import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListTree, Paperclip } from 'lucide-react';
import { parseMessageAttachments } from '../utils/attachments';
import { formatRelativeTime } from '../utils/format';

export interface ChatOutlineSourceItem {
  id: string;
  content: string;
  createdAt?: string;
}

export interface ChatOutlineEntry {
  id: string;
  turnIndex: number;
  label: string;
  attachmentCount: number;
  timeLabel: string;
}

const MAX_LABEL_LEN = 40;
const MAX_RAIL_DOTS = 14;

export function buildOutlineEntries(items: readonly ChatOutlineSourceItem[]): ChatOutlineEntry[] {
  const out: ChatOutlineEntry[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    const parsed = parseMessageAttachments(item.content || '');
    const cleanText = parsed.text.replace(/\s+/g, ' ').trim();
    const attCount = parsed.attachments.length;
    if (!cleanText && attCount === 0) continue;
    const label = cleanText
      ? cleanText.length > MAX_LABEL_LEN
        ? `${cleanText.slice(0, MAX_LABEL_LEN)}…`
        : cleanText
      : attCount === 1
        ? parsed.attachments[0]!.name
        : `${attCount} 个附件`;
    out.push({
      id: item.id,
      turnIndex: out.length + 1,
      label,
      attachmentCount: attCount,
      timeLabel: item.createdAt ? formatRelativeTime(item.createdAt) : ''
    });
  }
  return out;
}

function sampleRailEntries(entries: ChatOutlineEntry[], activeId: string | null): ChatOutlineEntry[] {
  if (entries.length <= MAX_RAIL_DOTS) return entries;
  const indices = new Set<number>([0, entries.length - 1]);
  const activeIdx = activeId ? entries.findIndex((e) => e.id === activeId) : -1;
  if (activeIdx >= 0) indices.add(activeIdx);
  const step = (entries.length - 1) / (MAX_RAIL_DOTS - 1);
  for (let i = 1; i < MAX_RAIL_DOTS - 1; i++) {
    indices.add(Math.round(i * step));
  }
  return Array.from(indices)
    .sort((a, b) => a - b)
    .slice(0, MAX_RAIL_DOTS)
    .map((idx) => entries[idx]!);
}

interface ChatOutlineNavProps {
  items: readonly ChatOutlineSourceItem[];
  scrollContainerRef: React.RefObject<HTMLElement | null>;
}

export const ChatOutlineNav: React.FC<ChatOutlineNavProps> = ({ items, scrollContainerRef }) => {
  const entries = useMemo(() => buildOutlineEntries(items), [items]);
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const popoverListRef = useRef<HTMLDivElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const computeActiveId = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || entries.length === 0) return;
    const nodes = Array.from(
      container.querySelectorAll<HTMLElement>('[data-outline-msg-id]')
    );
    if (nodes.length === 0) return;
    const rect = container.getBoundingClientRect();
    const anchorY = rect.top + rect.height * 0.34;
    let bestId = nodes[0]!.dataset.outlineMsgId || entries[0]!.id;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const node of nodes) {
      const nr = node.getBoundingClientRect();
      const dist = Math.abs(nr.top - anchorY);
      if (nr.top <= anchorY + 48 && dist < bestDist) {
        bestDist = dist;
        bestId = node.dataset.outlineMsgId || bestId;
      }
    }
    if (bestDist === Number.POSITIVE_INFINITY) {
      bestId = nodes[0]!.dataset.outlineMsgId || bestId;
    }
    setActiveId(bestId);
  }, [entries, scrollContainerRef]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || entries.length < 2) return;
    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        computeActiveId();
      });
    };
    computeActiveId();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [computeActiveId, entries.length, scrollContainerRef]);

  useEffect(() => {
    if (!open || !activeId || !popoverListRef.current) return;
    const activeBtn = popoverListRef.current.querySelector<HTMLElement>(
      `[data-outline-item-id="${CSS.escape(activeId)}"]`
    );
    if (activeBtn) {
      activeBtn.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeId]);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    };
  }, []);

  const handleJump = useCallback(
    (entryId: string) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const target = container.querySelector<HTMLElement>(
        `[data-outline-msg-id="${CSS.escape(entryId)}"]`
      );
      if (!target) return;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setActiveId(entryId);
      setOpen(false);
      target.classList.remove('telo-outline-flash');
      void target.offsetWidth;
      target.classList.add('telo-outline-flash');
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = window.setTimeout(() => {
        target.classList.remove('telo-outline-flash');
      }, 1500);
    },
    [scrollContainerRef]
  );

  if (entries.length < 2) return null;

  const effectiveActive = activeId || entries[entries.length - 1]!.id;
  const railDots = sampleRailEntries(entries, effectiveActive);

  return (
    <nav
      className={`chat-outline-nav ${open ? 'is-open' : ''}`}
      aria-label="提问大纲导航"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        className="chat-outline-rail"
        aria-label={`提问大纲（共 ${entries.length} 轮）`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {railDots.map((entry) => (
          <span
            key={entry.id}
            className={`chat-outline-dot ${entry.id === effectiveActive ? 'is-active' : ''}`}
          />
        ))}
      </button>

      {open && (
        <div className="chat-outline-popover" role="region" aria-label="提问目录">
          <div className="chat-outline-head">
            <ListTree size={13} />
            <span>提问大纲</span>
            <span className="chat-outline-count">{entries.length} 轮</span>
          </div>
          <div className="chat-outline-list" ref={popoverListRef}>
            {entries.map((entry) => {
              const isCurrent = entry.id === effectiveActive;
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-outline-item-id={entry.id}
                  aria-current={isCurrent ? 'location' : undefined}
                  className={`chat-outline-item ${isCurrent ? 'is-active' : ''}`}
                  onClick={() => handleJump(entry.id)}
                >
                  <span className="chat-outline-idx">{entry.turnIndex}</span>
                  <span className="chat-outline-text">
                    <span className="chat-outline-label">{entry.label}</span>
                    {entry.attachmentCount > 0 && (
                      <span className="chat-outline-att" title={`${entry.attachmentCount} 个附件`}>
                        <Paperclip size={10} />
                        {entry.attachmentCount}
                      </span>
                    )}
                  </span>
                  {entry.timeLabel && <span className="chat-outline-time">{entry.timeLabel}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </nav>
  );
};
