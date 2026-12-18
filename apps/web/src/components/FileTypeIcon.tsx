import React, { useState } from 'react';

interface FileTypeIconProps {
  name?: string;
  ext?: string;
  size?: number;
  previewUrl?: string | null;
}

export function getNormalizedExt(name?: string, ext?: string): string {
  const raw = (ext || '').trim().toLowerCase().replace(/^\./, '');
  if (raw) return raw;
  const fname = (name || '').trim().toLowerCase();
  const idx = fname.lastIndexOf('.');
  return idx >= 0 ? fname.slice(idx + 1) : '';
}

export function isImageExt(ext: string): boolean {
  return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(ext.toLowerCase());
}

export const FileTypeIcon: React.FC<FileTypeIconProps> = ({
  name,
  ext,
  size = 34,
  previewUrl
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const e = getNormalizedExt(name, ext);

  // Real image thumbnail preview when available!
  if (isImageExt(e) && previewUrl && !imgFailed) {
    return (
      <span
        className="telo-file-thumb"
        style={{ width: size, height: size, borderRadius: Math.max(6, Math.round(size * 0.22)) }}
      >
        <img
          src={previewUrl}
          alt={name || '图片预览'}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      </span>
    );
  }

  let primary = '#475569';
  let tint = '#f1f5f9';
  let fold = '#cbd5e1';
  let badge = (e || 'FILE').toUpperCase().slice(0, 4);
  let kind: 'word' | 'excel' | 'ppt' | 'pdf' | 'md' | 'html' | 'image' | 'other' = 'other';

  if (e === 'docx' || e === 'doc') {
    kind = 'word';
    primary = '#2563EB';
    tint = '#EFF6FF';
    fold = '#BFDBFE';
    badge = 'W';
  } else if (e === 'xlsx' || e === 'xls' || e === 'csv') {
    kind = 'excel';
    primary = '#059669';
    tint = '#ECFDF5';
    fold = '#A7F3D0';
    badge = e === 'csv' ? 'CSV' : 'X';
  } else if (e === 'pptx' || e === 'ppt') {
    kind = 'ppt';
    primary = '#EA580C';
    tint = '#FFF7ED';
    fold = '#FED7AA';
    badge = 'P';
  } else if (e === 'pdf') {
    kind = 'pdf';
    primary = '#DC2626';
    tint = '#FEF2F2';
    fold = '#FECACA';
    badge = 'PDF';
  } else if (e === 'md' || e === 'markdown') {
    kind = 'md';
    primary = '#4F46E5';
    tint = '#EEF2FF';
    fold = '#C7D2FE';
    badge = 'MD';
  } else if (e === 'html' || e === 'htm') {
    kind = 'html';
    primary = '#0891B2';
    tint = '#ECFEFF';
    fold = '#A5F3FC';
    badge = '</>';
  } else if (isImageExt(e)) {
    kind = 'image';
    primary = '#DB2777';
    tint = '#FDF2F8';
    fold = '#FBCFE8';
    badge = 'IMG';
  }

  const fontSize = badge.length === 1 ? 13 : badge.length === 2 ? 10 : badge.length === 3 ? 8.2 : 7;

  return (
    <span
      className={`telo-file-ico telo-file-ico-${kind}`}
      style={{ width: size, height: size, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
      aria-hidden="true"
    >
      <svg width={size} height={size} viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        {/* Crisp folded paper silhouette */}
        <path
          className="ft-paper"
          d="M7 5.5C7 4.12 8.12 3 9.5 3H22.2L29 9.8V30.5C29 31.88 27.88 33 26.5 33H9.5C8.12 33 7 31.88 7 30.5V5.5Z"
          fill={tint}
          stroke={primary}
          strokeOpacity="0.28"
          strokeWidth="1.2"
        />
        <path className="ft-fold" d="M22 3V8.2C22 9.2 22.8 10 23.8 10H29L22 3Z" fill={fold} />
        {/* Subtle document decoration lines on upper area */}
        {kind === 'excel' ? (
          <g stroke={primary} strokeOpacity="0.26" strokeWidth="1.1">
            <rect x="10.5" y="9" width="9" height="6" rx="1" fill="none" />
            <line x1="15" y1="9" x2="15" y2="15" />
            <line x1="10.5" y1="12" x2="19.5" y2="12" />
          </g>
        ) : kind === 'image' ? (
          <g fill={primary} fillOpacity="0.32">
            <circle cx="13.2" cy="11.2" r="1.7" />
            <path d="M10.5 16L14.2 12.2L17 14.8L19.5 12.6L22.5 16H10.5Z" />
          </g>
        ) : (
          <g stroke={primary} strokeOpacity="0.25" strokeWidth="1.4" strokeLinecap="round">
            <line x1="11" y1="10.5" x2="19.5" y2="10.5" />
            <line x1="11" y1="14" x2="24" y2="14" />
          </g>
        )}
        {/* Color-coded format ribbon pill */}
        <rect x="6" y="18.2" width="24" height="12.2" rx="4" fill={primary} />
        <text
          x="18"
          y={badge.length === 1 ? '28.2' : badge.length === 2 ? '27.8' : badge.length === 3 ? '27.2' : '26.8'}
          textAnchor="middle"
          fill="#FFFFFF"
          fontSize={fontSize}
          fontWeight="750"
          fontFamily="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
          letterSpacing={badge.length >= 3 ? '-0.02em' : '0'}
        >
          {badge}
        </text>
      </svg>
    </span>
  );
};
