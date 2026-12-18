import React, { useEffect, useState } from 'react';
import type {
  DocxBlockDTO,
  ProjectFilePreviewResponse,
  SpreadsheetCellDTO,
  SpreadsheetPreviewDTO
} from '@teachcub/shared';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquarePlus,
  Send,
  X
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { PptxPreviewPane, type PptxSlideEditRequestInfo } from './PptxPreviewPane';

export interface DocxSectionEditRequestInfo {
  fileName: string;
  blockIndex: number;
  sectionTitle?: string;
  excerpt: string;
  instruction: string;
}

interface UnifiedFilePreviewProps {
  preview: ProjectFilePreviewResponse;
  projectId: string;
  fileId: string;
  fileName: string;
  compact?: boolean;
  hideDownload?: boolean;
  refreshTick?: number;
  onPreviewMutated?: (nextSpreadsheet?: SpreadsheetPreviewDTO | null) => void;
  onRequestEditSlide?: (info: PptxSlideEditRequestInfo) => void;
  onRequestPatchDocx?: (info: DocxSectionEditRequestInfo) => void;
  onReloadSheet?: (sheetIndex: number, offset: number) => Promise<void>;
  onOpenNative?: () => void;
  onToast?: (msg: string, isError?: boolean) => void;
}

export const UnifiedFilePreview: React.FC<UnifiedFilePreviewProps> = ({
  preview,
  projectId,
  fileId,
  fileName,
  compact = false,
  hideDownload = false,
  refreshTick = 0,
  onPreviewMutated,
  onRequestEditSlide,
  onRequestPatchDocx,
  onReloadSheet,
  onOpenNative,
  onToast
}) => {
  // PDF view toggle ('native' | 'text')
  const [pdfMode, setPdfMode] = useState<'native' | 'text'>('native');

  // Spreadsheet interactive state
  const [localSheet, setLocalSheet] = useState<SpreadsheetPreviewDTO | null>(preview.spreadsheet || null);
  const [sheetLoading, setSheetLoading] = useState(false);
  const [selectedCell, setSelectedCell] = useState<SpreadsheetCellDTO | null>(null);
  const [editingCellRef, setEditingCellRef] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [cellSaving, setCellSaving] = useState(false);

  // Word section comment state
  const [commentBlockIndex, setCommentBlockIndex] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState('');

  useEffect(() => {
    setSelectedCell(null);
    setEditingCellRef(null);
    setCommentBlockIndex(null);
    setCommentDraft('');
    setPdfMode('native');
  }, [fileId]);

  useEffect(() => {
    const nextSheet = preview.spreadsheet || null;
    setLocalSheet(nextSheet);
    setSelectedCell((cur) => {
      if (!cur || !nextSheet) return null;
      for (const row of nextSheet.sheet.rows) {
        const hit = row.cells.find((c) => c.ref === cur.ref);
        if (hit) return hit;
      }
      return null;
    });
  }, [preview]);

  // 1. Native PDF Preview (works for scanned & text PDFs alike!)
  if (preview.kind === 'pdf') {
    const hasNativePdfViewer =
      typeof navigator === 'undefined' ||
      navigator.pdfViewerEnabled !== false;
    return (
      <div className={`ufp-root ufp-pdf ${compact ? 'is-compact' : ''}`}>
        <div className="ufp-subbar">
          <div className="ufp-subbar-left">
            <button
              type="button"
              className={`ufp-tab-pill ${pdfMode === 'native' ? 'active' : ''}`}
              onClick={() => setPdfMode('native')}
            >
              原生 PDF 视图
            </button>
            {preview.content && (
              <button
                type="button"
                className={`ufp-tab-pill ${pdfMode === 'text' ? 'active' : ''}`}
                onClick={() => setPdfMode('text')}
              >
                提取纯文本
              </button>
            )}
          </div>
          <div className="ufp-subbar-right">
            {onOpenNative && (
              <button type="button" className="btn xs ghost" onClick={onOpenNative}>
                <ExternalLink size={12} />
                <span>本机打开</span>
              </button>
            )}
            {!hideDownload && (
              <a href={`${preview.rawUrl}?download=1`} download={fileName} className="btn xs ghost">
                <Download size={12} />
                <span>下载 PDF</span>
              </a>
            )}
          </div>
        </div>
        {pdfMode === 'native' ? (
          hasNativePdfViewer ? (
            <object
              data={preview.rawUrl}
              type="application/pdf"
              aria-label={fileName}
              className="ufp-pdf-frame"
            >
              <div className="ufp-pdf-fallback">
                <FileText size={26} />
                <div className="ufp-pdf-fallback-title">当前浏览器环境未启用内嵌 PDF 渲染插件</div>
                <div className="ufp-pdf-fallback-actions">
                  {preview.content && (
                    <button type="button" className="btn xs primary" onClick={() => setPdfMode('text')}>
                      查看提取纯文本
                    </button>
                  )}
                  {onOpenNative && (
                    <button type="button" className="btn xs" onClick={onOpenNative}>
                      本机应用打开
                    </button>
                  )}
                  <a href={`${preview.rawUrl}?download=1`} download={fileName} className="btn xs">
                    下载 PDF
                  </a>
                </div>
              </div>
            </object>
          ) : (
            <div className="ufp-pdf-fallback">
              <FileText size={26} />
              <div className="ufp-pdf-fallback-title">当前浏览器环境未启用内嵌 PDF 渲染插件</div>
              <div className="ufp-pdf-fallback-actions">
                {preview.content && (
                  <button type="button" className="btn xs primary" onClick={() => setPdfMode('text')}>
                    查看提取纯文本
                  </button>
                )}
                {onOpenNative && (
                  <button type="button" className="btn xs" onClick={onOpenNative}>
                    本机应用打开
                  </button>
                )}
                <a href={`${preview.rawUrl}?download=1`} download={fileName} className="btn xs">
                  下载 PDF
                </a>
              </div>
            </div>
          )
        ) : (
          <pre className="ufp-plain-text">{preview.content || '该 PDF 为扫描件或无可提取文本，请使用原生 PDF 视图翻页查看。'}</pre>
        )}
      </div>
    );
  }

  // 2. PPTX 16:9 Interactive Preview with Zero-LLM Instant Edit
  if (preview.kind === 'pptx') {
    return (
      <PptxPreviewPane
        projectId={projectId}
        fileId={fileId}
        fileName={fileName}
        downloadUrl={api.getProjectFileDownloadUrl(projectId, fileId)}
        refreshTick={refreshTick}
        compact={compact}
        editable={Boolean(projectId && fileId)}
        onDeckEdited={() => onPreviewMutated?.(null)}
        onRequestEditSlide={onRequestEditSlide}
      />
    );
  }

  // 3. Multi-sheet Excel Preview + Formula Bar + Zero-LLM Double-Click Lossless Cell Edit
  if (preview.kind === 'table' && localSheet) {
    const sheet = localSheet.sheet;
    const startRow = sheet.totalRows === 0 ? 0 : sheet.offsetRow + 1;
    const endRow = Math.min(sheet.totalRows, sheet.offsetRow + sheet.rows.length);
    const hasPrev = sheet.offsetRow > 0;
    const hasNext = endRow < sheet.totalRows;

    const handleSwitchSheet = async (sheetIdx: number, offset = 0) => {
      setSheetLoading(true);
      setEditingCellRef(null);
      try {
        if (onReloadSheet) {
          await onReloadSheet(sheetIdx, offset);
        } else if (projectId && fileId) {
          const next = await api.getProjectFilePreview(projectId, fileId, {
            sheet: sheetIdx,
            offset,
            limit: sheet.limitRows || 100
          });
          if (next.spreadsheet) setLocalSheet(next.spreadsheet);
        }
      } catch (err) {
        onToast?.(err instanceof ApiError ? err.message : '切换工作表失败', true);
      } finally {
        setSheetLoading(false);
      }
    };

    const startCellEdit = (cell: SpreadsheetCellDTO) => {
      if (!localSheet.editable || !projectId || !fileId) return;
      setSelectedCell(cell);
      setEditingCellRef(cell.ref);
      setEditingDraft(cell.formula || cell.value);
    };

    const commitCellEdit = async (cell: SpreadsheetCellDTO) => {
      if (cellSaving) return;
      const origComparable = cell.formula || cell.value;
      if (editingDraft === origComparable) {
        setEditingCellRef(null);
        return;
      }
      setCellSaving(true);
      try {
        const res = await api.patchProjectXlsx(projectId, fileId, {
          edits: [{ sheet: localSheet.activeSheetName, cell: cell.ref, value: editingDraft }],
          reason: `站内修改 ${localSheet.activeSheetName}!${cell.ref}`
        });
        if (res.spreadsheet) {
          setLocalSheet(res.spreadsheet);
          for (const r of res.spreadsheet.sheet.rows) {
            const updatedCell = r.cells.find((c) => c.ref === cell.ref);
            if (updatedCell) {
              setSelectedCell(updatedCell);
              break;
            }
          }
        }
        setEditingCellRef(null);
        onPreviewMutated?.(res.spreadsheet);
        onToast?.(`已保存 ${localSheet.activeSheetName}!${cell.ref}（改前已留存快照）`);
      } catch (err) {
        onToast?.(err instanceof ApiError ? err.message : '保存单元格失败', true);
      } finally {
        setCellSaving(false);
      }
    };

    return (
      <div className={`ufp-root ufp-excel ${compact ? 'is-compact' : ''}`}>
        {/* Sheet Tabs + Pagination + Formula Bar */}
        <div className="ufp-subbar ufp-excel-bar">
          <div className="ufp-sheet-tabs" role="tablist" aria-label="工作表列表">
            {localSheet.sheetNames.map((name, idx) => (
              <button
                key={`${name}-${idx}`}
                type="button"
                role="tab"
                aria-selected={idx === localSheet.activeSheetIndex}
                className={`ufp-tab-pill ${idx === localSheet.activeSheetIndex ? 'active' : ''}`}
                disabled={sheetLoading}
                onClick={() => void handleSwitchSheet(idx, 0)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="ufp-subbar-right">
            <span className="ufp-meta-hint">
              {sheet.totalRows > 0 ? `第 ${startRow}–${endRow} 行 / 共 ${sheet.totalRows} 行` : '空工作表'}
            </span>
            {(hasPrev || hasNext) && (
              <div className="ufp-pager">
                <button
                  type="button"
                  className="btn xs ghost"
                  disabled={!hasPrev || sheetLoading}
                  onClick={() => void handleSwitchSheet(localSheet.activeSheetIndex, Math.max(0, sheet.offsetRow - sheet.limitRows))}
                  title="上一页"
                >
                  <ChevronLeft size={13} />
                </button>
                <button
                  type="button"
                  className="btn xs ghost"
                  disabled={!hasNext || sheetLoading}
                  onClick={() => void handleSwitchSheet(localSheet.activeSheetIndex, sheet.offsetRow + sheet.limitRows)}
                  title="下一页"
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="ufp-formula-bar">
          <span className="ufp-cell-ref-badge">{selectedCell?.ref || 'A1'}</span>
          <span className="ufp-fx-badge">fx</span>
          <span className="ufp-formula-value" title={selectedCell?.formula || selectedCell?.value || ''}>
            {selectedCell?.formula
              ? `${selectedCell.formula}  （显示值：${selectedCell.value}）`
              : selectedCell?.value || (localSheet.editable ? '双击任意单元格可直接修改数值或公式（自动留快照）' : '点击单元格查看详情与公式')}
          </span>
          {(sheetLoading || cellSaving) && <Loader2 size={13} className="spin" />}
        </div>

        <div className="ufp-excel-grid-wrap">
          <table className="ufp-excel-table">
            <thead>
              <tr>
                <th className="ufp-row-num-col">#</th>
                {sheet.headers.map((colLetter) => (
                  <th key={colLetter}>{colLetter}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row) => (
                <tr key={row.rowNumber} className={row.rowNumber === 1 ? 'is-header-row' : ''}>
                  <td className="ufp-row-num-col">{row.rowNumber}</td>
                  {row.cells.map((cell) => {
                    const isEditing = editingCellRef === cell.ref;
                    const isSelected = selectedCell?.ref === cell.ref;
                    return (
                      <td
                        key={cell.ref}
                        className={`ufp-excel-cell ${isSelected ? 'is-selected' : ''} ${cell.formula ? 'has-formula' : ''} ${localSheet.editable ? 'is-editable' : ''}`}
                        title={cell.formula ? `公式：${cell.formula}（双击编辑）` : localSheet.editable ? `${cell.ref}：双击编辑` : cell.ref}
                        onClick={() => setSelectedCell(cell)}
                        onDoubleClick={() => startCellEdit(cell)}
                      >
                        {isEditing ? (
                          <input
                            type="text"
                            className="ufp-cell-input"
                            value={editingDraft}
                            autoFocus
                            disabled={cellSaving}
                            onChange={(e) => setEditingDraft(e.target.value)}
                            onBlur={() => void commitCellEdit(cell)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitCellEdit(cell);
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingCellRef(null);
                              }
                            }}
                          />
                        ) : (
                          <div className="ufp-cell-content">
                            <span>{cell.value}</span>
                            {cell.formula && <span className="ufp-cell-fx-tag">fx</span>}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  // 4. Semantic Word (.docx) Reading View + Hover Section Comment -> patch_docx_section
  if (preview.kind === 'docx' && preview.docxPreview && preview.docxPreview.blocks.length > 0) {
    const doc = preview.docxPreview;
    const submitBlockComment = (blk: DocxBlockDTO) => {
      const instruction = commentDraft.trim();
      if (!instruction || !onRequestPatchDocx) return;
      onRequestPatchDocx({
        fileName,
        blockIndex: blk.blockIndex,
        sectionTitle: blk.sectionTitle,
        excerpt: (blk.text || '').slice(0, 80),
        instruction
      });
      setCommentBlockIndex(null);
      setCommentDraft('');
    };

    return (
      <div className={`ufp-root ufp-docx ${compact ? 'is-compact' : ''}`}>
        {doc.headings.length >= 2 && (
          <div className="ufp-docx-toc">
            <span className="ufp-toc-label">
              <FileText size={12} />
              <span>章节目录</span>
            </span>
            <div className="ufp-toc-pills">
              {doc.headings.slice(0, 12).map((h) => (
                <button
                  key={h.blockIndex}
                  type="button"
                  className="ufp-toc-pill"
                  onClick={() => {
                    const el = document.getElementById(`ufp-docx-${fileId}-${h.blockIndex}`);
                    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  {h.text.slice(0, 22)}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="ufp-docx-paper">
          {doc.blocks.map((blk) => {
            const isCommenting = commentBlockIndex === blk.blockIndex;
            const canComment = Boolean(onRequestPatchDocx && blk.kind !== 'table');
            return (
              <div
                key={blk.id}
                id={`ufp-docx-${fileId}-${blk.blockIndex}`}
                className={`ufp-docx-block kind-${blk.kind} ${isCommenting ? 'is-commenting' : ''}`}
              >
                <div className="ufp-docx-block-main">
                  {blk.kind === 'heading' ? (
                    <div className={`ufp-docx-h h-${blk.level || 2}`}>{blk.text}</div>
                  ) : blk.kind === 'table' && blk.table ? (
                    <div className="ufp-docx-table-wrap">
                      <table className="ufp-docx-table">
                        <thead>
                          <tr>
                            {blk.table.headers.map((h, i) => (
                              <th key={i}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {blk.table.rows.map((r, ri) => (
                            <tr key={ri}>
                              {r.map((c, ci) => (
                                <td key={ci}>{c}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className={blk.kind === 'list_item' ? 'ufp-docx-li' : 'ufp-docx-p'}>
                      {blk.runs && blk.runs.length > 0
                        ? blk.runs.map((run, idx) => (
                            <span
                              key={idx}
                              style={{
                                fontWeight: run.bold ? 600 : undefined,
                                fontStyle: run.italic ? 'italic' : undefined
                              }}
                            >
                              {run.text}
                            </span>
                          ))
                        : blk.text}
                    </p>
                  )}

                  {canComment && (
                    <button
                      type="button"
                      className="ufp-docx-patch-btn"
                      title="针对这一段提修改意见，让助手局部无损写回 .docx"
                      onClick={() => {
                        setCommentBlockIndex(isCommenting ? null : blk.blockIndex);
                        setCommentDraft('');
                      }}
                    >
                      <MessageSquarePlus size={12} />
                      <span>改这一段</span>
                    </button>
                  )}
                </div>

                {isCommenting && (
                  <div className="ufp-docx-comment-box">
                    <input
                      type="text"
                      className="ufp-docx-comment-input"
                      placeholder="输入修改要求（例如：精简成 3 条要点 / 补充量化指标）"
                      value={commentDraft}
                      autoFocus
                      onChange={(e) => setCommentDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          submitBlockComment(blk);
                        } else if (e.key === 'Escape') {
                          setCommentBlockIndex(null);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn xs primary"
                      disabled={!commentDraft.trim()}
                      onClick={() => submitBlockComment(blk)}
                    >
                      <Send size={12} />
                      <span>发给助手局部修改</span>
                    </button>
                    <button
                      type="button"
                      className="btn xs ghost"
                      onClick={() => setCommentBlockIndex(null)}
                      aria-label="取消"
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {doc.truncated && (
            <div className="ufp-docx-more">
              已展示前 {doc.blocks.length} / {doc.totalBlocks} 个内容块，完整精排请下载或用本机 Word 打开查看。
            </div>
          )}
        </div>
      </div>
    );
  }

  // Fallback for CSV / image / plain text / legacy doc
  if (preview.kind === 'image') {
    return (
      <div className="ufp-root ufp-image">
        <img src={preview.rawUrl} alt={fileName} className="ufp-img-el" />
      </div>
    );
  }

  if (preview.kind === 'table' && preview.table) {
    return (
      <div className="ufp-root ufp-excel">
        <div className="ufp-excel-grid-wrap">
          <table className="ufp-excel-table">
            <thead>
              <tr>
                {preview.table.headers.map((h, i) => (
                  <th key={i}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.table.rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci} className="ufp-excel-cell">
                      <div className="ufp-cell-content">{c}</div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div className="ufp-root">
      <pre className="ufp-plain-text">
        {preview.content || '该文件暂不支持直接预览，请下载或使用本机应用打开。'}
      </pre>
    </div>
  );
};
