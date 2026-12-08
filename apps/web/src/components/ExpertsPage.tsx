import React, { useMemo, useState } from 'react';
import type { ExpertDTO, ExpertKind } from '@teachcub/shared';
import {
  AlertCircle,
  ArrowLeft,
  Loader2,
  PanelLeftOpen,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Users
} from 'lucide-react';
import { getExpertKindLabel } from '../utils/format';
import { ExpertAvatar, getExpertTags } from './ExpertAvatar';
import { ExpertDetailModal } from './ExpertDetailModal';

interface ExpertsPageProps {
  experts: ExpertDTO[];
  loading: boolean;
  error: string | null;
  activeExpertId: string | null;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onBackToChat: () => void;
  onReload: () => void;
  onUseExpert: (expert: ExpertDTO) => void;
}

const DOMAIN_ORDER = ['教学教研', '科研评审', '办公公文', '学生发展', '平台服务'];

export const ExpertsPage: React.FC<ExpertsPageProps> = ({
  experts,
  loading,
  error,
  activeExpertId,
  sidebarCollapsed,
  onExpandSidebar,
  onBackToChat,
  onReload,
  onUseExpert
}) => {
  const [kindFilter, setKindFilter] = useState<'all' | ExpertKind>('all');
  const [domainFilter, setDomainFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [inspectingExpert, setInspectingExpert] = useState<ExpertDTO | null>(null);

  const domains = useMemo(() => {
    const present = new Set(experts.map((e) => e.domain));
    const ordered = DOMAIN_ORDER.filter((d) => present.has(d));
    for (const d of present) {
      if (!ordered.includes(d)) ordered.push(d);
    }
    return ordered;
  }, [experts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return experts.filter((e) => {
      if (kindFilter !== 'all' && e.kind !== kindFilter) return false;
      if (domainFilter !== 'all' && e.domain !== domainFilter) return false;
      if (!q) return true;
      const tags = getExpertTags(e.id).join(' ');
      return (
        e.name.toLowerCase().includes(q) ||
        e.summary.toLowerCase().includes(q) ||
        e.domain.toLowerCase().includes(q) ||
        tags.toLowerCase().includes(q)
      );
    });
  }, [experts, kindFilter, domainFilter, search]);

  return (
    <main className="main-pane">
      {/* Top Bar */}
      <header className="conversation-topbar">
        <div className="topbar-left">
          {sidebarCollapsed && (
            <button
              type="button"
              className="icon-btn"
              title="展开侧边栏 (Ctrl+B)"
              aria-label="展开侧边栏"
              onClick={onExpandSidebar}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}
          <div className="topbar-breadcrumb">
            <Users size={15} style={{ color: 'var(--brand)', flexShrink: 0 }} />
            <span className="crumb-title" style={{ cursor: 'default' }}>
              专家·助手
            </span>
            <span className="badge">{experts.length} 位高校角色</span>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div className="wb-search-wrap" style={{ width: 220 }}>
            <Search size={13} className="wb-search-ico" />
            <input
              className="wb-search-input"
              placeholder="搜索专家、场景或标签..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onReload}
            disabled={loading}
            title="刷新专家目录"
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <button type="button" className="btn sm" onClick={onBackToChat}>
            <ArrowLeft size={14} />
            返回对话
          </button>
        </div>
      </header>

      <div className="route-scroll">
        <div className="page-frame wide">
          {/* Clean Horizontal Category + Kind Filter Bar (WorkBuddy Gallery Style) */}
          <div className="wb-experts-filterbar">
            <div className="wb-cat-pills" role="group" aria-label="按高校业务领域筛选">
              <button
                type="button"
                className={`wb-cat-pill ${domainFilter === 'all' ? 'active' : ''}`}
                onClick={() => setDomainFilter('all')}
              >
                全部
              </button>
              {domains.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`wb-cat-pill ${domainFilter === d ? 'active' : ''}`}
                  onClick={() => setDomainFilter(d)}
                >
                  {d}
                </button>
              ))}
            </div>

            <div className="seg-control">
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'all' ? 'active' : ''}`}
                onClick={() => setKindFilter('all')}
              >
                全部 ({experts.length})
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'expert' ? 'active' : ''}`}
                onClick={() => setKindFilter('expert')}
              >
                专家
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'assistant' ? 'active' : ''}`}
                onClick={() => setKindFilter('assistant')}
              >
                助手
              </button>
              <button
                type="button"
                className={`seg-btn ${kindFilter === 'butler' ? 'active' : ''}`}
                onClick={() => setKindFilter('butler')}
              >
                管家
              </button>
            </div>
          </div>

          {/* Content States */}
          {loading && experts.length === 0 ? (
            <div className="empty-panel">
              <Loader2 size={22} className="spin" color="var(--brand)" />
              <p className="empty-panel-desc">正在加载高校专家与助手目录...</p>
            </div>
          ) : error ? (
            <div className="empty-panel">
              <AlertCircle size={22} color="var(--ds-error)" />
              <div className="empty-panel-title">专家目录加载失败</div>
              <p className="empty-panel-desc">{error}</p>
              <button type="button" className="btn primary sm" onClick={onReload}>
                重新加载
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="empty-panel">
              <div className="empty-panel-title">未找到匹配的专家或助手</div>
              <p className="empty-panel-desc">试试调整筛选条件或清空搜索关键词。</p>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setKindFilter('all');
                  setDomainFilter('all');
                  setSearch('');
                }}
              >
                重置筛选
              </button>
            </div>
          ) : (
            <div className="wb-expert-grid">
              {filtered.map((item) => {
                const tags = getExpertTags(item.id);
                const isSelected = activeExpertId === item.id;
                return (
                  <article
                    key={item.id}
                    className={`wb-expert-card ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => setInspectingExpert(item)}
                  >
                    <div className="wb-expert-card-top">
                      <ExpertAvatar expertId={item.id} size={48} />

                      <div className="wb-expert-card-head">
                        <div className="wb-expert-title-row">
                          <h3 className="wb-expert-name" title={item.name}>
                            {item.name}
                          </h3>
                        </div>
                        <p className="wb-expert-summary" title={item.summary}>
                          {item.summary}
                        </p>
                      </div>

                      {/* Hover-revealed dark "召唤" pill button (matching WorkBuddy Image 3) */}
                      <button
                        type="button"
                        className={`wb-summon-btn ${isSelected ? 'visible' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onUseExpert(item);
                        }}
                        title={`召唤「${item.name}」并开启新任务`}
                      >
                        召唤
                      </button>
                    </div>

                    <div className="wb-expert-tags">
                      {tags.map((tag) => (
                        <span key={tag} className="wb-expert-tag">
                          {tag}
                        </span>
                      ))}
                    </div>

                    <div className="wb-expert-foot">
                      <span className="wb-expert-meta">
                        <Sparkles size={11} />
                        {getExpertKindLabel(item.kind)} · {item.domain}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {item.hasValidatorScript && (
                          <span className="wb-expert-check-pill" title="支持内置离线规范校验">
                            <ShieldCheck size={11} />
                            含规范校验
                          </span>
                        )}
                        <button
                          type="button"
                          className="wb-detail-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            setInspectingExpert(item);
                          }}
                        >
                          查看详情
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Expert Detail Modal */}
      <ExpertDetailModal
        expertId={inspectingExpert?.id ?? null}
        initialExpert={inspectingExpert}
        activeExpertId={activeExpertId}
        onClose={() => setInspectingExpert(null)}
        onUseExpert={(expert) => {
          setInspectingExpert(null);
          onUseExpert(expert);
        }}
      />
    </main>
  );
};
