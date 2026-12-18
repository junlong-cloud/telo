import React from 'react';
import type { SkillDTO } from '@teachcub/shared';

export const EXPERT_TAGS: Record<string, string[]> = {
  'talent-plan': ['方案编制', '学时校验', '毕业要求'],
  'instructional-design': ['教案设计', '理实一体', '评价量规'],
  'courseware-design': ['逐页课件', 'PPT 减法', '课堂互动'],
  'research-grant': ['课题申报', '指南拆解', '实证核查'],
  'official-writing': ['公文起草', '文种规范', '合规自检'],
  speechwriting: ['致辞讲稿', '口语提词', '时长校准'],
  'learning-coach': ['备考规划', '周任务包', '学业辅导'],
  'material-reviewer': ['逐条评审', '勾稽核对', '缺项分级'],
  'data-analyst': ['表格问数', '口径核对', '图表汇总'],
  'meeting-minutes': ['纪要整理', '决议抽取', '待办追踪'],
  'career-coach': ['简历诊断', '岗位匹配', 'AI 面试'],
  'teachcub-butler': ['平台带路', '制度答疑', '文件整理']
};

export function getExpertTags(expertId: string): string[] {
  return EXPERT_TAGS[expertId] || ['高校专属', '规范交付', '场景协作'];
}

export const ExpertAvatar: React.FC<{
  expertId: string;
  size?: number;
  className?: string;
}> = ({ expertId, size = 48, className = '' }) => {
  const s = size;
  const r = Math.round(size * 0.25);

  const renderArtwork = () => {
    switch (expertId) {
      case 'talent-plan':
        // Graduation compass & curriculum grid — Royal Academic Blue
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-tp" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#1D4ED8" />
                <stop offset="1" stopColor="#38BDF8" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-tp)" />
            <circle cx="38" cy="10" r="10" fill="#ffffff" fillOpacity="0.14" />
            <path d="M24 11L37 17.5L24 24L11 17.5L24 11Z" fill="#ffffff" />
            <path d="M16 22.5V29.5C16 32 19.6 34.5 24 34.5C28.4 34.5 32 32 32 29.5V22.5L24 26.5L16 22.5Z" fill="#E0F2FE" />
            <path d="M35 19V28.5" stroke="#FDE047" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="35" cy="30.5" r="2.2" fill="#FDE047" />
          </svg>
        );
      case 'instructional-design':
        // Chalkboard & Spark — Teal Emerald
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-id" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#0F766E" />
                <stop offset="1" stopColor="#34D399" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-id)" />
            <rect x="10" y="13" width="28" height="19" rx="3.5" fill="#ffffff" fillOpacity="0.95" />
            <path d="M15 19H25M15 24H22" stroke="#0F766E" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="30.5" cy="22.5" r="4" fill="#F59E0B" />
            <path d="M24 32V37M18 37H30" stroke="#A7F3D0" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        );
      case 'courseware-design':
        // Layered Presentation Deck — Warm Amber / Coral
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-cd" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#EA580C" />
                <stop offset="1" stopColor="#FBBF24" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-cd)" />
            <rect x="13" y="11" width="24" height="17" rx="3" fill="#ffffff" fillOpacity="0.35" />
            <rect x="10" y="15" width="26" height="19" rx="3.5" fill="#ffffff" />
            <path d="M21 20.5L28 24.5L21 28.5V20.5Z" fill="#EA580C" />
            <circle cx="36" cy="34" r="4.5" fill="#FEF08A" />
          </svg>
        );
      case 'research-grant':
        // Academic Prism & Discovery Star — Deep Violet Indigo
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-rg" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#4F46E5" />
                <stop offset="1" stopColor="#A855F7" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-rg)" />
            <circle cx="24" cy="24" r="14" fill="#ffffff" fillOpacity="0.14" />
            <path d="M20 12H28V18L34 31C34.8 32.8 33.5 35 31.5 35H16.5C14.5 35 13.2 32.8 14 31L20 18V12Z" fill="#ffffff" />
            <path d="M17.5 27H30.5L32.2 31.5C32.4 32.2 31.9 33 31.1 33H16.9C16.1 33 15.6 32.2 15.8 31.5L17.5 27Z" fill="#818CF8" />
            <circle cx="22" cy="24" r="1.6" fill="#4F46E5" />
            <circle cx="26.5" cy="22" r="1.2" fill="#A855F7" />
          </svg>
        );
      case 'official-writing':
        // Red-header Official Document & Seal — Crimson Slate
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-ow" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#B91C1C" />
                <stop offset="1" stopColor="#F97316" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-ow)" />
            <rect x="13" y="10" width="22" height="28" rx="3.5" fill="#ffffff" />
            <rect x="17" y="14.5" width="14" height="2.4" rx="1.2" fill="#DC2626" />
            <path d="M17 21H31M17 25.5H27M17 30H24" stroke="#64748B" strokeWidth="2" strokeLinecap="round" />
            <circle cx="30" cy="30" r="4.2" fill="#EF4444" fillOpacity="0.2" stroke="#DC2626" strokeWidth="1.6" />
          </svg>
        );
      case 'speechwriting':
        // Stage Mic & Sound Waves — Rose Magenta
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-sw" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#BE185D" />
                <stop offset="1" stopColor="#FB7185" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-sw)" />
            <rect x="19" y="10" width="10" height="17" rx="5" fill="#ffffff" />
            <path d="M14 23C14 28.5 18.5 33 24 33C29.5 33 34 28.5 34 23" stroke="#FFE4E6" strokeWidth="2.6" strokeLinecap="round" />
            <path d="M24 33V38M19 38H29" stroke="#ffffff" strokeWidth="2.6" strokeLinecap="round" />
            <circle cx="36" cy="14" r="2.2" fill="#FDE68A" />
          </svg>
        );
      case 'learning-coach':
        // Target & Path Compass — Fresh Sky Cyan
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-lc" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#0284C7" />
                <stop offset="1" stopColor="#2DD4BF" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-lc)" />
            <circle cx="24" cy="24" r="13" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="2.5" />
            <circle cx="24" cy="24" r="8" stroke="#ffffff" strokeWidth="2.5" />
            <circle cx="24" cy="24" r="3.2" fill="#FEF08A" />
            <path d="M26.5 21.5L35 13M31 13H35V17" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'material-reviewer':
        // Checklist Shield & Magnifier — Deep Plum Purple
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-mr" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#6D28D9" />
                <stop offset="1" stopColor="#EC4899" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-mr)" />
            <rect x="12" y="10" width="20" height="26" rx="3.5" fill="#ffffff" />
            <path d="M16 17H28M16 22H24M16 27H21" stroke="#A78BFA" strokeWidth="2.2" strokeLinecap="round" />
            <circle cx="31" cy="30" r="6.5" fill="#4C1D95" stroke="#ffffff" strokeWidth="2" />
            <path d="M28.5 30L30.2 31.8L33.8 28.2" stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'data-analyst':
        // Analytics Bars & Trend Line — Cobalt Ocean
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-da" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#1E3A8A" />
                <stop offset="1" stopColor="#3B82F6" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-da)" />
            <rect x="12" y="25" width="5.5" height="11" rx="2" fill="#93C5FD" />
            <rect x="21.2" y="19" width="5.5" height="17" rx="2" fill="#ffffff" />
            <rect x="30.5" y="13" width="5.5" height="23" rx="2" fill="#38BDF8" />
            <path d="M12 20L21 15L29 17L36 11" stroke="#FDE047" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'meeting-minutes':
        // Audio Notes & Action Check — Slate Cyan
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-mm" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#334155" />
                <stop offset="1" stopColor="#0EA5E9" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-mm)" />
            <rect x="11" y="11" width="26" height="26" rx="4" fill="#ffffff" fillOpacity="0.96" />
            <path d="M16 19V23M20 16V26M24 18V24M28 15V27M32 19V23" stroke="#0284C7" strokeWidth="2.2" strokeLinecap="round" />
            <path d="M16 32H32" stroke="#94A3B8" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        );
      case 'career-coach':
        // Briefcase & Rocket Spark — Emerald Lime
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-cc" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#15803D" />
                <stop offset="1" stopColor="#4ADE80" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-cc)" />
            <rect x="11" y="18" width="26" height="18" rx="4" fill="#ffffff" />
            <path d="M19 18V14.5C19 13.4 19.9 12.5 21 12.5H27C28.1 12.5 29 13.4 29 14.5V18" stroke="#DCFCE7" strokeWidth="2.6" />
            <path d="M11 25.5H37" stroke="#BBF7D0" strokeWidth="2" />
            <rect x="21.5" y="23" width="5" height="5" rx="1.5" fill="#16A34A" />
          </svg>
        );
      case 'teachcub-butler':
      default:
        // Friendly TeachCub Academic Butler Bot — Brand Sapphire
        return (
          <svg width={s} height={s} viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="g-tb" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#0F172A" />
                <stop offset="1" stopColor="#2563EB" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#g-tb)" />
            <rect x="11" y="15" width="26" height="20" rx="7" fill="#ffffff" />
            <rect x="15" y="19" width="18" height="10" rx="4" fill="#0F172A" />
            <circle cx="20.5" cy="24" r="2.2" fill="#38BDF8" />
            <circle cx="27.5" cy="24" r="2.2" fill="#38BDF8" />
            <path d="M24 10V15" stroke="#60A5FA" strokeWidth="2.5" strokeLinecap="round" />
            <circle cx="24" cy="9.5" r="2.3" fill="#93C5FD" />
          </svg>
        );
    }
  };

  return (
    <span
      className={`expert-svg-avatar ${className}`}
      style={{ width: s, height: s, borderRadius: r, display: 'inline-flex', flexShrink: 0, overflow: 'hidden' }}
      aria-hidden="true"
    >
      {renderArtwork()}
    </span>
  );
};

// ============================================================================
// Skills / Plugins / Connectors Logo & Category Mapping (WorkBuddy Card Style)
// ============================================================================

export type SkillCategoryKey =
  | 'all'
  | 'custom'
  | 'office'
  | 'academic'
  | 'review'
  | 'design'
  | 'efficiency';

export const SKILL_CATEGORIES: Array<{ key: SkillCategoryKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'custom', label: '我的技能' },
  { key: 'office', label: '办公文档' },
  { key: 'academic', label: '教研教学' },
  { key: 'review', label: '评审核验' },
  { key: 'design', label: '视觉与网页' },
  { key: 'efficiency', label: '效率与协同' }
];

export function getSkillCategory(skill: SkillDTO): Exclude<SkillCategoryKey, 'all'> {
  if (skill.source === 'user' || skill.source === 'linked') {
    return 'custom';
  }
  const s = skill.slug;
  if (
    [
      'docx',
      'pptx',
      'xlsx',
      'pdf',
      'doc-coauthoring',
      'internal-comms',
      'official-writing',
      'speechwriting',
      'meeting-minutes',
      'data-analysis-sop'
    ].includes(s)
  ) {
    return 'office';
  }
  if (
    [
      'teach',
      'to-questionnaire',
      'humanizer-chinese',
      'talent-plan',
      'instructional-design',
      'courseware-design',
      'research-grant',
      'learning-coach',
      'career-coach'
    ].includes(s)
  ) {
    return 'academic';
  }
  if (['grill-me', 'verification-before-completion', 'discernment-nudge', 'systematic-debugging', 'material-review'].includes(s)) {
    return 'review';
  }
  if (['canvas-design', 'theme-factory', 'frontend-design', 'web-artifacts-builder', 'webapp-testing'].includes(s)) {
    return 'design';
  }
  return 'efficiency';
}

interface SkillVisualMeta {
  glyph: string;
  bg: string;
  fg: string;
}

const SKILL_VISUALS: Record<string, SkillVisualMeta> = {
  docx: { glyph: 'W', bg: '#E7F6EC', fg: '#15803D' },
  xlsx: { glyph: 'E', bg: '#E8F0FE', fg: '#1D4ED8' },
  pptx: { glyph: 'P', bg: '#FEF3C7', fg: '#D97706' },
  pdf: { glyph: 'P', bg: '#DCFCE7', fg: '#047857' },
  'humanizer-chinese': { glyph: '去', bg: '#E6F9EE', fg: '#16A34A' },
  'to-questionnaire': { glyph: '问', bg: '#EEF2FF', fg: '#4338CA' },
  'grill-me': { glyph: '辩', bg: '#FCE7F3', fg: '#BE185D' },
  'verification-before-completion': { glyph: '验', bg: '#E0F2FE', fg: '#0369A1' },
  brainstorming: { glyph: '思', bg: '#FEF9C3', fg: '#A16207' },
  'doc-coauthoring': { glyph: '协', bg: '#EDE9FE', fg: '#6D28D9' },
  'internal-comms': { glyph: '报', bg: '#FFEDD5', fg: '#C2410C' },
  'discernment-nudge': { glyph: '核', bg: '#F3E8FF', fg: '#7E22CE' },
  teach: { glyph: '教', bg: '#CCFBF1', fg: '#0F766E' },
  'canvas-design': { glyph: '画', bg: '#FFE4E6', fg: '#E11D48' },
  'theme-factory': { glyph: '色', bg: '#FAE8FF', fg: '#A21CAF' },
  'frontend-design': { glyph: '设', bg: '#D1FAE5', fg: '#059669' },
  'web-artifacts-builder': { glyph: '页', bg: '#DBEAFE', fg: '#2563EB' },
  'webapp-testing': { glyph: '测', bg: '#E0E7FF', fg: '#3730A3' },
  'writing-plans': { glyph: '规', bg: '#F1F5F9', fg: '#334155' },
  'systematic-debugging': { glyph: '诊', bg: '#FEE2E2', fg: '#B91C1C' },
  'skill-creator': { glyph: '技', bg: '#FFE4E6', fg: '#DC2626' },
  'official-writing': { glyph: '公', bg: '#FEE2E2', fg: '#B91C1C' },
  speechwriting: { glyph: '讲', bg: '#FCE7F3', fg: '#BE185D' },
  'meeting-minutes': { glyph: '纪', bg: '#E2E8F0', fg: '#334155' },
  'data-analysis-sop': { glyph: '数', bg: '#FFEDD5', fg: '#C2410C' },
  'courseware-design': { glyph: '课', bg: '#EDE9FE', fg: '#6D28D9' },
  'material-review': { glyph: '审', bg: '#FEF3C7', fg: '#B45309' },
  'talent-plan': { glyph: '培', bg: '#DBEAFE', fg: '#1D4ED8' },
  'instructional-design': { glyph: '教', bg: '#CCFBF1', fg: '#0F766E' },
  'research-grant': { glyph: '题', bg: '#E0E7FF', fg: '#4338CA' },
  'learning-coach': { glyph: '学', bg: '#E0F2FE', fg: '#0369A1' },
  'career-coach': { glyph: '业', bg: '#F3E8FF', fg: '#7E22CE' }
};

export const SkillLogo: React.FC<{ skill: SkillDTO; size?: number }> = ({ skill, size = 44 }) => {
  const vis = SKILL_VISUALS[skill.slug] || {
    glyph: (skill.label || skill.name).slice(0, 1).toUpperCase(),
    bg: '#EEF2FF',
    fg: '#3730A3'
  };
  return (
    <span
      className="wb-skill-logo"
      style={
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.25),
          '--skill-bg': vis.bg,
          '--skill-fg': vis.fg,
          fontSize: Math.round(size * 0.44),
          fontWeight: 700,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          letterSpacing: '-0.02em'
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      {vis.glyph}
    </span>
  );
};
