import React, { useMemo, useState } from 'react';
import type { ClarityRequestDTO, ResolveClarityRequest } from '@teachcub/shared';
import { Check, CheckCircle2, HelpCircle, Loader2, SkipForward } from 'lucide-react';

interface ClarityCardProps {
  clarity: ClarityRequestDTO;
  submitting?: boolean;
  onResolve: (clarityId: string, payload: ResolveClarityRequest) => Promise<void> | void;
}

export const ClarityCard: React.FC<ClarityCardProps> = ({ clarity, submitting = false, onResolve }) => {
  const defaultAnswers = useMemo(() => {
    const map: Record<string, string[]> = {};
    for (const q of clarity.questions) {
      const rec = q.options.filter((o) => o.recommended).map((o) => o.value);
      map[q.id] = clarity.answers?.[q.id] || (rec.length > 0 ? [rec[0]!] : []);
    }
    return map;
  }, [clarity]);

  const [answers, setAnswers] = useState<Record<string, string[]>>(defaultAnswers);
  const [customNotes, setCustomNotes] = useState<Record<string, string>>(clarity.customNotes || {});

  const toggleOption = (qId: string, val: string, multi: boolean) => {
    if (clarity.status !== 'pending' || submitting) return;
    setAnswers((prev) => {
      const cur = prev[qId] || [];
      if (!multi) {
        return { ...prev, [qId]: [val] };
      }
      return {
        ...prev,
        [qId]: cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val]
      };
    });
  };

  if (clarity.status !== 'pending') {
    return (
      <div className="telo-clarity-card resolved">
        <div className="telo-clarity-head">
          <CheckCircle2 size={15} color="#059669" />
          <strong>{clarity.title}</strong>
          {clarity.requestedByBotName && (
            <span className="badge brand">来自 {clarity.requestedByBotName}</span>
          )}
          <span className="badge success">{clarity.status === 'skipped' ? '已按默认推进' : '已确认口径'}</span>
        </div>
        {clarity.status === 'submitted' && (
          <div className="telo-clarity-summary">
            {clarity.questions.map((q) => {
              const picked = (clarity.answers?.[q.id] || answers[q.id] || []).join('、');
              const note = (clarity.customNotes?.[q.id] || customNotes[q.id] || '').trim();
              return (
                <div key={q.id} className="telo-clarity-summary-row">
                  <span>{q.question}</span>
                  <strong>{[picked, note].filter(Boolean).join(' · ') || '默认'}</strong>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="telo-clarity-card" role="region" aria-label={clarity.title}>
      <div className="telo-clarity-head">
        <span className="telo-clarity-ico">
          <HelpCircle size={15} />
        </span>
        <div>
          <div className="telo-clarity-title-line">
            <strong>{clarity.title}</strong>
            {clarity.requestedByBotName && (
              <span className="badge brand">来自 {clarity.requestedByBotName}</span>
            )}
          </div>
          {clarity.subtitle && <p>{clarity.subtitle}</p>}
        </div>
      </div>

      <div className="telo-clarity-questions">
        {clarity.questions.map((q, idx) => {
          const picked = answers[q.id] || [];
          return (
            <div key={q.id} className="telo-clarity-q">
              <div className="telo-clarity-q-title">
                <span className="telo-clarity-q-num">{idx + 1}</span>
                <span>{q.question}</span>
                <small>{q.multiSelect ? '可多选' : '单选'}</small>
              </div>
              <div className="telo-clarity-opts">
                {q.options.map((opt) => {
                  const selected = picked.includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      className={`telo-clarity-opt ${selected ? 'selected' : ''}`}
                      onClick={() => toggleOption(q.id, opt.value, Boolean(q.multiSelect))}
                    >
                      <span className="telo-clarity-opt-top">
                        <span className={`telo-clarity-check ${!q.multiSelect ? 'radio' : ''}`}>
                          {selected ? <Check size={11} /> : null}
                        </span>
                        <strong>{opt.label}</strong>
                        {opt.recommended && <span className="badge sm success">推荐</span>}
                      </span>
                      {opt.description && <small>{opt.description}</small>}
                    </button>
                  );
                })}
              </div>
              {q.allowCustom !== false && (
                <input
                  type="text"
                  className="field-input sm telo-clarity-custom"
                  placeholder="或输入你的自定义补充要求（选填）…"
                  value={customNotes[q.id] || ''}
                  onChange={(e) => setCustomNotes((prev) => ({ ...prev, [q.id]: e.target.value }))}
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="telo-clarity-foot">
        <button
          type="button"
          className="btn sm ghost"
          disabled={submitting}
          onClick={() => void onResolve(clarity.id, { skipped: true })}
        >
          <SkipForward size={13} />
          跳过，按推荐继续
        </button>
        <button
          type="button"
          className="btn sm primary"
          disabled={submitting}
          onClick={() => void onResolve(clarity.id, { skipped: false, answers, customNotes })}
        >
          {submitting ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
          确认并继续执行
        </button>
      </div>
    </div>
  );
};
