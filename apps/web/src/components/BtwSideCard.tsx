import React, { useEffect, useState } from 'react';
import { Check, Copy, Loader2, MessageCircleQuestion, X } from 'lucide-react';
import { RichMarkdown } from './RichMarkdown';

export interface BtwSideState {
  question: string;
  answer: string;
  loading: boolean;
  error?: string | null;
  usedModel?: string;
  durationMs?: number;
}

interface BtwSideCardProps {
  state: BtwSideState;
  onClose: () => void;
  onNotify?: (msg: string, type?: 'info' | 'error') => void;
}

export const BtwSideCard: React.FC<BtwSideCardProps> = ({ state, onClose, onNotify }) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopy = async () => {
    if (!state.answer) return;
    try {
      await navigator.clipboard.writeText(state.answer);
      setCopied(true);
      onNotify?.('已复制顺便一问的答复');
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify?.('复制失败，请手动选中复制', 'error');
    }
  };

  return (
    <div className="telo-btw-card" role="region" aria-label="顺便一问临时答复卡片">
      <div className="telo-btw-head">
        <div className="telo-btw-title">
          <span className="telo-btw-badge">
            <MessageCircleQuestion size={13} />
            <span>/btw 顺便一问</span>
          </span>
          <span className="telo-btw-note">临时答复 · 不记入主对话</span>
          {!state.loading && state.usedModel && (
            <span className="telo-btw-meta">
              {state.usedModel.replace(/\s*\(local\)\s*$/i, '')}
              {state.durationMs !== undefined
                ? ` · ${state.durationMs < 100 ? '<0.1s' : `${(state.durationMs / 1000).toFixed(1)}s`}`
                : ''}
            </span>
          )}
        </div>
        <div className="telo-btw-actions">
          {!state.loading && state.answer && (
            <button
              type="button"
              className="btn xs ghost"
              title="复制答复内容"
              onClick={() => void handleCopy()}
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn xs"
            title="关闭卡片 (Esc)"
            aria-label="关闭顺便一问卡片"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="telo-btw-question">
        <span className="telo-btw-q-tag">问</span>
        <span>{state.question}</span>
      </div>

      <div className="telo-btw-body">
        {state.loading ? (
          <div className="telo-btw-loading">
            <Loader2 size={14} className="spin" />
            <span>正在结合当前上下文快速解答…</span>
          </div>
        ) : state.error ? (
          <div className="telo-btw-error">{state.error}</div>
        ) : (
          <RichMarkdown content={state.answer} onCopySuccess={(label) => onNotify?.(label)} />
        )}
      </div>
    </div>
  );
};
