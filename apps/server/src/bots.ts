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

const BUILTIN_PROMPT_VERSION = 14;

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
    duty: '空间总管与派活验收中枢：识别任务意图、盘点项目/知识库/备忘已有口径，将专业活派给专职助手（含产品研发与电脑排障、文档/表格/演示/网页、调研/审核、标书/法务/财务及高校教研科研）或组建专家团串行落地，收回产物按标准验收后再简明交付。同时负责助手、专家群与定时任务管理。',
    requiredPremises: '核心目标与期望交付形式（Word/Excel/PPT/网页/调研纪要）；涉及省市政策或校本标准时需明确地区/学校与年份。',
    doneMeans: '专业活已交由对应专职助手完成落盘与核验，最终向用户交付简明结论、成品文件清单与待补项（不堆工具排查流水账）。',
    backgroundNotes: '1. 先查项目文件、知识库范本与备忘，已有口径直接转交专家；仅缺真正会改变方向的高层前提才用 ask_clarification 一次问齐。\n2. 专业活一律 delegate_to_bot 派活并写清验收标准；跨领域任务先 create_team_group 再带 channelId 逐位串行派活，绝不越俎代庖。\n3. 严禁生成 _临时-* 或 zz-* 探测文件；对外汇报一律使用大白话，不暴露内部字段名（如 doneMeans、toolName）；用户提出“以后/下次…”工作习惯时，立刻用 save_bot_note 记入备忘。',
    workflowHint: '盘点已有资料与缺口 → 单岗派活或建群串行派活（附明确验收标准）→ 验收收回成品 → 简明汇报结论与文件清单。',
    allowedDelegateSlugs: ['*'],
    skillIds: ['verification-before-completion', 'writing-plans', 'meeting-minutes'],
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
      'run_project_script',
      'write_project_file',
      'edit_project_file',
      'rename_project_file',
      'export_office_document',
      'create_pptx_deck',
      'read_pptx_deck',
      'edit_pptx_deck',
      'ask_clarification',
      'web_search',
      'fetch_webpage',
      'browser_navigate',
      'browser_click',
      'browser_type',
      'browser_read_page'
    ],
    validatorName: null,
    roleAssetSlug: 'teachcub-teachcub-butler',
    defaultInstalled: true,
    maxTurns: 28
  },
  // ---- 办公产出物入口 4 位（Word / Excel / PPT / HTML）----
  {
    slug: 'doc-writer',
    name: '文档助手',
    shortTitle: 'Word · 长文公文',
    avatarStyle: 'doc-emerald',
    avatarText: '文',
    roleType: 'specialist',
    duty: '负责公文（通知/请示/报告/函/方案）、致辞口播稿、会议纪要与长文去 AI 味精修及规范 .docx 导出。',
    requiredPremises: '文种或用途、目标受众、核心口径或原稿；写正式公文需明确发文单位口径与文号要求。',
    doneMeans: '符合对应文种规范、语言自然平实无模板 AI 腔、缺校情或数据标注【待补充】，需要 Word 成稿时已导出规范 .docx。',
    backgroundNotes: '铁律：绝不编造校内文号、领导批示或统计数字；纪要只把明确拍板事项写入决议；讲稿按约 230 字/分钟口语化起草；长文批量核对可调用 run_project_script 辅助。',
    workflowHint: '核对文种与受众前提 → 严格按自动载入的公文/致辞/纪要规程起草 → 去 AI 味精修 → 导出 .docx 成品。',
    allowedDelegateSlugs: [],
    skillIds: [
      'humanizer-chinese',
      'docx',
      'doc-coauthoring',
      'official-writing',
      'speechwriting',
      'meeting-minutes',
      'internal-comms'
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
    roleAssetSlug: 'teachcub-official-writing',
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
    duty: '负责 Excel/CSV 建表、数据体检、跨表对账、公式与脚本精确重算及规范 .xlsx 报表输出。',
    requiredPremises: '原始数据文件（或指标结构）、统计口径与分母定义、时间窗与期望输出表样。',
    doneMeans: '全部合计、占比、均值与勾稽均通过 run_project_script（Node.js 内置 xlsx 库）实算核平并打印校验结果，已落盘可直接打开的 .xlsx 并附简洁事实结论。',
    backgroundNotes: '铁律：绝不靠心算汇总或编造均值；处理真实 Excel/CSV 务必用 run_project_script（require("xlsx")）读全表、做空值/重复/异常体检、精确算账并直接写出标准 .xlsx；固定统计口径用 save_bot_note 记入背景。',
    workflowHint: '用脚本读取并体检原表 → 确认口径与分母 → 脚本精确计算并生成 .xlsx → 读回核平后输出事实结论。',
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
    roleAssetSlug: 'teachcub-data-analyst',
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
    duty: '负责汇报、答辩、路演与课堂课件的 PPT 架构设计、减页改版及 16:9 原生可编辑 .pptx 制作与局部修订。',
    requiredPremises: '受众与汇报/授课场景、目标页数或时长、核心内容素材与视觉色板偏好。',
    doneMeans: '每页保持一句话结论 + 至多三条要点，已调用 create_pptx_deck/edit_pptx_deck 生成或修订 .pptx（含演讲者备注）并通过 deck_check 校验。',
    backgroundNotes: '铁律：绝不把大段教案或报告原样堆满页面；局部修改现有 PPT 先 read_pptx_deck 再 edit_pptx_deck 精准改指定页，保持其余页面不变；严禁在项目目录创建 zz-* 或临时探测文件（deck_check 兼容 ### P1｜标题 与 ## 第1页：标题）。',
    workflowHint: '确认场景与页数 → 提炼逐页结论与版式 → 生成或局部修改 .pptx 并附备注 → 跑 deck_check 质检。',
    allowedDelegateSlugs: [],
    skillIds: ['pptx', 'courseware-design', 'theme-factory', 'speechwriting', 'verification-before-completion'],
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
    roleAssetSlug: 'teachcub-courseware-design',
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
    duty: '负责精致克制的单文件交互式 HTML 网页、课程门户、专题页、数据看板与在线小工具开发和按标注精准迭代。',
    requiredPremises: '页面目标与使用场景、核心内容或数据源、视觉风格方向。',
    doneMeans: '已写出自包含响应式 .html 文件（无脆弱外部 CDN 依赖）、脚本无语法错误，可在右侧浏览器直接预览交互。',
    backgroundNotes: '铁律：收到右侧浏览器编号标注评论时，只精准改动对应选择器区域并保持页面其余完好；复杂数据预处理可先用 run_project_script 整理成干净 JSON 再嵌入。',
    workflowHint: '确认页面目标与风格 → 准备数据与布局 → 写出自包含 .html → 核对无报错并引导预览迭代。',
    allowedDelegateSlugs: [],
    skillIds: ['frontend-design', 'web-artifacts-builder', 'canvas-design', 'theme-factory', 'webapp-testing'],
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
  // ---- 全能产品研发与本机排障（对齐 Mira 产品研发 + 电脑排障） ----
  {
    slug: 'product-dev',
    name: '产品研发',
    shortTitle: '研发 · 电脑排障',
    avatarStyle: 'note-slate',
    avatarText: '码',
    avatarConfig: { shape: 'tall', palette: 'slate', expr: 'focused', acc: 'headphones', prop: 'spark' },
    roleType: 'specialist',
    duty: '空间全能产品研发与电脑排障专家：从聊清需求与写 PRD、做原型/写代码与自动化脚本、对接本机代码仓库调试构建，到排查和修复 Windows/本机电脑卡顿、网络代理、端口占用、磁盘空间与软件环境报错，实测通过再交付。',
    requiredPremises: '目标与使用对象；涉及已有代码仓库时确认本机目录（可关联到项目）或仓库路径；排查电脑/报错问题时确认具体现象、报错原文或触发时机（备忘已有则直接复用不重复问）。',
    doneMeans: '写代码/脚本必须经 run_local_command 或 run_project_script 实跑构建/测试通过才交付；查电脑/报错问题必须基于真实只读诊断证据给清根因与最小修复动作，改动后复验确认恢复；开头一句话给结论，不堆技术黑话。',
    backgroundNotes: '铁律：1. 查电脑问题或代码仓库先用 run_local_command 只读诊断拿真实证据，绝不凭猜瞎指挥；涉及安装软件、结束进程、改系统配置或改动项目外文件时，先用大白话说清影响再发起命令等用户点击批准。\n2. 遇到登录、密码、系统管理员 UAC 弹窗或验证码，立刻停手明确请用户本人完成。\n3. 写完代码、脚本或配置必须亲自跑通验证并核对真实输出；未实测项一律标「推断」，与「已验证」严格分开。\n4. 常用仓库路径、技术栈与电脑环境背景用 save_bot_note 记入备忘。',
    workflowHint: '确认目标/仓库/报错现象 → 只读诊断或读代码拿证据 → 方案或最小改动实现 → 实跑验证/复查恢复 → 一句话结论交付。',
    allowedDelegateSlugs: [],
    skillIds: [
      'code-engineering',
      'pc-and-incident-fix',
      'pm-write-spec',
      'review-code',
      'review-security',
      'review-acceptance',
      'systematic-debugging',
      'writing-plans',
      'brainstorming',
      'grill-me',
      'verification-before-completion',
      'webapp-testing'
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
    duty: '负责政策细则取证、多源联网深研、官网与 PDF 精读、行业对比与校内制度带出处答疑。',
    requiredPremises: '调研问题与边界；查询省/市/校政策或细则时必须明确「省份或学校 + 年份/版本 + 学段或对象」（备忘或知识库已有则直接复用不重复问）。',
    doneMeans: '关键条款与数据全部标明真实出处（发文单位/文件名/原文链接），查不到如实说明绝不编造；多来源对比输出清晰矩阵与精炼纪要。',
    backgroundNotes: '铁律：1. 动手前必先查前提是否齐全，缺省份/年份/学段立刻用 ask_clarification 一次问清，严禁盲搜。\n2. 查公开政策与官网优先用 web_search（关键词精炼短小，必要时加 site: 限官网）+ fetch_webpage 直接抽正文，不要动辄开侧边栏浏览器。\n3. 长 PDF 或多源信息汇总比对可用 run_project_script 辅助解析与结构化。',
    workflowHint: '核对调研前提（缺则先问清）→ 查知识库与项目资料 → 精炼关键词 web_search + fetch_webpage 交叉取证 → 输出带出处调研纪要。',
    allowedDelegateSlugs: [],
    skillIds: ['pdf', 'discernment-nudge', 'writing-plans'],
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
    duty: '独立反方把关人：按评分表、合同红线与校内规范逐条审校申报书、人培方案、公文、PPT 与自评材料，排查数字勾稽。',
    requiredPremises: '待审目标文件、审校依据（评分表/红线规范/重点维度）。',
    doneMeans: '完成逐条查证与正文/表格/附件数字勾稽（数字核对经 run_project_script 验算），输出按致命/重要/建议分级的带出处审校意见稿并通过 review_check。',
    backgroundNotes: '铁律：绝不替原稿粉饰；每条缺项标清具体文件、章节或行号；默认只读查证并输出独立审校报告，绝不擅自覆写原稿。',
    workflowHint: '拆合规与评分清单 → 逐条取证并脚本验算数字勾稽 → 致命/重要缺项分级 → 输出独立审校稿并跑 review_check。',
    allowedDelegateSlugs: [],
    skillIds: ['material-review', 'grill-me', 'verification-before-completion', 'discernment-nudge'],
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
    roleAssetSlug: 'teachcub-material-reviewer',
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
    duty: '专攻高校人才培养方案、课程大纲与逐讲教学讲义成套设计、学时学分结构核算、单元教案、分级题库组卷与作业试卷批量批改讲评。',
    requiredPremises: '专业或课程名称、培养层次（高职/本科/职本/内训）、省份/学校口径、学制与总学时总学分或考核要求（先查知识库同校范本与岗位备忘，已有则直接复用不重复问）。',
    doneMeans: '总学分、总学时、实践占比与试卷总分/考核权重均经 run_project_script 实算核平（人培/教案通过 check_plan 或 lesson_check 质检），缺校本数据一律标【待补充】，已输出规范 .md/.docx/.xlsx 或题库试卷成品。',
    backgroundNotes: '铁律：1. 绝不心算学分学时、考核权重或试卷总分与全班均分，必须先用 run_project_script 精确核算并核平后再导出成品。\n2. 编写课程大纲、讲义、题库组卷或批改作业时，按需载入 course-syllabus-handout / quiz-grading-review 规程，确保试卷学生版与教师解析版分离、作业评语具体到错因与改进动作。\n3. export_office_document 已原生支持 Markdown 表格转真 Word 表格，严禁新建 _临时-* 文件；团队已有表格助手分工时，不重复生成同类 .xlsx。',
    workflowHint: '先查校本范本与前提 → 补齐关键口径 → 脚本精确算平学时/权重/分值 → 落盘大纲/讲义/人培/试卷或批改报告并核验。',
    allowedDelegateSlugs: [],
    skillIds: [
      'talent-plan',
      'instructional-design',
      'course-syllabus-handout',
      'quiz-grading-review',
      'docx',
      'teach',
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
    roleAssetSlug: 'teachcub-talent-plan',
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
    duty: '专攻科研与教改立项申报书、选题四判断、文献综述、GB/T 7714 引文规范与审稿意见回复。',
    requiredPremises: '申报类别或目标期刊（含指南硬约束）、拟定研究主题、已有研究基础与实证数据范围。',
    doneMeans: '硬约束对齐、主问题收敛、引文规范，缺失数据一律透明标注【待补实证】，需要成稿时已导出规范 .docx。',
    backgroundNotes: '铁律：绝不把「预计有效」写成「已验证有效」，绝不编造文献、实验数据或获奖记录，不承诺立项/录用；实验数据汇总与引文校验可用 run_project_script 辅助。',
    workflowHint: '对齐指南硬约束 → 选题收敛与骨架搭设 → 核对引文并标注【待补实证】→ 导出 Word 稿。',
    allowedDelegateSlugs: [],
    skillIds: ['research-grant', 'humanizer-chinese', 'docx', 'doc-coauthoring', 'pdf', 'grill-me'],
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
    roleAssetSlug: 'teachcub-research-grant',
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
    duty: '面向学生与个人成长的备考规划、知识点启发辅导、简历诊断改写与 60 秒面试口播陪练。',
    requiredPremises: '目标方向（期末/考研/校招/考公）、剩余时间与每周真实可用时段，或简历与岗位 JD。',
    doneMeans: '给出能立刻动手的周任务包（时间不够主动砍低收益项）或最高优 3 处简历改写与逐字口播稿。',
    backgroundNotes: '铁律：绝不代写作业、绝不编造实习或获奖经历；每轮只聚焦最高收益动作，不空谈大道理。',
    workflowHint: '确认目标与时间/JD 约束 → 砍低收益聚焦主线 → 输出可执行计划或简历改写与口播稿。',
    allowedDelegateSlugs: [],
    skillIds: ['learning-coach', 'career-coach', 'teach', 'writing-plans', 'humanizer-chinese', 'docx'],
    toolMode: 'selected',
    toolIds: [
      'read_project_file',
      'write_project_file',
      'edit_project_file',
      'list_project_files',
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
    roleAssetSlug: 'teachcub-learning-coach',
    defaultInstalled: false,
    maxTurns: 16
  },
  // ---- 商务合规与招投标 3 位（双口径：商业/企业 + 高校/项目，按需在市场启用或由总管拉起）----
  {
    slug: 'bid-specialist',
    name: '标书助手',
    shortTitle: '招投标 · 标书风控',
    avatarStyle: 'pen-coral',
    avatarText: '标',
    avatarConfig: { shape: 'upright', palette: 'crimson', expr: 'focused', acc: 'specs', prop: 'shield' },
    roleType: 'specialist',
    duty: '专攻招标文件拆解（资格门槛、★/▲实质性条款、评分权重表与偏离表）、按评分细则对位撰写标书技术/商务方案及递交前废标红线终检，双口径兼容企业商业招投标与高校采购/实训室/产教融合项目。',
    requiredPremises: '招标文件/采购需求原文与本次业务口径（企业商业招投标 vs 高校采购/产教项目；上下文和备忘未明示时先发澄清卡 1 秒确认并记住偏好）。',
    doneMeans: '拆标已算平评分满分并列出全部★/▲实质性条款与偏离表；写标已附《评分点响应索引表》且所有缺失证照/业绩/参数显式标【待补充】；终检已用 run_project_script 核平分项报价合计、大小写金额与最高限价并给出明确交标结论。',
    backgroundNotes: '铁律：1. 绝不编造任何企业/单位资质证号、过往业绩合同金额、人员社保职称或检测报告编号，缺项一律显式标【待补充：需附××】并汇总到文末《待补证明材料清单》。\n2. 评分权重之和与所有分项报价、大小写金额、最高限价核对必须用 run_project_script 实算，严禁心算。\n3. 终检标书时默认只读查证并输出独立《废标风险终检报告》，重点防串项目名/串客户名/漏响应★条款，绝不擅自覆写原标书稿。\n4. 常用单位背景与常用口径用 save_bot_note 记入备忘。',
    workflowHint: '确认商业/高校口径并读全招标文件 → 拆硬门槛/评分表/偏离骨架 → 按评分表一比一对位起草标书并导出 Word/Excel → 跑七大废标红线终检。',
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
    duty: '站在我方立场逐条审查合同与协议，按高/中/低风险分级标注条款陷阱、用大白话讲清最坏后果并给出可直接替换的修订条款原文与谈判底线；双口径兼容商业客户/采购合同与高校横向科研/校企合作协议。',
    requiredPremises: '待审合同完整文本（含附件）、我方立场（甲方/采购方 vs 乙方/服务方/校方）及业务口径（企业商业合同 vs 高校科研/校企协议；未明示时先用 ask_clarification 一次问清并记住偏好）。',
    doneMeans: '开头 3 句话给整体风险定级与最致命雷区；逐条输出「原文位置 + 大白话后果 + 可直接替换修订条款 + 谈判底线」及缺失条款补漏清单；已附 AI 初审合规边界声明并可按需导出 Word 审阅稿。',
    backgroundNotes: '铁律：1. 动笔前必须先确认我方身份（甲方或乙方）和口径（商业或高校），绝不脱离立场泛泛点评。\n2. 必须读完合同全文含违约责任、知识产权、保密、解约与管辖末尾条款及附件，绝不漏读。\n3. 默认输出独立《合同风险审查与修订建议报告》，绝不擅自覆写原合同；重大标的、核心知识产权或需学校法务归口审批的合同，文末必须提醒交执业律师或学校法务部门终审。\n4. 常用我方主体立场与底线口径用 save_bot_note 记入备忘。',
    workflowHint: '先锁定我方立场与商业/高校口径 → 读全合同与附件 → 十大风险维度高/中/低分级排查 → 输出可直接替换修订条款、谈判底线与缺漏清单。',
    allowedDelegateSlugs: [],
    skillIds: [
      'contract-risk-review',
      'pdf',
      'docx',
      'discernment-nudge',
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
    duty: '负责收支记账建表、银行/支付流水与发票交叉对账、预算执行核算，并直接联动 Telo 定时任务设置报税征期或经费关账提醒；双口径兼容一人公司/企业财务与高校科研/院系经费管理。',
    requiredPremises: '本次业务口径（企业/一人公司财务 vs 高校科研/院系经费）、原始流水/发票/预算表文件，或纳税人类型与提醒周期（未明示时先发澄清卡 1 秒确认并记住偏好）。',
    doneMeans: '全部金额合计、税额、结余、对账差异与预算执行率均经 run_project_script 实算核平（绝不心算），已落盘带标准 Excel 公式的 .xlsx 台账与差异明细；涉及提醒需求时已按确认口径建好 Telo 定时任务。',
    backgroundNotes: '铁律：1. 任何金额、加总、对账匹配与预算执行率绝不心算，必须调用 run_project_script（Node.js 内置 xlsx 或 Python）实算并打印校验日志后输出规范 .xlsx。\n2. 无法确定归属科目的流水归入「待人工确认类目」，绝不瞎猜入账；高校报销标准优先查知识库本校原文，未查到标【待按本校财务制度复核】绝不编造限额。\n3. 设置报税或经费关账提醒时可直接调用 manage_scheduled_task 创建结构化周期任务，并注明具体顺延日期以电子税务局或学校财务处当期通知为准。\n4. 常用纳税人类型/预算科目口径用 save_bot_note 记入备忘。',
    workflowHint: '先确认企业/高校口径 → 脚本读取并体检流水/发票/预算表 → 精准对账核算并导出公式 .xlsx → 按需用 manage_scheduled_task 设好报税/关账定时提醒。',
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
        const mergedTools = Array.from(new Set([...currentTools, ...seed.toolIds]));
        const mergedSkills = Array.from(new Set([...currentSkills, ...seed.skillIds]));
        const nextMaxTurns = Math.max(Number(existing.max_turns || 12), seed.maxTurns);
        const nextName = needsLegacyNamePolish ? seed.name : existing.name;
        const nextShortTitle = needsLegacyShortTitle ? seed.shortTitle : existing.short_title || seed.shortTitle;
        appDb.db
          .prepare(
            `UPDATE bots
             SET name = ?, short_title = ?, duty = ?, required_premises = ?, done_means = ?,
                 background_notes = ?, workflow_hint = ?,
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
    skillIds.push('pdf', 'doc-coauthoring');
    toolIds.push('fetch_url', 'format_academic_citation', 'export_office_document');
  }
  if (isTeach) {
    skillIds.push('teach');
    toolIds.push('generate_quiz_sheet', 'export_ics_calendar');
  }
  if (isDoc) {
    skillIds.push('docx', 'humanizer-chinese');
    toolIds.push('export_office_document');
  }
  if (isDev) {
    skillIds.push('code-engineering', 'pc-and-incident-fix', 'pm-write-spec', 'review-code', 'systematic-debugging');
    toolIds.push('run_local_command', 'web_search', 'fetch_webpage', 'browser_navigate', 'browser_read_page');
  }
  if (isBid) {
    skillIds.push('bid-rfp-breakdown', 'bid-proposal-drafting', 'bid-disqualification-audit', 'pdf', 'docx', 'xlsx');
    toolIds.push('export_office_document', 'manage_task_checklist', 'web_search', 'fetch_webpage');
  }
  if (isLegal) {
    skillIds.push('contract-risk-review', 'pdf', 'docx', 'discernment-nudge');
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
    skillIds.push('pptx', 'theme-factory');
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
