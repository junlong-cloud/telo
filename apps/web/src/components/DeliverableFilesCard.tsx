import React, { useState } from 'react';
import type { ChannelAttachmentDTO } from '@teachcub/shared';
import { Download, Eye, FileCheck2, FolderOpen, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { FileTypeIcon, getNormalizedExt, isImageExt } from './FileTypeIcon';
import { isDesktopApp } from '../utils/desktop';
import { findMatchingProjectFile, formatDeliverableSize } from '../utils/deliverables';

export interface DeliverableFilesCardProps {
  attachments: ChannelAttachmentDTO[];
  fallbackProjectId?: string | null;
  onPreview: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void;
  onOpenFolder: (att: ChannelAttachmentDTO, fallbackProjectId?: string | null) => void | Promise<void>;
  onNotify?: (message: string, type?: 'info' | 'error') => void;
}

export const DeliverableFilesCard: React.FC<DeliverableFilesCardProps> = ({
  attachments,
  fallbackProjectId,
  onPreview,
  onOpenFolder,
  onNotify
}) => {
  const [busyDownloadKey, setBusyDownloadKey] = useState<string | null>(null);
  const [busyFolderKey, setBusyFolderKey] = useState<string | null>(null);
  const desktopMode = isDesktopApp();

  if (!attachments || attachments.length === 0) return null;

  const handleFallbackDownload = async (att: ChannelAttachmentDTO, pid: string, key: string) => {
    setBusyDownloadKey(key);
    try {
      const { files } = await api.listProjectFiles(pid);
      const matched = findMatchingProjectFile(files, att.name);
      if (!matched) {
        onNotify?.(`未在项目目录中找到「${att.name}」`, 'error');
        return;
      }
      const url = api.getProjectFileDownloadUrl(pid, matched.id);
      const a = document.createElement('a');
      a.href = url;
      a.download = matched.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      onNotify?.(`下载「${att.name}」失败`, 'error');
    } finally {
      setBusyDownloadKey((cur) => (cur === key ? null : cur));
    }
  };

  const handleFolderClick = async (att: ChannelAttachmentDTO, key: string) => {
    setBusyFolderKey(key);
    try {
      await onOpenFolder(att, fallbackProjectId);
    } finally {
      setBusyFolderKey((cur) => (cur === key ? null : cur));
    }
  };

  return (
    <section className="telo-deliverables-card" aria-label="本轮产出文件">
      <div className="telo-deliverables-head">
        <span className="telo-deliverables-title">
          <FileCheck2 size={14} className="telo-deliverables-head-ico" />
          <span>本轮产出文件</span>
        </span>
        <span className="telo-deliverables-count">{attachments.length} 个</span>
      </div>
      <div className="telo-deliverables-list">
        {attachments.map((att, idx) => {
          const rowKey = att.fileId || `${att.name}-${idx}`;
          const pid = att.projectId || fallbackProjectId || undefined;
          const extNorm = getNormalizedExt(att.name, att.ext);
          const extLabel = extNorm ? extNorm.toUpperCase() : 'FILE';
          const sizeLabel = formatDeliverableSize(att.sizeBytes);
          const rawUrl =
            pid && att.fileId && isImageExt(extNorm)
              ? `/api/projects/${encodeURIComponent(pid)}/files/${encodeURIComponent(att.fileId)}/raw`
              : undefined;
          const dlUrl = pid && att.fileId ? api.getProjectFileDownloadUrl(pid, att.fileId) : null;
          const isDownloading = busyDownloadKey === rowKey;
          const isOpeningFolder = busyFolderKey === rowKey;

          return (
            <div key={rowKey} className="telo-deliverable-row">
              <button
                type="button"
                className="telo-deliverable-main"
                onClick={() => onPreview(att, fallbackProjectId)}
                title={`点击在右侧边栏预览「${att.name}」`}
              >
                <FileTypeIcon name={att.name} ext={att.ext} size={30} previewUrl={rawUrl} />
                <div className="telo-deliverable-info">
                  <strong className="telo-deliverable-name" title={att.name}>
                    {att.name}
                  </strong>
                  <span className="telo-deliverable-sub">
                    {extLabel}
                    {sizeLabel ? ` · ${sizeLabel}` : ''}
                  </span>
                </div>
              </button>

              <div className="telo-deliverable-actions">
                <button
                  type="button"
                  className="btn xs ghost telo-deliverable-btn"
                  title="在右侧边栏预览文件"
                  onClick={() => onPreview(att, fallbackProjectId)}
                >
                  <Eye size={12.5} />
                  <span>预览</span>
                </button>

                {dlUrl ? (
                  <a
                    href={dlUrl}
                    download={att.name}
                    className="btn xs ghost telo-deliverable-btn"
                    title="下载原文件"
                  >
                    <Download size={12.5} />
                    <span>下载</span>
                  </a>
                ) : pid ? (
                  <button
                    type="button"
                    className="btn xs ghost telo-deliverable-btn"
                    title="下载原文件"
                    disabled={isDownloading}
                    onClick={() => void handleFallbackDownload(att, pid, rowKey)}
                  >
                    {isDownloading ? <Loader2 size={12.5} className="spin" /> : <Download size={12.5} />}
                    <span>下载</span>
                  </button>
                ) : null}

                {pid && (
                  <button
                    type="button"
                    className="btn xs ghost telo-deliverable-btn"
                    title={desktopMode ? '在电脑文件夹中定位该文件' : '在右侧边栏打开所在项目文件夹'}
                    disabled={isOpeningFolder}
                    onClick={() => void handleFolderClick(att, rowKey)}
                  >
                    {isOpeningFolder ? <Loader2 size={12.5} className="spin" /> : <FolderOpen size={12.5} />}
                    <span>打开文件夹</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
