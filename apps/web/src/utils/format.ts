import type {
  ExpertKind,
  PermissionPolicy,
  RunMode,
  ThinkingLevel,
  UserRole
} from '@teachcub/shared';

export const RUN_MODE_OPTIONS: Array<{ value: RunMode; label: string; desc: string }> = [
  { value: 'agent', label: '智能体', desc: '自主拆解任务步骤并按权限调用工作区工具' },
  { value: 'plan', label: '规划', desc: '先梳理清晰方案与步骤清单，不直接改动文件' },
  { value: 'goal', label: '目标', desc: '围绕阶段目标持续推进并自我核验完成度' }
];

export const PERMISSION_OPTIONS: Array<{ value: PermissionPolicy; label: string; desc: string }> = [
  { value: 'ask', label: '每次询问', desc: '执行文件写入或敏感操作前在对话内弹出确认卡' },
  { value: 'accept-edits', label: '自动接受编辑', desc: '项目内文件写入自动放行，其余敏感动作仍询问' },
  { value: 'auto', label: '全自动权限', desc: '工作区边界内的工具调用自动执行，减少打断' }
];

export const THINKING_OPTIONS: Array<{ value: ThinkingLevel; label: string; short: string }> = [
  { value: 'default', label: '跟随提供方默认', short: '默认' },
  { value: 'off', label: '关闭推理', short: '关' },
  { value: 'low', label: '轻度推理', short: '低' },
  { value: 'medium', label: '均衡推理', short: '中' },
  { value: 'high', label: '深度推理', short: '高' }
];

export function getRunModeLabel(mode: RunMode): string {
  return RUN_MODE_OPTIONS.find((item) => item.value === mode)?.label ?? '智能体';
}

export function getPermissionLabel(policy: PermissionPolicy): string {
  return PERMISSION_OPTIONS.find((item) => item.value === policy)?.label ?? '每次询问';
}

export function getThinkingLabel(level: ThinkingLevel): string {
  return THINKING_OPTIONS.find((item) => item.value === level)?.short ?? '默认';
}

export function getRoleLabel(role: UserRole): string {
  switch (role) {
    case 'admin':
      return '管理员';
    case 'teacher':
      return '教师';
    case 'student':
      return '学生';
    default:
      return '成员';
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

export function isMarkdownFile(name: string, ext?: string): boolean {
  const normalizedExt = (ext || '').toLowerCase().replace(/^\./, '');
  if (normalizedExt === 'md' || normalizedExt === 'markdown') return true;
  const lower = name.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

export function isImageFile(mimeType: string, ext?: string): boolean {
  if (mimeType && mimeType.startsWith('image/')) return true;
  const normalizedExt = (ext || '').toLowerCase().replace(/^\./, '');
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(normalizedExt);
}

export function formatDateTime(iso: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function getExpertDomainColors(
  domain: string,
  kind: ExpertKind
): { accent: string; bg: string } {
  if (kind === 'butler' || domain === '平台服务') {
    return { accent: 'var(--dom-butler)', bg: 'var(--dom-butler-bg)' };
  }
  switch (domain) {
    case '教学教研':
      return { accent: 'var(--dom-teach)', bg: 'var(--dom-teach-bg)' };
    case '科研评审':
      return { accent: 'var(--dom-research)', bg: 'var(--dom-research-bg)' };
    case '办公公文':
      return { accent: 'var(--dom-office)', bg: 'var(--dom-office-bg)' };
    case '学生发展':
      return { accent: 'var(--dom-student)', bg: 'var(--dom-student-bg)' };
    default:
      return { accent: 'var(--brand)', bg: 'var(--brand-soft)' };
  }
}

export function getExpertKindLabel(kind: ExpertKind, full = false): string {
  if (kind === 'expert') return full ? '专业专家' : '专家';
  if (kind === 'assistant') return full ? '事务助手' : '助手';
  return full ? '平台管家' : '管家';
}

const THIRD_PARTY_ENGINE_PATTERN = new RegExp(['we', 'knora'].join(''), 'gi');

export function sanitizeEngineDisplayText(text?: string | null): string {
  if (!text) return '';
  return text.replace(THIRD_PARTY_ENGINE_PATTERN, '文档解析引擎');
}
