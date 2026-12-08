import React, { useEffect, useMemo, useState } from 'react';
import type { ExpertDetailResponse, ExpertDTO } from '@teachcub/shared';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FileCode2,
  FileText,
  Loader2,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { getExpertDomainColors, getExpertKindLabel } from '../utils/format';
import { renderMarkdown } from '../utils/markdown';
import { ExpertAvatar } from './ExpertAvatar';

interface ExpertDetailModalProps {
  expertId: string | null;
  initialExpert?: ExpertDTO | null;
  activeExpertId: string | null;
  onClose: () => void;
  onUseExpert?: (expert: ExpertDTO) => void;
}

export const ExpertDetailModal: React.FC<ExpertDetailModalProps> = ({
  expertId,
  initialExpert = null,
  activeExpertId,
  onClose,
  onUseExpert
}) => {
  const [detail, setDetail] = useState<ExpertDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skillExpanded, setSkillExpanded] = useState(false);
  const [skillViewMode, setSkillViewMode] = useState<'rendered' | 'source'>('rendered');
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    if (!expertId) {
      setDetail(null);
      setError(null);
      setSkillExpanded(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setSkillExpanded(false);

    api
      .getExpert(expertId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : '加载专家详情失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [expertId, reloadSeq]);

  useEffect(() => {
    if (!expertId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expertId, onClose]);

  const skillHtml = useMemo(() => {
    if (!detail?.skillMd) return '';
    return renderMarkdown(detail.skillMd);
  }, [detail?.skillMd]);

  if (!expertId) return null;

  const expert = detail?.expert ?? initialExpert;
  const colors = expert
    ? getExpertDomainColors(expert.domain, expert.kind)
    : { accent: 'var(--brand)', bg: 'var(--brand-soft)' };
  const isCurrent = Boolean(expert && activeExpertId === expert.id);

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="role-sheet"
        role="dialog"
        aria-label={expert ? `${expert.name} 详情` : '专家详情'}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="role-sheet-head">
          {expert ? (
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
              <ExpertAvatar expertId={expert.id} size={50} />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 16, letterSpacing: '-0.015em' }}>{expert.name}</strong>
                  <span
                    className={`persona-role-tag ${expert.kind}`}
                    style={
                      {
                        '--persona-accent': colors.accent,
                        '--persona-bg': colors.bg
                      } as React.CSSProperties
                    }
                  >
                    {getExpertKindLabel(expert.kind, true)}
                  </span>
                  <span className="tile-badge">{expert.domain}</span>
                  {expert.hasValidatorScript && (
                    <span
                      className="badge success"
                      title={
                        expert.validatorName
                          ? `内置校验脚本：${expert.validatorName}`
                          : '包含自动化校验脚本'
                      }
                    >
                      <ShieldCheck size={11} />
                      含校验脚本{expert.validatorName ? ` · ${expert.validatorName}` : ''}
                    </span>
                  )}
                </div>
                <div
                  style={{
                    fontSize: 12.6,
                    color: 'var(--ds-text-muted)',
                    marginTop: 5,
                    lineHeight: 1.5
                  }}
                >
                  {expert.summary}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Loader2 size={16} className="spin" color="var(--brand)" />
              <span style={{ fontSize: 14, fontWeight: 560 }}>正在加载专家详情...</span>
            </div>
          )}

          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭详情">
            <X size={16} />
          </button>
        </div>

        <div className="role-sheet-body">
          {error && (
            <div className="stream-error-banner" role="alert">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertCircle size={15} />
                <span>{error}</span>
              </div>
              <button
                type="button"
                className="btn xs"
                onClick={() => setReloadSeq((n) => n + 1)}
              >
                重试
              </button>
            </div>
          )}

          {expert && (
            <>
              <div>
                <div className="sheet-section-title">标准交付产物</div>
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--ds-tile)',
                    fontSize: 13,
                    fontWeight: 540,
                    color: 'var(--ds-text-primary)'
                  }}
                >
                  {expert.deliverable}
                </div>
              </div>

              {expert.steps.length > 0 && (
                <div>
                  <div className="sheet-section-title">
                    规范执行流程与人工停点
                    <span
                      style={{
                        fontWeight: 400,
                        color: 'var(--ds-text-muted)',
                        fontSize: 11.5,
                        marginLeft: 6
                      }}
                    >
                      （橙色节点需人工确认 · {expert.stops}）
                    </span>
                  </div>
                  <div className="step-chips">
                    {expert.steps.map((step, idx) => (
                      <span
                        key={`${idx}-${step.t}`}
                        className={`step-chip ${step.stop ? 'stop' : ''}`}
                      >
                        {idx + 1}. {step.t}
                        {step.stop ? ' · 停点' : ''}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {expert.redlines.length > 0 && (
                <div className="redline-card">
                  <strong>「不做什么」能力红线</strong>
                  {expert.redlines.map((line, idx) => (
                    <div key={idx}>• {line}</div>
                  ))}
                </div>
              )}

              {expert.prompt && (
                <div>
                  <div className="sheet-section-title">推荐开场示例</div>
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 10,
                      background: 'var(--ds-bg-secondary)',
                      border: '0.5px solid var(--ds-border-default)',
                      fontSize: 12.6,
                      color: 'var(--ds-text-secondary)',
                      lineHeight: 1.55
                    }}
                  >
                    「{expert.prompt}」
                  </div>
                </div>
              )}

              <div>
                <div className="sheet-section-title">
                  配套参考资料
                  {detail && (
                    <span
                      style={{
                        fontWeight: 400,
                        color: 'var(--ds-text-muted)',
                        fontSize: 11.5,
                        marginLeft: 6
                      }}
                    >
                      ({detail.references.length})
                    </span>
                  )}
                </div>
                {loading && !detail ? (
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 12.2,
                      color: 'var(--ds-text-muted)'
                    }}
                  >
                    <Loader2 size={13} className="spin" />
                    <span>正在读取参考资料清单...</span>
                  </div>
                ) : detail && detail.references.length > 0 ? (
                  <div className="ref-file-list">
                    {detail.references.map((refName) => (
                      <span key={refName} className="ref-file-pill">
                        <FileText size={12} />
                        <span>{refName}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12.2, color: 'var(--ds-text-faint)' }}>
                    该角色包暂无独立附带参考资料文件
                  </div>
                )}
              </div>

              <div className="skill-md-accordion">
                <button
                  type="button"
                  className="skill-md-toggle"
                  onClick={() => setSkillExpanded((v) => !v)}
                  aria-expanded={skillExpanded}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <FileCode2 size={14} color="var(--brand)" />
                    <span>角色规范正文（SKILL.md）</span>
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--ds-text-faint)' }}>
                      {skillExpanded ? '收起' : '展开查看'}
                    </span>
                    {skillExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </span>
                </button>

                {skillExpanded && (
                  <div className="skill-md-body">
                    {loading && !detail ? (
                      <div className="streaming-placeholder">
                        <Loader2 size={14} className="spin" color="var(--brand)" />
                        <span>正在加载 SKILL.md 规范正文...</span>
                      </div>
                    ) : detail?.skillMd ? (
                      <>
                        <div className="skill-md-toolbar">
                          <span style={{ fontSize: 11.5, color: 'var(--ds-text-muted)' }}>
                            规范标识：
                            <code style={{ fontFamily: 'var(--font-mono)' }}>{expert.slug}</code>
                          </span>
                          <div className="seg-control" style={{ padding: 2 }}>
                            <button
                              type="button"
                              className={`seg-btn ${skillViewMode === 'rendered' ? 'active' : ''}`}
                              style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                              onClick={() => setSkillViewMode('rendered')}
                            >
                              <Eye size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                              排版
                            </button>
                            <button
                              type="button"
                              className={`seg-btn ${skillViewMode === 'source' ? 'active' : ''}`}
                              style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                              onClick={() => setSkillViewMode('source')}
                            >
                              <Code2 size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
                              原文
                            </button>
                          </div>
                        </div>
                        {skillViewMode === 'rendered' ? (
                          <div
                            className="md-body skill-md-scroll"
                            style={{ fontSize: 13 }}
                            dangerouslySetInnerHTML={{ __html: skillHtml }}
                          />
                        ) : (
                          <pre className="fm-source-pre skill-md-scroll">{detail.skillMd}</pre>
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: 12.2, color: 'var(--ds-text-faint)' }}>
                        暂无可展示的 SKILL.md 正文内容
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>
            关闭
          </button>
          {expert && onUseExpert && (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                onClose();
                onUseExpert(expert);
              }}
            >
              <Sparkles size={13} />
              {isCurrent ? '回到新任务继续使用' : '召唤该专家'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
