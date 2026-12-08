import type { BotAvatarStyle } from './index.js';

export type BotAvatarShape = 'classic' | 'upright' | 'chubby' | 'tall' | 'bigear';
export type BotAvatarPalette =
  | 'brand'
  | 'indigo'
  | 'teal'
  | 'violet'
  | 'caramel'
  | 'slateorange'
  | 'moss'
  | 'cyan'
  | 'crimson'
  | 'forest'
  | 'plum'
  | 'slate'
  | 'sky'
  | 'berry';
export type BotAvatarExpression = 'pills' | 'wink' | 'happy' | 'focused' | 'dots' | 'look';
export type BotAvatarAccessory =
  | 'none'
  | 'glasses'
  | 'specs'
  | 'gradcap'
  | 'crown'
  | 'headphones'
  | 'beret'
  | 'goggles'
  | 'hairtuft'
  | 'tie';
export type BotAvatarProp =
  | 'none'
  | 'shield'
  | 'book'
  | 'slides'
  | 'star'
  | 'chart'
  | 'magnifier'
  | 'flask'
  | 'pen'
  | 'doc'
  | 'mic'
  | 'note'
  | 'spark'
  | 'briefcase';

export interface BotAvatarConfig {
  shape: BotAvatarShape;
  palette: BotAvatarPalette;
  expr: BotAvatarExpression;
  acc: BotAvatarAccessory;
  prop: BotAvatarProp;
}

export const BOT_AVATAR_SHAPES: ReadonlyArray<{ id: BotAvatarShape; label: string }> = [
  { id: 'classic', label: '经典微斜' },
  { id: 'upright', label: '端庄正坐' },
  { id: 'chubby', label: '左歪团子' },
  { id: 'tall', label: '锐气修长' },
  { id: 'bigear', label: '大耳机灵' }
];

export const BOT_AVATAR_PALETTES: ReadonlyArray<{
  id: BotAvatarPalette;
  label: string;
  fur: string;
  bg: readonly [string, string];
  accent: string;
  styleKey: BotAvatarStyle;
}> = [
  { id: 'brand', label: '奶油香蕉', fur: '#181513', bg: ['#FCE068', '#EEBC2F'], accent: '#F2C238', styleKey: 'bot-blue' },
  { id: 'indigo', label: '靛海蓝', fur: '#2B3D96', bg: ['#EDF0FF', '#DDE4FF'], accent: '#5B6EF5', styleKey: 'shield-indigo' },
  { id: 'teal', label: '翠松青', fur: '#136B5E', bg: ['#E2F8F3', '#C9F1E7'], accent: '#1CB89B', styleKey: 'book-teal' },
  { id: 'violet', label: '葡萄紫', fur: '#5B3DC9', bg: ['#F2EDFF', '#E5DCFF'], accent: '#8F73F5', styleKey: 'slide-violet' },
  { id: 'caramel', label: '焦糖棕', fur: '#6A4322', bg: ['#FFF5DE', '#FDE8BD'], accent: '#F2A922', styleKey: 'star-amber' },
  { id: 'slateorange', label: '曜石橘', fur: '#24364A', bg: ['#FFF0E3', '#FFE0C4'], accent: '#F27B35', styleKey: 'chart-orange' },
  { id: 'moss', label: '苔藓绿', fur: '#2D5526', bg: ['#EFF9DC', '#DEF2BC'], accent: '#83B82A', styleKey: 'search-lime' },
  { id: 'cyan', label: '深海青', fur: '#145D73', bg: ['#E4F8FD', '#CBEFFB'], accent: '#1FAAD1', styleKey: 'flask-cyan' },
  { id: 'crimson', label: '绯红陶', fur: '#972E3D', bg: ['#FFECEF', '#FFD8DE'], accent: '#E85368', styleKey: 'pen-coral' },
  { id: 'forest', label: '森林墨绿', fur: '#1C4E3E', bg: ['#E5F7EE', '#CEEFE0'], accent: '#28A878', styleKey: 'doc-emerald' },
  { id: 'plum', label: '梅子玫红', fur: '#8A2856', bg: ['#FFECF4', '#FFD6E7'], accent: '#E34E8D', styleKey: 'mic-rose' },
  { id: 'slate', label: '岩板灰蓝', fur: '#334155', bg: ['#EDF2F8', '#DCE5F0'], accent: '#64748B', styleKey: 'note-slate' },
  { id: 'sky', label: '晴空海蓝', fur: '#1B5DA4', bg: ['#E6F3FF', '#CFE6FF'], accent: '#3392F2', styleKey: 'grad-sky' },
  { id: 'berry', label: '树莓紫红', fur: '#7A2C66', bg: ['#FDECF7', '#F9D8EE'], accent: '#C94CA8', styleKey: 'brief-pink' }
];

export const BOT_AVATAR_EXPRESSIONS: ReadonlyArray<{ id: BotAvatarExpression; label: string }> = [
  { id: 'pills', label: '经典胶囊' },
  { id: 'wink', label: '俏皮眨眼' },
  { id: 'happy', label: '弯眼笑' },
  { id: 'focused', label: '专注眉眼' },
  { id: 'dots', label: '圆豆眼' },
  { id: 'look', label: '侧目思考' }
];

export const BOT_AVATAR_ACCESSORIES: ReadonlyArray<{ id: BotAvatarAccessory; label: string }> = [
  { id: 'none', label: '纯净无饰' },
  { id: 'glasses', label: '圆框眼镜' },
  { id: 'specs', label: '方形镜框' },
  { id: 'gradcap', label: '学位帽' },
  { id: 'crown', label: '小皇冠' },
  { id: 'headphones', label: '监听耳机' },
  { id: 'beret', label: '贝雷帽' },
  { id: 'goggles', label: '护目镜' },
  { id: 'hairtuft', label: '俏皮呆毛' },
  { id: 'tie', label: '小领结' }
];

export const BOT_AVATAR_PROPS: ReadonlyArray<{ id: BotAvatarProp; label: string }> = [
  { id: 'none', label: '无道具' },
  { id: 'shield', label: '方案盾牌' },
  { id: 'book', label: '翻开教案' },
  { id: 'slides', label: '课件幻灯' },
  { id: 'star', label: '质检星章' },
  { id: 'chart', label: '柱状图表' },
  { id: 'magnifier', label: '放大镜' },
  { id: 'flask', label: '实验烧瓶' },
  { id: 'pen', label: '钢笔尖' },
  { id: 'doc', label: '红章公文' },
  { id: 'mic', label: '话筒' },
  { id: 'note', label: '待办便签' },
  { id: 'spark', label: '灵感星芒' },
  { id: 'briefcase', label: '公文包' }
];

export const BOT_STYLE_DEFAULT_CONFIGS: Record<BotAvatarStyle, BotAvatarConfig> = {
  'bot-blue': { shape: 'classic', palette: 'brand', expr: 'pills', acc: 'none', prop: 'none' },
  'shield-indigo': { shape: 'upright', palette: 'indigo', expr: 'focused', acc: 'tie', prop: 'shield' },
  'book-teal': { shape: 'chubby', palette: 'teal', expr: 'happy', acc: 'hairtuft', prop: 'book' },
  'slide-violet': { shape: 'classic', palette: 'violet', expr: 'wink', acc: 'beret', prop: 'slides' },
  'star-amber': { shape: 'upright', palette: 'caramel', expr: 'focused', acc: 'crown', prop: 'star' },
  'chart-orange': { shape: 'tall', palette: 'slateorange', expr: 'pills', acc: 'specs', prop: 'chart' },
  'search-lime': { shape: 'tall', palette: 'moss', expr: 'wink', acc: 'none', prop: 'magnifier' },
  'flask-cyan': { shape: 'tall', palette: 'cyan', expr: 'look', acc: 'goggles', prop: 'flask' },
  'pen-coral': { shape: 'classic', palette: 'crimson', expr: 'pills', acc: 'glasses', prop: 'pen' },
  'doc-emerald': { shape: 'upright', palette: 'forest', expr: 'focused', acc: 'none', prop: 'doc' },
  'mic-rose': { shape: 'bigear', palette: 'plum', expr: 'happy', acc: 'headphones', prop: 'mic' },
  'note-slate': { shape: 'bigear', palette: 'slate', expr: 'dots', acc: 'none', prop: 'note' },
  'grad-sky': { shape: 'chubby', palette: 'sky', expr: 'dots', acc: 'gradcap', prop: 'spark' },
  'brief-pink': { shape: 'upright', palette: 'berry', expr: 'pills', acc: 'tie', prop: 'briefcase' }
};

const VALID_SHAPES = new Set<string>(BOT_AVATAR_SHAPES.map((x) => x.id));
const VALID_PALETTES = new Set<string>(BOT_AVATAR_PALETTES.map((x) => x.id));
const VALID_EXPRS = new Set<string>(BOT_AVATAR_EXPRESSIONS.map((x) => x.id));
const VALID_ACCS = new Set<string>(BOT_AVATAR_ACCESSORIES.map((x) => x.id));
const VALID_PROPS = new Set<string>(BOT_AVATAR_PROPS.map((x) => x.id));

export function normalizeBotAvatarConfig(input: unknown): BotAvatarConfig | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  if (
    typeof raw.shape === 'string' &&
    VALID_SHAPES.has(raw.shape) &&
    typeof raw.palette === 'string' &&
    VALID_PALETTES.has(raw.palette) &&
    typeof raw.expr === 'string' &&
    VALID_EXPRS.has(raw.expr) &&
    typeof raw.acc === 'string' &&
    VALID_ACCS.has(raw.acc) &&
    typeof raw.prop === 'string' &&
    VALID_PROPS.has(raw.prop)
  ) {
    return {
      shape: raw.shape as BotAvatarShape,
      palette: raw.palette as BotAvatarPalette,
      expr: raw.expr as BotAvatarExpression,
      acc: raw.acc as BotAvatarAccessory,
      prop: raw.prop as BotAvatarProp
    };
  }
  return undefined;
}

export function paletteToAvatarStyle(palette: BotAvatarPalette): BotAvatarStyle {
  return BOT_AVATAR_PALETTES.find((p) => p.id === palette)?.styleKey || 'pen-coral';
}

export function resolveBotAvatarConfig(
  styleKey: BotAvatarStyle = 'bot-blue',
  avatarConfig?: Partial<BotAvatarConfig> | null,
  isCoordinator = false
): BotAvatarConfig {
  const base = isCoordinator
    ? BOT_STYLE_DEFAULT_CONFIGS['bot-blue']
    : BOT_STYLE_DEFAULT_CONFIGS[styleKey] || BOT_STYLE_DEFAULT_CONFIGS['bot-blue'];
  if (!avatarConfig) return { ...base };
  return {
    shape: avatarConfig.shape && VALID_SHAPES.has(avatarConfig.shape) ? avatarConfig.shape : base.shape,
    palette: avatarConfig.palette && VALID_PALETTES.has(avatarConfig.palette) ? avatarConfig.palette : base.palette,
    expr: avatarConfig.expr && VALID_EXPRS.has(avatarConfig.expr) ? avatarConfig.expr : base.expr,
    acc: avatarConfig.acc && VALID_ACCS.has(avatarConfig.acc) ? avatarConfig.acc : base.acc,
    prop: avatarConfig.prop && VALID_PROPS.has(avatarConfig.prop) ? avatarConfig.prop : base.prop
  };
}

const AVATAR_MATCH_RULES: ReadonlyArray<{
  pattern: RegExp;
  style: BotAvatarStyle;
  config: BotAvatarConfig;
}> = [
  {
    pattern: /高数|数学|作业|错题|学习|辅导|答疑|考研|学业|助教|测验|学生/,
    style: 'grad-sky',
    config: { shape: 'chubby', palette: 'sky', expr: 'dots', acc: 'gradcap', prop: 'spark' }
  },
  {
    pattern: /安全|巡检|审核|质检|合规|规范|把关|审查|检查|风控/,
    style: 'star-amber',
    config: { shape: 'upright', palette: 'caramel', expr: 'focused', acc: 'crown', prop: 'shield' }
  },
  {
    pattern: /标书|招标|投标|废标|中标|采购文件|偏离表/,
    style: 'pen-coral',
    config: { shape: 'upright', palette: 'crimson', expr: 'focused', acc: 'specs', prop: 'shield' }
  },
  {
    pattern: /法务|合同|律师|协议|违约|条款|侵权|诉讼|保密协议|\bnda\b/i,
    style: 'mic-rose',
    config: { shape: 'upright', palette: 'plum', expr: 'focused', acc: 'tie', prop: 'doc' }
  },
  {
    pattern: /记账|对账|报税|税务|发票|财务|做账|流水|应收|应付|预算|报销|经费/,
    style: 'doc-emerald',
    config: { shape: 'chubby', palette: 'forest', expr: 'happy', acc: 'glasses', prop: 'chart' }
  },
  {
    pattern: /统计|数据|报表|分析|指标|成绩|excel|csv/i,
    style: 'chart-orange',
    config: { shape: 'tall', palette: 'slateorange', expr: 'pills', acc: 'specs', prop: 'chart' }
  },
  {
    pattern: /文献|综述|检索|顶刊|论文|引文|调研|查资料/,
    style: 'search-lime',
    config: { shape: 'tall', palette: 'moss', expr: 'wink', acc: 'none', prop: 'magnifier' }
  },
  {
    pattern: /实验|课题|申报|基金|科研|实验室|立项/,
    style: 'flask-cyan',
    config: { shape: 'tall', palette: 'cyan', expr: 'look', acc: 'goggles', prop: 'flask' }
  },
  {
    pattern: /发言|致辞|口播|播报|演讲|主持|新闻/,
    style: 'mic-rose',
    config: { shape: 'bigear', palette: 'plum', expr: 'happy', acc: 'headphones', prop: 'mic' }
  },
  {
    pattern: /会议|例会|纪要|待办|提醒|督办|日程/,
    style: 'note-slate',
    config: { shape: 'bigear', palette: 'slate', expr: 'dots', acc: 'none', prop: 'note' }
  },
  {
    pattern: /教案|授课|备课|教学|讲义|课堂/,
    style: 'book-teal',
    config: { shape: 'chubby', palette: 'teal', expr: 'happy', acc: 'hairtuft', prop: 'book' }
  },
  {
    pattern: /研发|代码|脚本|电脑|排障|修电脑|运维|程序|报错|\bbug\b|\bprd\b|接口/i,
    style: 'note-slate',
    config: { shape: 'tall', palette: 'slate', expr: 'focused', acc: 'headphones', prop: 'spark' }
  },
  {
    pattern: /网页|前端|html|看板|交互|原型|网站|专题页|小程序|工具/i,
    style: 'flask-cyan',
    config: { shape: 'bigear', palette: 'cyan', expr: 'wink', acc: 'goggles', prop: 'spark' }
  },
  {
    pattern: /课件|ppt|演示|设计|海报|视觉|幻灯/i,
    style: 'slide-violet',
    config: { shape: 'classic', palette: 'violet', expr: 'wink', acc: 'beret', prop: 'slides' }
  },
  {
    pattern: /人培|培养方案|专业建设|评估|认证/,
    style: 'shield-indigo',
    config: { shape: 'upright', palette: 'indigo', expr: 'focused', acc: 'tie', prop: 'shield' }
  },
  {
    pattern: /写作|润色|撰稿|文稿|翻译|修改/,
    style: 'pen-coral',
    config: { shape: 'classic', palette: 'crimson', expr: 'pills', acc: 'glasses', prop: 'pen' }
  },
  {
    pattern: /公文|通知|函件|请示|行政|秘书|制度/,
    style: 'doc-emerald',
    config: { shape: 'upright', palette: 'forest', expr: 'focused', acc: 'none', prop: 'doc' }
  },
  {
    pattern: /就业|求职|简历|面试|职业|生涯|招聘/,
    style: 'brief-pink',
    config: { shape: 'upright', palette: 'berry', expr: 'pills', acc: 'tie', prop: 'briefcase' }
  }
];

export function synthesizeBotAvatarFromText(text: string): {
  avatarStyle: BotAvatarStyle;
  avatarConfig: BotAvatarConfig;
} {
  const s = (text || '').trim();
  for (const rule of AVATAR_MATCH_RULES) {
    if (rule.pattern.test(s)) {
      return { avatarStyle: rule.style, avatarConfig: { ...rule.config } };
    }
  }
  let h = 0;
  for (let i = 0; i < s.length; i += 1) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  const abs = Math.abs(h);
  const nonBrandPalettes = BOT_AVATAR_PALETTES.slice(1);
  const pal = nonBrandPalettes[abs % nonBrandPalettes.length];
  const nonEmptyProps = BOT_AVATAR_PROPS.slice(1);
  return {
    avatarStyle: pal.styleKey,
    avatarConfig: {
      shape: BOT_AVATAR_SHAPES[(abs >> 2) % BOT_AVATAR_SHAPES.length].id,
      palette: pal.id,
      expr: BOT_AVATAR_EXPRESSIONS[(abs >> 4) % BOT_AVATAR_EXPRESSIONS.length].id,
      acc: BOT_AVATAR_ACCESSORIES[(abs >> 6) % BOT_AVATAR_ACCESSORIES.length].id,
      prop: nonEmptyProps[(abs >> 8) % nonEmptyProps.length].id
    }
  };
}
