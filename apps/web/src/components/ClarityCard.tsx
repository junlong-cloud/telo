import React, { useEffect, useMemo, useState } from 'react';
import type { ClarityRequestDTO, ResolveClarityRequest } from '@teachcub/shared';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
  Loader2,
  SkipForward
} from 'lucide-react';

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
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    setAnswers(defaultAnswers);
    setCustomNotes(clarity.customNotes || {});
    setStepIdx(0);
  }, [clarity.id, defaultAnswers, clarity.customNotes]);

  const total = clarity.questions.length;
  const safeIdx = Math.min(Math.max(stepIdx, 0), Math.max(total - 1, 0));
  const currentQ = clarity.questions[safeIdx];

  const resolveOptionLabels = (q: ClarityRequestDTO['questions'][number], values: string[]) =>
    values.map((v) => q.options.find((o) => o.value === v)?.label || v);

  const toggleOption = (qId: string, val: string, multi: boolean) => {
    if (clarity.status !== 'pending' || submitting) return;
    setAnswers((prev) => {
      const cur = prev[qId] || [];
      if (!multi) {
        // 单选题：再次点击已选项支持取消选中
        return { ...prev, [qId]: cur.includes(val) ? [] : [val] };
      }
      return {
        ...prev,
        [qId]: cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val]
      };
    });
  };

  const handleCustomChange = (qId: string, value: string, multi: boolean) => {
    setCustomNotes((prev) => ({ ...prev, [qId]: value }));
    // 单选题：一旦开始填写自定义补充，自动清空预设单选选中态，避免已选项去不掉
    if (!multi && value.trim().length > 0) {
      setAnswers((prev) => ((prev[qId] || []).length > 0 ? { ...prev, [qId]: [] } : prev));
    }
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
              const rawPicked = clarity.answers?.[q.id] || answers[q.id] || [];
              const picked = resolveOptionLabels(q, rawPicked).join('、');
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

  if (!currentQ) return null;

  const picked = answers[currentQ.id] || [];
  const isFirst = safeIdx === 0;
  const isLast = safeIdx >= total - 1;

  return (
    <div className="telo-clarity-card wizard" role="region" aria-label={clarity.title}>
      <div className="telo-clarity-head">
        <span className="telo-clarity-ico">
          <HelpCircle size={15} />
        </span>
        <div className="telo-clarity-head-body">
          <div className="telo-clarity-title-line">
            <strong>{clarity.title}</strong>
            {clarity.requestedByBotName && (
              <span className="badge brand">来自 {clarity.requestedByBotName}</span>
            )}
          </div>
          {clarity.subtitle && <p>{clarity.subtitle}</p>}
        </div>
        {total > 1 && (
          <div className="telo-clarity-stepper" aria-label={`第 ${safeIdx + 1} 题，共 ${total} 题`}>
            <span className="telo-clarity-step-text">
              {safeIdx + 1} / {total}
            </span>
            <div className="telo-clarity-dots">
              {clarity.questions.map((q, idx) => {
                const answered =
                  (answers[q.id] || []).length > 0 || Boolean((customNotes[q.id] || '').trim());
                return (
                  <button
                    key={q.id}
                    type="button"
                    className={`telo-clarity-dot ${idx === safeIdx ? 'active' : ''} ${answered ? 'answered' : ''}`}
                    title={`第 ${idx + 1} 题：${q.question}`}
                    aria-label={`跳到第 ${idx + 1} 题`}
                    onClick={() => setStepIdx(idx)}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="telo-clarity-q">
        <div className="telo-clarity-q-title">
          <span className="telo-clarity-q-num">{safeIdx + 1}</span>
          <span className="telo-clarity-q-text">{currentQ.question}</span>
          <small>{currentQ.multiSelect ? '可多选' : '单选 · 再点可取消'}</small>
        </div>

        <div className="telo-clarity-opts-rowlist">
          {currentQ.options.map((opt) => {
            const selected = picked.includes(opt.value);
            return (
              <button
                key={opt.value}
                type="button"
                className={`telo-clarity-opt-row ${selected ? 'selected' : ''}`}
                aria-pressed={selected}
                onClick={() => toggleOption(currentQ.id, opt.value, Boolean(currentQ.multiSelect))}
              >
                <span className={`telo-clarity-check ${!currentQ.multiSelect ? 'radio' : ''}`}>
                  {selected ? <Check size={11} /> : null}
                </span>
                <span className="telo-clarity-opt-inline">
                  <strong>{opt.label}</strong>
                  {opt.recommended && <span className="badge sm success">推荐</span>}
                  {opt.description && <small className="telo-clarity-opt-desc">{opt.description}</small>}
                </span>
              </button>
            );
          })}
        </div>

        {currentQ.allowCustom !== false && (
          <input
            type="text"
            className="field-input sm telo-clarity-custom"
            placeholder={
              currentQ.multiSelect
                ? '或输入自定义补充要求（选填，可与上方选项叠加）…'
                : '或直接输入自定义回答（输入时将自动取消上方单选）…'
            }
            value={customNotes[currentQ.id] || ''}
            onChange={(e) => handleCustomChange(currentQ.id, e.target.value, Boolean(currentQ.multiSelect))}
          />
        )}
      </div>

      <div className="telo-clarity-foot">
        <div className="telo-clarity-foot-left">
          {!isFirst && (
            <button
              type="button"
              className="btn sm ghost"
              disabled={submitting}
              onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
            >
              <ChevronLeft size={13} />
              上一题
            </button>
          )}
          <button
            type="button"
            className="btn sm ghost"
            disabled={submitting}
            onClick={() => void onResolve(clarity.id, { skipped: true })}
          >
            <SkipForward size={13} />
            跳过，按推荐继续
          </button>
        </div>

        {!isLast ? (
          <button
            type="button"
            className="btn sm primary"
            disabled={submitting}
            onClick={() => setStepIdx((i) => Math.min(total - 1, i + 1))}
          >
            下一题
            <ChevronRight size={13} />
          </button>
        ) : (
          <button
            type="button"
            className="btn sm primary"
            disabled={submitting}
            onClick={() => void onResolve(clarity.id, { skipped: false, answers, customNotes })}
          >
            {submitting ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
            确认并继续执行
          </button>
        )}
      </div>
    </div>
  );
};
