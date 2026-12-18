import React from 'react';
import { Sparkles, UploadCloud } from 'lucide-react';

export interface AttachmentIntentPill {
  id: string;
  label: string;
  prompt: string;
}

export interface AttachmentPillSource {
  name: string;
  ext?: string;
  isImage?: boolean;
}

export function buildIntentPillsForAttachments(items: AttachmentPillSource[]): AttachmentIntentPill[] {
  if (!items || items.length === 0) return [];
  const exts = new Set(
    items.map((it) => {
      const explicit = (it.ext || '').replace(/^\./, '').toLowerCase();
      if (explicit) return explicit;
      const m = /\.([a-z0-9]+)$/i.exec(it.name || '');
      return m ? m[1]!.toLowerCase() : '';
    })
  );

  const hasExcel = exts.has('xlsx') || exts.has('xls') || exts.has('csv');
  const hasWord = exts.has('docx') || exts.has('doc');
  const hasPpt = exts.has('pptx') || exts.has('ppt');
  const hasPdf = exts.has('pdf');

  if (hasExcel && items.length === 1) {
    return [
      {
        id: 'xlsx-reconcile',
        label: '核对汇总并导出新表',
        prompt: '请用脚本核对这份表格的数据、检查异常并自动汇总，导出带真实公式的新 Excel 汇总表。'
      },
      {
        id: 'xlsx-anomalies',
        label: '体检异常数据与亮点',
        prompt: '请全面体检这份表格中的异常值、缺失项与关键指标波动，给出清晰的分析结论和建议。'
      },
      {
        id: 'xlsx-to-ppt',
        label: '提炼成汇报 PPT',
        prompt: '请基于这份表格的核心指标与趋势，制作一份 6–8 页汇报型 PPT 并附演讲者备注。'
      }
    ];
  }

  if (hasExcel && items.length > 1) {
    return [
      {
        id: 'xlsx-multi-merge',
        label: '多表交叉核对并汇总',
        prompt: '请用脚本对这几份表格做字段对齐、差异核对与合并汇总，并导出带公式的总表。'
      },
      {
        id: 'xlsx-multi-report',
        label: '生成差异分析报告',
        prompt: '请对比这几份材料的数据差异与关键指标变化，整理成结构化 Word 分析报告。'
      },
      {
        id: 'xlsx-multi-ppt',
        label: '汇总成汇报 PPT',
        prompt: '请整合这些材料的重点数据与结论，制作一份简洁清晰的汇报 PPT。'
      }
    ];
  }

  if (hasWord) {
    return [
      {
        id: 'docx-template',
        label: '按此结构/模板起草',
        prompt: '请分析这份 Word 文档的结构与写法，先确认关键口径后按同结构帮我起草新版文档。'
      },
      {
        id: 'docx-review',
        label: '审校错漏并局部润色',
        prompt: '请逐章审校这份 Word 文档的逻辑漏洞、口径一致性与表达问题，并直接给出局部修订版。'
      },
      {
        id: 'docx-to-ppt',
        label: '提炼摘要与汇报 PPT',
        prompt: '请提炼这份文档的核心要点，并整理成结构清晰的汇报 PPT 演示文稿。'
      }
    ];
  }

  if (hasPpt) {
    return [
      {
        id: 'ppt-polish',
        label: '精简文字优化版式',
        prompt: '请先读取这份 PPT 逐页内容，诊断文字过密或版式单调的页面，并直接帮我做局部精修优化。'
      },
      {
        id: 'ppt-notes',
        label: '补充演讲者逐页备注',
        prompt: '请为这份 PPT 每一页补充自然口语化的演讲者备注，方便直接上台汇报。'
      },
      {
        id: 'ppt-to-docx',
        label: '转成正式 Word 方案',
        prompt: '请把这份 PPT 的核心结构与观点扩写整理成一份格式规范的正式 Word 方案文档。'
      }
    ];
  }

  if (hasPdf) {
    return [
      {
        id: 'pdf-summary',
        label: '提炼核心要点与待办',
        prompt: '请通读这份 PDF，提炼核心要求、关键数字、时间节点以及需要落实的待办清单。'
      },
      {
        id: 'pdf-to-xlsx',
        label: '提取表格数据转 Excel',
        prompt: '请提取这份 PDF 中的核心数据、清单或指标，整理并导出为可编辑的 Excel 表格。'
      },
      {
        id: 'pdf-respond',
        label: '对照要求起草回应稿',
        prompt: '请对照这份 PDF 中的条款与要求，帮我起草对应的实施方案或回应材料。'
      }
    ];
  }

  return [
    {
      id: 'gen-extract',
      label: '提取核心内容与要点',
      prompt: '请帮我解读这份材料，提炼核心要点与关键结论。'
    },
    {
      id: 'gen-table',
      label: '整理成结构化表格',
      prompt: '请把这份材料里的关键信息整理成清晰的结构化表格，必要时导出 Excel。'
    },
    {
      id: 'gen-doc',
      label: '按此材料起草正式文档',
      prompt: '请基于这份材料，帮我起草一份结构清晰的正式说明文档。'
    }
  ];
}

export const AttachmentIntentPills: React.FC<{
  attachments: AttachmentPillSource[];
  disabled?: boolean;
  onSelectIntent: (prompt: string) => void;
}> = ({ attachments, disabled = false, onSelectIntent }) => {
  const pills = buildIntentPillsForAttachments(attachments);
  if (pills.length === 0) return null;

  return (
    <div className="intent-pills-bar" role="group" aria-label="快捷意图建议">
      <span className="intent-pills-prefix">
        <Sparkles size={12} />
        <span>快捷开工</span>
      </span>
      {pills.map((pill) => (
        <button
          key={pill.id}
          type="button"
          className="intent-pill-btn"
          disabled={disabled}
          onClick={() => onSelectIntent(pill.prompt)}
          title={pill.prompt}
        >
          {pill.label}
        </button>
      ))}
    </div>
  );
};

export const ChatDragDropOverlay: React.FC<{
  visible: boolean;
  targetLabel?: string;
}> = ({ visible, targetLabel }) => {
  if (!visible) return null;
  return (
    <div className="chat-drop-overlay" aria-live="polite">
      <div className="chat-drop-overlay-card">
        <UploadCloud size={28} />
        <div className="chat-drop-overlay-title">松开鼠标即可上传文件</div>
        <div className="chat-drop-overlay-sub">
          {targetLabel
            ? `将自动同步到「${targetLabel}」，助手可直接算表、套版或改 PPT`
            : '支持 Excel / Word / PPT / PDF / 图片，将自动同步到当前工作区'}
        </div>
      </div>
    </div>
  );
};
