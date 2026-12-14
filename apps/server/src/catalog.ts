import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Router } from 'express';
import type {
  ExpertDetailResponse,
  ExpertDTO,
  ExpertKind,
  ExpertStepDTO,
  SkillDetailResponse,
  SkillDTO,
  SkillKind
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { getTenantGovernance, getUserPolicyRow } from './admin.js';

interface ExpertMeta {
  id: string;
  slug: string;
  name: string;
  short: string;
  kind: ExpertKind;
  domain: string;
  summary: string;
  deliverable: string;
  stops: string;
  steps: ExpertStepDTO[];
  redlines: string[];
  prompt: string;
  validatorName?: 'check_plan' | 'deck_check' | 'lesson_check' | 'review_check';
}

const ROLE_CATALOG: ExpertMeta[] = [
  {
    id: 'talent-plan',
    slug: 'teachcub-talent-plan',
    name: '人才培养方案编制专家',
    short: '人培',
    kind: 'expert',
    domain: '教学教研',
    summary: '方案编制与修订、学时学分/课程结构自动校验、毕业要求支撑矩阵生成。',
    deliverable: '方案 .docx + 学时学分校验表',
    stops: '3 处人工停点',
    steps: [
      { t: '五问定口径' },
      { t: '标准冲突确认', stop: true },
      { t: '培养目标与毕业要求', stop: true },
      { t: '课表学时校验', stop: true },
      { t: '规范 Word 输出' }
    ],
    redlines: [
      '不编造国家专业标准条文，缺少校本模板或课程数据一律标注待补',
      '不跳过三个关键人工确认停点直接覆写原方案'
    ],
    prompt: '请帮我修订专业人才培养方案，先核查现有课程学时学分与实践占比是否符合现行标准。',
    validatorName: 'check_plan'
  },
  {
    id: 'instructional-design',
    slug: 'teachcub-instructional-design',
    name: '教学设计专家',
    short: '教设',
    kind: 'expert',
    domain: '教学教研',
    summary: '单节课教学设计、理实一体单元教案编制与已有教案目标/活动/评价对齐诊断。',
    deliverable: '逐环节教案 .docx + 评价量规',
    stops: '路径先拍板',
    steps: [
      { t: '判课型问学情场地' },
      { t: '给 2–3 条路径确认', stop: true },
      { t: '锁定环节时间表' },
      { t: '师生互动与支架' },
      { t: 'lesson_check 校验' }
    ],
    redlines: [
      '不未经确认工位数与班级人数强写实操步骤',
      '环节分钟数必须精确等于总课时'
    ],
    prompt: '请帮我设计一节 90 分钟理实一体课教案，先确认学情场地并给 2 条教学路径。',
    validatorName: 'lesson_check'
  },
  {
    id: 'courseware-design',
    slug: 'teachcub-courseware-design',
    name: '课件设计专家',
    short: '课件',
    kind: 'expert',
    domain: '教学教研',
    summary: '教案转课堂逐页 PPT 方案、超长课件减页改版与减法清单输出。',
    deliverable: '逐页课件案 / PPTX + 减法清单',
    stops: '结构线选定',
    steps: [
      { t: '三问用途与页数' },
      { t: '2 条结构线选定', stop: true },
      { t: '页面节奏计划表' },
      { t: '逐页四要素与互动' },
      { t: 'deck_check 校验' }
    ],
    redlines: [
      '不将大段教案原样堆满幻灯片，单页保持一个核心视觉焦点',
      '不虚构无课程依据的案例'
    ],
    prompt: '把这份 2 课时教案转成 12 页课堂 PPT 逐页文案，并标出互动节点。',
    validatorName: 'deck_check'
  },
  {
    id: 'research-grant',
    slug: 'teachcub-research-grant',
    name: '科研课题申报专家',
    short: '课题',
    kind: 'expert',
    domain: '科研评审',
    summary: '教改课题指南硬约束提取、选题四判断、申报书骨架搭建与实证缺口透明标注。',
    deliverable: '申报书骨架 + 待补实证清单',
    stops: '选题四把关',
    steps: [
      { t: '提炼指南硬约束' },
      { t: '选题四判断把关', stop: true },
      { t: '收敛 1 主问题' },
      { t: '按栏写稿标实证缺口' },
      { t: '形式审查六项' }
    ],
    redlines: [
      '绝不编造往届对比数据、调研样本或获奖记录，缺实证一律标【待补实证】',
      '不承诺立项或通过评审'
    ],
    prompt: '请帮我按申报指南提取硬性要求，并搭一份教改课题申报书骨架。'
  },
  {
    id: 'official-writing',
    slug: 'teachcub-official-writing',
    name: '公文材料写作专家',
    short: '公文',
    kind: 'expert',
    domain: '办公公文',
    summary: '通知、请示、报告、函与工作方案的规范起草、压页改稿与七项合规自检。',
    deliverable: '规范公文 .docx + 合规自检表',
    stops: '文种与结构确认',
    steps: [
      { t: '判文种与主送范围' },
      { t: '两案结构确认', stop: true },
      { t: '套公文骨架起稿' },
      { t: '核对制度原文文号' },
      { t: '七项合规自检' }
    ],
    redlines: [
      '严格区分请示与报告，不擅自修改发文范围',
      '合同审查与讲话稿由对应专角色承接'
    ],
    prompt: '帮我起草一份经费申请请示，先确认主送单位、文种与核心结构。'
  },
  {
    id: 'speechwriting',
    slug: 'teachcub-speechwriting',
    name: '演讲稿撰写专家',
    short: '演讲',
    kind: 'expert',
    domain: '办公公文',
    summary: '致辞、主题发言、主持串词与配片讲稿（A/B/C 三线），按语速控字数出提词卡。',
    deliverable: '口语讲稿 + 提词卡 + 时长校验',
    stops: '骨架确认',
    steps: [
      { t: '判三线与五问场合' },
      { t: '按 230 字/分锁字数' },
      { t: '必讲骨架确认', stop: true },
      { t: '口语化起稿核校情' },
      { t: '提词卡输出' }
    ],
    redlines: ['不写念不出口的书面报告长句，不编造校史与数据'],
    prompt: '帮我起草一份 8 分钟活动致辞，口语自然，附分段提词卡。'
  },
  {
    id: 'learning-coach',
    slug: 'teachcub-learning-coach',
    name: '学习规划与辅导专家',
    short: '学辅',
    kind: 'expert',
    domain: '学生发展',
    summary: '期末备考规划、课程复习周任务包、打卡回填追踪与学业卡点辅导。',
    deliverable: '可执行周计划表 + 错题任务包',
    stops: '复习路径确认',
    steps: [
      { t: '四问目标与真实时长' },
      { t: '两条路径确认', stop: true },
      { t: '按真实时间排计划' },
      { t: '周任务包与回填调整' }
    ],
    redlines: ['只按真实可用时间排程，排不下必须砍低收益模块，不代写作业'],
    prompt: '帮我按每周真实可用时间制定一份课程备考计划与周任务清单。'
  },
  {
    id: 'material-reviewer',
    slug: 'teachcub-material-reviewer',
    name: '材料评审助手',
    short: '评审',
    kind: 'assistant',
    domain: '科研评审',
    summary: '按评分表逐条核对申报与自评材料，排查正文/表格/附件数字勾稽并列缺项分级。',
    deliverable: '四档核对意见 .docx + 缺项清单',
    stops: '默认不打分',
    steps: [
      { t: '拆评分表建索引' },
      { t: '逐条取证四档判定' },
      { t: '正文表格附件勾稽' },
      { t: '致命/重要缺项分级' }
    ],
    redlines: ['默认不直接给分，不代替评审专家作录用/通过结论'],
    prompt: '按评分表逐条核对申报材料，输出分项意见、勾稽问题和缺项清单（不要打分）。',
    validatorName: 'review_check'
  },
  {
    id: 'data-analyst',
    slug: 'teachcub-data-analyst',
    name: '数据分析助手',
    short: '问数',
    kind: 'assistant',
    domain: '办公公文',
    summary: '表格问数、报到率/成绩/经费执行统计图表生成与跨部门口径核对。',
    deliverable: '重算汇总 .xlsx + 统计图表',
    stops: '口径先锁定',
    steps: [
      { t: '六项数据体检' },
      { t: '分母与时间窗确认', stop: true },
      { t: '公式重算汇总' },
      { t: '图表与数字事实结论' }
    ],
    redlines: ['所有合计经脚本/公式重算，不口算估算，不补充编造行业均值'],
    prompt: '先对附件明细表做六项数据体检，确认统计口径后再输出汇总表和对比图。'
  },
  {
    id: 'meeting-minutes',
    slug: 'teachcub-meeting-minutes',
    name: '会议纪要助手',
    short: '纪要',
    kind: 'assistant',
    domain: '办公公文',
    summary: '录音转写稿与零散记录转正式纪要、仅抽拍板决议（附原话）与三要素待办核验。',
    deliverable: '纪要 .docx + 待办追踪 .xlsx',
    stops: '缺项入待确认',
    steps: [
      { t: '去跑题按议题分块' },
      { t: '仅抽已拍板决议附原话' },
      { t: '核验待办三要素' },
      { t: '缺口单列待确认' }
    ],
    redlines: ['不把口头讨论写成决议，不替人自动群发，缺责任人或时限一律单列'],
    prompt: '把这段会议记录整理成正式纪要和待办表，只把明确拍板的写入决议。'
  },
  {
    id: 'career-coach',
    slug: 'teachcub-career-coach',
    name: '就业指导助手',
    short: '就业',
    kind: 'assistant',
    domain: '学生发展',
    summary: '简历诊断改写、岗位 JD 能力匹配、AI 面试初筛 60 秒口播陪练与校招考公分岔。',
    deliverable: '匹配度表 + 3 条改写 + 面试题单',
    stops: '每轮只改最高优',
    steps: [
      { t: '校招/考公分岔三问' },
      { t: '能力对照与匹配表' },
      { t: '逐轮打磨最高优项', stop: true },
      { t: 'AI 初筛 60 秒口播' }
    ],
    redlines: ['绝不编造虚假实习或竞赛经历，不承诺录用与进面结果'],
    prompt: '对照岗位 JD 帮我诊断简历匹配度，并给 3 条可落地的经历改写建议。'
  },
  {
    id: 'teachcub-butler',
    slug: 'teachcub-teachcub-butler',
    name: 'Telo 管家',
    short: '管家',
    kind: 'butler',
    domain: '平台服务',
    summary: '找专家带路、校内制度带出处答疑、项目文件夹整理预案与经验沉淀。',
    deliverable: '带出处答疑 / 归档预案表',
    stops: '只移不删先出预案',
    steps: [
      { t: '意图识别五选一' },
      { t: '查权威原文附条款' },
      { t: '整理文件先出预案', stop: true },
      { t: '收口下一步建议' }
    ],
    redlines: ['原文未提及直说“原文没有提及”，理文件绝不静默删除原件'],
    prompt: '帮我整理这个项目文件夹里的资料，先出重命名与分类预案表，不要直接删除。'
  }
];

interface SkillMetaOverride {
  label: string;
  desc: string;
  version?: string;
  defaultEnabled?: boolean;
}

const SKILL_OVERRIDES: Record<string, SkillMetaOverride> = {
  docx: { label: 'Word 规范精排与母版交付', desc: '生成与套版交付带封面、目录、页眉页码、固定列宽真表格与红头母版的 .docx 正式文档。', version: 'v2.0' },
  pptx: { label: 'PPT 演示文稿设计与视觉排版', desc: '使用指标卡、原生图表、时间轴与对比矩阵制作 16:9 演示文稿并执行防溢出核验。', version: 'v2.0' },
  xlsx: { label: 'Excel 公式重算与多表制表', desc: '基于 exceljs/xlsx 生成多 Sheet、真公式、规范格式与异常高亮工作簿，严禁心算写死合计。', version: 'v2.0' },
  pdf: { label: 'PDF 解析、抽取与长文档核对', desc: '完整分段读取 PDF 附件与知识库文档，精准抽取条款表格并识别扫描件/编码异常。', version: 'v2.0' },
  'humanizer-chinese': { label: '中文去 AI 味润色', desc: '识别并去除宏大开场、黑话成簇与模板排比，在事实零丢失下让文字自然像真人写的。', version: 'v2.0' },
  'to-questionnaire': { label: '问卷设计与调研量表生成', desc: '面向教学评价、学情与企业岗位调研，设计无诱导偏差、易统计分析的结构化问卷。', version: 'v2.0' },
  'grill-me': { label: '方案压力追问与漏洞挑刺', desc: '以挑剔评委或甲方视角压力测试方案与申报书，直击隐藏假设、数字矛盾与落地风险。', version: 'v2.0' },
  'verification-before-completion': { label: '交付前证据核验', desc: '交付前强制基于真实工具输出、脚本校验与文件回读核验结果，严禁凭猜测宣称通过。', version: 'v2.0' },
  'frontend-design': { label: '交互网页与数据看板设计', desc: '构建审美克制、开箱可交互的单文件 HTML 专题页、教学演示页与数据看板。', version: 'v2.0' },
  'pm-write-spec': { label: '写需求文档（PRD）', desc: '把模糊想法拆成问题、目标、不做项、分优先级需求与可核验验收标准的开工文档。', version: 'v1.0' },
  'code-engineering': { label: '代码开发与脚本自测', desc: '先读代码现场再最小精准改动，写完实跑构建、脚本或测试拿到通过证据才交付。', version: 'v1.0' },
  'pc-and-incident-fix': { label: '电脑与系统故障排查', desc: '先只读查进程/端口/网络/磁盘/日志拿证据定位根因，经确认最小修复并复验恢复。', version: 'v1.1' },
  'review-code': { label: '审代码改动', desc: '按逻辑边界、安全、性能与兼容审查代码或 diff，开头一句话给出能否合并结论。', version: 'v1.0' },
  'review-security': { label: '代码与配置安全检查', desc: '排查密钥泄露、依赖漏洞、注入越权、危险配置与日志脱敏，按风险分级给改法。', version: 'v1.0' },
  'review-acceptance': { label: '交付与上线前验收', desc: '照需求逐条实测页面/接口/脚本与异常态，过完清单给出能否交付的明确结论。', version: 'v1.0' },
  'bid-rfp-breakdown': { label: '拆招标文件与评分清单', desc: '提炼资格门槛、★/▲实质性条款、评分权重表、时间轴与偏离表骨架，兼顾商业与高校采购项目。', version: 'v1.0' },
  'bid-proposal-drafting': { label: '标书技术与商务方案撰写', desc: '按评分细则逐项对位起草投标方案与评分索引表，缺证照业绩标【待补充】，导出原生 Word 表格。', version: 'v1.0' },
  'bid-disqualification-audit': { label: '标书废标红线终检', desc: '递交前排查资格证明、实质性响应、报价大小写与最高限价脚本验算、签章与串名错漏。', version: 'v1.0' },
  'contract-risk-review': { label: '合同审查与风险标注', desc: '站在我方立场按高/中/低风险审查商业合同与高校科研/校企协议，给出可直接替换的修订条款。', version: 'v1.1' },
  'finance-bookkeeping-reconcile': { label: '记账建账与流水发票对账', desc: '双口径收支记账、银行流水与发票交叉对账及科研经费预算核对，脚本实算零心算并出公式 Excel。', version: 'v1.0' },
  'finance-tax-budget-reminder': { label: '报税与经费节点定时提醒', desc: '梳理企业报税征期或高校经费序时与年底关账节点，联动 Telo 定时任务自动提醒。', version: 'v1.0' },
  'course-syllabus-handout': { label: '课程大纲与讲义成套编写', desc: '编写规范课程教学大纲（含学时与考核权重核算）及可直接授课的逐讲教学讲义。', version: 'v1.0' },
  'quiz-grading-review': { label: '题库组卷与作业批改讲评', desc: '按双向细目表出题组卷并脚本算平分值，支持批量批改作业、具体评语与全班错题统计讲评。', version: 'v1.0' }
};

const UNIVERSAL_SKILL_DOMAINS: Record<string, string> = {
  docx: '文档与排版',
  pptx: '演示与视觉',
  xlsx: '表格与数据',
  pdf: '文档与排版',
  'humanizer-chinese': '文稿润色',
  'grill-me': '审校与把关',
  'verification-before-completion': '审校与把关',
  'to-questionnaire': '调研与分析',
  'frontend-design': '网页与交互',
  'pm-write-spec': '产品与研发',
  'code-engineering': '产品与研发',
  'pc-and-incident-fix': '效率与排错',
  'review-code': '产品与研发',
  'review-security': '产品与研发',
  'review-acceptance': '产品与研发',
  'bid-rfp-breakdown': '招投标与商务',
  'bid-proposal-drafting': '招投标与商务',
  'bid-disqualification-audit': '招投标与商务',
  'contract-risk-review': '法务与合规',
  'finance-bookkeeping-reconcile': '财务与税务',
  'finance-tax-budget-reminder': '财务与税务',
  'course-syllabus-handout': '教学与教研',
  'quiz-grading-review': '教学与教研'
};

interface DomainRoleSkillMeta {
  id: string;
  slug: string;
  roleAssetSlug: string;
  label: string;
  domainLabel: string;
  desc: string;
  version: string;
}

const DOMAIN_ROLE_SKILLS: DomainRoleSkillMeta[] = [
  {
    id: 'sk-official-writing',
    slug: 'official-writing',
    roleAssetSlug: 'teachcub-official-writing',
    label: '公文写作与七项合规自检',
    domainLabel: '办公公文',
    desc: '起草通知、请示、报告、函与工作方案，严格区分请示/报告、核对发文范围与制度文号并执行七项合规自检。',
    version: 'v2.0'
  },
  {
    id: 'sk-speechwriting',
    slug: 'speechwriting',
    roleAssetSlug: 'teachcub-speechwriting',
    label: '演讲致辞与口播提词稿',
    domainLabel: '办公公文',
    desc: '按 230 字/分钟锁定字数，区分站台/配片/串词三线写出自然口语稿并附分段提词卡。',
    version: 'v2.0'
  },
  {
    id: 'sk-meeting-minutes',
    slug: 'meeting-minutes',
    roleAssetSlug: 'teachcub-meeting-minutes',
    label: '会议纪要与三要素待办追踪',
    domainLabel: '办公公文',
    desc: '录音转写与零散笔记整理为正式纪要，仅将已拍板事项写入决议并附原话，待办核验动作/责任人/时限。',
    version: 'v2.0'
  },
  {
    id: 'sk-data-analysis-sop',
    slug: 'data-analysis-sop',
    roleAssetSlug: 'teachcub-data-analyst',
    label: '数据体检、口径锁定与公式重算',
    domainLabel: '表格数据',
    desc: '先做六项数据体检并锁定统计分母与时间窗，所有合计用工具/公式重算，杜绝口算与编造均值。',
    version: 'v2.0'
  },
  {
    id: 'sk-courseware-design',
    slug: 'courseware-design',
    roleAssetSlug: 'teachcub-courseware-design',
    label: '课堂课件结构设计与减法校验',
    domainLabel: '演示课件',
    desc: '教案转 16:9 逐页课件与超长 PPT 减页改版，每页保留一句话结论与视觉焦点，支持自动课件校验。',
    version: 'v2.0'
  },
  {
    id: 'sk-material-review',
    slug: 'material-review',
    roleAssetSlug: 'teachcub-material-reviewer',
    label: '评分表四档评审与数字勾稽',
    domainLabel: '红队审核',
    desc: '拆解评分表逐条取证四档判定（默认不打分），排查正文/表格/附件数字勾稽并分级输出缺项清单。',
    version: 'v2.0'
  },
  {
    id: 'sk-talent-plan',
    slug: 'talent-plan',
    roleAssetSlug: 'teachcub-talent-plan',
    label: '人才培养方案编制与学时校验',
    domainLabel: '高校教研',
    desc: '专业培养目标、毕业要求支撑矩阵与学时学分核算，带三处人工确认停点与学时脚本校验。',
    version: 'v2.0'
  },
  {
    id: 'sk-instructional-design',
    slug: 'instructional-design',
    roleAssetSlug: 'teachcub-instructional-design',
    label: '单课与理实一体教学设计',
    domainLabel: '高校教研',
    desc: '先确认学情与实训场地、给出 2 条教学路径拍板，保证环节分钟数精确等于总课时并附评价量规。',
    version: 'v2.0'
  },
  {
    id: 'sk-research-grant',
    slug: 'research-grant',
    roleAssetSlug: 'teachcub-research-grant',
    label: '科研与教改课题申报四判断',
    domainLabel: '高校科研',
    desc: '提取申报指南硬约束、用选题四判断把关、收敛核心主问题搭申报书骨架并透明标注【待补实证】。',
    version: 'v2.0'
  },
  {
    id: 'sk-learning-coach',
    slug: 'learning-coach',
    roleAssetSlug: 'teachcub-learning-coach',
    label: '期末备考规划与周任务包',
    domainLabel: '学业成长',
    desc: '只按学生真实可用时长排周计划与自测题单，排不下主动砍低收益模块，启发辅导绝不代写作业。',
    version: 'v2.0'
  },
  {
    id: 'sk-career-coach',
    slug: 'career-coach',
    roleAssetSlug: 'teachcub-career-coach',
    label: '简历诊断、岗位匹配与面试陪练',
    domainLabel: '学业成长',
    desc: '校招/考公分岔诊断简历匹配度，每轮聚焦改写最高优 3 处要点并提供 AI 初筛 60 秒口播陪练。',
    version: 'v2.0'
  }
];

function parseFrontmatterDescription(md: string): string {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return '';
  const descMatch = m[1].match(/^description:\s*["']?(.+?)["']?\s*$/m);
  return descMatch ? descMatch[1].trim() : '';
}

function getValidatorScriptPath(repoRoot: string, validator: string): string | null {
  const map: Record<string, string> = {
    check_plan: path.join(repoRoot, 'assets', 'roles', 'teachcub-talent-plan', 'scripts', 'check_plan.py'),
    deck_check: path.join(repoRoot, 'assets', 'roles', 'teachcub-courseware-design', 'scripts', 'deck_check.py'),
    lesson_check: path.join(repoRoot, 'assets', 'roles', 'teachcub-instructional-design', 'scripts', 'lesson_check.py'),
    review_check: path.join(repoRoot, 'assets', 'roles', 'teachcub-material-reviewer', 'scripts', 'review_check.py')
  };
  const target = map[validator];
  if (!target || !fs.existsSync(target)) return null;
  return target;
}

export function listExperts(repoRoot: string): ExpertDTO[] {
  return ROLE_CATALOG.map(meta => {
    const scriptPath = meta.validatorName ? getValidatorScriptPath(repoRoot, meta.validatorName) : null;
    return {
      id: meta.id,
      slug: meta.slug,
      name: meta.name,
      short: meta.short,
      kind: meta.kind,
      domain: meta.domain,
      summary: meta.summary,
      deliverable: meta.deliverable,
      stops: meta.stops,
      steps: meta.steps,
      redlines: meta.redlines,
      prompt: meta.prompt,
      hasValidatorScript: Boolean(scriptPath),
      validatorName: scriptPath ? meta.validatorName : undefined
    };
  });
}

export function getExpertDetail(repoRoot: string, idOrSlug: string): ExpertDetailResponse | null {
  const meta = ROLE_CATALOG.find(r => r.id === idOrSlug || r.slug === idOrSlug);
  if (!meta) return null;

  const roleDir = path.join(repoRoot, 'assets', 'roles', meta.slug);
  const skillMdPath = path.join(roleDir, 'SKILL.md');
  const skillMd = fs.existsSync(skillMdPath) ? fs.readFileSync(skillMdPath, 'utf8') : '';

  const refsDir = path.join(roleDir, 'references');
  const references: string[] = [];
  if (fs.existsSync(refsDir)) {
    const walk = (dir: string, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
        else references.push(rel);
      }
    };
    walk(refsDir);
  }

  const expert = listExperts(repoRoot).find(e => e.id === meta.id)!;
  return { expert, skillMd, references };
}

export function loadExpertPromptContext(repoRoot: string, expertId: string | null): { expert: ExpertDTO; systemSection: string } | null {
  if (!expertId) return null;
  const detail = getExpertDetail(repoRoot, expertId);
  if (!detail) return null;
  const truncatedMd = detail.skillMd.length > 6500 ? `${detail.skillMd.slice(0, 6500)}\n...(已截断后续参考细节)` : detail.skillMd;
  const validatorNote = detail.expert.validatorName
    ? `\n当项目目录存在待检文件时，可调用受控工具 \`run_role_validator\`（validator="${detail.expert.validatorName}"）执行离线校验脚本并如实汇报结果。`
    : '';
  const systemSection = [
    `## 当前启用高校角色：${detail.expert.name}（${detail.expert.domain}）`,
    `标准交付：${detail.expert.deliverable}；人工停点：${detail.expert.stops}。`,
    `核心红线：\n${detail.expert.redlines.map(r => `- ${r}`).join('\n')}`,
    validatorNote,
    truncatedMd ? `\n### 角色作业规范（SKILL.md）\n${truncatedMd}` : ''
  ]
    .filter(Boolean)
    .join('\n');

  return { expert: detail.expert, systemSection };
}

export function listSkillsForUser(appDb: AppDatabase, tenantId: string, userId: string): SkillDTO[] {
  const toggleRows = appDb.db
    .prepare('SELECT skill_id, enabled FROM user_skills WHERE tenant_id = ? AND user_id = ?')
    .all(tenantId, userId) as Array<{ skill_id: string; enabled: number }>;
  const toggleMap = new Map<string, boolean>(toggleRows.map(r => [r.skill_id, Boolean(r.enabled)]));

  const skillsDir = path.join(appDb.repoRoot, 'assets', 'skills');
  const results: SkillDTO[] = [];

  if (fs.existsSync(skillsDir)) {
    const dirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const slug of dirs) {
      const id = `sk-${slug}`;
      const skillMdPath = path.join(skillsDir, slug, 'SKILL.md');
      const scriptsDir = path.join(skillsDir, slug, 'scripts');
      const hasScripts = fs.existsSync(scriptsDir) && fs.readdirSync(scriptsDir).length > 0;
      const override = SKILL_OVERRIDES[slug];
      let desc = override?.desc || '';
      if (!desc && fs.existsSync(skillMdPath)) {
        desc = parseFrontmatterDescription(fs.readFileSync(skillMdPath, 'utf8')).slice(0, 120);
      }
      const defaultEnabled = override?.defaultEnabled ?? true;
      results.push({
        id,
        slug,
        name: slug,
        label: override?.label || slug,
        kind: 'skill',
        version: override?.version || 'v1.0',
        tag: '通用技能',
        desc: desc || '高校与办公通用技能规范包。',
        enabled: toggleMap.has(id) ? toggleMap.get(id)! : defaultEnabled,
        hasScripts,
        group: 'universal',
        domainLabel: UNIVERSAL_SKILL_DOMAINS[slug] || '通用能力'
      });
    }
  }

  // Promote the 11 battle-tested university & office SOP packs into first-class domain Skills
  for (const dom of DOMAIN_ROLE_SKILLS) {
    const roleScriptsDir = path.join(appDb.repoRoot, 'assets', 'roles', dom.roleAssetSlug, 'scripts');
    const hasScripts = fs.existsSync(roleScriptsDir) && fs.readdirSync(roleScriptsDir).length > 0;
    results.push({
      id: dom.id,
      slug: dom.slug,
      name: dom.slug,
      label: dom.label,
      kind: 'skill',
      version: dom.version,
      tag: '领域技能',
      desc: dom.desc,
      enabled: toggleMap.has(dom.id) ? toggleMap.get(dom.id)! : true,
      hasScripts,
      group: 'domain',
      domainLabel: dom.domainLabel
    });
  }

  return results;
}

function resolveSkillAssetDir(repoRoot: string, skill: SkillDTO): string | null {
  const domMeta = DOMAIN_ROLE_SKILLS.find(d => d.id === skill.id || d.slug === skill.slug);
  if (domMeta) {
    return path.join(repoRoot, 'assets', 'roles', domMeta.roleAssetSlug);
  }
  if (skill.kind === 'skill') {
    return path.join(repoRoot, 'assets', 'skills', skill.slug);
  }
  return null;
}

function listSkillReferencesInDir(assetDir: string | null): string[] {
  if (!assetDir) return [];
  const refsDir = path.join(assetDir, 'references');
  if (!fs.existsSync(refsDir)) return [];
  const refs: string[] = [];
  const walk = (dir: string, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else refs.push(rel);
    }
  };
  walk(refsDir);
  return refs.sort((a, b) => a.localeCompare(b));
}

export function getSkillDetailForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  skillId: string
): SkillDetailResponse | null {
  const all = listSkillsForUser(appDb, tenantId, userId);
  const needle = String(skillId || '').trim().toLowerCase();
  const skill = all.find(
    s => s.id.toLowerCase() === needle || s.slug.toLowerCase() === needle || s.name.toLowerCase() === needle
  );
  if (!skill) return null;

  const assetDir = resolveSkillAssetDir(appDb.repoRoot, skill);
  let skillMd = '';
  if (assetDir) {
    const mdPath = path.join(assetDir, 'SKILL.md');
    if (fs.existsSync(mdPath)) {
      skillMd = fs.readFileSync(mdPath, 'utf8');
    }
  } else {
    skillMd = `# ${skill.label} (${skill.name})\n\n类型：${skill.tag} · 版本：${skill.version}\n\n${skill.desc}`;
  }

  const references = listSkillReferencesInDir(assetDir);
  return { skill, skillMd, references };
}

export function readSkillReferenceForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  skillId: string,
  refPath: string
): { ok: true; skill: SkillDTO; refPath: string; content: string } | { ok: false; error: string; availableReferences?: string[] } {
  const detail = getSkillDetailForUser(appDb, tenantId, userId, skillId);
  if (!detail) {
    return { ok: false, error: `未找到技能：${skillId}` };
  }
  const available = detail.references || [];
  const rawRel = String(refPath || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^references\//i, '')
    .replace(/^\/+/, '');
  if (!rawRel) {
    return {
      ok: false,
      error: available.length > 0
        ? `请指定参考资料文件名，可用文件：${available.join('、')}`
        : `技能「${detail.skill.label}」未包含 references 参考资料。`,
      availableReferences: available
    };
  }
  if (rawRel.includes('..') || path.isAbsolute(rawRel) || /^[a-zA-Z]:/.test(rawRel)) {
    return { ok: false, error: '安全拦截：参考资料路径不得越出当前技能 references 目录。', availableReferences: available };
  }

  const assetDir = resolveSkillAssetDir(appDb.repoRoot, detail.skill);
  if (!assetDir) {
    return { ok: false, error: `技能「${detail.skill.label}」无本地参考资料目录。`, availableReferences: available };
  }
  const refsRoot = path.resolve(assetDir, 'references');
  const resolved = path.resolve(refsRoot, rawRel);
  if (!resolved.startsWith(refsRoot + path.sep) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return {
      ok: false,
      error: available.length > 0
        ? `未找到参考资料「${rawRel}」，可用文件：${available.join('、')}`
        : `未找到参考资料「${rawRel}」。`,
      availableReferences: available
    };
  }
  const content = fs.readFileSync(resolved, 'utf8');
  return { ok: true, skill: detail.skill, refPath: rawRel, content };
}

export function runRoleValidatorScript(
  repoRoot: string,
  validator: string,
  targetFilePath: string,
  extraArgs: string[] = []
): { ok: boolean; exitCode: number; output: string } {
  const scriptPath = getValidatorScriptPath(repoRoot, validator);
  if (!scriptPath) {
    return { ok: false, exitCode: 2, output: `未找到允许执行的高校校验脚本：${validator}` };
  }
  if (!fs.existsSync(targetFilePath)) {
    return { ok: false, exitCode: 2, output: `项目目录中未找到目标文件：${path.basename(targetFilePath)}` };
  }

  const ALLOWED_VALUE_FLAGS = new Set(['--minutes', '--credits', '--hours', '--items', '--sheet']);
  const ALLOWED_BOOL_FLAGS = new Set(['--json', '--allow-score']);
  const safeArgs: string[] = [];

  for (let i = 0; i < extraArgs.length; i++) {
    const token = String(extraArgs[i] || '').trim();
    if (ALLOWED_BOOL_FLAGS.has(token)) {
      safeArgs.push(token);
    } else if (ALLOWED_VALUE_FLAGS.has(token) && i + 1 < extraArgs.length) {
      const val = String(extraArgs[i + 1] || '').trim();
      if (/^[\w.\-\u4e00-\u9fa5]{1,32}$/.test(val)) {
        safeArgs.push(token, val);
      }
      i++;
    }
  }

  try {
    const stdout = execFileSync('python', [scriptPath, targetFilePath, ...safeArgs], {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 512 * 1024,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });
    return { ok: true, exitCode: 0, output: stdout.trim() || '校验脚本执行完毕（退出码 0）。' };
  } catch (err: any) {
    const code = typeof err?.status === 'number' ? err.status : 1;
    const combined = [err?.stdout, err?.stderr]
      .filter(Boolean)
      .map((s: unknown) => String(s).trim())
      .join('\n');
    return {
      ok: code === 0,
      exitCode: code,
      output: combined || (err instanceof Error ? err.message : '校验脚本执行异常')
    };
  }
}

export function createCatalogRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/experts', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const all = listExperts(appDb.repoRoot);
    if (user.role === 'admin' && req.query.includeAll === '1') {
      res.json({ experts: all });
      return;
    }
    const gov = getTenantGovernance(appDb, user.tenantId);
    const disabledSet = new Set(gov.disabledExpertIds);
    const userPolicy = getUserPolicyRow(appDb, user.id);
    const allowedSet = userPolicy.allowedExpertIds ? new Set(userPolicy.allowedExpertIds) : null;
    const filtered = all.filter(e => {
      if (user.role !== 'admin' && disabledSet.has(e.id)) return false;
      if (user.role !== 'admin' && allowedSet && !allowedSet.has(e.id)) return false;
      return true;
    });
    res.json({ experts: filtered });
  });

  router.get('/experts/:id', (req: AuthedRequest, res) => {
    const detail = getExpertDetail(appDb.repoRoot, req.params.id);
    if (!detail) {
      res.status(404).json({ error: '未找到该高校专家/助手' });
      return;
    }
    res.json(detail);
  });

  router.get('/skills', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const all = listSkillsForUser(appDb, user.tenantId, user.id);
    if (user.role === 'admin') {
      res.json({ skills: all });
      return;
    }
    const gov = getTenantGovernance(appDb, user.tenantId);
    const disabledSet = new Set(gov.disabledSkillIds);
    res.json({ skills: all.filter(s => !disabledSet.has(s.id)) });
  });

  router.get('/skills/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const detail = getSkillDetailForUser(appDb, user.tenantId, user.id, req.params.id);
    if (!detail) {
      res.status(404).json({ error: '未找到该技能或插件' });
      return;
    }
    res.json(detail);
  });

  router.patch('/skills/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const detail = getSkillDetailForUser(appDb, user.tenantId, user.id, req.params.id);
    if (!detail) {
      res.status(404).json({ error: '未找到该技能或插件' });
      return;
    }
    const enabled = Boolean((req.body as { enabled?: boolean })?.enabled);
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO user_skills (tenant_id, user_id, skill_id, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id, skill_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`
      )
      .run(user.tenantId, user.id, detail.skill.id, enabled ? 1 : 0, now);

    res.json({ skill: { ...detail.skill, enabled } });
  });

  return router;
}
