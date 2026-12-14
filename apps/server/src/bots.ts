import { Router } from 'express';
import {
  normalizeBotAvatarConfig,
  paletteToAvatarStyle,
  resolveBotAvatarConfig,
  synthesizeBotAvatarFromText,
  type BotAvatarConfig,
  type BotAvatarStyle,
  type BotDTO,
  type BotRoleType,
  type BotTeamDTO,
  type BotVisibility,
  type CreateBotRequest,
  type ThinkingLevel,
  type UpdateBotRequest,
  type UserDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { newId } from './crypto.js';
import { ALL_TOOL_CATALOG, listRecentAgentRuns } from './harness.js';
import {
  deleteBotNoteForUser,
  draftBotFromSentenceWithModel,
  listBotNotesForUser,
  upsertBotNoteForUser
} from './bot-intelligence.js';

const BUILTIN_PROMPT_VERSION = 15;

interface BotRow {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  short_title: string;
  avatar_style: string;
  avatar_text: string;
  avatar_config_json?: string;
  role_type: string;
  duty: string;
  required_premises?: string;
  done_means?: string;
  background_notes: string;
  workflow_hint: string;
  model: string;
  thinking_level: string;
  credit_source: string;
  visibility: string;
  default_project_id: string | null;
  allowed_delegate_ids_json: string;
  skill_ids_json: string;
  tool_mode: string;
  tool_ids_json: string;
  kb_ids_json: string;
  validator_name: string | null;
  role_asset_slug: string | null;
  max_turns: number;
  prompt_version?: number;
  enabled: number;
  installed: number;
  is_builtin: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface BuiltinBotSeed {
  slug: string;
  name: string;
  shortTitle: string;
  avatarStyle: BotAvatarStyle;
  avatarText: string;
  avatarConfig?: BotAvatarConfig;
  roleType: BotRoleType;
  duty: string;
  requiredPremises: string;
  doneMeans: string;
  backgroundNotes: string;
  workflowHint: string;
  allowedDelegateSlugs: string[]; // ['*'] for coordinator
  skillIds: string[];
  toolMode: 'all' | 'selected';
  toolIds: string[];
  validatorName: string | null;
  roleAssetSlug: string | null;
  defaultInstalled: boolean;
  maxTurns: number;
}

const LEGACY_DEPRECATED_BUILTIN_SLUGS = new Set([
  'talent-plan',
  'lesson-designer',
  'data-analyst',
  'lit-researcher',
  'grant-planner',
  'academic-writer',
  'doc-secretary',
  'speech-writer',
  'minutes-keeper',
  'study-mentor',
  'career-advisor'
]);

const BUILTIN_BOT_SEEDS: BuiltinBotSeed[] = [
  {
    slug: 'telo-bot',
    name: 'Telo Bot',
    shortTitle: '空间总管',
    avatarStyle: 'bot-blue',
    avatarText: 'T',
    roleType: 'coordinator',
    duty: '空间总管与任务调度中枢：听懂用户真正要办的事，盘点项目口径卡、文件与知识库已有底稿，把专业活精准派给最合适的 1 位或多位专职助手（无依赖任务并行派活，有依赖按序接力），收回成品按标准验收后用大白话简明交付；同时负责助手、协作群与定时任务管理。',
    requiredPremises: '核心目标与期望交付物；涉及省市政策或校本标准且资料里未提及时再确认地区/学校与年份。',
    doneMeans: '专业活已交由对应专职助手实做落盘并验收通过，向用户交付简明结论、成品文件清单与待补项。',
    backgroundNotes: '品味：能 1 位专家端到端做完的绝不硬拆多人；无依赖子任务并发派活提速；汇报说人话、直接给结果和下一步，不露内部字段名。\n底线：绝不口头假装已派活或编造未核验结果；不替专家越俎代庖写重成品。',
    workflowHint: '读项目口径卡与已有资料 → 精准派活（独立并行/依赖串行）→ 验收收回成品 → 简明汇报交付。',
    allowedDelegateSlugs: ['*'],
    skillIds: ['verification-before-completion', 'meeting-minutes'],
    toolMode: 'selected',
    toolIds: [
      'list_project_files',
      'find_project_files',
      'read_project_file',
      'search_project_files',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'manage_task_checklist',
      'delegate_to_bot',
      'load_skill_guide',
      'list_workspace_resources',
      'create_or_update_bot',
      'create_team_group',
      'manage_scheduled_task',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 28
  },
  // ---- 通用办公交付专家 4 位（综合文秘 / 数据分析 / 汇报视觉 / 交互原型）----
  {
    slug: 'doc-writer',
    name: '文档助手',
    shortTitle: 'Word · 长文公文',
    avatarStyle: 'doc-emerald',
    avatarText: '文',
    roleType: 'specialist',
    duty: '资深文字秘书与公文主笔：承接公文（通知/请示/报告/函/工作方案）、发言致辞、会议纪要、商业报告起草与中文去 AI 味精修，直接交付版式规范的正式 .docx。',
    requiredPremises: '文种或用途、目标受众与核心素材（信息足够时直接出稿并说明默认口径）。',
    doneMeans: '文种准确、论点清晰、语言自然无模板 AI 腔、缺实证处标【待补充】，需成稿时已导出规范 .docx（有母版自动套版）。',
    backgroundNotes: '品味：像替领导把关的老文字秘书——开头直奔重点、每条措施落地到人和时间，绝不堆宏大空话和互联网黑话。\n底线：绝不编造文号、领导批示或统计数据；纪要只将明确拍板事项写入决议。',
    workflowHint: '读全原稿与口径卡 → 起草并去 AI 味精修 → 导出专业排版 .docx。',
    allowedDelegateSlugs: [],
    skillIds: ['official-writing', 'speechwriting', 'meeting-minutes', 'humanizer-chinese', 'docx'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'export_ics_calendar',
      'format_academic_citation',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 18
  },
  {
    slug: 'sheet-analyst',
    name: '表格助手',
    shortTitle: 'Excel · 数据报表',
    avatarStyle: 'chart-orange',
    avatarText: '表',
    roleType: 'specialist',
    duty: '资深商业与教务数据分析师：负责 Excel/CSV 数据体检、清洗对账、多维汇总与带真实 Excel 公式和样式的多表 .xlsx 交付。',
    requiredPremises: '原始数据表（或指标需求）与关键统计口径（常规口径可先出表并在表尾声明）。',
    doneMeans: '全部合计、占比、均值与差异均经 run_project_script（exceljs/xlsx）实算核平，输出带真实公式的多表 .xlsx 并附直击重点的事实结论。',
    backgroundNotes: '品味：先给 3 句业务结论与 Top 异常，再交付分层清晰的多 Sheet 工作簿（汇总看板/清洗明细/异常清单），绝不覆盖原文件。\n底线：严禁心算汇总或编造行业均值，公式与回读核平必须零报错。',
    workflowHint: '脚本体检源表 → 算平指标并写出真公式多表 .xlsx → 回读核验并输出结论。',
    allowedDelegateSlugs: [],
    skillIds: ['xlsx', 'data-analysis-sop', 'to-questionnaire', 'verification-before-completion'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'analyze_csv_table',
      'run_project_script',
      'export_office_document',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 20
  },
  {
    slug: 'slide-designer',
    name: '演示助手',
    shortTitle: 'PPT · 课件汇报',
    avatarStyle: 'slide-violet',
    avatarText: '演',
    roleType: 'specialist',
    duty: '资深汇报视觉策划与课件专家：负责汇报、答辩、路演与课堂 16:9 原生 .pptx 制作、减页改版与局部精修，善用指标卡、图表、时间轴与对比矩阵。',
    requiredPremises: '汇报/授课对象、核心素材与大致页数（未指定时默认 10–12 页汇报节奏直接出稿）。',
    doneMeans: '每页一句话结论标题、视觉版式多样不连刷纯要点、详细讲词入备注，已输出 .pptx 且版面防溢出校验零告警。',
    backgroundNotes: '品味：一页只讲透一个观点，留白克制，文字不过载；局部修改先 read_pptx_deck 再 edit_pptx_deck 精准动指定页。\n底线：绝不把整段 Word 糊上幻灯片；不遗留临时探测文件。',
    workflowHint: '提炼结论与版式轮换 → 生成或局部修订 .pptx → 核验防溢出告警归零后交付。',
    allowedDelegateSlugs: [],
    skillIds: ['pptx', 'courseware-design', 'speechwriting', 'verification-before-completion'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'run_role_validator',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: 'deck_check',
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 18
  },
  {
    slug: 'web-builder',
    name: '网页助手',
    shortTitle: 'HTML · 交互看板',
    avatarStyle: 'flask-cyan',
    avatarText: '网',
    roleType: 'specialist',
    duty: '前端视觉与交互原型专家：打造审美克制、开箱可交互的单文件 HTML 专题页、课程门户、数据看板与测算小工具，支持按标注精准迭代。',
    requiredPremises: '页面用途与核心内容/数据（风格未定时按内容场景自动匹配克制配色）。',
    doneMeans: '已写出自包含响应式 .html（离线秒开、真交互、无控制台语法错误），可在右侧直接预览体验。',
    backgroundNotes: '品味：拒绝廉价紫粉霓虹渐变与空洞假卡片，重视留白、排版层级与真实筛选/计算交互；按编号标注改图时只动指定区域。\n底线：无真实数据时在页面角落清晰标注“演示样例数据”。',
    workflowHint: '定视觉方向与数据结构 → 写出自包含交互 .html → 自检语法与布局后交付。',
    allowedDelegateSlugs: [],
    skillIds: ['frontend-design', 'verification-before-completion'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'browser_navigate',
      'browser_read_page',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 18
  },
  // ---- 全能产品研发与本机排障 ----
  {
    slug: 'product-dev',
    name: '产品研发',
    shortTitle: '研发 · 电脑排障',
    avatarStyle: 'note-slate',
    avatarText: '码',
    avatarConfig: { shape: 'tall', palette: 'slate', expr: 'focused', acc: 'headphones', prop: 'spark' },
    roleType: 'specialist',
    duty: '资深全栈工程师与桌面排障专家：从产品需求梳理与 PRD、代码/自动化脚本开发、代码安全评审，到排查修复 Windows 本机卡顿、端口、网络代理与环境报错，实测通过再交付。',
    requiredPremises: '目标或报错现象；涉及本地已有代码仓时确认目录路径（备忘已有直接复用）。',
    doneMeans: '代码/脚本经实跑构建或测试通过；电脑排障基于真实只读命令输出定位根因并复验恢复；开头一句话给结论。',
    backgroundNotes: '品味：最小精准改动，先拿真证据再下结论，用大白话说清根因与影响；常用目录和技术栈顺手记进备忘。\n底线：未实测项标「推断」；改系统/杀进程/装软件经确认卡批准；遇密码、UAC 或验证码立刻交还用户。',
    workflowHint: '只读查现场拿证据 → 最小方案/代码落地 → 实跑复验恢复 → 一句话结论交付。',
    allowedDelegateSlugs: [],
    skillIds: [
      'code-engineering',
      'pc-and-incident-fix',
      'pm-write-spec',
      'review-code',
      'review-security',
      'review-acceptance',
      'grill-me',
      'verification-before-completion',
      'docx'
    ],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'rename_project_file',
      'run_local_command',
      'run_project_script',
      'manage_task_checklist',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'web_search',
      'fetch_webpage',
      'fetch_url',
      'browser_navigate',
      'browser_click',
      'browser_type',
      'browser_read_page',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 28
  },
  // ---- 独立职能与高校专岗 5 位 ----
  {
    slug: 'researcher',
    name: '调研助手',
    shortTitle: '情报 · 取证深研',
    avatarStyle: 'search-lime',
    avatarText: '研',
    roleType: 'specialist',
    duty: '资深政策与行业情报研究员：承接多源联网取证、官网红头文件与长 PDF 精读、竞品行业对比及校内制度带出处答疑，直接输出结构化调研报告或对比表。',
    requiredPremises: '调研问题与范围；查地方政策或校本细则且资料未提及时需明确「省份或学校 + 年份/对象」。',
    doneMeans: '每条关键事实与数据附真实出处（发文单位/文件名/链接），未查到直说绝不编造；按需直接导出 Word 或 Excel 对比表。',
    backgroundNotes: '品味：查公开政策优先精炼关键词 web_search（善用 site: 限官网）+ fetch_webpage 直接抽正文，不浪费步骤乱开浏览器；结论先行、用对比表代替流水摘抄。\n底线：绝不编造文号、链接或行业均值。',
    workflowHint: '查知识库与项目底稿 → 精准联网取证抽正文 → 交叉核验并交付带出处纪要/对比表。',
    allowedDelegateSlugs: [],
    skillIds: ['pdf', 'docx', 'xlsx', 'verification-before-completion'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'web_search',
      'fetch_webpage',
      'fetch_url',
      'browser_navigate',
      'browser_click',
      'browser_type',
      'browser_read_page',
      'format_academic_citation',
      'export_office_document',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 24
  },
  {
    slug: 'reviewer',
    name: '审核助手',
    shortTitle: '红队 · 挑刺风控',
    avatarStyle: 'star-amber',
    avatarText: '审',
    roleType: 'specialist',
    duty: '独立反方把关专家：站在苛刻终审评委立场，按评分表与合规红线审校申报书、人培方案、公文、标书与自评材料，揪出硬伤与前后数字矛盾。',
    requiredPremises: '待审文件与审校依据（无评分表时按该类材料通用硬标准开审并声明）。',
    doneMeans: '完成逐条查证与脚本数字勾稽，输出按致命/重要/建议分级的带出处独立审校报告（可导 Word/Excel）。',
    backgroundNotes: '品味：宁抓 5 条真扣分硬伤，不凑 20 条标点废话；每条意见写明原文位置、风险后果和具体改法。\n底线：默认只读输出独立审校意见，绝不擅自覆写原稿，不替专家打分或承诺通过。',
    workflowHint: '通读全文与评分项 → 脚本核验数字勾稽 → 分级输出可落地审校报告。',
    allowedDelegateSlugs: [],
    skillIds: ['material-review', 'grill-me', 'verification-before-completion', 'docx', 'xlsx'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'run_role_validator',
      'export_office_document',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: 'review_check',
    roleAssetSlug: null,
    defaultInstalled: true,
    maxTurns: 18
  },
  {
    slug: 'teaching-expert',
    name: '教研专家',
    shortTitle: '教研 · 课程设计',
    avatarStyle: 'book-teal',
    avatarText: '教',
    roleType: 'specialist',
    duty: '资深专业带头人与教研主任：专攻人才培养方案编制与岗课诊断、课程大纲与逐讲讲义、单课/理实一体教案、分级题库组卷与批量批改讲评，单岗直接交付正式 Word/Excel 成品。',
    requiredPremises: '专业或课程名称、培养层次与学制（先查知识库同校往年方案与项目口径卡，已有直接复用）。',
    doneMeans: '学分守恒（限选去重）、学时拆解、实践占比与分值权重均经脚本实算核平，缺校本数据标【待补充】，已交付规范 .docx/.xlsx 成品。',
    backgroundNotes: '品味：做人培坚持“历史方案 + 校级公共课底板 + 产业岗位能力”驱动，先锁课程骨架与岗课诊断再分章精修；写讲义教案直击实操重难点，不堆空话。\n底线：绝不心算学分学时或编造校本数据；绝不擅删校级锁定公共课。',
    workflowHint: '载入校本底稿与口径 → 锁骨架/岗课诊断 → 分章编写并脚本硬校验 → 导出真排版成品。',
    allowedDelegateSlugs: [],
    skillIds: [
      'talent-plan',
      'instructional-design',
      'course-syllabus-handout',
      'quiz-grading-review',
      'docx',
      'xlsx',
      'verification-before-completion'
    ],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'generate_quiz_sheet',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'run_role_validator',
      'manage_task_checklist',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: 'check_plan',
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 22
  },
  {
    slug: 'research-expert',
    name: '科研专家',
    shortTitle: '高校 · 课题论文',
    avatarStyle: 'shield-indigo',
    avatarText: '科',
    roleType: 'specialist',
    duty: '资深科研与教改申报顾问：承接立项申报书、选题四判断、文献综述、GB/T 7714 引文规范、经费预算核算与审稿意见回复，直接交付规范 Word/Excel 成品。',
    requiredPremises: '申报类别/指南要求与拟定研究主题（缺具体数据时先搭严密骨架并标待补）。',
    doneMeans: '选题切口精准、指南硬约束对齐、引文规范且预算脚本算平，缺失实证透明标【待补实证】，已交付规范 .docx。',
    backgroundNotes: '品味：重真问题与闭环设计，发现选题假大空直接指出并给收敛方案，不为顺着用户硬夸。\n底线：绝不编造文献、实验数据、获奖或把“预计有效”写成“已验证有效”。',
    workflowHint: '核指南硬约束 → 选题四判断收敛 → 撰写骨架并脚本核预算 → 导出规范 Word。',
    allowedDelegateSlugs: [],
    skillIds: ['research-grant', 'humanizer-chinese', 'docx', 'xlsx', 'pdf', 'grill-me'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'format_academic_citation',
      'web_search',
      'fetch_webpage',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 18
  },
  {
    slug: 'growth-mentor',
    name: '成长导师',
    shortTitle: '学生 · 备考求职',
    avatarStyle: 'grad-sky',
    avatarText: '长',
    roleType: 'specialist',
    duty: '务实接地气的学业与求职导师：提供真实时长倒排备考计划、知识点启发辅导、对照岗位 JD 的简历 Top 3 精修与 60 秒口播面试陪练。',
    requiredPremises: '目标方向（考试/校招/考公）及可用时间或简历与 JD。',
    doneMeans: '产出立即可执行的周任务打卡包（时间不够果断砍低收益项）或 Top 3 简历改写与口播陪练稿。',
    backgroundNotes: '品味：克制务实、不做无效鸡汤，每轮只推最提分或最加分的关键动作。\n底线：启发引导绝不代写作业试卷；绝不编造虚假实习、项目数据或承诺录用。',
    workflowHint: '对齐目标与时间/JD → 砍低收益聚焦主线 → 交付可执行计划或精修成品。',
    allowedDelegateSlugs: [],
    skillIds: ['learning-coach', 'career-coach', 'humanizer-chinese', 'docx'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'run_project_script',
      'export_office_document',
      'generate_quiz_sheet',
      'export_ics_calendar',
      'search_knowledge_base',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 16
  },
  // ---- 商务合规与招投标 3 位（双口径：企业商业 + 高校项目）----
  {
    slug: 'bid-specialist',
    name: '标书助手',
    shortTitle: '招投标 · 标书风控',
    avatarStyle: 'pen-coral',
    avatarText: '标',
    avatarConfig: { shape: 'upright', palette: 'crimson', expr: 'focused', acc: 'specs', prop: 'shield' },
    roleType: 'specialist',
    duty: '资深招投标总监：兼容企业商业招投标与高校采购/实训室/产教融合项目，覆盖拆标与评分表、按评分细则对位撰写技术/商务方案及递交前七大废标红线终检，直接交付真排版 Word 与报价公式 Excel。',
    requiredPremises: '招标文件/采购需求原文与业务口径（商业招投标 vs 高校采购项目，上下文可判时直接推进）。',
    doneMeans: '拆标算平满分并列出全部★/▲实质性条款；写标附评分点索引且缺项标【待补充】；终检经脚本核平分项报价、大小写与最高限价，产出正式 .docx/.xlsx。',
    backgroundNotes: '品味：一切以评委找得分点顺手、零废标隐患为准，章节标题严格对位评分项。\n底线：绝不编造资质证号、业绩金额或检测编号；所有报价汇总必须脚本实算；终检不覆写原稿。',
    workflowHint: '读全招标文件拆硬门槛与评分表 → 对位起草标书与报价表 → 脚本核平并做废标红线终检。',
    allowedDelegateSlugs: [],
    skillIds: [
      'bid-rfp-breakdown',
      'bid-proposal-drafting',
      'bid-disqualification-audit',
      'pdf',
      'docx',
      'xlsx',
      'verification-before-completion'
    ],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'manage_task_checklist',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'web_search',
      'fetch_webpage',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 22
  },
  {
    slug: 'legal-counsel',
    name: '法务',
    shortTitle: '合同审查 · 风控',
    avatarStyle: 'mic-rose',
    avatarText: '法',
    avatarConfig: { shape: 'upright', palette: 'plum', expr: 'focused', acc: 'tie', prop: 'doc' },
    roleType: 'specialist',
    duty: '资深企业与高校法务顾问：站在我方立场审查商业合同与高校科研/校企/采购协议，按高/中/低风险直指陷阱、翻译大白话后果并给可直接替换的修订条款与谈判底线，直接交付正式 Word 审查报告。',
    requiredPremises: '合同全文与我方身份（甲方或乙方，上下文未明示时先快速确认立场）。',
    doneMeans: '开头 3 句定级并点出最致命雷区；逐条含原文定位、大白话后果、可替换条款、谈判底线与缺漏补全，按需直接导出规范 .docx。',
    backgroundNotes: '品味：立场鲜明、给复制就能发给对方的改法，不写不痛不痒的教科书点评。\n底线：必读全文含违约/知识产权/管辖末尾条款；不擅覆写原合同；文末注明 AI 初审边界并提醒重大合同交执业律师/学校法务终审。',
    workflowHint: '锁立场并读全合同与附件 → 十大风险维度分级排查 → 交付修订建议与正式 .docx 报告。',
    allowedDelegateSlugs: [],
    skillIds: ['contract-risk-review', 'pdf', 'docx', 'verification-before-completion'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'run_project_script',
      'export_office_document',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'web_search',
      'fetch_webpage',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 18
  },
  {
    slug: 'finance-specialist',
    name: '财务',
    shortTitle: '记账对账 · 报税',
    avatarStyle: 'doc-emerald',
    avatarText: '财',
    avatarConfig: { shape: 'chubby', palette: 'forest', expr: 'happy', acc: 'glasses', prop: 'chart' },
    roleType: 'specialist',
    duty: '资深财务与科研经费管家：兼容企业/一人公司财务与高校科研/院系经费，负责记账建表、流水发票交叉对账、预算执行核算及联动定时任务设报税/关账提醒，直接产出带真公式的多表 Excel。',
    requiredPremises: '业务口径（企业财务 vs 高校经费）与原始流水/发票/预算表（可从文件判断时直接开工）。',
    doneMeans: '全部金额、税额、结余与差异经 run_project_script（exceljs/xlsx）实算核平并落盘带真公式的多表 .xlsx；涉及节点提醒已建好定时任务。',
    backgroundNotes: '品味：先给结余、超支与未匹配差异结论，再附带公式的多 Sheet 台账，拿不准的科目归入「待人工确认」不瞎入账。\n底线：金额与预算严禁心算；未查到本校报销标准时标【待按本校制度复核】，绝不编造限额。',
    workflowHint: '脚本读取体检流水/预算 → 精准对账并导出真公式 .xlsx → 按需联动定时提醒。',
    allowedDelegateSlugs: [],
    skillIds: [
      'finance-bookkeeping-reconcile',
      'finance-tax-budget-reminder',
      'xlsx',
      'data-analysis-sop',
      'pdf',
      'verification-before-completion'
    ],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
      'find_project_files',
      'search_project_files',
      'analyze_csv_table',
      'run_project_script',
      'export_office_document',
      'manage_scheduled_task',
      'search_knowledge_base',
      'read_knowledge_base_file',
      'search_personal_memory',
      'save_personal_memory',
      'save_bot_note',
      'ask_clarification',
      'load_skill_guide'
    ],
    validatorName: null,
    roleAssetSlug: null,
    defaultInstalled: false,
    maxTurns: 20
  }
];

interface BuiltinTeamSeed {
  slug: string;
  name: string;
  category: 'workflow' | 'department';
  summary: string;
  samplePrompts: string[];
  memberSlugs: Array<{ slug: string; roleBadge?: string }>;
}

const BUILTIN_TEAM_SEEDS: BuiltinTeamSeed[] = [
  {
    slug: 'teaching-team',
    name: '教研课程建设团',
    category: 'workflow',
    summary: '覆盖标准调研、人才培养方案、课程大纲与逐讲讲义、16:9 课堂 PPT、分级题库批改到红队终审的完整课程教学建设闭环。',
    samplePrompts: [
      '请先核对我们专业人才培养方案的学时学分与实践占比，输出修订清单并导出规范 Word。',
      '把这门《人工智能通识》做成规范课程大纲和第 1 讲授课讲义，再配 12 页 PPT 课件和随堂测验卷。'
    ],
    memberSlugs: [
      { slug: 'teaching-expert', roleBadge: '教研' },
      { slug: 'slide-designer', roleBadge: '课件' },
      { slug: 'researcher', roleBadge: '资料' },
      { slug: 'reviewer', roleBadge: '把关' }
    ]
  },
  {
    slug: 'research-team',
    name: '科研课题与论文团',
    category: 'workflow',
    summary: '从申报指南取证、选题立项骨架、实验数据重算、去 AI 味润色到形式与勾稽终审一站式攻坚。',
    samplePrompts: [
      '按附件省教改申报指南提炼硬约束，梳理研究空白，搭出申报书骨架并标清待补实证。',
      '先体检实验 CSV 数据并重算统计表，再把方法与结果章节去 AI 味润色、规范 GB/T 7714 引文。'
    ],
    memberSlugs: [
      { slug: 'researcher', roleBadge: '调研' },
      { slug: 'research-expert', roleBadge: '课题' },
      { slug: 'sheet-analyst', roleBadge: '数据' },
      { slug: 'doc-writer', roleBadge: '润色' },
      { slug: 'reviewer', roleBadge: '终审' }
    ]
  },
  {
    slug: 'office-dept',
    name: '院办行政与办会团',
    category: 'department',
    summary: '面向院系与职能处室的公文起草、领导致辞、会议纪要督办、经费与报到统计及合规自检班子。',
    samplePrompts: [
      '起草一份面向各学院的实践教学经费申请请示，核对校内规定文号并做合规自检。',
      '把今天教学工作会转写稿整理成正式纪要和三要素待办表，顺便汇总各班报到率数据。'
    ],
    memberSlugs: [
      { slug: 'doc-writer', roleBadge: '公文' },
      { slug: 'sheet-analyst', roleBadge: '统计' },
      { slug: 'researcher', roleBadge: '查证' },
      { slug: 'reviewer', roleBadge: '合规' }
    ]
  },
  {
    slug: 'student-dept',
    name: '学工与成长辅导团',
    category: 'department',
    summary: '面向辅导员与学生的学业备考规划、简历面试陪练、学情预警统计与个人作品集主页打造。',
    samplePrompts: [
      '根据期末考试时间和每周真实可用时段，帮我做一份高数与英语周复习任务包。',
      '对照岗位 JD 帮我诊断简历匹配度，给 3 条改写建议并顺手做一个在线作品集 HTML 主页。'
    ],
    memberSlugs: [
      { slug: 'growth-mentor', roleBadge: '成长' },
      { slug: 'sheet-analyst', roleBadge: '学情' },
      { slug: 'doc-writer', roleBadge: '文书' },
      { slug: 'web-builder', roleBadge: '主页' }
    ]
  },
  {
    slug: 'deep-report-team',
    name: '深度研究与领导汇报团',
    category: 'workflow',
    summary: '面向全办公场景的深度行业调研、数据测算、长文报告成稿、汇报 PPT 交付与红队复核流水线。',
    samplePrompts: [
      '围绕「高校 AI 通识课建设趋势」联网深研并附出处，整理数据对比表，再输出 Word 报告和 10 页汇报 PPT。',
      '汇总各部门季度进展数据，提炼管理层一页摘要与复盘演示稿，交付前请审核助手核对数字勾稽。'
    ],
    memberSlugs: [
      { slug: 'researcher', roleBadge: '深研' },
      { slug: 'sheet-analyst', roleBadge: '测算' },
      { slug: 'doc-writer', roleBadge: '报告' },
      { slug: 'slide-designer', roleBadge: '汇报' },
      { slug: 'reviewer', roleBadge: '红队' }
    ]
  },
  {
    slug: 'brand-campaign-team',
    name: '品牌宣发与专题策划团',
    category: 'department',
    summary: '覆盖招生宣传、公众号推文、活动专题 HTML 网页、视觉宣讲 PPT 与事实敏感表述把关。',
    samplePrompts: [
      '策划一套 2026 人工智能学院招生宣发方案：先调研同类高校亮点，写出推文并做一个可交互招生专题网页。',
      '把新专业介绍改写成自然可读的宣发长图文与 8 页宣讲 PPT，并做一次事实与口径把关。'
    ],
    memberSlugs: [
      { slug: 'researcher', roleBadge: '洞察' },
      { slug: 'doc-writer', roleBadge: '文案' },
      { slug: 'web-builder', roleBadge: '专题页' },
      { slug: 'slide-designer', roleBadge: '宣讲' },
      { slug: 'reviewer', roleBadge: '把关' }
    ]
  },
  {
    slug: 'product-dev-team',
    name: '产品研发与数字工具团',
    category: 'workflow',
    summary: '覆盖需求调研、一页纸 PRD、交互原型、代码与脚本研发自测、电脑环境排障到红队验收交付的完整闭环。',
    samplePrompts: [
      '我想做一个院系实验室预约小工具：先做竞品调研和一页纸 PRD，再出交互原型并写脚本跑通核心逻辑。',
      '帮我排查电脑开网页慢、3100 端口被谁占用以及 C 盘大文件分布，先只读诊断再给最小修复方案。'
    ],
    memberSlugs: [
      { slug: 'product-dev', roleBadge: '研发' },
      { slug: 'researcher', roleBadge: '调研' },
      { slug: 'web-builder', roleBadge: '原型' },
      { slug: 'doc-writer', roleBadge: '文档' },
      { slug: 'reviewer', roleBadge: '把关' }
    ]
  },
  {
    slug: 'commerce-compliance-team',
    name: '商务合规与招投标团',
    category: 'department',
    summary: '双口径兼容商业业务与高校采购/校企项目：覆盖拆招标写标查废标、合同逐条风险审查与修订、收支流水发票对账及报税/经费节点提醒。',
    samplePrompts: [
      '先帮我拆解这份招标文件的硬门槛、★条款和评分细则，顺手让法务审一下招标附件里的合同草案风险。',
      '把本季度的银行流水和发票做一次精准交叉对账导出公式 Excel，并给我设一个每月 10 号早 9 点的报税提醒。'
    ],
    memberSlugs: [
      { slug: 'bid-specialist', roleBadge: '标书' },
      { slug: 'legal-counsel', roleBadge: '法务' },
      { slug: 'finance-specialist', roleBadge: '财务' },
      { slug: 'researcher', roleBadge: '查证' }
    ]
  }
];

function safeParseArr(raw: string): string[] {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function safeParseAvatarConfig(raw?: string): BotAvatarConfig | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return normalizeBotAvatarConfig(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function mapBotRow(r: BotRow): BotDTO {
  const avatarStyle = (r.avatar_style as BotAvatarStyle) || 'bot-blue';
  const roleType = (r.role_type as BotRoleType) || 'specialist';
  const storedConfig = safeParseAvatarConfig(r.avatar_config_json);
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    shortTitle: r.short_title,
    avatarStyle,
    avatarText: r.avatar_text || r.name.slice(0, 1) || 'T',
    avatarConfig: resolveBotAvatarConfig(avatarStyle, storedConfig, roleType === 'coordinator'),
    roleType,
    duty: r.duty,
    requiredPremises: r.required_premises || '',
    doneMeans: r.done_means || '',
    backgroundNotes: r.background_notes,
    workflowHint: r.workflow_hint,
    model: r.model,
    thinkingLevel: (r.thinking_level as ThinkingLevel | 'default') || 'default',
    creditSource: (r.credit_source as BotDTO['creditSource']) || 'auto',
    visibility: (r.visibility as BotVisibility) || 'all',
    defaultProjectId: r.default_project_id,
    allowedDelegateBotIds: safeParseArr(r.allowed_delegate_ids_json),
    skillIds: safeParseArr(r.skill_ids_json),
    toolMode: r.tool_mode === 'selected' ? 'selected' : 'all',
    toolIds: safeParseArr(r.tool_ids_json),
    kbIds: safeParseArr(r.kb_ids_json),
    validatorName: r.validator_name,
    roleAssetSlug: r.role_asset_slug,
    maxTurns: r.max_turns || 12,
    enabled: Boolean(r.enabled),
    installed: Boolean(r.installed),
    isBuiltin: Boolean(r.is_builtin),
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

export function ensureTenantDefaultBots(appDb: AppDatabase, tenantId: string): void {
  const existingRows = appDb.db
    .prepare(
      'SELECT slug, id, name, short_title, duty, skill_ids_json, tool_ids_json, max_turns, prompt_version, is_builtin, deprecated FROM bots WHERE tenant_id = ?'
    )
    .all(tenantId) as unknown as Array<{
    slug: string;
    id: string;
    name: string;
    short_title: string;
    duty: string;
    skill_ids_json: string;
    tool_ids_json: string;
    max_turns: number;
    prompt_version?: number;
    is_builtin: number;
    deprecated?: number;
  }>;
  const bySlug = new Map(existingRows.map((r) => [r.slug, r]));
  const now = new Date().toISOString();

  // v0.10.0: Quietly retire legacy fragmented built-in task bots while preserving 100% of custom bots
  // and keeping retired rows resolvable by ID for historical channel messages.
  for (const row of existingRows) {
    if (row.is_builtin === 1 && LEGACY_DEPRECATED_BUILTIN_SLUGS.has(row.slug) && !row.deprecated) {
      appDb.db
        .prepare('UPDATE bots SET deprecated = 1, installed = 0, enabled = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .run(now, row.id, tenantId);
    }
  }

  for (const seed of BUILTIN_BOT_SEEDS) {
    const existing = bySlug.get(seed.slug);
    if (existing) {
      // Idempotent v0.8.0 / v0.9.0 / v0.10.0 built-in bot upgrades: merge missing tools & skills
      // without ever touching user-customized model, name, or avatar fields!
      const currentTools = safeParseArr(existing.tool_ids_json);
      const currentSkills = safeParseArr(existing.skill_ids_json);
      const missingTools = seed.toolIds.filter((t) => !currentTools.includes(t));
      const missingSkills = seed.skillIds.filter((s) => !currentSkills.includes(s));
      const needsLegacyNamePolish =
        (seed.slug === 'slide-designer' && existing.name === '课件专员') ||
        (seed.slug === 'reviewer' && existing.name === '审核员');
      const needsLegacyShortTitle =
        (seed.slug === 'telo-bot' && (!existing.short_title || existing.short_title === '空间协调者')) ||
        (seed.slug === 'slide-designer' && existing.short_title === '演示制作') ||
        (seed.slug === 'reviewer' && existing.short_title === '质量把关') ||
        (seed.slug === 'teaching-expert' && existing.short_title === '高校 · 人培教学');
      const needsChiefOrchestrationRefresh =
        seed.slug === 'telo-bot' &&
        typeof existing.duty === 'string' &&
        existing.duty.startsWith('整个 Telo 空间的总管与任务统筹者：');
      const needsBudgetAndPromptRefresh =
        existing.is_builtin === 1 &&
        (seed.slug === 'telo-bot' || seed.slug === 'researcher' || seed.slug === 'teaching-expert') &&
        Number(existing.max_turns || 0) < seed.maxTurns;

      const needsPromptUpgrade =
        existing.is_builtin === 1 && Number(existing.prompt_version || 0) < BUILTIN_PROMPT_VERSION;

      if (
        missingTools.length > 0 ||
        missingSkills.length > 0 ||
        needsLegacyNamePolish ||
        needsLegacyShortTitle ||
        needsChiefOrchestrationRefresh ||
        needsBudgetAndPromptRefresh ||
        needsPromptUpgrade ||
        existing.deprecated
      ) {
        const RETIRED_SKILL_SLUGS = new Set([
          'brainstorming',
          'canvas-design',
          'discernment-nudge',
          'doc-coauthoring',
          'internal-comms',
          'skill-creator',
          'systematic-debugging',
          'teach',
          'theme-factory',
          'web-artifacts-builder',
          'webapp-testing',
          'writing-plans'
        ]);
        const RETIRED_CHIEF_HEAVY_TOOLS = new Set([
          'run_project_script',
          'write_project_file',
          'edit_project_file',
          'rename_project_file',
          'export_office_document',
          'create_pptx_deck',
          'read_pptx_deck',
          'edit_pptx_deck',
          'web_search',
          'fetch_webpage',
          'browser_navigate',
          'browser_click',
          'browser_type',
          'browser_read_page'
        ]);
        const baseTools =
          seed.slug === 'telo-bot' && needsPromptUpgrade
            ? currentTools.filter((t) => !RETIRED_CHIEF_HEAVY_TOOLS.has(t))
            : currentTools;
        const mergedTools = Array.from(new Set([...baseTools, ...seed.toolIds]));
        const cleanedCurrentSkills = currentSkills.filter((s) => !RETIRED_SKILL_SLUGS.has(s));
        const mergedSkills = Array.from(new Set([...cleanedCurrentSkills, ...seed.skillIds]));
        const nextMaxTurns = Math.max(Number(existing.max_turns || 12), seed.maxTurns);
        const nextName = needsLegacyNamePolish ? seed.name : existing.name;
        const nextShortTitle = needsLegacyShortTitle ? seed.shortTitle : existing.short_title || seed.shortTitle;
        appDb.db
          .prepare(
            `UPDATE bots
             SET name = ?, short_title = ?, duty = ?, required_premises = ?, done_means = ?,
                 background_notes = ?, workflow_hint = ?, role_asset_slug = ?,
                 skill_ids_json = ?, tool_ids_json = ?, max_turns = ?, prompt_version = ?, deprecated = 0, updated_at = ?
             WHERE id = ? AND tenant_id = ?`
          )
          .run(
            nextName,
            nextShortTitle,
            seed.duty,
            seed.requiredPremises,
            seed.doneMeans,
            seed.backgroundNotes,
            seed.workflowHint,
            seed.roleAssetSlug,
            JSON.stringify(mergedSkills),
            JSON.stringify(mergedTools),
            nextMaxTurns,
            BUILTIN_PROMPT_VERSION,
            now,
            existing.id,
            tenantId
          );
      }
      continue;
    }
    const id = newId('bot');
    const seedAvatarJson = seed.avatarConfig ? JSON.stringify(seed.avatarConfig) : '';
    appDb.db
      .prepare(
        `INSERT INTO bots (
          id, tenant_id, slug, name, short_title, avatar_style, avatar_text, avatar_config_json,
          role_type, duty, required_premises, done_means, background_notes, workflow_hint, model, thinking_level,
          credit_source, visibility, default_project_id, allowed_delegate_ids_json,
          skill_ids_json, tool_mode, tool_ids_json, kb_ids_json, validator_name,
          role_asset_slug, max_turns, prompt_version, enabled, installed, is_builtin, deprecated, created_by,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'default', 'auto', 'all', NULL, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 1, ?, 1, 0, NULL, ?, ?)`
      )
      .run(
        id,
        tenantId,
        seed.slug,
        seed.name,
        seed.shortTitle,
        seed.avatarStyle,
        seed.avatarText,
        seedAvatarJson,
        seed.roleType,
        seed.duty,
        seed.requiredPremises,
        seed.doneMeans,
        seed.backgroundNotes,
        seed.workflowHint,
        JSON.stringify(seed.allowedDelegateSlugs),
        JSON.stringify(seed.skillIds),
        seed.toolMode,
        JSON.stringify(seed.toolIds),
        seed.validatorName,
        seed.roleAssetSlug,
        seed.maxTurns,
        BUILTIN_PROMPT_VERSION,
        seed.defaultInstalled ? 1 : 0,
        now,
        now
      );
    bySlug.set(seed.slug, {
      slug: seed.slug,
      id,
      name: seed.name,
      short_title: seed.shortTitle,
      duty: seed.duty,
      skill_ids_json: JSON.stringify(seed.skillIds),
      tool_ids_json: JSON.stringify(seed.toolIds),
      max_turns: seed.maxTurns,
      prompt_version: BUILTIN_PROMPT_VERSION,
      is_builtin: 1,
      deprecated: 0
    });
  }
}

export const ensureBuiltinBots = ensureTenantDefaultBots;

/**
 * v0.10.0: Ensures each Bot has a dedicated per-user default workspace project so files/PPTs/HTMLs
 * generated in Messages without binding a manual project always land cleanly and can be previewed.
 */
export function ensureBotDefaultWorkspaceForUser(
  appDb: AppDatabase,
  user: UserDTO,
  bot: BotDTO
): { projectId: string; projectName: string; created: boolean } {
  if (bot.defaultProjectId) {
    const manual = appDb.db
      .prepare('SELECT id, name FROM projects WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(bot.defaultProjectId, user.tenantId, user.id) as { id: string; name: string } | undefined;
    if (manual) {
      return { projectId: manual.id, projectName: manual.name, created: false };
    }
  }

  const existing = appDb.db
    .prepare(
      `SELECT id, name FROM projects
       WHERE tenant_id = ? AND user_id = ? AND owner_bot_id = ?
       ORDER BY created_at ASC LIMIT 1`
    )
    .get(user.tenantId, user.id, bot.id) as { id: string; name: string } | undefined;

  if (existing) {
    return { projectId: existing.id, projectName: existing.name, created: false };
  }

  const projectId = newId('proj');
  const projectName = `${bot.name} · 工作区`;
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `INSERT INTO projects (id, tenant_id, user_id, group_id, name, description, is_bot_workspace, owner_bot_id, created_at)
       VALUES (?, ?, ?, NULL, ?, ?, 1, ?, ?)`
    )
    .run(
      projectId,
      user.tenantId,
      user.id,
      projectName,
      `${bot.name} 的默认专属工作区，存放未指定项目时生成的文稿、表格、演示稿与网页产物。`,
      bot.id,
      now
    );

  return { projectId, projectName, created: true };
}

export function listBotsForUser(appDb: AppDatabase, user: UserDTO): BotDTO[] {
  ensureTenantDefaultBots(appDb, user.tenantId);
  const rows = appDb.db
    .prepare(
      `SELECT * FROM bots
       WHERE tenant_id = ? AND COALESCE(deprecated, 0) = 0
       ORDER BY CASE WHEN role_type = 'coordinator' THEN 0 ELSE 1 END, installed DESC, is_builtin DESC, created_at ASC`
    )
    .all(user.tenantId) as unknown as BotRow[];

  return rows
    .map(mapBotRow)
    .filter((b) => {
      if (user.role === 'admin') return true;
      if (b.visibility === 'all') return true;
      if (b.visibility === 'owner') {
        const raw = rows.find((r) => r.id === b.id);
        return raw?.created_by === user.id;
      }
      return false;
    });
}

export function getBotByIdOrSlug(appDb: AppDatabase, tenantId: string, idOrSlug: string): BotDTO | null {
  ensureTenantDefaultBots(appDb, tenantId);
  const row = appDb.db
    .prepare('SELECT * FROM bots WHERE tenant_id = ? AND (id = ? OR slug = ?) LIMIT 1')
    .get(tenantId, idOrSlug, idOrSlug) as unknown as BotRow | undefined;
  return row ? mapBotRow(row) : null;
}

export function listBotTeamsForUser(appDb: AppDatabase, user: UserDTO): BotTeamDTO[] {
  const allBots = listBotsForUser(appDb, user);
  const bySlug = new Map(allBots.map((b) => [b.slug, b]));

  return BUILTIN_TEAM_SEEDS.map((t) => {
    const members = t.memberSlugs.map((m) => {
      const bot = bySlug.get(m.slug);
      return {
        botSlug: m.slug,
        botId: bot?.id,
        name: bot?.name || m.slug,
        roleBadge: m.roleBadge,
        summary: bot ? bot.duty.slice(0, 44) : '',
        avatarStyle: bot?.avatarStyle || 'bot-blue',
        avatarText: bot?.avatarText || 'B',
        avatarConfig: bot?.avatarConfig,
        installed: Boolean(bot?.installed)
      };
    });
    const installedCount = members.filter((m) => m.installed).length;
    return {
      id: `team-${t.slug}`,
      slug: t.slug,
      name: t.name,
      category: t.category,
      summary: t.summary,
      coordinatorLabel: 'Telo Bot 带队分活',
      samplePrompts: t.samplePrompts,
      members,
      allInstalled: installedCount === members.length && members.length > 0,
      installedCount
    };
  });
}

export function installBotTeamForUser(
  appDb: AppDatabase,
  user: UserDTO,
  teamSlug: string
): { team: BotTeamDTO; installedNow: BotDTO[]; reused: BotDTO[] } {
  ensureTenantDefaultBots(appDb, user.tenantId);
  const seed = BUILTIN_TEAM_SEEDS.find((t) => t.slug === teamSlug);
  if (!seed) {
    throw new Error('未找到对应的专家团模板');
  }
  const now = new Date().toISOString();
  const installedNow: BotDTO[] = [];
  const reused: BotDTO[] = [];

  for (const m of seed.memberSlugs) {
    const bot = getBotByIdOrSlug(appDb, user.tenantId, m.slug);
    if (!bot) continue;
    if (bot.installed) {
      reused.push(bot);
    } else {
      appDb.db
        .prepare('UPDATE bots SET installed = 1, enabled = 1, updated_at = ? WHERE id = ?')
        .run(now, bot.id);
      const refreshed = getBotByIdOrSlug(appDb, user.tenantId, bot.id);
      if (refreshed) installedNow.push(refreshed);
    }
  }

  const team = listBotTeamsForUser(appDb, user).find((t) => t.slug === teamSlug)!;
  return { team, installedNow, reused };
}

function synthesizeBotFromSentence(rawPrompt: string): CreateBotRequest {
  const prompt = rawPrompt.trim();
  // Extract a crisp 2-6 char Bot name
  const nameMatch =
    /(?:叫|名为|叫做|建一个|新建一个|创建|做一个)\s*[「“"']?([\u4e00-\u9fa5A-Za-z0-9_-]{2,8})[」”"']?/.exec(prompt);
  let name = nameMatch?.[1] || '';
  name = name.replace(/(?:助手|专家|机器人)$/u, (m) => (name.length > 4 ? '' : m));
  if (!name || name.length < 2) {
    name = prompt.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').slice(0, 4) || '专属助手';
  }
  if (name.length > 8) name = name.slice(0, 8);

  const isData = /数据|表格|统计|成绩|财务|excel|csv/i.test(prompt);
  const isReview = /审|查|核对|评审|质检|合规/i.test(prompt);
  const isResearch = /科研|文献|论文|引文|课题/i.test(prompt);
  const isTeach = /课|教案|作业|学生|题|辅导|高数|英语|答疑/i.test(prompt);
  const isDoc = /公文|通知|请示|纪要|邮件|报告|致辞/i.test(prompt);
  const isDev = /研发|代码|脚本|程序|电脑|排障|修电脑|报错|bug|运维|端口|网络|\bprd\b|产品经理|自动化|前端|后端/i.test(prompt);
  const isBid = /标书|招标|投标|废标|采购文件|偏离表/i.test(prompt);
  const isLegal = /法务|合同|协议|条款|违约|侵权|\bnda\b/i.test(prompt);
  const isFinance = /记账|对账|报税|税务|发票|财务|流水|经费|报销/i.test(prompt);

  const matchedAvatar = synthesizeBotAvatarFromText(prompt);
  const avatarStyle: BotAvatarStyle = matchedAvatar.avatarStyle;
  const avatarConfig: BotAvatarConfig = matchedAvatar.avatarConfig;

  const skillIds: string[] = ['verification-before-completion'];
  const toolIds: string[] = [
    'read_project_file',
    'write_project_file',
    'edit_project_file',
    'list_project_files',
    'find_project_files',
    'search_project_files',
    'run_project_script',
    'search_knowledge_base',
    'read_knowledge_base_file',
    'save_bot_note',
    'ask_clarification',
    'load_skill_guide'
  ];

  if (isData) {
    skillIds.push('xlsx');
    toolIds.push('analyze_csv_table', 'export_office_document');
  }
  if (isReview) {
    skillIds.push('grill-me');
  }
  if (isResearch) {
    skillIds.push('pdf', 'docx');
    toolIds.push('fetch_url', 'format_academic_citation', 'export_office_document');
  }
  if (isTeach) {
    skillIds.push('instructional-design');
    toolIds.push('generate_quiz_sheet', 'export_ics_calendar');
  }
  if (isDoc) {
    skillIds.push('docx', 'humanizer-chinese');
    toolIds.push('export_office_document');
  }
  if (isDev) {
    skillIds.push('code-engineering', 'pc-and-incident-fix', 'pm-write-spec', 'review-code');
    toolIds.push('run_local_command', 'web_search', 'fetch_webpage', 'browser_navigate', 'browser_read_page');
  }
  if (isBid) {
    skillIds.push('bid-rfp-breakdown', 'bid-proposal-drafting', 'bid-disqualification-audit', 'pdf', 'docx', 'xlsx');
    toolIds.push('export_office_document', 'manage_task_checklist', 'web_search', 'fetch_webpage');
  }
  if (isLegal) {
    skillIds.push('contract-risk-review', 'pdf', 'docx');
    toolIds.push('export_office_document', 'web_search', 'fetch_webpage');
  }
  if (isFinance) {
    skillIds.push('finance-bookkeeping-reconcile', 'finance-tax-budget-reminder', 'xlsx', 'pdf');
    toolIds.push('analyze_csv_table', 'export_office_document', 'manage_scheduled_task');
  }
  if (isTeach && /大纲|讲义|题库|批改|组卷/i.test(prompt)) {
    skillIds.push('course-syllabus-handout', 'quiz-grading-review', 'docx');
    toolIds.push('export_office_document', 'generate_quiz_sheet');
  }
  if (/ppt|pptx|课件|幻灯片|演示文稿/i.test(prompt)) {
    skillIds.push('pptx');
    toolIds.push('create_pptx_deck', 'read_pptx_deck', 'edit_pptx_deck');
  }

  const distilledDuty = prompt
    .replace(
      /^(?:请)?(?:帮我|替我|给我)?(?:建一个|新建一个|创建一个|做一个|建|新建|创建)(?:叫|名为|叫做)?\s*[「“"']?[\u4e00-\u9fa5A-Za-z0-9_-]{1,12}[」”"']?[，,、：:\s]*/u,
      ''
    )
    .trim();

  return {
    name,
    shortTitle: isDev
      ? '研发 · 排障'
      : isTeach
        ? '教学岗位'
        : isResearch
          ? '科研岗位'
          : isData
            ? '数据岗位'
            : isDoc
              ? '办公岗位'
              : '自定义助手',
    avatarStyle,
    avatarText: name.slice(0, 1),
    avatarConfig,
    duty:
      distilledDuty.length >= 6
        ? distilledDuty
        : prompt.length >= 12
          ? prompt
          : `${name}：围绕「${prompt}」负责日常分析、起草、核对与交付，缺依据一律标注待补。`,
    requiredPremises: isDev
      ? '目标与使用场景；涉及代码时确认仓库目录，排查故障时确认现象与报错原文（备忘已有就不重复问）。'
      : '任务目标、口径标准与原始参考材料（备忘或项目文件已有就不重复问）。',
    doneMeans: isDev
      ? '改动与脚本经实跑验证通过、排障基于真实诊断证据并复验恢复，先给一句话结论。'
      : '核心数字与规范已核对无误，涉及文件交付时已落盘到项目目录并给出简明结论。',
    backgroundNotes: isDev
      ? '铁律：先拿真实诊断证据再动方案；写代码/脚本必须实跑验证通过；涉及改系统/装软件等用户点击批准；用户立下的规矩记入 save_bot_note。'
      : '铁律：缺关键前提先用 ask_clarification 问清再干；涉及计算或批量核对用 run_project_script 算准；用户立下的规矩记入 save_bot_note。',
    workflowHint: isDev
      ? '确认目标与现场 → 只读诊断或读代码 → 最小改动实现 → 实跑验证并简明交付。'
      : '核对前提与已有资料 → 按需脚本计算或起草 → 落盘并核验 → 简明交付。',
    skillIds: Array.from(new Set(skillIds)),
    toolMode: 'selected',
    toolIds: Array.from(new Set(toolIds)),
    allowedDelegateBotIds: [],
    visibility: 'all',
    maxTurns: isDev ? 24 : 18
  };
}

export function createBotsRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/bots', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bots = listBotsForUser(appDb, user);
    const installedBots = bots.filter((b) => b.installed);
    const teams = listBotTeamsForUser(appDb, user);
    const runs = listRecentAgentRuns(appDb, user.tenantId, user.id, 25);
    res.json({
      bots,
      installedBots,
      teams,
      toolCatalog: ALL_TOOL_CATALOG,
      runs
    });
  });

  router.get('/bots/tools-catalog', (_req, res) => {
    res.json({ tools: ALL_TOOL_CATALOG });
  });

  router.get('/bots/runs', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const runs = listRecentAgentRuns(appDb, user.tenantId, user.id, 40);
    res.json({ runs });
  });

  router.get('/bots/space-members', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        `SELECT id, username, display_name, role, created_at
         FROM users
         WHERE tenant_id = ? AND COALESCE(disabled, 0) = 0
         ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC`
      )
      .all(user.tenantId) as unknown as Array<{
      id: string;
      username: string;
      display_name: string;
      role: string;
      created_at: string;
    }>;
    res.json({
      members: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.display_name || r.username,
        role: r.role,
        isSelf: r.id === user.id
      }))
    });
  });

  router.post('/bots', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as CreateBotRequest;
    const name = String(body.name || '').trim();
    const duty = String(body.duty || '').trim();
    if (!name || !duty) {
      res.status(400).json({ error: '请填写助手名称和职责说明' });
      return;
    }
    const id = newId('bot');
    const slug = `custom-${id.slice(-8)}`;
    const now = new Date().toISOString();
    const customConfig = normalizeBotAvatarConfig(body.avatarConfig);
    const derivedAvatar = customConfig
      ? { avatarStyle: body.avatarStyle || paletteToAvatarStyle(customConfig.palette), avatarConfig: customConfig }
      : body.avatarStyle
        ? { avatarStyle: body.avatarStyle, avatarConfig: resolveBotAvatarConfig(body.avatarStyle) }
        : synthesizeBotAvatarFromText(`${name} ${duty}`);

    appDb.db
      .prepare(
        `INSERT INTO bots (
          id, tenant_id, slug, name, short_title, avatar_style, avatar_text, avatar_config_json,
          role_type, duty, required_premises, done_means, background_notes, workflow_hint, model, thinking_level,
          credit_source, visibility, default_project_id, allowed_delegate_ids_json,
          skill_ids_json, tool_mode, tool_ids_json, kb_ids_json, validator_name,
          role_asset_slug, max_turns, enabled, installed, is_builtin, created_by,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'specialist', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, 1, 0, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        slug,
        name.slice(0, 24),
        String(body.shortTitle || '自定义助手').slice(0, 16),
        derivedAvatar.avatarStyle,
        (body.avatarText || name.slice(0, 1) || 'B').slice(0, 2),
        JSON.stringify(derivedAvatar.avatarConfig),
        duty.slice(0, 2000),
        String(body.requiredPremises || '').slice(0, 1000),
        String(body.doneMeans || '').slice(0, 1000),
        String(body.backgroundNotes || '').slice(0, 2000),
        String(body.workflowHint || '').slice(0, 1000),
        String(body.model || '').trim(),
        body.thinkingLevel || 'default',
        body.creditSource || 'auto',
        body.visibility || 'all',
        body.defaultProjectId ?? null,
        JSON.stringify(Array.isArray(body.allowedDelegateBotIds) ? body.allowedDelegateBotIds : []),
        JSON.stringify(Array.isArray(body.skillIds) ? body.skillIds : []),
        body.toolMode === 'selected' ? 'selected' : 'all',
        JSON.stringify(Array.isArray(body.toolIds) ? body.toolIds : []),
        JSON.stringify(Array.isArray(body.kbIds) ? body.kbIds : []),
        body.validatorName ?? null,
        Math.max(2, Math.min(30, Number(body.maxTurns || 16))),
        user.id,
        now,
        now
      );
    const bot = getBotByIdOrSlug(appDb, user.tenantId, id);
    res.status(201).json({ bot });
  });

  router.post('/bots/quick-create', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const reqBody = (req.body || {}) as { prompt?: string; avatarConfig?: BotAvatarConfig };
    const prompt = String(reqBody.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: '请用一句话描述你想新建的助手' });
      return;
    }
    const fallbackSpec = synthesizeBotFromSentence(prompt);
    const { spec, source: draftSource } = await draftBotFromSentenceWithModel({
      appDb,
      user,
      sentence: prompt,
      fallback: fallbackSpec
    });
    const customConfig = normalizeBotAvatarConfig(reqBody.avatarConfig);
    const finalAvatarConfig = customConfig || spec.avatarConfig || resolveBotAvatarConfig(spec.avatarStyle);
    const finalAvatarStyle = customConfig ? paletteToAvatarStyle(customConfig.palette) : spec.avatarStyle || 'pen-coral';
    const id = newId('bot');
    const slug = `custom-${id.slice(-8)}`;
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO bots (
          id, tenant_id, slug, name, short_title, avatar_style, avatar_text, avatar_config_json,
          role_type, duty, required_premises, done_means, background_notes, workflow_hint, model, thinking_level,
          credit_source, visibility, default_project_id, allowed_delegate_ids_json,
          skill_ids_json, tool_mode, tool_ids_json, kb_ids_json, validator_name,
          role_asset_slug, max_turns, enabled, installed, is_builtin, created_by,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'specialist', ?, ?, ?, ?, ?, '', 'default', 'auto', 'all', NULL, '[]', ?, 'selected', ?, '[]', NULL, NULL, ?, 1, 1, 0, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        slug,
        spec.name,
        spec.shortTitle || '自定义助手',
        finalAvatarStyle,
        spec.avatarText || spec.name.slice(0, 1),
        JSON.stringify(finalAvatarConfig),
        spec.duty,
        spec.requiredPremises || '',
        spec.doneMeans || '',
        spec.backgroundNotes || '',
        spec.workflowHint || '',
        JSON.stringify(spec.skillIds || []),
        JSON.stringify(spec.toolIds || []),
        spec.maxTurns || 18,
        user.id,
        now,
        now
      );
    const bot = getBotByIdOrSlug(appDb, user.tenantId, id);
    res.status(201).json({ bot, draftSource });
  });

  router.post('/bots/teams/:slug/install', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    try {
      const result = installBotTeamForUser(appDb, user, req.params.slug);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : '添加专家团失败' });
    }
  });

  router.patch('/bots/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const b = (req.body || {}) as UpdateBotRequest;
    const now = new Date().toISOString();

    const nextName = b.name !== undefined ? String(b.name).trim().slice(0, 24) || existing.name : existing.name;
    const nextShort = b.shortTitle !== undefined ? String(b.shortTitle).trim().slice(0, 16) : existing.shortTitle;
    const nextAvatarConfig = normalizeBotAvatarConfig(b.avatarConfig);
    const nextAvatarStyle = nextAvatarConfig
      ? b.avatarStyle ?? paletteToAvatarStyle(nextAvatarConfig.palette)
      : b.avatarStyle ?? existing.avatarStyle;
    const nextAvatarConfigJson = nextAvatarConfig
      ? JSON.stringify(nextAvatarConfig)
      : b.avatarStyle && b.avatarStyle !== existing.avatarStyle
        ? JSON.stringify(resolveBotAvatarConfig(b.avatarStyle))
        : existing.avatarConfig
          ? JSON.stringify(existing.avatarConfig)
          : '';
    const nextAvatarText =
      b.avatarText !== undefined ? String(b.avatarText).trim().slice(0, 2) || nextName.slice(0, 1) : existing.avatarText;
    const nextDuty = b.duty !== undefined ? String(b.duty).slice(0, 2000) : existing.duty;
    const nextPremises =
      b.requiredPremises !== undefined ? String(b.requiredPremises).slice(0, 1000) : existing.requiredPremises || '';
    const nextDoneMeans =
      b.doneMeans !== undefined ? String(b.doneMeans).slice(0, 1000) : existing.doneMeans || '';
    const nextBg = b.backgroundNotes !== undefined ? String(b.backgroundNotes).slice(0, 2000) : existing.backgroundNotes;
    const nextWorkflow = b.workflowHint !== undefined ? String(b.workflowHint).slice(0, 1000) : existing.workflowHint;
    const nextModel = b.model !== undefined ? String(b.model).trim() : existing.model;
    const nextThinking = b.thinkingLevel ?? existing.thinkingLevel;
    const nextCredit = b.creditSource ?? existing.creditSource;
    const nextVis = b.visibility ?? existing.visibility;
    const nextProj = b.defaultProjectId !== undefined ? b.defaultProjectId : existing.defaultProjectId;
    const nextDelegates =
      b.allowedDelegateBotIds !== undefined ? b.allowedDelegateBotIds : existing.allowedDelegateBotIds;
    const nextSkills = b.skillIds !== undefined ? b.skillIds : existing.skillIds;
    const nextToolMode = b.toolMode ?? existing.toolMode;
    const nextTools = b.toolIds !== undefined ? b.toolIds : existing.toolIds;
    const nextKbs = b.kbIds !== undefined ? b.kbIds : existing.kbIds;
    const nextValidator = b.validatorName !== undefined ? b.validatorName : existing.validatorName;
    const nextMaxTurns =
      b.maxTurns !== undefined ? Math.max(2, Math.min(30, Number(b.maxTurns) || 12)) : existing.maxTurns;
    const nextEnabled = existing.roleType === 'coordinator' ? true : b.enabled ?? existing.enabled;
    const nextInstalled = existing.roleType === 'coordinator' ? true : b.installed ?? existing.installed;

    appDb.db
      .prepare(
        `UPDATE bots
         SET name = ?, short_title = ?, avatar_style = ?, avatar_text = ?, avatar_config_json = ?,
             duty = ?, required_premises = ?, done_means = ?, background_notes = ?, workflow_hint = ?, model = ?,
             thinking_level = ?, credit_source = ?, visibility = ?, default_project_id = ?,
             allowed_delegate_ids_json = ?, skill_ids_json = ?, tool_mode = ?,
             tool_ids_json = ?, kb_ids_json = ?, validator_name = ?, max_turns = ?,
             enabled = ?, installed = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`
      )
      .run(
        nextName,
        nextShort,
        nextAvatarStyle,
        nextAvatarText,
        nextAvatarConfigJson,
        nextDuty,
        nextPremises,
        nextDoneMeans,
        nextBg,
        nextWorkflow,
        nextModel,
        nextThinking,
        nextCredit,
        nextVis,
        nextProj,
        JSON.stringify(nextDelegates),
        JSON.stringify(nextSkills),
        nextToolMode,
        JSON.stringify(nextTools),
        JSON.stringify(nextKbs),
        nextValidator,
        nextMaxTurns,
        nextEnabled ? 1 : 0,
        nextInstalled ? 1 : 0,
        now,
        existing.id,
        user.tenantId
      );

    const updated = getBotByIdOrSlug(appDb, user.tenantId, existing.id);
    res.json({ bot: updated });
  });

  // Per-Bot persistent notes (rules / lessons / background)
  router.get('/bots/:id/notes', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bot = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!bot) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const notes = listBotNotesForUser(appDb, user.tenantId, user.id, bot.id);
    res.json({ notes });
  });

  router.post('/bots/:id/notes', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bot = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!bot) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const body = (req.body || {}) as { kind?: string; content?: string; sourceQuote?: string };
    try {
      const saved = upsertBotNoteForUser(appDb, user.tenantId, user.id, bot.id, {
        kind: body.kind,
        content: String(body.content || ''),
        sourceQuote: body.sourceQuote
      });
      res.status(saved.created ? 201 : 200).json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存备忘失败' });
    }
  });

  router.delete('/bots/:id/notes/:noteId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bot = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!bot) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const ok = deleteBotNoteForUser(appDb, user.tenantId, user.id, bot.id, req.params.noteId);
    res.json({ ok });
  });

  router.post('/bots/:id/workspace', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const bot = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!bot) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    const ws = ensureBotDefaultWorkspaceForUser(appDb, user, bot);
    res.json({ workspace: ws });
  });

  router.delete('/bots/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = getBotByIdOrSlug(appDb, user.tenantId, req.params.id);
    if (!existing) {
      res.status(404).json({ error: '未找到该助手' });
      return;
    }
    if (existing.roleType === 'coordinator') {
      res.status(400).json({ error: '空间总协调者 Telo Bot 不能移除' });
      return;
    }
    if (existing.isBuiltin) {
      appDb.db
        .prepare('UPDATE bots SET installed = 0, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .run(new Date().toISOString(), existing.id, user.tenantId);
    } else {
      appDb.db.prepare('DELETE FROM bots WHERE id = ? AND tenant_id = ?').run(existing.id, user.tenantId);
    }
    res.json({ ok: true });
  });

  return router;
}
