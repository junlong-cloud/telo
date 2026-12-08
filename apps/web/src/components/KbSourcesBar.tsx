import React, { useMemo } from 'react';
import type { KbToolCitationDTO, ToolEventDTO } from '@teachcub/shared';
import { BookOpen, FileText } from 'lucide-react';

export interface CitationClickTarget {
  citation: string;
  quote?: string;
  kbId?: string;
  fileId?: string;
  chunkIndex?: number;
  hitChunks?: number[];
}

export interface ExtractedKbSource {
  key: string;
  kbId?: string;
  kbName?: string;
  fileId?: string;
  fileName: string;
  primaryChunkIndex?: number;
  chunkIndices: number[];
  snippet?: string;
}

function parseLegacyKbFileNames(ev: ToolEventDTO): string[] {
  const names: string[] = [];
  const preview = (ev.resultPreview || '').trim();
  // Format: "找到 N 段参考内容，来自：a.pdf、b.docx" or "已自动匹配 N 段参考内容，来自：a.pdf"
  const fromMatch = preview.match(/来自[：:]\s*([^\n]+)/);
  if (fromMatch && fromMatch[1]) {
    for (const part of fromMatch[1].split(/[、,，]/)) {
      const cleaned = part.replace(/\s*等$/, '').trim();
      if (cleaned && cleaned.length >= 2) names.push(cleaned);
    }
  }
  if (names.length > 0) return names;

  // Fallback from summary: "已参考 1 份知识库资料（2025级大数据与会计专业（三二连读)人才培养方案.pdf）"
  const summary = (ev.summary || '').trim();
  const sumMatch = summary.match(/已参考\s*\d+\s*份知识库资料[（(](.+)[）)]$/);
  if (sumMatch && sumMatch[1]) {
    for (const part of sumMatch[1].split(/[、]/)) {
      const cleaned = part.replace(/\s*等$/, '').trim();
      if (cleaned && cleaned.length >= 2) names.push(cleaned);
    }
  }
  return names;
}

export function extractKbSourcesFromToolEvents(toolEvents?: ToolEventDTO[]): ExtractedKbSource[] {
  if (!Array.isArray(toolEvents) || toolEvents.length === 0) return [];

  const map = new Map<string, ExtractedKbSource>();

  const upsert = (item: {
    kbId?: string;
    kbName?: string;
    fileId?: string;
    fileName: string;
    chunkIndex?: number;
    snippet?: string;
  }) => {
    const cleanName = item.fileName.trim();
    if (!cleanName) return;
    const key = item.fileId && item.fileId !== 'ext' ? `id:${item.fileId}` : `name:${cleanName.toLowerCase()}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        kbId: item.kbId,
        kbName: item.kbName,
        fileId: item.fileId && item.fileId !== 'ext' ? item.fileId : undefined,
        fileName: cleanName,
        primaryChunkIndex: item.chunkIndex,
        chunkIndices: item.chunkIndex ? [item.chunkIndex] : [],
        snippet: item.snippet
      });
    } else {
      if (!existing.kbId && item.kbId) existing.kbId = item.kbId;
      if (!existing.kbName && item.kbName) existing.kbName = item.kbName;
      if (!existing.fileId && item.fileId && item.fileId !== 'ext') existing.fileId = item.fileId;
      if (!existing.snippet && item.snippet) existing.snippet = item.snippet;
      if (item.chunkIndex && !existing.chunkIndices.includes(item.chunkIndex)) {
        existing.chunkIndices.push(item.chunkIndex);
        existing.chunkIndices.sort((a, b) => a - b);
      }
      if (!existing.primaryChunkIndex && item.chunkIndex) {
        existing.primaryChunkIndex = item.chunkIndex;
      }
    }
  };

  for (const ev of toolEvents) {
    if (!ev || (ev.toolName !== 'search_knowledge_base' && ev.toolName !== 'read_knowledge_base_file')) {
      continue;
    }
    if (Array.isArray(ev.citations) && ev.citations.length > 0) {
      for (const c of ev.citations as KbToolCitationDTO[]) {
        upsert({
          kbId: c.kbId,
          kbName: c.kbName,
          fileId: c.fileId,
          fileName: c.fileName,
          chunkIndex: c.chunkIndex,
          snippet: c.snippet
        });
      }
    } else if (ev.status === 'done' && ev.toolName === 'search_knowledge_base') {
      // Backward compatibility for historical messages saved before structured citations
      for (const fname of parseLegacyKbFileNames(ev)) {
        upsert({ fileName: fname });
      }
    }
  }

  return Array.from(map.values());
}

export const KbSourcesBar: React.FC<{
  toolEvents?: ToolEventDTO[];
  onClickSource?: (target: CitationClickTarget) => void;
}> = ({ toolEvents, onClickSource }) => {
  const sources = useMemo(() => extractKbSourcesFromToolEvents(toolEvents), [toolEvents]);

  if (sources.length === 0 || !onClickSource) return null;

  return (
    <div className="telo-kb-sources" role="region" aria-label="知识库参考来源">
      <span className="telo-kb-sources-label">
        <BookOpen size={12} />
        <span>参考来源</span>
      </span>
      <div className="telo-kb-sources-list">
        {sources.map((src) => {
          const hitCount = src.chunkIndices.length;
          const chunkBadge =
            hitCount > 1
              ? `${hitCount} 处`
              : src.primaryChunkIndex
                ? `#${src.primaryChunkIndex}`
                : '';
          const citationLabel = src.kbName
            ? `[出处：${src.kbName} / ${src.fileName}${src.primaryChunkIndex ? ` #片段${src.primaryChunkIndex}` : ''}]`
            : `[出处：${src.fileName}${src.primaryChunkIndex ? ` #片段${src.primaryChunkIndex}` : ''}]`;

          return (
            <button
              key={src.key}
              type="button"
              className="telo-kb-source-chip"
              title={`${src.kbName ? `知识库「${src.kbName}」 · ` : ''}${src.fileName} — 点击在右侧边栏查看原文并高亮出处`}
              onClick={() =>
                onClickSource({
                  citation: citationLabel,
                  kbId: src.kbId,
                  fileId: src.fileId,
                  chunkIndex: src.primaryChunkIndex,
                  hitChunks: src.chunkIndices.length > 1 ? src.chunkIndices : undefined,
                  quote: src.snippet
                })
              }
            >
              <FileText size={12} className="telo-kb-source-ico" />
              <span className="telo-kb-source-name">{src.fileName}</span>
              {chunkBadge && <span className="telo-kb-source-meta">{chunkBadge}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
};
