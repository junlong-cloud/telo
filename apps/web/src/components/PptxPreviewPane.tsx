import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PptxDeckPreviewResponse,
  PptxDirectEditOperationDTO,
  PptxSlideLayout,
  PptxSlidePreviewDTO,
  PptxThemeKey,
  PptxThemePaletteDTO
} from '@teachcub/shared';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  Edit3,
  Loader2,
  MessageSquarePlus,
  Presentation,
  RefreshCw,
  StickyNote,
  Trash2,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';

export interface PptxSlideEditRequestInfo {
  fileName: string;
  slideIndex: number;
  slideTitle: string;
  totalSlides: number;
}

interface PptxPreviewPaneProps {
  projectId: string;
  fileId: string;
  fileName: string;
  downloadUrl: string;
  refreshTick?: number;
  compact?: boolean;
  editable?: boolean;
  backLabel?: string;
  onBack?: () => void;
  headerActions?: React.ReactNode;
  onDeckEdited?: (deck: PptxDeckPreviewResponse) => void;
  onRequestEditSlide?: (info: PptxSlideEditRequestInfo) => void;
}

const PPTX_THEME_SWATCHES: Array<{ key: PptxThemeKey; label: string; color: string; accent: string }> = [
  { key: 'banana-paper', label: '奶油香蕉', color: '#E8A838', accent: '#1F2328' },
  { key: 'academic-navy', label: '学术藏蓝', color: '#1B365D', accent: '#D99B10' },
  { key: 'pine-green', label: '松针墨绿', color: '#1D4E3E', accent: '#C6923A' },
  { key: 'slate-modern', label: '现代石板', color: '#2D3748', accent: '#3B82F6' }
];

const LAYOUT_LABELS: Record<PptxSlideLayout, string> = {
  title: '封面',
  agenda: '目录',
  bullets: '要点',
  two_column: '双栏',
  table: '表格',
  kpi: '指标卡',
  chart: '图表',
  timeline: '时间线',
  matrix: '矩阵',
  summary: '总结'
};

interface SlideCanvasProps {
  slide: PptxSlidePreviewDTO;
  palette: PptxThemePaletteDTO;
  deckTitle: string;
  totalSlides: number;
  isThumb?: boolean;
}

const SlideCanvas: React.FC<SlideCanvasProps> = ({
  slide,
  palette,
  deckTitle,
  totalSlides,
  isThumb = false
}) => {
  const isDarkSlide = slide.layout === 'title' || slide.layout === 'summary';
  const bg = `#${isDarkSlide ? palette.titleBgHex : palette.bgHex}`;
  const surface = `#${palette.surfaceHex}`;
  const primary = `#${palette.primaryHex}`;
  const accent = `#${palette.accentHex}`;
  const text = `#${palette.textHex}`;
  const muted = `#${palette.mutedHex}`;
  const border = `#${palette.borderHex}`;
  const titleText = `#${palette.titleTextHex}`;
  const titleSub = `#${palette.titleSubHex}`;

  const bullets = slide.bullets || [];
  const denseBullets = bullets.length >= 5 || bullets.reduce((s, b) => s + b.length, 0) > 190;

  return (
    <div
      className={`pptx-slide-canvas layout-${slide.layout} ${isThumb ? 'is-thumb' : ''}`}
      style={{
        backgroundColor: bg,
        color: isDarkSlide ? titleText : text
      }}
    >
      {slide.layout === 'title' ? (
        <div className="pptx-s-cover">
          <div className="pptx-s-left-bar" style={{ backgroundColor: accent }} />
          <div className="pptx-s-cover-inner">
            <div className="pptx-s-accent-rule" style={{ backgroundColor: accent }} />
            {slide.sectionTag && (
              <div className="pptx-s-cover-tag" style={{ color: accent }}>
                {slide.sectionTag}
              </div>
            )}
            <div className="pptx-s-cover-title" style={{ color: titleText }}>
              {slide.title}
            </div>
            {slide.subtitle && (
              <div className="pptx-s-cover-sub" style={{ color: titleSub }}>
                {slide.subtitle}
              </div>
            )}
            {bullets.length > 0 && (
              <div className="pptx-s-cover-meta" style={{ color: titleSub }}>
                {bullets.slice(0, 3).map((b, i) => (
                  <div key={i}>{b}</div>
                ))}
              </div>
            )}
          </div>
          <div className="pptx-s-cover-num" style={{ color: titleSub }}>
            {slide.index} / {totalSlides}
          </div>
        </div>
      ) : slide.layout === 'summary' ? (
        <div className="pptx-s-summary">
          <div className="pptx-s-left-bar" style={{ backgroundColor: accent }} />
          <div className="pptx-s-summary-inner">
            <div className="pptx-s-cover-tag" style={{ color: accent }}>
              {slide.sectionTag || '核心结论与行动建议'}
            </div>
            <div className="pptx-s-summary-title" style={{ color: titleText }}>
              {slide.title}
            </div>
            {slide.subtitle && (
              <div className="pptx-s-summary-sub" style={{ color: titleSub }}>
                {slide.subtitle}
              </div>
            )}
            {bullets.length > 0 && bullets.length <= 3 ? (
              <div className="pptx-s-summary-cards">
                {bullets.map((item, idx) => (
                  <div
                    key={idx}
                    className="pptx-s-summary-card"
                    style={{ backgroundColor: surface, color: text, borderTopColor: accent }}
                  >
                    <div className="pptx-s-summary-idx" style={{ color: accent }}>
                      {String(idx + 1).padStart(2, '0')}
                    </div>
                    <div className="pptx-s-summary-card-text">{item}</div>
                  </div>
                ))}
              </div>
            ) : bullets.length > 3 ? (
              <div
                className="pptx-s-summary-list-card"
                style={{ backgroundColor: surface, color: text }}
              >
                {bullets.slice(0, 6).map((b, i) => (
                  <div key={i} className="pptx-s-bullet-row">
                    <span className="pptx-s-dot" style={{ backgroundColor: accent }} />
                    <span>{b}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <div className="pptx-s-footer is-dark" style={{ color: titleSub }}>
            <span className="pptx-s-footer-title">{deckTitle}</span>
            <span>
              {slide.index} / {totalSlides}
            </span>
          </div>
        </div>
      ) : (
        <div className="pptx-s-content">
          {/* Top bar */}
          <div className="pptx-s-topbar" style={{ backgroundColor: primary }}>
            <div className="pptx-s-topbar-accent" style={{ backgroundColor: accent }} />
          </div>

          <div className="pptx-s-body-wrap">
            {/* Header */}
            <div className="pptx-s-head" style={{ borderBottomColor: border }}>
              {slide.sectionTag && (
                <div className="pptx-s-section-tag" style={{ color: accent }}>
                  {slide.sectionTag}
                </div>
              )}
              <div className="pptx-s-title" style={{ color: primary }}>
                {slide.title}
              </div>
              {slide.subtitle && (
                <div className="pptx-s-subtitle" style={{ color: muted }}>
                  {slide.subtitle}
                </div>
              )}
            </div>

            {/* Body by Layout */}
            <div className="pptx-s-main">
              {slide.layout === 'agenda' ? (
                <div className={`pptx-s-agenda-grid ${bullets.length > 4 ? 'cols-2' : 'cols-1'}`}>
                  {(bullets.length > 0 ? bullets : ['核心议题']).slice(0, 8).map((item, idx) => (
                    <div key={idx} className="pptx-s-agenda-row">
                      <div
                        className="pptx-s-agenda-num"
                        style={{ backgroundColor: idx % 2 === 0 ? primary : accent }}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </div>
                      <div
                        className="pptx-s-agenda-card"
                        style={{ backgroundColor: surface, borderColor: border, color: text }}
                      >
                        {item}
                      </div>
                    </div>
                  ))}
                </div>
              ) : slide.layout === 'two_column' ? (
                <div className="pptx-s-twocol">
                  {[
                    {
                      col: slide.leftColumn || {
                        heading: '左侧要点',
                        bullets: bullets.slice(0, Math.ceil(bullets.length / 2))
                      },
                      headBg: primary
                    },
                    {
                      col: slide.rightColumn || {
                        heading: '右侧要点',
                        bullets: bullets.slice(Math.ceil(bullets.length / 2))
                      },
                      headBg: accent
                    }
                  ].map((pair, cIdx) => (
                    <div
                      key={cIdx}
                      className="pptx-s-col-card"
                      style={{ backgroundColor: surface, borderColor: border }}
                    >
                      <div className="pptx-s-col-head" style={{ backgroundColor: pair.headBg }}>
                        {pair.col.heading || (cIdx === 0 ? '要点一' : '要点二')}
                      </div>
                      <div className="pptx-s-col-body" style={{ color: text }}>
                        {(pair.col.bullets || []).length > 0 ? (
                          pair.col.bullets.slice(0, 7).map((b, bi) => (
                            <div key={bi} className="pptx-s-bullet-row">
                              <span className="pptx-s-dot" style={{ backgroundColor: pair.headBg }} />
                              <span>{b}</span>
                            </div>
                          ))
                        ) : (
                          <div style={{ color: muted }}>（待补充本栏要点）</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : slide.layout === 'kpi' && slide.kpis && slide.kpis.length > 0 ? (
                <div className="pptx-s-kpi-wrap">
                  <div
                    className="pptx-s-kpi-grid"
                    style={{ gridTemplateColumns: `repeat(${Math.min(4, slide.kpis.length)}, minmax(0, 1fr))` }}
                  >
                    {slide.kpis.slice(0, 4).map((kpi, ki) => {
                      const barColor = ki % 2 === 0 ? primary : accent;
                      return (
                        <div
                          key={ki}
                          className="pptx-s-kpi-card"
                          style={{ backgroundColor: surface, borderColor: border, borderTopColor: barColor }}
                        >
                          <div className="pptx-s-kpi-label" style={{ color: muted }}>
                            {kpi.label}
                          </div>
                          <div className="pptx-s-kpi-value" style={{ color: barColor }}>
                            {kpi.value}
                          </div>
                          {kpi.delta && (
                            <div className="pptx-s-kpi-delta" style={{ color: accent }}>
                              {kpi.delta}
                            </div>
                          )}
                          {kpi.note && (
                            <div className="pptx-s-kpi-note" style={{ color: text }}>
                              {kpi.note}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {bullets.length > 0 && (
                    <div
                      className="pptx-s-kpi-takeaway"
                      style={{ backgroundColor: surface, borderColor: border, borderLeftColor: accent, color: text }}
                    >
                      {bullets.slice(0, 2).map((b, bi) => (
                        <div key={bi} className="pptx-s-bullet-row">
                          <span className="pptx-s-dot" style={{ backgroundColor: accent }} />
                          <span>{b}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : slide.layout === 'chart' && slide.chart && slide.chart.items.length > 0 ? (
                (() => {
                  const items = slide.chart.items.slice(0, 8);
                  const unit = slide.chart.unit || '';
                  const maxVal = Math.max(1, ...items.map((it) => Math.abs(Number(it.value) || 0)));
                  const isVert = slide.chart.kind === 'bar' && items.length <= 6;
                  return (
                    <div
                      className={`pptx-s-chart-card ${isVert ? 'is-vertical' : 'is-horizontal'}`}
                      style={{ backgroundColor: surface, borderColor: border }}
                    >
                      {isVert ? (
                        <div className="pptx-s-vchart" style={{ borderBottomColor: border }}>
                          {items.map((it, ci) => {
                            const pct = Math.max(6, Math.min(100, (Math.abs(Number(it.value) || 0) / maxVal) * 100));
                            const fill = it.highlight || ci === 0 ? accent : primary;
                            return (
                              <div key={ci} className="pptx-s-vchart-col">
                                <div className="pptx-s-vchart-val" style={{ color: fill }}>
                                  {it.value}
                                  {unit}
                                </div>
                                <div className="pptx-s-vchart-bar-wrap">
                                  <div
                                    className="pptx-s-vchart-bar"
                                    style={{ height: `${pct}%`, backgroundColor: fill }}
                                  />
                                </div>
                                <div className="pptx-s-vchart-label" style={{ color: text }}>
                                  {it.label}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="pptx-s-hchart">
                          {items.map((it, ci) => {
                            const pct = Math.max(5, Math.min(100, (Math.abs(Number(it.value) || 0) / maxVal) * 100));
                            const fill = it.highlight || ci === 0 ? accent : primary;
                            return (
                              <div key={ci} className="pptx-s-hchart-row">
                                <div className="pptx-s-hchart-label" style={{ color: text }}>
                                  {it.label}
                                </div>
                                <div
                                  className="pptx-s-hchart-track"
                                  style={{ backgroundColor: bg, borderColor: border }}
                                >
                                  <div
                                    className="pptx-s-hchart-fill"
                                    style={{ width: `${pct}%`, backgroundColor: fill }}
                                  />
                                </div>
                                <div className="pptx-s-hchart-val" style={{ color: fill }}>
                                  {it.value}
                                  {unit}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : slide.layout === 'timeline' && slide.timeline && slide.timeline.length > 0 ? (
                (() => {
                  const steps = slide.timeline.slice(0, 5);
                  const railInsetPct = steps.length > 1 ? 50 / steps.length : 50;
                  return (
                    <div className="pptx-s-timeline">
                      {steps.length > 1 && (
                        <div
                          className="pptx-s-timeline-line"
                          style={{
                            backgroundColor: border,
                            left: `${railInsetPct}%`,
                            right: `${railInsetPct}%`
                          }}
                        />
                      )}
                      <div
                        className="pptx-s-timeline-grid"
                        style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}
                      >
                        {steps.map((st, ti) => {
                          const badgeBg = ti % 2 === 0 ? primary : accent;
                          return (
                            <div key={ti} className="pptx-s-timeline-col">
                              <div className="pptx-s-timeline-badge" style={{ backgroundColor: badgeBg }}>
                                {st.step || `0${ti + 1}`}
                              </div>
                              <div
                                className="pptx-s-timeline-card"
                                style={{ backgroundColor: surface, borderColor: border }}
                              >
                                <div className="pptx-s-timeline-title" style={{ color: primary }}>
                                  {st.title}
                                </div>
                                {st.detail && (
                                  <div className="pptx-s-timeline-detail" style={{ color: text }}>
                                    {st.detail}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()
              ) : slide.layout === 'matrix' && slide.matrix && slide.matrix.length > 0 ? (
                <div className="pptx-s-matrix-grid">
                  {slide.matrix.slice(0, 4).map((card, mi) => {
                    const headBg = mi % 2 === 0 ? primary : accent;
                    return (
                      <div
                        key={mi}
                        className="pptx-s-matrix-card"
                        style={{ backgroundColor: surface, borderColor: border }}
                      >
                        <div className="pptx-s-matrix-head" style={{ backgroundColor: headBg }}>
                          <span>{card.heading}</span>
                          {card.badge && <span className="pptx-s-matrix-badge">{card.badge}</span>}
                        </div>
                        <div className="pptx-s-matrix-body" style={{ color: text }}>
                          {(card.bullets || []).slice(0, 5).map((b, bi) => (
                            <div key={bi} className="pptx-s-bullet-row">
                              <span className="pptx-s-dot" style={{ backgroundColor: headBg }} />
                              <span>{b}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : slide.layout === 'table' && slide.table ? (
                <div className="pptx-s-table-wrap">
                  <table className="pptx-s-table" style={{ borderColor: border }}>
                    <thead>
                      <tr>
                        {slide.table.headers.map((h, hi) => (
                          <th
                            key={hi}
                            style={{ backgroundColor: primary, borderColor: border, color: '#FFFFFF' }}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {slide.table.rows.slice(0, 10).map((row, ri) => (
                        <tr key={ri}>
                          {slide.table!.headers.map((_h, ci) => (
                            <td
                              key={ci}
                              style={{
                                backgroundColor: ri % 2 === 1 ? surface : '#FFFFFF',
                                borderColor: border,
                                color: text
                              }}
                            >
                              {row[ci] ?? ''}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div
                  className={`pptx-s-bullets-card ${denseBullets ? 'is-dense' : ''}`}
                  style={{
                    backgroundColor: surface,
                    borderColor: border,
                    borderLeftColor: accent,
                    color: text
                  }}
                >
                  {bullets.length > 0 ? (
                    bullets.slice(0, 9).map((b, bi) => (
                      <div key={bi} className="pptx-s-bullet-row">
                        <span className="pptx-s-dot" style={{ backgroundColor: accent }} />
                        <span>{b}</span>
                      </div>
                    ))
                  ) : (
                    <div style={{ color: muted }}>（本页暂无正文要点）</div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="pptx-s-footer" style={{ borderTopColor: border, color: muted }}>
              <span className="pptx-s-footer-title">{deckTitle}</span>
              <span>
                {slide.index} / {totalSlides}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const PptxPreviewPane: React.FC<PptxPreviewPaneProps> = ({
  projectId,
  fileId,
  fileName,
  downloadUrl,
  refreshTick = 0,
  compact = false,
  editable = true,
  backLabel,
  onBack,
  headerActions,
  onDeckEdited,
  onRequestEditSlide
}) => {
  const [deck, setDeck] = useState<PptxDeckPreviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [notesExpanded, setNotesExpanded] = useState(true);
  const [editingSlide, setEditingSlide] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftSubtitle, setDraftSubtitle] = useState('');
  const [draftBullets, setDraftBullets] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editHint, setEditHint] = useState<string | null>(null);
  const thumbStripRef = useRef<HTMLDivElement>(null);

  const canDirectEdit = Boolean(editable && projectId && fileId);

  const applyDirectPptxEdit = useCallback(
    async (operations: PptxDirectEditOperationDTO[], reason: string, nextIndex?: number) => {
      if (!canDirectEdit || savingEdit) return;
      setSavingEdit(true);
      setEditHint(null);
      try {
        const res = await api.editProjectPptx(projectId, fileId, { operations, reason });
        setDeck(res.deck);
        if (nextIndex !== undefined) {
          setActiveIndex(Math.max(0, Math.min(res.deck.slides.length - 1, nextIndex)));
        } else {
          setActiveIndex((cur) => Math.max(0, Math.min(res.deck.slides.length - 1, cur)));
        }
        setEditingSlide(false);
        setEditHint('已秒速保存并留存改前快照');
        onDeckEdited?.(res.deck);
        setTimeout(() => setEditHint(null), 2400);
      } catch (err) {
        setEditHint(err instanceof ApiError ? err.message : '站内修改失败');
      } finally {
        setSavingEdit(false);
      }
    },
    [canDirectEdit, fileId, onDeckEdited, projectId, savingEdit]
  );

  const inlineEditorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (editingSlide) {
      window.requestAnimationFrame(() => {
        inlineEditorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  }, [editingSlide]);

  const openQuickTextEditor = (slide: PptxSlidePreviewDTO) => {
    if (!canDirectEdit) return;
    setDraftTitle(slide.title || '');
    setDraftSubtitle(slide.subtitle || '');
    setDraftBullets((slide.bullets || []).join('\n'));
    setDraftNotes(slide.notes || '');
    setEditingSlide(true);
  };

  const loadSlides = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPptxSlides(projectId, fileId);
      setDeck(res);
      setActiveIndex((cur) => {
        if (res.slides.length === 0) return 0;
        return Math.min(cur, res.slides.length - 1);
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载 PPTX 逐页预览失败');
    } finally {
      setLoading(false);
    }
  }, [projectId, fileId]);

  useEffect(() => {
    void loadSlides();
  }, [loadSlides, refreshTick]);

  // Reset active slide when switching to a different file
  useEffect(() => {
    setActiveIndex(0);
  }, [projectId, fileId]);

  // Keyboard left/right slide navigation
  useEffect(() => {
    if (!deck || deck.slides.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditable = (e.target as HTMLElement | null)?.isContentEditable;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || isEditable) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setActiveIndex((i) => Math.min(deck.slides.length - 1, i + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deck]);

  // Auto-scroll active thumbnail into view
  useEffect(() => {
    const activeThumb = thumbStripRef.current?.querySelector('.pptx-thumb-btn.active');
    if (activeThumb && typeof activeThumb.scrollIntoView === 'function') {
      activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [activeIndex, deck?.slideCount]);

  const slides = deck?.slides || [];
  const activeSlide = slides[activeIndex] || slides[0] || null;
  const totalSlides = slides.length;

  return (
    <div className={`pptx-pane ${compact ? 'is-compact' : ''}`}>
      {/* Top Toolbar */}
      <div className="pptx-toolbar">
        <div className="pptx-toolbar-left">
          {onBack && (
            <button type="button" className="btn xs ghost pptx-back-btn" onClick={onBack}>
              <ArrowLeft size={13} />
              <span>{backLabel || '返回'}</span>
            </button>
          )}
          <span className="pptx-file-title" title={fileName}>
            <Presentation size={14} className="pptx-file-ico" />
            <span>{fileName}</span>
          </span>
          {deck && totalSlides > 0 && (
            <span className="pptx-page-badge">
              第 {activeIndex + 1} / {totalSlides} 页
            </span>
          )}
          {deck && (
            <span className="pptx-theme-badge" title={`当前配色主题：${deck.palette.label}`}>
              <span
                className="pptx-theme-dot"
                style={{
                  background: `linear-gradient(135deg, #${deck.palette.primaryHex} 50%, #${deck.palette.accentHex} 50%)`
                }}
              />
              <span>{deck.palette.label}</span>
            </span>
          )}
        </div>

        <div className="pptx-toolbar-actions">
          {canDirectEdit && activeSlide && (
            <button
              type="button"
              className="btn xs"
              disabled={savingEdit}
              title="零等待直接修改本页标题、要点与备注（不消耗模型，自动留快照）"
              onClick={() => openQuickTextEditor(activeSlide)}
            >
              <Edit3 size={12} />
              <span>快速改字</span>
            </button>
          )}
          {onRequestEditSlide && activeSlide && (
            <button
              type="button"
              className="btn xs"
              title="将当前页码与标题填入输入框，方便让 Telo 深度重排这一页"
              onClick={() =>
                onRequestEditSlide({
                  fileName,
                  slideIndex: activeSlide.index,
                  slideTitle: activeSlide.title,
                  totalSlides
                })
              }
            >
              <MessageSquarePlus size={12} />
              <span>让助手改这一页</span>
            </button>
          )}
          {headerActions}
          <a
            href={deck?.downloadUrl || downloadUrl}
            download={fileName}
            className="btn xs primary"
            title="下载标准可编辑 .pptx 文件"
          >
            <Download size={12} />
            <span>下载 .pptx</span>
          </a>
        </div>
      </div>

      {/* Content Area */}
      {loading && !deck ? (
        <div className="pptx-state-box">
          <Loader2 size={20} className="spin" color="var(--brand)" />
          <span>正在解析演示文稿页面…</span>
        </div>
      ) : error ? (
        <div className="pptx-state-box">
          <p className="pptx-error-text">{error}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn sm" onClick={() => void loadSlides()}>
              <RefreshCw size={13} />
              <span>重新加载</span>
            </button>
            <a href={downloadUrl} download={fileName} className="btn sm primary">
              <Download size={13} />
              <span>下载原文件</span>
            </a>
          </div>
        </div>
      ) : !deck || !activeSlide ? (
        <div className="pptx-state-box">
          <span>该演示文稿暂未包含可预览的幻灯片页面。</span>
        </div>
      ) : (
        <div className="pptx-body">
          {/* Central 16:9 Stage */}
          <div className={`pptx-stage-area ${editingSlide ? 'is-editing-slide' : ''}`}>
            <div className="pptx-stage-row">
              <button
                type="button"
                className="pptx-nav-btn"
                disabled={activeIndex <= 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                aria-label="上一页"
                title="上一页 (←)"
              >
                <ChevronLeft size={16} />
              </button>

              <div
                className="pptx-stage-frame"
                onDoubleClick={() => {
                  if (canDirectEdit && activeSlide) openQuickTextEditor(activeSlide);
                }}
                title={canDirectEdit ? '双击幻灯片快速修改本页文字' : undefined}
              >
                <SlideCanvas
                  slide={activeSlide}
                  palette={deck.palette}
                  deckTitle={deck.title}
                  totalSlides={totalSlides}
                />
              </div>

              <button
                type="button"
                className="pptx-nav-btn"
                disabled={activeIndex >= totalSlides - 1}
                onClick={() => setActiveIndex((i) => Math.min(totalSlides - 1, i + 1))}
                aria-label="下一页"
                title="下一页 (→)"
              >
                <ChevronRight size={16} />
              </button>
            </div>

            <div className="pptx-stage-meta">
              <span>
                版式：{LAYOUT_LABELS[activeSlide.layout] || activeSlide.layout} · 16:9 原生可编辑
                {editHint ? ` · ${editHint}` : ''}
              </span>
              {canDirectEdit ? (
                <div className="pptx-quick-ops">
                  <div className="pptx-theme-swatches" role="group" aria-label="一键换配色主题">
                    {PPTX_THEME_SWATCHES.map((sw) => (
                      <button
                        key={sw.key}
                        type="button"
                        className={`pptx-swatch-btn ${deck.theme === sw.key ? 'active' : ''}`}
                        disabled={savingEdit}
                        title={`一键切换主题：${sw.label}`}
                        onClick={() =>
                          void applyDirectPptxEdit([{ type: 'set_theme', theme: sw.key }], `切换 PPT 主题为${sw.label}`)
                        }
                      >
                        <span
                          className="pptx-swatch-dot"
                          style={{ background: `linear-gradient(135deg, ${sw.color} 55%, ${sw.accent} 55%)` }}
                        />
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="btn xs ghost"
                    disabled={savingEdit || activeIndex <= 0}
                    title="将当前页向前移动一页"
                    onClick={() => {
                      const order = slides.map((s) => s.index);
                      const tmp = order[activeIndex - 1]!;
                      order[activeIndex - 1] = order[activeIndex]!;
                      order[activeIndex] = tmp;
                      void applyDirectPptxEdit([{ type: 'reorder_slides', order }], '调整幻灯片顺序', activeIndex - 1);
                    }}
                  >
                    <ArrowUp size={12} />
                    <span>前移</span>
                  </button>
                  <button
                    type="button"
                    className="btn xs ghost"
                    disabled={savingEdit || activeIndex >= totalSlides - 1}
                    title="将当前页向后移动一页"
                    onClick={() => {
                      const order = slides.map((s) => s.index);
                      const tmp = order[activeIndex + 1]!;
                      order[activeIndex + 1] = order[activeIndex]!;
                      order[activeIndex] = tmp;
                      void applyDirectPptxEdit([{ type: 'reorder_slides', order }], '调整幻灯片顺序', activeIndex + 1);
                    }}
                  >
                    <ArrowDown size={12} />
                    <span>后移</span>
                  </button>
                  <button
                    type="button"
                    className="btn xs ghost"
                    disabled={savingEdit || totalSlides <= 1}
                    title="删除当前幻灯片（自动留快照）"
                    onClick={() =>
                      void applyDirectPptxEdit(
                        [{ type: 'delete_slide', slideIndex: activeSlide.index }],
                        `删除第 ${activeSlide.index} 页`,
                        Math.max(0, activeIndex - 1)
                      )
                    }
                  >
                    <Trash2 size={12} />
                    <span>删页</span>
                  </button>
                </div>
              ) : (
                <span>键盘 ← / → 快速翻页</span>
              )}
            </div>

            {editingSlide && canDirectEdit && (
              <div className="pptx-inline-editor" ref={inlineEditorRef}>
                <div className="pptx-inline-editor-head">
                  <span>快速修改第 {activeSlide.index} 页文字（零等待直写并自动留快照）</span>
                  <button
                    type="button"
                    className="btn xs ghost"
                    onClick={() => setEditingSlide(false)}
                    aria-label="关闭快速编辑"
                  >
                    <X size={13} />
                  </button>
                </div>
                <div className="pptx-inline-editor-grid">
                  <label className="pptx-inline-field">
                    <span>主标题</span>
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      disabled={savingEdit}
                    />
                  </label>
                  <label className="pptx-inline-field">
                    <span>副标题</span>
                    <input
                      type="text"
                      value={draftSubtitle}
                      onChange={(e) => setDraftSubtitle(e.target.value)}
                      disabled={savingEdit}
                    />
                  </label>
                  <label className="pptx-inline-field full">
                    <span>要点（每行一条）</span>
                    <textarea
                      rows={3}
                      value={draftBullets}
                      onChange={(e) => setDraftBullets(e.target.value)}
                      disabled={savingEdit}
                    />
                  </label>
                  <label className="pptx-inline-field full">
                    <span>演讲者备注</span>
                    <textarea
                      rows={2}
                      value={draftNotes}
                      onChange={(e) => setDraftNotes(e.target.value)}
                      disabled={savingEdit}
                    />
                  </label>
                </div>
                <div className="pptx-inline-editor-actions">
                  <button type="button" className="btn xs ghost" disabled={savingEdit} onClick={() => setEditingSlide(false)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn xs primary"
                    disabled={savingEdit || !draftTitle.trim()}
                    onClick={() => {
                      const nextBullets = draftBullets
                        .split(/\r?\n/)
                        .map((s) => s.trim())
                        .filter(Boolean);
                      void applyDirectPptxEdit(
                        [
                          {
                            type: 'update_slide',
                            slideIndex: activeSlide.index,
                            title: draftTitle.trim(),
                            subtitle: draftSubtitle.trim(),
                            ...(nextBullets.length > 0 || (activeSlide.bullets && activeSlide.bullets.length > 0)
                              ? { bullets: nextBullets }
                              : {}),
                            notes: draftNotes.trim()
                          }
                        ],
                        `快速修改第 ${activeSlide.index} 页文字`
                      );
                    }}
                  >
                    {savingEdit ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
                    <span>保存修改</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Horizontal Thumbnail Strip */}
          <div className="pptx-thumbs-strip" ref={thumbStripRef} role="tablist" aria-label="幻灯片缩略图">
            {slides.map((s, idx) => (
              <button
                key={s.index}
                type="button"
                role="tab"
                aria-selected={idx === activeIndex}
                className={`pptx-thumb-btn ${idx === activeIndex ? 'active' : ''}`}
                onClick={() => setActiveIndex(idx)}
                title={`第 ${s.index} 页：${s.title}`}
              >
                <div className="pptx-thumb-canvas-wrap">
                  <SlideCanvas
                    slide={s}
                    palette={deck.palette}
                    deckTitle={deck.title}
                    totalSlides={totalSlides}
                    isThumb
                  />
                </div>
                <div className="pptx-thumb-caption">
                  <span className="pptx-thumb-idx">{s.index}</span>
                  <span className="pptx-thumb-title">{s.title}</span>
                </div>
              </button>
            ))}
          </div>

          {/* Collapsible Speaker Notes */}
          <div className={`pptx-notes-panel ${notesExpanded ? 'expanded' : ''}`}>
            <button
              type="button"
              className="pptx-notes-head"
              onClick={() => setNotesExpanded((v) => !v)}
              aria-expanded={notesExpanded}
            >
              <span className="pptx-notes-head-left">
                <StickyNote size={13} />
                <span>演讲者备注</span>
                <span className={`pptx-notes-pill ${activeSlide.notes ? 'has-notes' : ''}`}>
                  {activeSlide.notes ? '已含备注' : '暂无备注'}
                </span>
              </span>
              {notesExpanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
            {notesExpanded && (
              <div className="pptx-notes-body">
                {activeSlide.notes ? (
                  <p className="pptx-notes-text">{activeSlide.notes}</p>
                ) : (
                  <p className="pptx-notes-empty">
                    当前页暂无演讲者备注；如需补充讲解词，可点击上方「针对此页提修改意见」让 Telo 直接写入 PowerPoint 备注栏。
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
