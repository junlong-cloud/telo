import type { BotDTO, BotNoteDTO, BotNoteKind, ChannelAttachmentDTO, CreateBotRequest, SkillDTO, UserDTO } from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';
import { getSkillDetailForUser, listSkillsForUser } from './catalog.js';
import { getUserSettings, resolveProviderForModel } from './settings.js';

interface BotNoteRow {
  id: string;
  tenant_id: string;
  user_id: string;
  bot_id: string;
  kind: string;
  content: string;
  source_quote: string;
  created_at: string;
  updated_at: string;
}

const VALID_NOTE_KINDS = new Set<BotNoteKind>(['rule', 'lesson', 'background']);
const MAX_NOTES_PER_BOT = 40;

function normalizeNoteKind(raw?: string): BotNoteKind {
  const token = String(raw || '').trim().toLowerCase();
  if (token === 'lesson' || token === '教训' || token === '踩坑') return 'lesson';
  if (token === 'background' || token === '背景' || token === '前提' || token === '口径') return 'background';
  return 'rule';
}

function normalizeNoteText(raw: string, maxLen = 220): string {
  const clean = String(raw || '')
    .replace(/^[-*•\d.)、]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function dedupeKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[，。！？、；：""''（）()【】\[\]\s.,!?;:'"-]+/g, '')
    .trim();
}

function mapBotNoteRow(r: BotNoteRow): BotNoteDTO {
  return {
    id: r.id,
    botId: r.bot_id,
    kind: VALID_NOTE_KINDS.has(r.kind as BotNoteKind) ? (r.kind as BotNoteKind) : 'rule',
    content: r.content,
    sourceQuote: r.source_quote || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

// ============================================================================
// 1. Per-Bot Persistent Notes (Mira 备忘 + Orca MEMORY.md 融合版)
// ============================================================================

export function listBotNotesForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  botId: string
): BotNoteDTO[] {
  const rows = appDb.db
    .prepare(
      `SELECT id, tenant_id, user_id, bot_id, kind, content, source_quote, created_at, updated_at
       FROM bot_notes
       WHERE tenant_id = ? AND user_id = ? AND bot_id = ?
       ORDER BY CASE kind WHEN 'rule' THEN 0 WHEN 'lesson' THEN 1 ELSE 2 END, updated_at DESC
       LIMIT ?`
    )
    .all(tenantId, userId, botId, MAX_NOTES_PER_BOT) as unknown as BotNoteRow[];
  return rows.map(mapBotNoteRow);
}

export function upsertBotNoteForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  botId: string,
  input: { kind?: string; content: string; sourceQuote?: string }
): { note: BotNoteDTO; created: boolean } {
  const kind = normalizeNoteKind(input.kind);
  const content = normalizeNoteText(input.content, 220);
  if (!content || content.length < 3) {
    throw new Error('备忘内容太短，请写清具体的规矩、教训或背景事实');
  }
  const sourceQuote = normalizeNoteText(input.sourceQuote || '', 180);
  const targetKey = dedupeKey(content);
  const now = new Date().toISOString();

  const existing = listBotNotesForUser(appDb, tenantId, userId, botId);
  const matched = existing.find(
    (n) => n.kind === kind && (dedupeKey(n.content) === targetKey || dedupeKey(n.content).includes(targetKey) || targetKey.includes(dedupeKey(n.content)))
  );

  if (matched) {
    // Keep the richer / newer phrasing
    const nextContent = content.length >= matched.content.length ? content : matched.content;
    const nextQuote = sourceQuote || matched.sourceQuote;
    appDb.db
      .prepare('UPDATE bot_notes SET content = ?, source_quote = ?, updated_at = ? WHERE id = ?')
      .run(nextContent, nextQuote, now, matched.id);
    return {
      note: { ...matched, content: nextContent, sourceQuote: nextQuote, updatedAt: now },
      created: false
    };
  }

  const id = newId('bn');
  appDb.db
    .prepare(
      `INSERT INTO bot_notes (id, tenant_id, user_id, bot_id, kind, content, source_quote, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, tenantId, userId, botId, kind, content, sourceQuote, now, now);

  // Trim oldest overflow entries cleanly beyond cap
  if (existing.length >= MAX_NOTES_PER_BOT) {
    const stale = appDb.db
      .prepare(
        `SELECT id FROM bot_notes
         WHERE tenant_id = ? AND user_id = ? AND bot_id = ?
         ORDER BY updated_at DESC
         LIMIT -1 OFFSET ?`
      )
      .all(tenantId, userId, botId, MAX_NOTES_PER_BOT) as Array<{ id: string }>;
    for (const row of stale) {
      appDb.db.prepare('DELETE FROM bot_notes WHERE id = ?').run(row.id);
    }
  }

  return {
    note: { id, botId, kind, content, sourceQuote, createdAt: now, updatedAt: now },
    created: true
  };
}

export function deleteBotNoteForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  botId: string,
  noteId: string
): boolean {
  const res = appDb.db
    .prepare('DELETE FROM bot_notes WHERE id = ? AND tenant_id = ? AND user_id = ? AND bot_id = ?')
    .run(noteId, tenantId, userId, botId);
  return Number(res.changes || 0) > 0;
}

export function formatBotNotesPromptBlock(notes: BotNoteDTO[], botName: string): string {
  if (!notes || notes.length === 0) return '';
  const rules = notes.filter((n) => n.kind === 'rule').slice(0, 12);
  const lessons = notes.filter((n) => n.kind === 'lesson').slice(0, 10);
  const backgrounds = notes.filter((n) => n.kind === 'background').slice(0, 12);
  const sections: string[] = [
    `## 「${botName}」专属岗位备忘（以下为你本人沉淀的长期规矩、教训与已确认背景，开工必先对照；背景里已有的口径绝不重复追问）`
  ];
  if (rules.length > 0) {
    sections.push(`### 工作规矩（必须严格遵守）\n${rules.map((n) => `- ${n.content}`).join('\n')}`);
  }
  if (lessons.length > 0) {
    sections.push(`### 历史踩坑教训（严禁再犯）\n${lessons.map((n) => `- ${n.content}`).join('\n')}`);
  }
  if (backgrounds.length > 0) {
    sections.push(`### 已确认业务背景（直接复用，免重复追问）\n${backgrounds.map((n) => `- ${n.content}`).join('\n')}`);
  }
  const joined = sections.join('\n\n');
  return joined.length > 2200 ? `${joined.slice(0, 2180)}\n…` : joined;
}

/**
 * Deterministic safety net for low-cost models:
 * When the user gives a standing correction/preference in chat (e.g. "下次提前问好关键问题再行动",
 * "以后查政策先问省份和年份", "记住不要再生成临时文件"), capture it reliably even if a fast model forgets to call save_bot_note.
 */
export function extractUserCorrectionNote(
  rawUserContent: string
): { kind: BotNoteKind; content: string; sourceQuote: string } | null {
  const text = String(rawUserContent || '').replace(/\r\n/g, '\n').trim();
  if (!text || text.length < 6 || text.length > 600) return null;

  // Strip @mentions cleanly for clause extraction while preserving original quote
  const stripped = text.replace(/@[\u4e00-\u9fa5A-Za-z0-9_.-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!stripped) return null;

  // Look for explicit standing rule / correction cues
  const cuePatterns: Array<{ re: RegExp; kind: BotNoteKind }> = [
    {
      re: /(?:下次|以后|今后|往后|从现在开始|每次|凡是|一律)(?:都|请|要|先|必须|务必|记住|别|不要|千万)?[^。！？\n]{4,95}/,
      kind: 'lesson'
    },
    {
      re: /(?:记住|请记住|记下来|记进备忘|立个规矩)[：:，,\s]*([^。！？\n]{5,95})/,
      kind: 'rule'
    },
    {
      re: /(?:不要再|别再|千万别|严禁|切忌)[^。！？\n]{4,95}/,
      kind: 'lesson'
    },
    {
      re: /(?:默认按|默认使用|固定口径|以后默认)[^。！？\n]{4,95}/,
      kind: 'background'
    }
  ];

  for (const { re, kind } of cuePatterns) {
    const m = re.exec(stripped);
    if (!m) continue;
    const candidate = normalizeNoteText(m[1] || m[0], 140);
    // Ignore pure questions or trivial meta chat
    if (!candidate || candidate.length < 6) continue;
    if (/[？?]$/.test(candidate)) continue;
    if (/^(?:下次再说|以后再说|下次吧|以后吧)$/.test(candidate)) continue;
    return {
      kind,
      content: candidate,
      sourceQuote: normalizeNoteText(text, 160)
    };
  }

  return null;
}

// ============================================================================
// 2. Pre-Flight Prerequisite & Done-Means Gate (Mira `needs` + Orca `done-means`)
// ============================================================================

export function buildPremisesGateSection(bot: BotDTO, isInteractive: boolean): string {
  const parts: string[] = [];
  const premises = String(bot.requiredPremises || '').trim();
  const doneMeans = String(bot.doneMeans || '').trim();

  if (premises) {
    if (isInteractive) {
      parts.push(
        `## 开工前硬门禁（动手前 3 秒必查）\n` +
          `- 本岗位核心前提：${premises}\n` +
          `- 判定规则：先检查本轮用户输入、项目文件、知识库片段与上方岗位备忘——**已有就不问，直接开工**；如果缺了会直接导致结论/口径跑偏的关键前提，**严禁蒙头乱搜乱写**，立刻先调用 \`ask_clarification\` 一次性问齐（最多 3 题，给出常见选项与推荐项），等用户点选后再执行，并顺手用 \`save_bot_note\` 把长期背景记下来。`
      );
    } else {
      parts.push(
        `## 开工前提核对\n- 本岗位核心前提：${premises}\n- 当前为非交互通道，先从项目/知识库/备忘提取前提；确实缺失的字段用合理默认口径推进并在成品中明确标注【待补充】。`
      );
    }
  }

  if (doneMeans) {
    parts.push(
      `## 完工验收标准（做到全部满足才准交差）\n` +
        `- ${doneMeans}\n` +
        `- 若涉及数字汇总、跨表核对、学时学分合计或结构化数据清洗，**优先调用 \`run_project_script\`（Node.js 内置 \`xlsx\` 库）跑代码算准并打印核对结果**，绝不靠心算估算。`
    );
  }

  return parts.join('\n\n');
}

// ============================================================================
// 3. Deterministic Intent -> Compact Skill Pre-Injection (for Low-Cost Models!)
// ============================================================================

interface SkillTriggerRule {
  slug: string;
  patterns: RegExp[];
  boost?: number;
}

const SKILL_TRIGGER_RULES: SkillTriggerRule[] = [
  { slug: 'talent-plan', patterns: [/人才培养方案|培养方案|专业方案|毕业要求|课程体系|学分.*学时|学时.*学分|实践.*占比/i], boost: 6 },
  { slug: 'instructional-design', patterns: [/教案|教学设计|理实一体|授课计划|单元设计|课堂环节|课时分配|教学大纲/i], boost: 6 },
  { slug: 'official-writing', patterns: [/公文|通知|请示|批复|函|红头|正式报告|工作方案|管理办法|制度/i], boost: 5 },
  { slug: 'meeting-minutes', patterns: [/会议纪要|纪要|转写稿|会议记录|待办表|三要素/i], boost: 6 },
  { slug: 'speechwriting', patterns: [/发言稿|致辞|演讲稿|口播|主持词|讲话稿|开幕辞|闭幕辞/i], boost: 6 },
  { slug: 'research-grant', patterns: [/申报书|课题|教改|立项|科研项目|基金申请|文献综述|国标引文|GB\/T\s*7714/i], boost: 6 },
  { slug: 'material-review', patterns: [/审核|审校|红队|挑刺|评审|评分表|自评|查漏|勾稽|合规检查|把关/i], boost: 5 },
  { slug: 'data-analysis-sop', patterns: [/数据分析|统计|报到率|成绩分布|经费|对账|均值|汇总表|问卷统计|体检/i], boost: 5 },
  { slug: 'xlsx', patterns: [/excel|\.xlsx|\.csv|电子表格|建表|公式|多sheet|工作簿/i], boost: 4 },
  { slug: 'courseware-design', patterns: [/课件|ppt|pptx|幻灯片|汇报演示|答辩|路演|减页/i], boost: 6 },
  { slug: 'pptx', patterns: [/\.pptx|制作\s*ppt|生成\s*ppt|修改\s*ppt|演示文稿/i], boost: 5 },
  { slug: 'docx', patterns: [/\.docx|导出\s*word|word\s*版|成稿导出/i], boost: 3 },
  { slug: 'frontend-design', patterns: [/网页|html|专题页|海报页|数据看板|交互页|表单页|门户/i], boost: 5 },
  { slug: 'humanizer-chinese', patterns: [/润色|去\s*ai\s*味|改写|降重|自然一点|像人写的/i], boost: 5 },
  { slug: 'learning-coach', patterns: [/备考|考研|期末复习|复习计划|学习计划|周任务包|刷题/i], boost: 6 },
  { slug: 'career-coach', patterns: [/简历|求职|校招|考公|面试|岗位\s*jd|自我介绍/i], boost: 6 },
  { slug: 'pdf', patterns: [/\.pdf|pdf\s*文件|解析\s*pdf/i], boost: 4 },
  { slug: 'to-questionnaire', patterns: [/问卷|调研表|量表|满意度调查/i], boost: 5 },
  { slug: 'pm-write-spec', patterns: [/\bprd\b|需求文档|产品方案|功能设计|需求说明|写个需求|出个\s*prd|需求梳理/i], boost: 6 },
  { slug: 'pc-and-incident-fix', patterns: [/电脑.*(?:卡|慢|打不开|报错|死机|蓝屏|占满|满|连不上|断网)|端口.*占|代理.*(?:异常|连不上|打不开)|dns|网络故障|进程占|环境报错|服务挂|打不开网页|排查.*(?:故障|报错|电脑|网络|端口|磁盘)/i], boost: 7 },
  { slug: 'code-engineering', patterns: [/写(?:个|一段|一个)?(?:代码|脚本|程序|小工具|工具)|改(?:一下)?代码|修(?:复)?\s*bug|开发(?:一个)?(?:功能|脚本|程序|插件|工具)|python\s*脚本|node\s*脚本|自动化脚本|跑(?:一下)?(?:测试|构建)/i], boost: 6 },
  { slug: 'review-code', patterns: [/审(?:查|一下)?(?:代码|改动|\bpr\b|diff)|code\s*review|合之前.*看|代码有没有坑|看(?:看|一下)这段代码/i], boost: 6 },
  { slug: 'review-security', patterns: [/安全(?:检查|排查|审计|漏洞)|密钥.*泄露|越权|sql\s*注入|路径穿越|依赖漏洞/i], boost: 6 },
  { slug: 'review-acceptance', patterns: [/上线前验收|交付前验收|帮我验收|能上线了吗|能发版了吗|照需求核一遍/i], boost: 6 },
  { slug: 'systematic-debugging', patterns: [/报错|异常|崩溃|闪退|traceback|stack\s*trace|exit\s*code|复现\s*bug|定位根因/i], boost: 4 },
  { slug: 'bid-rfp-breakdown', patterns: [/拆(?:解)?[^\n。]{0,10}招标|招标文件|采购公告|评标办法|评分细则|可投性|偏离表|实质性条款|控标/i], boost: 7 },
  { slug: 'bid-proposal-drafting', patterns: [/写[^\n。]{0,8}标书|起草[^\n。]{0,8}(?:标书|投标)|投标文件|标书技术方案|商务响应|评分点响应|应标方案/i], boost: 7 },
  { slug: 'bid-disqualification-audit', patterns: [/废标|终检[^\n。]{0,6}标书|交标前|查[^\n。]{0,8}标书|投标前核对|最高限价[^\n。]{0,8}核/i], boost: 7 },
  { slug: 'contract-risk-review', patterns: [/审(?:查|阅|一下)?[^\n。]{0,12}(?:合同|协议)|(?:合同|协议)[^\n。]{0,12}(?:风险|坑|审查|修订|条款|违约|把关)|校企合作协议|横向[^\n。]{0,6}合同|违约条款|保密协议|\bnda\b/i], boost: 7 },
  { slug: 'finance-bookkeeping-reconcile', patterns: [/记账|建账|对账|银行流水|发票[^\n。]{0,10}核对|收支台账|经费预算|报销[^\n。]{0,8}核对|应收应付/i], boost: 7 },
  { slug: 'finance-tax-budget-reminder', patterns: [/报税|纳税申报|增值税|个税|汇算清缴|工商年报|经费[^\n。]{0,10}(?:进度|关账|封账)|提醒[^\n。]{0,8}报税/i], boost: 7 },
  { slug: 'course-syllabus-handout', patterns: [/课程大纲|教学大纲|授课讲义|课程讲义|逐讲讲义|课程设计|写[^\n。]{0,8}讲义/i], boost: 7 },
  { slug: 'quiz-grading-review', patterns: [/建题库|出题|组卷|双向细目表|批改[^\n。]{0,10}(?:作业|试卷)|错题讲评|成绩统计/i], boost: 7 }
];

/**
 * Compress a SKILL.md into a crisp, high-signal executable SOP (headings + rules + checklists)
 * so low-cost models absorb every hard constraint without drowning in long prose.
 */
export function compactSkillGuideForPrompt(rawMd: string, maxChars = 1550): string {
  const withoutFrontmatter = String(rawMd || '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .trim();
  if (!withoutFrontmatter) return '';
  if (withoutFrontmatter.length <= maxChars) return withoutFrontmatter;

  const lines = withoutFrontmatter.split(/\r?\n/);
  const kept: string[] = [];
  let len = 0;
  let inCodeBlock = false;
  let skippedCodeLines = 0;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      if (!inCodeBlock && skippedCodeLines > 0) {
        skippedCodeLines = 0;
      }
      continue;
    }
    if (inCodeBlock) {
      skippedCodeLines++;
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') {
        kept.push('');
        len += 1;
      }
      continue;
    }
    // Prioritize headings, numbered/bullet steps, and short rule lines
    const isPriority =
      /^#{1,4}\s/.test(trimmed) ||
      /^[-*•]\s/.test(trimmed) ||
      /^\d+[.)、]\s/.test(trimmed) ||
      /红线|停点|严禁|必须|禁忌|交付|步骤|检查|口径|格式/.test(trimmed);

    const piece = trimmed.length > 180 && !isPriority ? `${trimmed.slice(0, 175)}…` : line;
    if (len + piece.length + 1 > maxChars) break;
    kept.push(piece);
    len += piece.length + 1;
  }

  const out = kept.join('\n').trim();
  return out.length < withoutFrontmatter.length ? `${out}\n（完整细节可按需调用 load_skill_guide 查看）` : out;
}

export interface AutoInjectedSkillResult {
  skills: SkillDTO[];
  promptBlock: string;
}

export function selectAutoInjectedSkills(opts: {
  appDb: AppDatabase;
  tenantId: string;
  userId: string;
  bot?: BotDTO | null;
  allEnabledSkills: SkillDTO[];
  userContent: string;
  extraContextBlock?: string;
  excludeSkillIds?: Set<string>;
  maxSkills?: number;
}): AutoInjectedSkillResult {
  const { appDb, tenantId, userId, bot, allEnabledSkills, userContent, extraContextBlock, excludeSkillIds } = opts;
  const maxSkills = opts.maxSkills ?? 2;
  const corpus = `${userContent}\n${(extraContextBlock || '').slice(0, 800)}`;

  // Skip auto-injection for trivial greetings or pure chitchat
  if (userContent.trim().length < 5 && !extraContextBlock) {
    return { skills: [], promptBlock: '' };
  }

  const botSkillSet = new Set((bot?.skillIds || []).map((s) => s.toLowerCase()));
  const scored: Array<{ skill: SkillDTO; score: number }> = [];

  for (const sk of allEnabledSkills) {
    if (excludeSkillIds?.has(sk.id) || excludeSkillIds?.has(sk.slug)) continue;
    // Skip meta/generic skills that add noise when not explicitly requested
    if (sk.slug === 'skill-creator' || sk.slug === 'brainstorming') continue;

    let score = 0;
    const rule = SKILL_TRIGGER_RULES.find((r) => r.slug === sk.slug);
    if (rule) {
      for (const re of rule.patterns) {
        if (re.test(corpus)) {
          score += rule.boost ?? 4;
          break;
        }
      }
    }

    // Domain skill match on bot's own primary skill when task is substantive
    const isBotOwned = botSkillSet.has(sk.id.toLowerCase()) || botSkillSet.has(sk.slug.toLowerCase());
    if (isBotOwned && score > 0) {
      score += 3;
    }

    // Also match direct skill label mention in user prompt
    if (sk.label && sk.label.length >= 3 && corpus.includes(sk.label)) {
      score += 5;
    }

    if (score >= 4) {
      scored.push({ skill: sk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, maxSkills).map((s) => s.skill);
  if (picked.length === 0) {
    return { skills: [], promptBlock: '' };
  }

  const blocks: string[] = [];
  const loadedSkills: SkillDTO[] = [];
  let totalBudget = 2700;

  for (const sk of picked) {
    if (totalBudget < 400) break;
    const detail = getSkillDetailForUser(appDb, tenantId, userId, sk.id);
    if (!detail?.skillMd) continue;
    const perLimit = Math.min(1550, totalBudget);
    const compact = compactSkillGuideForPrompt(detail.skillMd, perLimit);
    if (!compact) continue;
    blocks.push(`### 【自动载入规程】${sk.label}（${sk.id}）\n${compact}`);
    loadedSkills.push(sk);
    totalBudget -= compact.length;
  }

  if (blocks.length === 0) {
    return { skills: [], promptBlock: '' };
  }

  return {
    skills: loadedSkills,
    promptBlock:
      '## 本轮自动载入的核心作业规程（系统已按任务匹配，务必逐条落实，无需重复调用 load_skill_guide）\n\n' +
      blocks.join('\n\n')
  };
}

/**
 * Compact skill index tailored for low-cost models: keeps full description only for the bot's own
 * priority skills (not already auto-injected), and collapses other general skills into one compact line
 * so the system prompt stays sharp and high-signal.
 */
export function buildCompactSkillsSummary(
  orderedSkills: SkillDTO[],
  preferredSkillIds: string[],
  alreadyLoadedIds: Set<string>
): string {
  const prefSet = new Set(preferredSkillIds.map((s) => s.toLowerCase()));
  const primaryLines: string[] = [];
  const otherNames: string[] = [];

  for (const s of orderedSkills) {
    if (alreadyLoadedIds.has(s.id) || alreadyLoadedIds.has(s.slug)) continue;
    const isPref = prefSet.has(s.id.toLowerCase()) || prefSet.has(s.slug.toLowerCase());
    if (isPref) {
      primaryLines.push(`- ${s.label} (${s.id})：${s.desc.slice(0, 72)}`);
    } else {
      otherNames.push(`${s.label}(${s.id})`);
    }
  }

  const parts: string[] = [];
  if (primaryLines.length > 0) {
    parts.push(primaryLines.join('\n'));
  }
  if (otherNames.length > 0) {
    parts.push(`其他可按需用 load_skill_guide 读取的技能：${otherNames.join('、')}`);
  }
  return parts.join('\n');
}

// ============================================================================
// 4. Coordinator Post-Delegation Auto-Verification & Rework Gate
// ============================================================================

export interface DelegationQualityCheck {
  passed: boolean;
  issues: string[];
  reworkPrompt: string;
}

const DELIVERABLE_INTENT_RE =
  /(?:\.(?:docx|xlsx|pptx|html|csv|md|ics)\b|导出\s*(?:word|excel|ppt|表格|文档)|生成(?:文件|成稿|草稿|文档|表格|课件|网页|ppt|word|excel)|制作\s*(?:ppt|课件|网页|表格)|写一份.*(?:方案|报告|公文|纪要|教案|申报书))/i;

export function assessDelegationQuality(opts: {
  targetBot: BotDTO;
  taskText: string;
  doneMeans?: string;
  replyContent: string;
  attachments: ChannelAttachmentDTO[];
  validatorReport: string;
  toolErrorCount: number;
}): DelegationQualityCheck {
  const { targetBot, taskText, doneMeans, replyContent, attachments, validatorReport, toolErrorCount } = opts;
  const issues: string[] = [];
  const cleanReply = String(replyContent || '').trim();
  const combinedSpec = `${taskText}\n${doneMeans || ''}`;

  // 1. Validator failed without repair
  if (validatorReport && /提示需修订|失败|error|未通过/i.test(validatorReport) && !/通过/.test(validatorReport)) {
    issues.push(`离线质检未通过（${validatorReport.slice(0, 180)}），必须按报错逐项修平后重新校验`);
  }

  // 2. Deliverable file requested explicitly in user/task prompt, yet zero files were written/exported
  // (avoid triggering full rework when user only asked for text review/advice and reply is already substantive)
  const taskExplicitlyRequestsFile =
    /(?:导出|生成|输出|制作|写一份|落盘).{0,24}(?:\.docx|\.xlsx|\.pptx|Word|Excel|PPT|文档|表格|课件|报告|台账|对账表|方案)/i.test(
      taskText
    ) && !/仅(?:分析|回答|建议|讨论|梳理大纲|先给思路|不要生成文件|先不写文件|直接输出|直接回复)/i.test(taskText);
  if (
    taskExplicitlyRequestsFile &&
    attachments.length === 0 &&
    targetBot.slug !== 'growth-mentor' &&
    !/ask_clarification|等你确认|请先确认/.test(cleanReply)
  ) {
    issues.push('任务明确要求产出交付文件，但本轮尚未写入或导出任何文件，请直接把完整成品落盘到项目目录');
  }

  // 3. Empty or near-empty stub reply with no file output
  if (cleanReply.length < 12 && attachments.length === 0) {
    issues.push('本轮回复内容过短或未形成完整交付结论，请补充清晰结论、核对结果与产物说明');
  }

  // 4. Multiple unrecovered tool failures with short output
  if (toolErrorCount >= 2 && cleanReply.length < 180 && attachments.length === 0) {
    issues.push('本轮工具调用连续报错后未完成自愈补救，请调整工具/脚本方案完成交付');
  }

  if (issues.length === 0) {
    return { passed: true, issues: [], reworkPrompt: '' };
  }

  const reworkPrompt =
    `【总管自动验收打回 · 限时补修 1 轮】\n` +
    `你刚才提交的结果未达到验收标准，存在以下明确缺项：\n` +
    issues.map((item, idx) => `${idx + 1}. ${item}`).join('\n') +
    (doneMeans ? `\n\n验收标准（done-means）：${doneMeans}` : '') +
    `\n\n请直接针对以上缺项完成补做、修正或落盘（如涉及计算/表格请用 \`run_project_script\` 精确算准并核对），完成后给出简明验收结论。不要重复寒暄或道歉。`;

  return { passed: false, issues, reworkPrompt };
}

// ============================================================================
// 5. Mira-Style Model-Drafted Quick Bot Creation (chatStaffDraft equivalent)
// ============================================================================

export async function draftBotFromSentenceWithModel(opts: {
  appDb: AppDatabase;
  user: UserDTO;
  sentence: string;
  fallback: CreateBotRequest;
}): Promise<{ spec: CreateBotRequest; source: 'model' | 'rule' }> {
  const { appDb, user, sentence, fallback } = opts;
  const trimmed = String(sentence || '').trim();
  if (!trimmed) return { spec: fallback, source: 'rule' };

  const settings = getUserSettings(appDb, user.id);
  const preferredModel = settings.enhancePromptModel || settings.defaultModel || '';
  const provider = resolveProviderForModel(appDb, user.tenantId, user.id, preferredModel);
  if (!provider || !provider.baseUrl || provider.baseUrl.startsWith('mock://')) {
    return { spec: fallback, source: 'rule' };
  }
  const modelId =
    (preferredModel && provider.models.includes(preferredModel) ? preferredModel : provider.models[0]) ||
    preferredModel;
  if (!modelId) return { spec: fallback, source: 'rule' };

  const enabledSkills = listSkillsForUser(appDb, user.tenantId, user.id).filter((s) => s.enabled);
  const skillMenu = enabledSkills.map((s) => `${s.slug}(${s.label})`).join('、');

  const systemPrompt =
    '你是 Telo 工作空间的「一句话新建助手」规划器。请根据用户的一句话描述，把新助手拆成精简、高信噪比的 6 项中文结构化配置，只输出合法 JSON 对象，不要输出任何额外解释或代码块。字段规范：\n' +
    '{\n' +
    '  "name": "2-6字易记中文岗位名",\n' +
    '  "shortTitle": "6-10字定位短签（如「全栈 · 代码排障」）",\n' +
    '  "duty": "1-2句清晰岗位职责，写短写准",\n' +
    '  "requiredPremises": "开工前缺了会跑偏的 2-3 个硬前提（备忘已有就不问）",\n' +
    '  "doneMeans": "1-2句可核验的完工验收标准",\n' +
    '  "backgroundNotes": "2-3条极短铁律与禁区（用换行分隔）",\n' +
    '  "workflowHint": "4步以内的短执行路径（用 → 连接）",\n' +
    '  "skillSlugs": ["从下方可用技能 slug 中精准挑 1-4 个，没有匹配的留空数组"],\n' +
    '  "needsLocalShell": false,\n' +
    '  "needsWeb": false,\n' +
    '  "needsOffice": false\n' +
    '}\n' +
    `当前空间可用技能 slug：${skillMenu}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9_000);
  try {
    const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: modelId,
        temperature: 0.2,
        max_tokens: 700,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `用户一句话描述：${trimmed}` }
        ]
      })
    });
    if (!resp.ok) return { spec: fallback, source: 'rule' };
    const data = (await resp.json().catch(() => null)) as
      | { choices?: Array<{ message?: { content?: string } }> }
      | null;
    const raw = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!raw) return { spec: fallback, source: 'rule' };
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { spec: fallback, source: 'rule' };
    const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;

    const validSkillSlugs = new Set(enabledSkills.map((s) => s.slug));
    const pickedSkills = Array.isArray(parsed.skillSlugs)
      ? parsed.skillSlugs.map((x) => String(x || '').trim()).filter((slug) => validSkillSlugs.has(slug))
      : [];

    const mergedToolIds = new Set<string>(fallback.toolIds || []);
    if (parsed.needsLocalShell === true) {
      mergedToolIds.add('run_local_command');
    }
    if (parsed.needsWeb === true) {
      mergedToolIds.add('web_search');
      mergedToolIds.add('fetch_webpage');
      mergedToolIds.add('browser_navigate');
      mergedToolIds.add('browser_read_page');
    }
    if (parsed.needsOffice === true) {
      mergedToolIds.add('export_office_document');
    }

    const cleanStr = (v: unknown, maxLen: number): string =>
      typeof v === 'string' ? v.trim().slice(0, maxLen) : '';

    const draftedName = cleanStr(parsed.name, 16) || fallback.name;
    const draftedSpec: CreateBotRequest = {
      ...fallback,
      name: draftedName,
      shortTitle: cleanStr(parsed.shortTitle, 16) || fallback.shortTitle,
      avatarText: draftedName.slice(0, 1) || fallback.avatarText,
      duty: cleanStr(parsed.duty, 400) || fallback.duty,
      requiredPremises: cleanStr(parsed.requiredPremises, 300) || fallback.requiredPremises,
      doneMeans: cleanStr(parsed.doneMeans, 300) || fallback.doneMeans,
      backgroundNotes: cleanStr(parsed.backgroundNotes, 600) || fallback.backgroundNotes,
      workflowHint: cleanStr(parsed.workflowHint, 240) || fallback.workflowHint,
      skillIds: Array.from(new Set([...(fallback.skillIds || []), ...pickedSkills])),
      toolIds: Array.from(mergedToolIds)
    };
    return { spec: draftedSpec, source: 'model' };
  } catch {
    return { spec: fallback, source: 'rule' };
  } finally {
    clearTimeout(timer);
  }
}
