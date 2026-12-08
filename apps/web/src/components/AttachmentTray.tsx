import React, { useEffect } from 'react';
import { Download, ExternalLink, X } from 'lucide-react';
import {
  getAttachmentPreviewUrl,
  type ChatAttachmentItem
} from '../utils/attachments';
import { FileTypeIcon } from './FileTypeIcon';

interface AttachmentTrayProps {
  attachments: ChatAttachmentItem[];
  removable?: boolean;
  compact?: boolean;
  onRemove?: (id: string) => void;
  onClickFile?: (att: ChatAttachmentItem) => void;
  onClickImage?: (att: ChatAttachmentItem) => void;
}

export const AttachmentTray: React.FC<AttachmentTrayProps> = ({
  attachments,
  removable = false,
  compact = false,
  onRemove,
  onClickFile,
  onClickImage
}) => {
  if (!attachments || attachments.length === 0) return null;

  const images = attachments.filter((a) => a.isImage && Boolean(getAttachmentPreviewUrl(a)));
  const files = attachments.filter((a) => !(a.isImage && Boolean(getAttachmentPreviewUrl(a))));

  return (
    <div className={`telo-att-tray ${compact ? 'is-compact' : ''}`}>
      {images.length > 0 && (
        <div className="telo-att-img-row">
          {images.map((att) => {
            const url = getAttachmentPreviewUrl(att)!;
            return (
              <div key={att.id} className="telo-att-thumb-card">
                <button
                  type="button"
                  className="telo-att-thumb-btn"
                  title={`点击放大预览：${att.name}`}
                  onClick={() => onClickImage?.(att)}
                >
                  <img src={url} alt={att.name} className="telo-att-thumb-img" />
                  <span className="telo-att-thumb-caption">{att.name}</span>
                </button>
                {removable && onRemove && (
                  <button
                    type="button"
                    className="telo-att-thumb-remove"
                    title={`移除 ${att.name}`}
                    aria-label={`移除图片 ${att.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemove(att.id);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {files.length > 0 && (
        <div className="telo-att-file-row">
          {files.map((att) => (
            <div key={att.id} className="telo-att-file-pill">
              <button
                type="button"
                className="telo-att-file-pill-btn"
                title={`点击在右侧边栏预览：${att.name}`}
                onClick={() => onClickFile?.(att)}
              >
                <FileTypeIcon name={att.name} ext={att.ext} size={20} />
                <span className="telo-att-file-pill-name">{att.name}</span>
              </button>
              {removable && onRemove && (
                <button
                  type="button"
                  className="telo-att-file-pill-remove"
                  title={`移除 ${att.name}`}
                  aria-label={`移除文件 ${att.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(att.id);
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

interface ImageLightboxModalProps {
  image: { url: string; name: string; downloadUrl?: string } | null;
  onClose: () => void;
}

export const ImageLightboxModal: React.FC<ImageLightboxModalProps> = ({ image, onClose }) => {
  useEffect(() => {
    if (!image) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [image, onClose]);

  if (!image) return null;

  return (
    <div
      className="telo-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览：${image.name}`}
      onMouseDown={onClose}
    >
      <div className="telo-lightbox-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="telo-lightbox-head">
          <span className="telo-lightbox-title" title={image.name}>
            {image.name}
          </span>
          <div className="telo-lightbox-actions">
            <a
              href={image.downloadUrl || image.url}
              download={image.name}
              className="btn xs ghost"
              title="下载原图"
            >
              <Download size={13} />
              <span>下载</span>
            </a>
            <a
              href={image.url}
              target="_blank"
              rel="noopener noreferrer"
              className="btn xs ghost"
              title="新标签打开原图"
            >
              <ExternalLink size={13} />
              <span>原图</span>
            </a>
            <button
              type="button"
              className="icon-btn"
              onClick={onClose}
              aria-label="关闭预览"
            >
              <X size={16} />
            </button>
          </div>
        </div>
        <div className="telo-lightbox-stage">
          <img src={image.url} alt={image.name} className="telo-lightbox-img" />
        </div>
      </div>
    </div>
  );
};
