import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { KbCitationResolveResponse } from '@teachcub/shared';
import { BookOpen, Copy, ExternalLink, FileText, Loader2, Search } from 'lucide-react';

interface KbCitationPaneProps {
  loading: boolean;
  citation: KbCitationResolveResponse | null;
  hitChunks?: number[];
  onSelectChunk?: (chunkIndex: number) => void;
  onOpenInKb: (kbId: string, fileName: string) => void;
  onClose: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

interface Segment {
  text: string;
  highlighted: boolean;
}

function snapRangeToLineBounds(fullText: string, start: number, end: number): { start: number; end: number } {
  let s = Math.max(0, Math.min(start, fullText.length));
  let e = Math.max(s, Math.min(end, fullText.length));
  // Expand backward to start of the enclosing line so block highlights never split a sentence mid-line
  const prevNl = fullText.lastIndexOf('\n', Math.max(0, s - 1));
  s = prevNl >= 0 ? prevNl + 1 : 0;
  // Expand forward to end of the enclosing line
  const nextNl = fullText.indexOf('\n', e);
  e = nextNl >= 0 ? nextNl : fullText.length;
  return { start: s, end: e };
}

function buildHighlightedSegments(
  fullText: string,
  snippet?: string,
  highlightStart?: number,
  highlightEnd?: number
): { segments: Segment[]; hitCount: number } {
  if (!fullText) return { segments: [], hitCount: 0 };

  // 0. Exact character offsets returned by backend stitched-chunk resolver (snapped to line bounds for clean block highlights)
  if (
    typeof highlightStart === 'number' &&
    typeof highlightEnd === 'number' &&
    highlightStart >= 0 &&
    highlightEnd > highlightStart &&
    highlightEnd <= fullText.length
  ) {
    const rawLen = highlightEnd - highlightStart;
    const isMultiLine = rawLen >= 120 || fullText.slice(highlightStart, highlightEnd).includes('\n');
    const { start: s, end: e } = isMultiLine
      ? snapRangeToLineBounds(fullText, highlightStart, highlightEnd)
      : { start: highlightStart, end: highlightEnd };
    return {
      segments: [
        ...(s > 0 ? [{ text: fullText.slice(0, s), highlighted: false }] : []),
        { text: fullText.slice(s, e), highlighted: true },
        ...(e < fullText.length ? [{ text: fullText.slice(e), highlighted: false }] : [])
      ],
      hitCount: 1
    };
  }

  const cleanSnippet = (snippet || '').trim();
  if (!cleanSnippet || cleanSnippet.length < 4) {
    return { segments: [{ text: fullText, highlighted: false }], hitCount: 0 };
  }

  // 1. Direct exact match of full snippet
  const directIdx = fullText.indexOf(cleanSnippet);
  if (directIdx >= 0) {
    return {
      segments: [
        ...(directIdx > 0 ? [{ text: fullText.slice(0, directIdx), highlighted: false }] : []),
        { text: fullText.slice(directIdx, directIdx + cleanSnippet.length), highlighted: true },
        ...(directIdx + cleanSnippet.length < fullText.length
          ? [{ text: fullText.slice(directIdx + cleanSnippet.length), highlighted: false }]
          : [])
      ],
      hitCount: 1
    };
  }

  // 2. Fallback: match longest non-empty line or leading phrase inside snippet
  const candidates = cleanSnippet
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 6)
    .sort((a, b) => b.length - a.length);

  for (const cand of candidates.slice(0, 4)) {
    const idx = fullText.indexOf(cand);
    if (idx >= 0) {
      return {
        segments: [
          ...(idx > 0 ? [{ text: fullText.slice(0, idx), highlighted: false }] : []),
          { text: fullText.slice(idx, idx + cand.length), highlighted: true },
          ...(idx + cand.length < fullText.length
            ? [{ text: fullText.slice(idx + cand.length), highlighted: false }]
            : [])
        ],
        hitCount: 1
      };
    }
  }

  // 3. Fallback: leading 24-char prefix match
  const prefix = cleanSnippet.replace(/\s+/g, ' ').slice(0, 24).trim();
  if (prefix.length >= 6) {
    const idx = fullText.indexOf(prefix);
    if (idx >= 0) {
      const end = Math.min(fullText.length, idx + Math.min(cleanSnippet.length, 320));
      return {
        segments: [
          ...(idx > 0 ? [{ text: fullText.slice(0, idx), highlighted: false }] : []),
          { text: fullText.slice(idx, end), highlighted: true },
          ...(end < fullText.length ? [{ text: fullText.slice(end), highlighted: false }] : [])
        ],
        hitCount: 1
      };
    }
  }

  return { segments: [{ text: fullText, highlighted: false }], hitCount: 0 };
}

export const KbCitationPane: React.FC<KbCitationPaneProps> = ({
  loading,
  citation,
  hitChunks = [],
  onSelectChunk,
  onOpenInKb,
  onClose,
  onNotify
}) => {
  const markRef = useRef<HTMLElement | null>(null);
  const [copied, setCopied] = useState(false);

  const { segments, hitCount } = useMemo(
    () =>
      buildHighlightedSegments(
        citation?.content || '',
        citation?.highlightSnippet,
        citation?.highlightStart,
        citation?.highlightEnd
      ),
    [citation?.content, citation?.highlightSnippet, citation?.highlightStart, citation?.highlightEnd]
  );

  useEffect(() => {
    if (!loading && citation?.found && markRef.current) {
      const timer = window.setTimeout(() => {
        const el = markRef.current;
        if (!el) return;
        const scroller = el.closest('.telo-cite-scroll');
        if (scroller && el.offsetHeight > scroller.clientHeight * 0.65) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 80);
      return () => window.clearTimeout(timer);
    }
  }, [loading, citation?.found, citation?.fileId, citation?.highlightSnippet, citation?.highlightStart]);

  if (loading) {
    return (
      <div className="telo-cite-pane-state">
        <Loader2 size={20} className="spin" />
        <span>正在定位知识库原文出处…</span>
      </div>
    );
  }

  if (!citation || !citation.found) {
    return (
      <div className="telo-cite-pane-state">
        <Search size={22} />
        <strong>未定位到对应原文</strong>
        <p>{citation?.reason || '当前引用未匹配到你有权限访问的知识库文档，可能已被移动或尚未入库。'}</p>
        <button type="button" className="btn sm" onClick={onClose}>
          返回文件面板
        </button>
      </div>
    );
  }

  const handleCopySnippet = async () => {
    const text = citation.highlightSnippet || citation.content?.slice(0, 300) || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      onNotify('已复制引用原文片段');
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  let firstMarkAssigned = false;

  return (
    <div className="telo-cite-pane">
      <div className="telo-cite-head">
        <div className="telo-cite-meta">
          <span className="telo-cite-kb-badge" title={`所属知识库：${citation.kbName}`}>
            <BookOpen size={12} />
            <span>{citation.kbName || '知识库'}</span>
          </span>
          <div className="telo-cite-file-row">
            <FileText size={14} className="telo-cite-file-ico" />
            <strong className="telo-cite-file-name" title={citation.fileName}>
              {citation.fileName}
            </strong>
          </div>
        </div>

        <div className="telo-cite-actions">
          {citation.kbId && citation.fileName && (
            <button
              type="button"
              className="btn xs primary telo-cite-jump-btn"
              onClick={() => onOpenInKb(citation.kbId!, citation.fileName!)}
              title="跳转到知识库页面打开完整文档"
            >
              <ExternalLink size={12} />
              <span>在知识库中打开</span>
            </button>
          )}
        </div>
      </div>

      <div className="telo-cite-bar">
        <span className="telo-cite-bar-info">
          {hitCount > 0
            ? `已自动定位高亮出处${
                citation.matchedChunkIndex
                  ? ` · 片段 #${citation.matchedChunkIndex}${citation.totalChunks ? ` / 共 ${citation.totalChunks} 段` : ''}`
                  : ''
              }`
            : `已打开完整原文${
                citation.matchedChunkIndex
                  ? ` · 参考片段 #${citation.matchedChunkIndex}${citation.totalChunks ? ` / 共 ${citation.totalChunks} 段` : ''}`
                  : ''
              }`}
        </span>
        <div className="telo-cite-bar-btns">
          {hitCount > 0 && (
            <button
              type="button"
              className="btn xs"
              onClick={() => {
                const el = markRef.current;
                if (!el) return;
                const scroller = el.closest('.telo-cite-scroll');
                el.scrollIntoView({
                  behavior: 'smooth',
                  block: scroller && el.offsetHeight > scroller.clientHeight * 0.65 ? 'start' : 'center'
                });
              }}
            >
              定位高亮
            </button>
          )}
          <button type="button" className="btn xs" onClick={() => void handleCopySnippet()}>
            <Copy size={11} />
            <span>{copied ? '已复制' : '复制引文'}</span>
          </button>
        </div>
      </div>

      {hitChunks.length > 1 && onSelectChunk && (
        <div className="telo-cite-chunks-bar" role="navigation" aria-label="切换命中出处位置">
          <span className="telo-cite-chunks-label">命中位置</span>
          <div className="telo-cite-chunks-list">
            {hitChunks.map((idx) => (
              <button
                key={idx}
                type="button"
                className={`telo-cite-chunk-pill ${citation.matchedChunkIndex === idx ? 'active' : ''}`}
                onClick={() => onSelectChunk(idx)}
              >
                片段 #{idx}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="telo-cite-scroll" role="region" aria-label="知识库原文内容">
        <div className="telo-cite-doc">
          {segments.map((seg, idx) => {
            if (seg.highlighted) {
              const shouldAttachRef = !firstMarkAssigned;
              firstMarkAssigned = true;
              const isBlockHighlight = seg.text.length >= 120 || seg.text.includes('\n');
              return (
                <mark
                  key={idx}
                  ref={shouldAttachRef ? markRef : undefined}
                  className={isBlockHighlight ? 'telo-cite-mark is-block' : 'telo-cite-mark'}
                >
                  {seg.text}
                </mark>
              );
            }
            return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
          })}
        </div>
      </div>
    </div>
  );
};
