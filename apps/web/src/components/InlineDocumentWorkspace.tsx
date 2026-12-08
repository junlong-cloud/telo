import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bold,
  CheckSquare,
  Code,
  Columns2,
  Eye,
  FileCode2,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Pencil,
  Quote,
  Redo2,
  Save,
  Strikethrough,
  Table,
  Undo2
} from 'lucide-react';
import { FileTypeIcon } from './FileTypeIcon';
import { RichMarkdown } from './RichMarkdown';

export type InlineDocMode = 'read' | 'edit' | 'split';

interface InlineDocumentWorkspaceProps {
  title: string;
  ext?: string;
  subtitle?: string;
  content: string;
  isImage?: boolean;
  imageUrl?: string;
  loading?: boolean;
  editable?: boolean;
  readOnlyHint?: string;
  compact?: boolean;
  hideHeader?: boolean;
  initialMode?: InlineDocMode;
  backLabel?: string;
  onBack?: () => void;
  onSave?: (nextContent: string) => Promise<void>;
  headerActions?: React.ReactNode;
}

export const InlineDocumentWorkspace: React.FC<InlineDocumentWorkspaceProps> = ({
  title,
  ext,
  subtitle,
  content,
  isImage = false,
  imageUrl,
  loading = false,
  editable = false,
  readOnlyHint,
  compact = false,
  hideHeader = false,
  initialMode = 'read',
  backLabel = '返回文件列表',
  onBack,
  onSave,
  headerActions
}) => {
  const [mode, setMode] = useState<InlineDocMode>(initialMode);
  const [draft, setDraft] = useState(content);
  const [saving, setSaving] = useState(false);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(content);
    setUndoStack([]);
    setRedoStack([]);
  }, [content, title]);

  useEffect(() => {
    if (!editable && mode !== 'read') setMode('read');
  }, [editable, mode]);

  const isDirty = editable && draft !== content;

  const commitDraft = useCallback((next: string) => {
    setUndoStack((prev) => [...prev.slice(-39), draft]);
    setRedoStack([]);
    setDraft(next);
  }, [draft]);

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r.slice(-39), draft]);
    setDraft(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s.slice(-39), draft]);
    setDraft(next);
  };

  const handleSave = useCallback(async () => {
    if (!onSave || !editable || saving) return;
    setSaving(true);
    try {
      await onSave(draft);
    } finally {
      setSaving(false);
    }
  }, [draft, editable, onSave, saving]);

  // Ctrl+S / Cmd+S shortcut while editing
  useEffect(() => {
    if (!editable || mode === 'read') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editable, mode, handleSave]);

  const wrapSelection = (before: string, after = '', placeholder = '文本') => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = draft.slice(start, end) || placeholder;
    const next = `${draft.slice(0, start)}${before}${selected}${after}${draft.slice(end)}`;
    commitDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const prefixLine = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = draft.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const next = `${draft.slice(0, lineStart)}${prefix}${draft.slice(lineStart)}`;
    commitDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const insertBlock = (block: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const padBefore = start > 0 && !draft.slice(0, start).endsWith('\n\n') ? '\n\n' : '';
    const next = `${draft.slice(0, start)}${padBefore}${block}\n${draft.slice(start)}`;
    commitDraft(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + padBefore.length + block.length;
      el.setSelectionRange(pos, pos);
    });
  };

  return (
    <div className={`telo-doc-workspace ${compact ? 'compact' : ''}`}>
      {/* Top Breadcrumb + Mode Switch + Actions (omitted when host panel owns header) */}
      {!hideHeader && (
      <div className="telo-doc-topbar">
        <div className="telo-doc-topbar-left">
          {onBack && (
            <button
              type="button"
              className="btn xs telo-doc-back-btn"
              onClick={onBack}
            >
              <ArrowLeft size={13} />
              <span>{backLabel}</span>
            </button>
          )}
          <div className="telo-doc-title-block">
            <FileTypeIcon name={title} ext={ext} size={compact ? 24 : 30} previewUrl={isImage ? imageUrl : undefined} />
            <div className="telo-doc-title-meta">
              <div className="telo-doc-title-row">
                <strong title={title}>{title}</strong>
                {isDirty && <span className="badge warning">未保存</span>}
                {!editable && readOnlyHint && <span className="badge muted">{readOnlyHint}</span>}
              </div>
              {subtitle && <span className="telo-doc-sub">{subtitle}</span>}
            </div>
          </div>
        </div>

        <div className="telo-doc-topbar-right">
          {editable && !isImage && (
            <div className="telo-doc-mode-seg" role="tablist" aria-label="阅读与编辑模式">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'read'}
                className={mode === 'read' ? 'active' : ''}
                onClick={() => setMode('read')}
              >
                <Eye size={12} />
                <span>阅读</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'edit'}
                className={mode === 'edit' ? 'active' : ''}
                onClick={() => setMode('edit')}
              >
                <Pencil size={12} />
                <span>编辑</span>
              </button>
              {!compact && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'split'}
                  className={mode === 'split' ? 'active' : ''}
                  onClick={() => setMode('split')}
                >
                  <Columns2 size={12} />
                  <span>分屏</span>
                </button>
              )}
            </div>
          )}

          {editable && onSave && (isDirty || mode !== 'read') && (
            <button
              type="button"
              className="btn xs primary telo-idoc-save-btn"
              disabled={saving || !isDirty}
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
              保存
            </button>
          )}

          {headerActions}
        </div>
      </div>
      )}

      {/* Fig 3-Inspired Markdown Formatting Toolbar (shown when editing / split) */}
      {editable && !isImage && mode !== 'read' && (
        <div className="telo-md-toolbar" role="toolbar" aria-label="Markdown 编辑工具栏">
          <div className="telo-md-tb-group">
            <button
              type="button"
              className="telo-md-tb-btn"
              title="撤销"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              className="telo-md-tb-btn"
              title="重做"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
            >
              <Redo2 size={14} />
            </button>
          </div>

          <span className="telo-md-tb-sep" />

          <div className="telo-md-tb-group">
            <button type="button" className="telo-md-tb-btn" title="加粗" onClick={() => wrapSelection('**', '**', '加粗文字')}>
              <Bold size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="斜体" onClick={() => wrapSelection('*', '*', '斜体文字')}>
              <Italic size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="删除线" onClick={() => wrapSelection('~~', '~~', '删除文字')}>
              <Strikethrough size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="行内代码" onClick={() => wrapSelection('`', '`', 'code')}>
              <Code size={14} />
            </button>
          </div>

          <span className="telo-md-tb-sep" />

          <div className="telo-md-tb-group">
            <button type="button" className="telo-md-tb-btn text" title="一级标题" onClick={() => prefixLine('# ')}>
              H1
            </button>
            <button type="button" className="telo-md-tb-btn text" title="二级标题" onClick={() => prefixLine('## ')}>
              H2
            </button>
            <button type="button" className="telo-md-tb-btn text" title="三级标题" onClick={() => prefixLine('### ')}>
              H3
            </button>
          </div>

          <span className="telo-md-tb-sep" />

          <div className="telo-md-tb-group">
            <button type="button" className="telo-md-tb-btn" title="无序列表" onClick={() => prefixLine('- ')}>
              <List size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="有序列表" onClick={() => prefixLine('1. ')}>
              <ListOrdered size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="待办清单" onClick={() => prefixLine('- [ ] ')}>
              <CheckSquare size={14} />
            </button>
          </div>

          <span className="telo-md-tb-sep" />

          <div className="telo-md-tb-group">
            <button type="button" className="telo-md-tb-btn" title="引用块" onClick={() => prefixLine('> ')}>
              <Quote size={14} />
            </button>
            <button
              type="button"
              className="telo-md-tb-btn"
              title="代码块"
              onClick={() => insertBlock('```\n在此输入代码或示例\n```')}
            >
              <FileCode2 size={14} />
            </button>
            <button type="button" className="telo-md-tb-btn" title="分割线" onClick={() => insertBlock('---')}>
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="telo-md-tb-btn"
              title="插入表格"
              onClick={() => insertBlock('| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |')}
            >
              <Table size={14} />
            </button>
          </div>

          <div className="telo-md-tb-right">
            {hideHeader && isDirty && <span className="badge warning">未保存</span>}
            {hideHeader && editable && onSave ? (
              <button
                type="button"
                className="btn xs primary telo-idoc-save-btn"
                disabled={saving || !isDirty}
                onClick={() => void handleSave()}
                title="保存修改（Ctrl+S）"
              >
                {saving ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
                保存
              </button>
            ) : (
              <span className="telo-md-tb-hint">Ctrl+S 保存</span>
            )}
          </div>
        </div>
      )}

      {/* Main Content Surface */}
      <div className="telo-doc-body">
        {loading ? (
          <div className="telo-loading-row" style={{ padding: 36, justifyContent: 'center' }}>
            <Loader2 size={18} className="spin" />
            <span>正在打开文档…</span>
          </div>
        ) : isImage && imageUrl ? (
          <div className="telo-doc-image-wrap">
            <img src={imageUrl} alt={title} />
          </div>
        ) : mode === 'read' ? (
          <div className="telo-doc-read-sheet">
            <RichMarkdown content={draft} />
          </div>
        ) : mode === 'edit' ? (
          <div className="telo-doc-edit-sheet">
            <textarea
              ref={textareaRef}
              className="telo-doc-textarea"
              value={draft}
              onChange={(e) => commitDraft(e.target.value)}
              placeholder="在此编写 Markdown 正文，支持上方工具栏快捷排版…"
              spellCheck={false}
            />
          </div>
        ) : (
          <div className="telo-doc-split-grid">
            <div className="telo-doc-split-pane editor">
              <textarea
                ref={textareaRef}
                className="telo-doc-textarea"
                value={draft}
                onChange={(e) => commitDraft(e.target.value)}
                placeholder="在此编写 Markdown 正文…"
                spellCheck={false}
              />
            </div>
            <div className="telo-doc-split-pane preview">
              <RichMarkdown content={draft} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
