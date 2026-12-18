import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BotDTO,
  ExpertDTO,
  KnowledgeBaseDTO,
  ModelProviderDTO,
  PermissionPolicy,
  RunMode,
  SkillDTO,
  ThinkingLevel,
  WikiPageDTO
} from '@teachcub/shared';
import {
  ArrowUp,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Compass,
  Cpu,
  Info,
  Loader2,
  Paperclip,
  Plus,
  Settings2,
  Shield,
  Sparkles,
  Square,
  Undo2,
  X
} from 'lucide-react';
import {
  getExpertDomainColors,
  getExpertKindLabel,
  getPermissionLabel,
  getRunModeLabel,
  getThinkingLabel,
  PERMISSION_OPTIONS,
  RUN_MODE_OPTIONS,
  THINKING_OPTIONS
} from '../utils/format';
import { ExpertAvatar } from './ExpertAvatar';
import { BotAvatar } from './BotAvatar';
import { AttachmentTray } from './AttachmentTray';
import { AttachmentIntentPills, ChatDragDropOverlay } from './AttachmentIntentPills';
import type { ChatAttachmentItem } from '../utils/attachments';

export type SlashCommandKey = '/btw' | '/new' | '/plan' | '/clear' | '/compact' | '/export';

const SLASH_COMMANDS: Array<{ cmd: SlashCommandKey; title: string; desc: string }> = [
  { cmd: '/btw', title: '顺便一问（不入主线）', desc: '借当前上下文快速问一句，弹出可关闭卡片，不写入对话记录' },
  { cmd: '/new', title: '新建对话', desc: '开启一条新的独立对话' },
  { cmd: '/plan', title: '切换规划模式', desc: '将当前会话运行模式切换为「规划」' },
  { cmd: '/clear', title: '清空并重开', desc: '清空输入并在当前作用域开启干净对话' },
  { cmd: '/compact', title: '压缩长对话上下文', desc: '自动摘要较早轮次释放上下文空间' },
  { cmd: '/export', title: '导出为 Markdown', desc: '将当前对话记录导出为 .md 文件' }
];

interface ComposerProps {
  value: string;
  onChange: (next: string) => void;
  mode: RunMode;
  permission: PermissionPolicy;
  model: string;
  thinkingLevel: ThinkingLevel;
  providers: ModelProviderDTO[];
  knowledgeBases: KnowledgeBaseDTO[];
  selectedKbIds: string[];
  activeExpert: ExpertDTO | null;
  installedBots?: BotDTO[];
  skills?: SkillDTO[];
  wikiPages?: WikiPageDTO[];
  isStreaming: boolean;
  isEnhancing: boolean;
  canUndoEnhance: boolean;
  predictedNextInput?: string;
  onClearPrediction?: () => void;
  focusTick?: number;
  topSlot?: React.ReactNode;
  placeholder?: string;
  onSend: (text: string) => void;
  onQueue?: (text: string) => void;
  onAskBtw?: (question: string) => void;
  onSteer?: (text: string) => void;
  onAbort: () => void;
  onEnhance: () => void;
  onUndoEnhance: () => void;
  onChangeMode: (mode: RunMode) => void;
  onChangePermission: (permission: PermissionPolicy) => void;
  onChangeModel: (model: string) => void;
  onChangeThinkingLevel: (level: ThinkingLevel) => void;
  onToggleKb: (kbId: string) => void;
  onClearKbs: () => void;
  onOpenCreateKb: () => void;
  onManageKbs: () => void;
  onInspectExpert: (expert: ExpertDTO) => void;
  onClearExpert: () => void;
  onExecuteSlashCommand: (cmd: SlashCommandKey) => void;
  onAttachFiles?: (files: File[]) => void;
  pendingAttachments?: ChatAttachmentItem[];
  onRemoveAttachment?: (id: string) => void;
  onClickAttachmentFile?: (att: ChatAttachmentItem) => void;
  onClickAttachmentImage?: (att: ChatAttachmentItem) => void;
  onOpenProviderSettings: () => void;
}

type OpenMenu = 'mode' | 'permission' | 'kb' | 'model' | null;

export const Composer: React.FC<ComposerProps> = ({
  value,
  onChange,
  mode,
  permission,
  model,
  thinkingLevel,
  providers,
  knowledgeBases,
  selectedKbIds,
  activeExpert,
  installedBots = [],
  skills = [],
  wikiPages = [],
  isStreaming,
  isEnhancing,
  canUndoEnhance,
  predictedNextInput,
  onClearPrediction,
  focusTick = 0,
  topSlot,
  placeholder,
  onSend,
  onQueue,
  onAskBtw,
  onSteer,
  onAbort,
  onEnhance,
  onUndoEnhance,
  onChangeMode,
  onChangePermission,
  onChangeModel,
  onChangeThinkingLevel,
  onToggleKb,
  onClearKbs,
  onOpenCreateKb,
  onManageKbs,
  onInspectExpert,
  onClearExpert,
  onExecuteSlashCommand,
  onAttachFiles,
  pendingAttachments = [],
  onRemoveAttachment,
  onClickAttachmentFile,
  onClickAttachmentImage,
  onOpenProviderSettings
}) => {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepthRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-resize textarea upward up to half viewport height (48vh max)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = Math.max(180, Math.floor((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.48));
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [value]);

  // Programmatic focus trigger (e.g., when packing webpage annotations into composer)
  useEffect(() => {
    if (!focusTick) return;
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    });
  }, [focusTick]);

  // Close anchored popover on outside click
  useEffect(() => {
    if (!openMenu) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (shellRef.current && !shellRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [openMenu]);

  type SlashMenuItem =
    | { kind: 'cmd'; cmd: SlashCommandKey; title: string; desc: string }
    | { kind: 'skill'; cmd: string; skill: SkillDTO };

  const enabledSkills = useMemo(
    () => skills.filter((s) => s.enabled && s.kind === 'skill'),
    [skills]
  );

  const slashMatchInfo = useMemo(() => {
    const m = /(?:^|\s)(\/[\u4e00-\u9fa5A-Za-z0-9_.:-]*)$/.exec(value);
    if (!m) return { token: null as string | null, items: [] as SlashMenuItem[] };
    const token = m[1] || '';
    const isAtStart = value.trimStart() === token && !value.includes('\n');
    const lower = token.toLowerCase();

    const items: SlashMenuItem[] = [];
    if (isAtStart) {
      for (const item of SLASH_COMMANDS) {
        if (item.cmd.startsWith(lower)) {
          items.push({ kind: 'cmd', ...item });
        }
      }
    }

    const isSkillPrefix =
      lower === '/' ||
      '/skill:'.startsWith(lower) ||
      lower.startsWith('/skill:') ||
      lower.startsWith('/技能:') ||
      lower === '/技能';
    const allowSkillsHere = isAtStart || isSkillPrefix;

    if (allowSkillsHere && enabledSkills.length > 0) {
      const q = lower.startsWith('/skill:')
        ? lower.slice(7)
        : lower.startsWith('/技能:')
          ? lower.slice(4)
          : isSkillPrefix
            ? ''
            : lower.slice(1);
      const matchedSkills = enabledSkills
        .filter(
          (s) =>
            !q ||
            s.slug.toLowerCase().includes(q) ||
            s.label.toLowerCase().includes(q) ||
            s.desc.toLowerCase().includes(q)
        )
        .slice(0, 8);
      for (const sk of matchedSkills) {
        items.push({ kind: 'skill', cmd: `/skill:${sk.slug}`, skill: sk });
      }
    }

    return { token, items };
  }, [value, enabledSkills]);

  const slashMatches = slashMatchInfo.items;

  useEffect(() => {
    setSlashIndex(0);
  }, [slashMatches.length, value]);

  const selectSlashEntry = (entry: SlashMenuItem) => {
    if (entry.kind === 'skill') {
      const next = value.replace(/(\/[\u4e00-\u9fa5A-Za-z0-9_.:-]*)$/, `${entry.cmd} `);
      onChange(next);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(next.length, next.length);
        }
      }, 0);
      return;
    }
    triggerSlash(entry.cmd);
  };

  const triggerSlash = (cmd: SlashCommandKey) => {
    if (cmd === '/btw') {
      onChange('/btw ');
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(5, 5);
        }
      }, 0);
      return;
    }
    onChange('');
    onExecuteSlashCommand(cmd);
    textareaRef.current?.focus();
  };

  const mentionMatches = useMemo(() => {
    const m = /@([\u4e00-\u9fa5A-Za-z0-9_-]*)$/.exec(value);
    if (!m || installedBots.length === 0) return [];
    const q = (m[1] || '').toLowerCase();
    return installedBots.filter(
      (b) => !q || b.name.toLowerCase().includes(q) || b.slug.toLowerCase().includes(q)
    );
  }, [value, installedBots]);

  const wikiMentionMatches = useMemo(() => {
    // Privacy guard: only surface personal Wiki pages when user explicitly types @wiki / @记忆
    const m = /@([\u4e00-\u9fa5A-Za-z0-9_:《》-]*)$/.exec(value);
    if (!m || wikiPages.length === 0) return [];
    const raw = m[1] || '';
    if (!/^(?:wiki:?|记忆:?)/i.test(raw)) return [];
    const q = raw.replace(/^(?:wiki:?|记忆:?)/i, '').toLowerCase();
    return wikiPages
      .filter((w) => !q || w.title.toLowerCase().includes(q) || w.tags.some((t) => t.toLowerCase().includes(q)))
      .slice(0, 5);
  }, [value, wikiPages]);

  const insertWikiMention = (page: WikiPageDTO) => {
    onChange(value.replace(/@([\u4e00-\u9fa5A-Za-z0-9_:《》-]*)$/, `@Wiki:${page.title} `));
    textareaRef.current?.focus();
  };

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionMatches.length]);

  const insertBotMention = (bot: BotDTO) => {
    onChange(value.replace(/@([\u4e00-\u9fa5A-Za-z0-9_-]*)$/, `@${bot.name} `));
    textareaRef.current?.focus();
  };

  const handleSubmit = () => {
    const trimmed = value.trim();
    if (!trimmed && pendingAttachments.length === 0) return;
    if (isStreaming) {
      if (onQueue && (trimmed || pendingAttachments.length > 0)) {
        onQueue(trimmed);
        onChange('');
      } else if (onSteer && trimmed) {
        onSteer(trimmed);
        onChange('');
      }
      return;
    }
    const btwMatch = /^\/btw(?:\s+([\s\S]+))?$/i.exec(trimmed);
    if (btwMatch) {
      const q = (btwMatch[1] || '').trim();
      if (!q) {
        onChange('/btw ');
        textareaRef.current?.focus();
        return;
      }
      if (onAskBtw) {
        onChange('');
        onAskBtw(q);
        return;
      }
    }
    const bareSkillMatch = /^\/skill:[\u4e00-\u9fa5A-Za-z0-9_.-]+$/i.exec(trimmed);
    if (bareSkillMatch) {
      const next = `${trimmed} `;
      onChange(next);
      window.setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(next.length, next.length);
        }
      }, 0);
      return;
    }
    if (
      trimmed === '/new' ||
      trimmed === '/plan' ||
      trimmed === '/clear' ||
      trimmed === '/compact' ||
      trimmed === '/export'
    ) {
      triggerSlash(trimmed as SlashCommandKey);
      return;
    }
    onSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (slashMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % slashMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const selected = slashMatches[slashIndex] ?? slashMatches[0];
        if (selected) {
          selectSlashEntry(selected);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onChange('');
        return;
      }
    }

    if (mentionMatches.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIdx((i) => (i + 1) % mentionMatches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const picked = mentionMatches[mentionIdx] ?? mentionMatches[0];
        if (picked) insertBotMention(picked);
        return;
      }
    }

    if (e.key === 'Tab' && !value && predictedNextInput && !isStreaming) {
      e.preventDefault();
      onChange(predictedNextInput);
      onClearPrediction?.();
      return;
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const providerEntries = useMemo(() => {
    return providers.filter((p) => {
      if (p.category === 'classifier' || p.models.length === 0) return false;
      if (p.hasApiKey || p.baseUrl.startsWith('mock://')) return true;
      return (
        /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(p.baseUrl) &&
        p.name !== '本地算力盒子 (OpenAI 兼容)'
      );
    });
  }, [providers]);

  const selectedKbs = useMemo(() => {
    if (!selectedKbIds.length) return [];
    const set = new Set(selectedKbIds);
    return knowledgeBases.filter((k) => set.has(k.id));
  }, [knowledgeBases, selectedKbIds]);

  const expertColors = useMemo(() => {
    if (!activeExpert) return null;
    return getExpertDomainColors(activeExpert.domain, activeExpert.kind);
  }, [activeExpert]);

  const displayModel = model || '未选择模型';

  return (
    <div className="composer-dock">
      <div className="composer-stack" ref={shellRef}>
        {topSlot}
        {/* Slash Command & /skill: Menu */}
        {slashMatches.length > 0 && (
          <div className="slash-menu" role="listbox" aria-label="快捷命令与技能">
            {slashMatches.some((x) => x.kind === 'cmd') && (
              <div className="menu-head">
                <span>快捷命令</span>
                <span style={{ fontWeight: 400, color: 'var(--ds-text-faint)' }}>Enter 执行</span>
              </div>
            )}
            {slashMatches.map((item, idx) => {
              const prev = idx > 0 ? slashMatches[idx - 1] : null;
              const showSkillHead = item.kind === 'skill' && (!prev || prev.kind !== 'skill');
              return (
                <React.Fragment key={item.cmd}>
                  {showSkillHead && (
                    <>
                      {prev && <div className="slash-menu-sep" />}
                      <div className="menu-head">
                        <span>技能指令（/skill:）</span>
                        <span style={{ fontWeight: 400, color: 'var(--ds-text-faint)' }}>Tab / Enter 填入</span>
                      </div>
                    </>
                  )}
                  <button
                    type="button"
                    className={`menu-item ${idx === slashIndex ? 'selected' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      selectSlashEntry(item);
                    }}
                  >
                    <div className="slash-menu-row">
                      <span className={`slash-cmd-code ${item.kind === 'skill' ? 'is-skill' : ''}`}>
                        {item.cmd}
                      </span>
                      <span className="slash-cmd-title">
                        {item.kind === 'skill' ? item.skill.label : item.title}
                      </span>
                      {item.kind === 'skill' && (
                        <span className="slash-cmd-desc">{item.skill.desc}</span>
                      )}
                    </div>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* @Bot & @Wiki Mention Menu inside Sessions */}
        {(mentionMatches.length > 0 || wikiMentionMatches.length > 0) && (
          <div className="slash-menu" role="listbox" aria-label="选择要召唤的助手">
            {mentionMatches.length > 0 && (
              <>
                <div className="menu-head">
                  <span>@ 召唤空间助手</span>
                  <span style={{ fontWeight: 400, color: 'var(--ds-text-faint)' }}>Enter 插入</span>
                </div>
                {mentionMatches.map((bot, idx) => (
                  <button
                    key={bot.id}
                    type="button"
                    className={`menu-item ${idx === mentionIdx ? 'selected' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertBotMention(bot);
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <BotAvatar
                        styleKey={bot.avatarStyle}
                        avatarConfig={bot.avatarConfig}
                        text={bot.avatarText}
                        size={20}
                        isCoordinator={bot.roleType === 'coordinator'}
                      />
                      <span style={{ fontWeight: 560 }}>{bot.name}</span>
                      <span style={{ fontSize: 11.5, color: 'var(--ds-text-faint)' }}>{bot.shortTitle}</span>
                    </div>
                  </button>
                ))}
              </>
            )}
            {wikiMentionMatches.length > 0 && (
              <>
                <div className="menu-head">
                  <span>@ 引用个人 Wiki</span>
                </div>
                {wikiMentionMatches.map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    className="menu-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertWikiMention(w);
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <BookOpen size={14} color="#6366f1" />
                      <span style={{ fontWeight: 560 }}>{w.title}</span>
                      <span style={{ fontSize: 11.5, color: 'var(--ds-text-faint)' }}>
                        {w.tags[0] ? `#${w.tags[0]}` : '个人 Wiki'}
                      </span>
                    </div>
                  </button>
                ))}
              </>
            )}
          </div>
        )}

        <div
          className={`composer-shell ${isDraggingFiles ? 'is-drag-over' : ''}`}
          onDragEnter={(e) => {
            if (!onAttachFiles) return;
            if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
              e.preventDefault();
              dragDepthRef.current += 1;
              setIsDraggingFiles(true);
            }
          }}
          onDragOver={(e) => {
            if (!onAttachFiles) return;
            if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }
          }}
          onDragLeave={(e) => {
            if (!onAttachFiles) return;
            if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setIsDraggingFiles(false);
            }
          }}
          onDrop={(e) => {
            if (!onAttachFiles) return;
            dragDepthRef.current = 0;
            setIsDraggingFiles(false);
            const dropped = Array.from(e.dataTransfer?.files || []);
            if (dropped.length > 0) {
              e.preventDefault();
              onAttachFiles(dropped);
            }
          }}
        >
          <ChatDragDropOverlay visible={isDraggingFiles} />
          {pendingAttachments.length > 0 && (
            <>
              <AttachmentTray
                attachments={pendingAttachments}
                removable
                onRemove={onRemoveAttachment}
                onClickFile={onClickAttachmentFile}
                onClickImage={onClickAttachmentImage}
              />
              {!value.trim() && (
                <AttachmentIntentPills
                  attachments={pendingAttachments}
                  disabled={isStreaming}
                  onSelectIntent={(prompt) => {
                    onSend(prompt);
                  }}
                />
              )}
            </>
          )}

          {(activeExpert || selectedKbs.length > 0) && (
            <div className="composer-selected-row">
              {activeExpert && expertColors && (
                <span
                  className="composer-expert-chip"
                  role="status"
                  aria-label={`已召唤专家：${activeExpert.name}`}
                >
                  <ExpertAvatar expertId={activeExpert.id} size={20} />
                  <span className="composer-expert-chip-name">{activeExpert.name}</span>
                  <button
                    type="button"
                    className="composer-expert-chip-act"
                    onClick={() => onInspectExpert(activeExpert)}
                    title={`查看「${activeExpert.name}」说明`}
                    aria-label="查看专家说明"
                  >
                    <Info size={12} />
                  </button>
                  <button
                    type="button"
                    className="composer-expert-chip-act exit"
                    onClick={onClearExpert}
                    title="退出当前专家角色"
                    aria-label="退出角色"
                  >
                    <X size={12} />
                  </button>
                </span>
              )}
              {selectedKbs.map((kb) => (
                <span key={kb.id} className="composer-tag-chip" title={`已挂载知识库：${kb.name}`}>
                  <BookOpen size={11} />
                  <span>{kb.name}</span>
                  <button
                    type="button"
                    onClick={() => onToggleKb(kb.id)}
                    title={`取消挂载「${kb.name}」`}
                    aria-label={`移除知识库 ${kb.name}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={textareaRef}
            className="composer-textarea"
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              if (!onAttachFiles) return;
              const files = Array.from(e.clipboardData?.files || []);
              if (files.length > 0) {
                e.preventDefault();
                onAttachFiles(files);
              }
            }}
            placeholder={
              isStreaming
                ? '助手正在处理中，输入下一条指令按回车即可排队…'
                : !value && predictedNextInput
                  ? predictedNextInput
                  : placeholder ||
                    (activeExpert
                      ? `向「${activeExpert.name}」描述你的需求…`
                      : '输入教学、科研或项目指令，输入 / 调用快捷命令')
            }
            disabled={isEnhancing}
          />
          {!value && predictedNextInput && !isStreaming && (
            <button
              type="button"
              className="telo-predict-hint"
              onClick={() => {
                onChange(predictedNextInput);
                onClearPrediction?.();
                textareaRef.current?.focus();
              }}
            >
              <span className="telo-predict-tab-kbd">Tab</span>
              <span>填入预测的下一条输入</span>
            </button>
          )}

          <div className="composer-toolbar">
            <div className="composer-left">
              {onAttachFiles && (
                <>
                  <input
                    ref={attachInputRef}
                    type="file"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const list = e.target.files ? Array.from(e.target.files) : [];
                      if (list.length > 0) onAttachFiles(list);
                      if (attachInputRef.current) attachInputRef.current.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="composer-btn"
                    title="上传或粘贴文档/图片作为对话附件"
                    aria-label="添加附件"
                    onClick={() => attachInputRef.current?.click()}
                  >
                    <Paperclip size={14} />
                  </button>
                </>
              )}
              {/* Run Mode */}
              <div className="anchor-wrap">
                <button
                  type="button"
                  className={`composer-btn ${openMenu === 'mode' ? 'active' : ''}`}
                  onClick={() => setOpenMenu((m) => (m === 'mode' ? null : 'mode'))}
                  title="切换运行模式"
                >
                  <Compass size={14} />
                  <span>{getRunModeLabel(mode)}</span>
                  <ChevronDown size={12} />
                </button>
                {openMenu === 'mode' && (
                  <div className="anchored-menu" style={{ minWidth: 160 }}>
                    <div className="menu-head">运行模式</div>
                    {RUN_MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`menu-item ${mode === opt.value ? 'selected' : ''}`}
                        onClick={() => {
                          onChangeMode(opt.value);
                          setOpenMenu(null);
                        }}
                      >
                        <span>{opt.label}</span>
                        {mode === opt.value && <Check size={14} color="var(--brand)" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Permission Policy */}
              <div className="anchor-wrap">
                <button
                  type="button"
                  className={`composer-btn ${openMenu === 'permission' ? 'active' : ''}`}
                  onClick={() => setOpenMenu((m) => (m === 'permission' ? null : 'permission'))}
                  title="切换工具权限策略"
                >
                  <Shield size={14} />
                  <span>{getPermissionLabel(permission)}</span>
                  <ChevronDown size={12} />
                </button>
                {openMenu === 'permission' && (
                  <div className="anchored-menu" style={{ minWidth: 172 }}>
                    <div className="menu-head">工具权限策略</div>
                    {PERMISSION_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`menu-item ${permission === opt.value ? 'selected' : ''}`}
                        onClick={() => {
                          onChangePermission(opt.value);
                          setOpenMenu(null);
                        }}
                      >
                        <span>{opt.label}</span>
                        {permission === opt.value && <Check size={14} color="var(--brand)" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Knowledge Base Multi-Select Menu */}
              <div className="anchor-wrap">
                <button
                  type="button"
                  className={`composer-btn ${selectedKbs.length > 0 || openMenu === 'kb' ? 'active' : ''}`}
                  onClick={() => setOpenMenu((m) => (m === 'kb' ? null : 'kb'))}
                  title="选择本次对话引用的知识库"
                >
                  <BookOpen size={14} />
                  <span>知识库</span>
                  {selectedKbs.length > 0 && (
                    <span className="kb-count-badge">{selectedKbs.length}</span>
                  )}
                  <ChevronDown size={12} />
                </button>
                {openMenu === 'kb' && (
                  <div className="anchored-menu" style={{ minWidth: 274 }}>
                    <div className="menu-head">
                      <span>选择知识库（可多选）</span>
                      {selectedKbs.length > 0 && (
                        <button
                          type="button"
                          style={{ fontSize: 11.2, color: 'var(--brand)', fontWeight: 540 }}
                          onClick={onClearKbs}
                        >
                          清空
                        </button>
                      )}
                    </div>

                    {knowledgeBases.length === 0 ? (
                      <div
                        style={{
                          padding: '14px 10px',
                          textAlign: 'center',
                          fontSize: 12,
                          color: 'var(--ds-text-muted)',
                          lineHeight: 1.5
                        }}
                      >
                        暂无可用知识库
                        <br />
                        新建并上传资料后即可在此勾选引用
                      </div>
                    ) : (
                      knowledgeBases.map((kb) => {
                        const checked = selectedKbIds.includes(kb.id);
                        return (
                          <button
                            key={kb.id}
                            type="button"
                            className={`menu-item ${checked ? 'selected' : ''}`}
                            onClick={() => onToggleKb(kb.id)}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {kb.name}
                              </div>
                              <div className="menu-item-sub">
                                {kb.scope === 'shared' ? '共享知识库' : '个人知识库'} ·{' '}
                                {kb.fileCount} 个文件
                              </div>
                            </div>
                            <span className={`kb-menu-check ${checked ? 'checked' : ''}`}>
                              {checked && <Check size={11} />}
                            </span>
                          </button>
                        );
                      })
                    )}

                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="menu-item"
                      style={{ color: 'var(--brand)', fontWeight: 540 }}
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenCreateKb();
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Plus size={13} />
                        <span>新建知识库</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setOpenMenu(null);
                        onManageKbs();
                      }}
                    >
                      <span>管理全部知识库</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Model & Thinking Depth */}
              <div className="anchor-wrap">
                <button
                  type="button"
                  className={`composer-btn ${openMenu === 'model' ? 'active' : ''}`}
                  onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
                  title={`当前模型：${displayModel} · 推理深度：${getThinkingLabel(thinkingLevel)}`}
                >
                  <Cpu size={14} />
                  <span className="model-btn-label">{displayModel}</span>
                  <span className="badge" style={{ height: 18, fontSize: 10.5 }}>
                    {getThinkingLabel(thinkingLevel)}
                  </span>
                  <ChevronDown size={12} />
                </button>
                {openMenu === 'model' && (
                  <div className="anchored-menu" style={{ minWidth: 286 }}>
                    <div className="menu-head">
                      <span>模型配置（来自服务商）</span>
                      <button
                        type="button"
                        className="sidebar-mini-action"
                        onClick={() => {
                          setOpenMenu(null);
                          onOpenProviderSettings();
                        }}
                      >
                        <Settings2 size={11} />
                        管理
                      </button>
                    </div>

                    {providerEntries.length === 0 ? (
                      <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--ds-text-muted)' }}>
                        暂未配置可用模型服务商，请点击右上角「管理」添加服务商与 API Key。
                      </div>
                    ) : (
                      providerEntries.map((prov) => (
                        <div key={prov.id} style={{ marginBottom: 4 }}>
                          <div
                            style={{
                              padding: '4px 9px 2px',
                              fontSize: 11,
                              color: 'var(--ds-text-faint)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6
                            }}
                          >
                            <span>
                              {prov.name}
                              {prov.isDefault ? ' · 默认' : ''}
                            </span>
                            {!prov.hasApiKey &&
                              !(
                                /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(prov.baseUrl) ||
                                prov.baseUrl.startsWith('mock://')
                              ) && (
                                <span style={{ color: 'var(--ds-warning)' }}>未填 Key</span>
                              )}
                          </div>
                          {prov.models.map((m) => (
                            <button
                              key={`${prov.id}-${m}`}
                              type="button"
                              className={`menu-item ${model === m ? 'selected' : ''}`}
                              onClick={() => {
                                onChangeModel(m);
                                setOpenMenu(null);
                              }}
                            >
                              <span
                                style={{
                                  fontFamily: 'var(--font-mono)',
                                  fontSize: 12.2,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap'
                                }}
                              >
                                {m}
                              </span>
                              {model === m && <Check size={14} color="var(--brand)" />}
                            </button>
                          ))}
                        </div>
                      ))
                    )}

                    <div className="menu-sep" />
                    <div className="menu-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <Brain size={12} />
                        推理深度
                      </span>
                    </div>
                    <div className="thinking-pills">
                      {THINKING_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`thinking-pill ${thinkingLevel === opt.value ? 'active' : ''}`}
                          onClick={() => onChangeThinkingLevel(opt.value)}
                          title={opt.label}
                        >
                          {opt.short}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="composer-right">
              {canUndoEnhance && (
                <button
                  type="button"
                  className="composer-btn undo"
                  onClick={onUndoEnhance}
                  title="还原增强前的原始输入"
                >
                  <Undo2 size={13} />
                  <span>撤销增强</span>
                </button>
              )}

              <button
                type="button"
                className="composer-btn"
                onClick={onEnhance}
                disabled={isEnhancing || isStreaming || !value.trim()}
                title="优化当前提示词表达"
              >
                {isEnhancing ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Sparkles size={14} />
                )}
                <span>{isEnhancing ? '增强中...' : '增强提示词'}</span>
              </button>

              {isStreaming ? (
                <>
                  {(onQueue || onSteer) && (value.trim() || pendingAttachments.length > 0) && (
                    <button
                      type="button"
                      className="btn xs primary"
                      onClick={handleSubmit}
                      title={onQueue ? '加入排队（支持引导或撤回编辑）' : '补充指令并入当前执行轮次'}
                    >
                      {onQueue ? '加入排队' : '并入本轮'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="send-circle stop"
                    onClick={onAbort}
                    title="停止生成"
                    aria-label="停止生成"
                  >
                    <Square size={12} fill="currentColor" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="send-circle"
                  onClick={handleSubmit}
                  disabled={(!value.trim() && pendingAttachments.length === 0) || isEnhancing}
                  title="发送消息 (Enter)"
                  aria-label="发送消息"
                >
                  <ArrowUp size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
