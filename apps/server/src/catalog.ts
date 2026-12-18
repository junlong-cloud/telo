import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Router } from 'express';
import multer from 'multer';
import type {
  DiscoveredLocalSkillDTO,
  ExpertDetailResponse,
  ExpertDTO,
  ExpertKind,
  ExpertStepDTO,
  LocalSkillImportResponse,
  LocalSkillSourceDirDTO,
  LocalSkillsScanResponse,
  SkillDetailResponse,
  SkillDTO,
  SkillKind,
  SkillSourceType
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { getTenantGovernance, getUserPolicyRow } from './admin.js';
import { readZipArchive } from './pptx-studio.js';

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
  'quiz-grading-review': { label: '题库组卷与作业批改讲评', desc: '按双向细目表出题组卷并脚本算平分值，支持批量批改作业、具体评语与全班错题统计讲评。', version: 'v1.0' },
  'sci-literature': { label: '学术文献检索与引文核验', desc: '多库检索中英文论文并逐条打开来源页核验真实性与 DOI，支持 GB/T 7714、APA、IEEE 格式转换。', version: 'v1.0' },
  'sci-review': { label: '学术文献综述写作', desc: '定检索式与纳排标准、建文献摘录矩阵、分主题提炼共识分歧与研究空白并附核验引文。', version: 'v1.0' },
  'sci-writing': { label: '学术论文写作与润色', desc: '按 IMRaD 结构起草、润色或中英互译论文段落，保留原意与结论强度并附逐条改动清单。', version: 'v1.0' },
  'sci-rebuttal': { label: '审稿意见逐条回应', desc: '拆分编号编辑与审稿人意见，输出礼貌有据的中英文 Response Letter、修改对照表与限页 Rebuttal。', version: 'v1.0' },
  'sci-journal': { label: '投稿选刊与预警核验', desc: '现查目标期刊收录分区、审稿周期、APC 与预警名单，输出冲/稳/保三档推荐与投稿顺序。', version: 'v1.0' },
  'legal-triage-nda': { label: '保密协议（NDA）快审', desc: '几分钟内给出绿/黄/红三档结论，核查五项必备例外与禁项条款并提供可直接替换的改法。', version: 'v1.0' },
  'legal-draft': { label: '法律文书与函件起草', desc: '起草合同、催款函、解除通知、律师函回复、授权委托书与隐私政策草稿，置顶律师升级预警。', version: 'v1.0' },
  'legal-compliance-check': { label: '业务与数据合规初查', desc: '现查官方现行法规核对新功能、营销、个保与出境合规要求，给出能做/有条件能做/需深审结论。', version: 'v1.0' },
  'legal-risk-assessment': { label: '法律风险分级评估', desc: '置顶紧迫期限，按影响×可能性评分定级并列应对选项、证据保全清单与律师升级边界。', version: 'v1.0' },
  'legal-research': { label: '现行法规与类案检索', desc: '核验法规现行效力并按裁判分量检索指导性案例与参考案例，归纳法院观点与举证清单。', version: 'v1.0' },
  'fin-budget': { label: '预算编制与执行偏差分析', desc: '构建假设页驱动的三页真公式预算模型，每月对比实际并拆解量价、人头、时间差与真实超支。', version: 'v1.0' },
  'fin-forecast': { label: '现金流预测与三年财务模型', desc: '排 13 周现金流找出最低点与发薪缺口，或建三情景联动财务预测模型，全用脚本出真公式表。', version: 'v1.0' },
  'fin-check-anomalies': { label: '收支异常巡检与差异瀑布', desc: '脚本验平收支差异瀑布并逐笔扫重复付款、拆分避审、票款不符与遗忘订阅，带行号溯源。', version: 'v1.0' },
  'fin-statements': { label: '月度收支表与财务三表', desc: '基于账本脚本汇总生成月度收支表或准则三表草稿，强制平衡勾稽且每数可追明细行。', version: 'v1.0' },
  'fin-month-close': { label: '月底结账全流程清单', desc: '按七步闭环推进月结状态表，交付未对平/缺票/待拍板/下月付款与报税提醒四块收尾清单。', version: 'v1.0' },
  'pm-prioritize': { label: '需求优先级与路线图规划', desc: '按零和取舍排优先级、规划季度路线图与双周迭代，用四象限/RICE/MoSCoW 输出依赖与拍板清单。', version: 'v1.0' },
  'pm-synthesize-feedback': { label: '用户反馈聚类与洞察提炼', desc: '按独立人头×痛度聚类访谈/问卷/工单，逐条附脱敏原话出处，区分说法与行为并给落地建议。', version: 'v1.0' },
  'review-tests': { label: '补齐自动化测试与 Bug 复现', desc: '识别高风险路径缺口并按项目现有框架补写单元/集成/复现测试，实跑汇报通过率与剩余盲区。', version: 'v1.0' },
  'oncall-postmortem': { label: '无指责事故复盘报告', desc: '重建分钟级故障时间线，用五个为什么拆解触发/根因/放大三层，沉淀有负责人与截止日的三类改进项。', version: 'v1.0' },
  'data-check': { label: '发布前核数与统计排雷', desc: '独立脚本重算关键数字、排查 12 类统计与图表陷阱，给出「可以发/带说明发/要改」明确判决。', version: 'v1.0' },
  'data-sql': { label: '多方言 SQL 编写与性能调优', desc: '按目标数据库方言编写结构清晰、防除零防 NULL 的只读 SQL，附主流方言对照与慢查询排障。', version: 'v1.0' },
  'bid-commercial': { label: '商务标与资格证明文件准备', desc: '逐项盘点资格证照与有效期，按招标格式编排承诺函、商务偏离表、业绩人员表并核平报价勾稽。', version: 'v1.0' },
  'bid-grant': { label: '政府项目申报与补贴申请', desc: '对照当年最新官方指南逐条核验硬条件、按评分要点撰写申报书并映射证明材料与逐级报送节点。', version: 'v1.0' },
  'ppt-outline': { label: 'PPT 金字塔大纲与故事线', desc: '出稿前先锁听众、落点与一句话核心结论，生成结论型标题与原生版式轮换的逐页大纲。', version: 'v1.0' },
  'ppt-data-slide': { label: 'PPT 数据图卡与可视化页', desc: '脚本重算 Excel/CSV 并按表达意图选用 Telo 原生指标卡/图表/表格/矩阵版式，一页一结论交付。', version: 'v1.0' },
  'research-sector': { label: '行业赛道研究与五级信源标注', desc: '带 [披露][测算][预期][推断][媒体] 标签撰行业规模、产业链、竞争格局与核心玩家对比报告。', version: 'v1.0' },
  'research-morning-note': { label: '每日晨报与定期跟踪简报', desc: '按背景关注名单抓最新政策/公告/要闻，输出两分钟读完的一页速报并支持联动定时任务推送。', version: 'v1.0' },
  'hr-hiring': { label: '招聘 JD、初筛与进度漏斗', desc: '撰写无歧视合规 JD、按必须项建打分表初筛简历并脱敏维护招聘漏斗与卡点诊断。', version: 'v1.0' },
  'hr-interview': { label: '结构化面试题库与复盘表', desc: '按 4–6 项能力配行为/情景题与四档行为锚定评分表，汇总多面试官证据与分歧。', version: 'v1.0' },
  'hr-offer-onboarding': { label: '录用通知书与新人入职安排', desc: '起草 Offer 并核对《劳动合同法》试用期底线，输出首日/首周及 30/60/90 天入职清单。', version: 'v1.0' },
  'hr-payroll': { label: '月度算薪与社保个税核算', desc: '按 21.75 天折算、社保公积金及累计预扣个税脚本实算，自动筛异常并分保密级交付。', version: 'v1.0' },
  'hr-performance': { label: '绩效自评、经理评语与校准', desc: '基于事实行为证据起草评语与校准表，避免性格标签，遇降薪辞退争议预警转法务。', version: 'v1.0' },
  'hr-policy': { label: '人事制度问答与规章起草', desc: '引单位原文带出处答疑，缺失项给现行法定底线；起草规章附《劳动合同法》第 4 条程序清单。', version: 'v1.0' },
  'admin-purchase': { label: '行政采购比价与供应商评估', desc: '对标至少三家算全首年与 N 年拥有成本、交期售后与企业信用，输出推荐与谈价点。', version: 'v1.0' },
  'admin-assets': { label: '固定资产与办公物资台账', desc: '编号登记资产与耗材库存、离职清退核对、低库存补货与过保提醒及盘点差异表。', version: 'v1.0' },
  'admin-notice-event': { label: '行政通知公告与活动筹备', desc: '出正式通知与群消息短版，全流程规划团建/年会方向、预算表、物料清单与倒排流程。', version: 'v1.0' },
  'trans-glossary': { label: '多语种术语表与风格指南', desc: '查证官方译名建术语表与风格指南，脚本扫描成批译文排查术语漂移并支持平台导出。', version: 'v1.0' },
  'trans-localize': { label: '界面资源文件与字幕本地化', desc: '翻译 JSON/YAML/PO/XLIFF/Android/iOS/SRT 严保键名占位符与时间轴，脚本核检后交付。', version: 'v1.0' },
  'trans-review': { label: '双语译文分级审校与质检', desc: '对照原文八维挑错定严重/一般/轻微三档，开头一句给可用判决并附回译说明与改法。', version: 'v1.0' }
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
  'quiz-grading-review': '教学与教研',
  'sci-literature': '科研与学术',
  'sci-review': '科研与学术',
  'sci-writing': '科研与学术',
  'sci-rebuttal': '科研与学术',
  'sci-journal': '科研与学术',
  'legal-triage-nda': '法务与合规',
  'legal-draft': '法务与合规',
  'legal-compliance-check': '法务与合规',
  'legal-risk-assessment': '法务与合规',
  'legal-research': '法务与合规',
  'fin-budget': '财务与税务',
  'fin-forecast': '财务与税务',
  'fin-check-anomalies': '财务与税务',
  'fin-statements': '财务与税务',
  'fin-month-close': '财务与税务',
  'pm-prioritize': '产品与研发',
  'pm-synthesize-feedback': '产品与研发',
  'review-tests': '产品与研发',
  'oncall-postmortem': '产品与研发',
  'data-check': '表格与数据',
  'data-sql': '表格与数据',
  'bid-commercial': '招投标与商务',
  'bid-grant': '招投标与商务',
  'ppt-outline': '演示与视觉',
  'ppt-data-slide': '演示与视觉',
  'research-sector': '调研与分析',
  'research-morning-note': '调研与分析',
  'hr-hiring': '人事与行政',
  'hr-interview': '人事与行政',
  'hr-offer-onboarding': '人事与行政',
  'hr-payroll': '人事与行政',
  'hr-performance': '人事与行政',
  'hr-policy': '人事与行政',
  'admin-purchase': '人事与行政',
  'admin-assets': '人事与行政',
  'admin-notice-event': '人事与行政',
  'trans-glossary': '翻译与本地化',
  'trans-localize': '翻译与本地化',
  'trans-review': '翻译与本地化'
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

interface ParsedSkillFrontmatter {
  name: string;
  label: string;
  description: string;
  version: string;
  domainLabel: string;
}

function parseSkillFrontmatter(md: string): ParsedSkillFrontmatter {
  const result: ParsedSkillFrontmatter = {
    name: '',
    label: '',
    description: '',
    version: '',
    domainLabel: ''
  };
  const fmMatch = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const lines = fmMatch[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] || '';
      const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      let val = (kv[2] || '').trim();
      if (val === '>' || val === '|' || val === '>-' || val === '|-') {
        const blockLines: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1] || '')) {
          i += 1;
          blockLines.push((lines[i] || '').trim());
        }
        val = blockLines.filter(Boolean).join(' ');
      } else {
        val = val.replace(/^["']|["']$/g, '').trim();
      }
      if (key === 'name' && !result.name) result.name = val;
      else if ((key === 'label' || key === 'title') && !result.label) result.label = val;
      else if (key === 'description' && !result.description) result.description = val;
      else if (key === 'version' && !result.version) result.version = val;
      else if ((key === 'domain' || key === 'domainlabel' || key === 'category') && !result.domainLabel) {
        result.domainLabel = val;
      }
    }
  }

  const body = fmMatch ? md.slice(fmMatch[0].length) : md;
  if (!result.label) {
    const h1 = body.match(/^\s*#\s+(.+?)\s*$/m);
    if (h1?.[1]) {
      result.label = h1[1].replace(/[`*_#]/g, '').trim().slice(0, 48);
    }
  }
  if (!result.description) {
    const para = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#') && !l.startsWith('```') && !l.startsWith('---') && !l.startsWith('>'));
    if (para) {
      result.description = para.replace(/[`*_]/g, '').trim().slice(0, 140);
    }
  }
  return result;
}

function parseFrontmatterDescription(md: string): string {
  return parseSkillFrontmatter(md).description;
}

interface SkillInstallMeta {
  installedAt: string;
  updatedAt: string;
  origin: 'upload-zip' | 'upload-md' | 'local-folder' | 'local-scan';
  originLabel: string;
  label?: string;
  sourcePath?: string;
  sourceMtimeMs?: number;
}

const SKILL_META_FILENAME = '.telo-skill-meta.json';
const MAX_SKILL_FILES = 200;
const MAX_SKILL_TOTAL_BYTES = 20 * 1024 * 1024;
const SKIPPED_COPY_NAMES = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  '.DS_Store',
  'Thumbs.db',
  SKILL_META_FILENAME
]);

export function isLocalSkillsScanAllowed(): boolean {
  return process.env.TELO_RUNTIME_TARGET === 'desktop' || process.env.TELO_ALLOW_LOCAL_SKILLS_SCAN === '1';
}

function getLocalSkillScanHome(): string {
  return (process.env.TELO_LOCAL_SKILL_SCAN_HOME || '').trim() || os.homedir();
}

function sanitizePathSegment(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || 'default';
}

export function getUserSkillsRoot(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  ensure = false
): string {
  const dir =
    process.env.TELO_RUNTIME_TARGET === 'desktop'
      ? path.join(appDb.dataDir, 'skills')
      : path.join(appDb.dataDir, 'user-skills', sanitizePathSegment(tenantId), sanitizePathSegment(userId));
  if (ensure) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function normalizeSkillSlug(raw: string): string {
  const stripped = String(raw || '')
    .trim()
    .replace(/\.(?:zip|md|markdown)$/i, '')
    .replace(/[\s/\\:*?"<>|]+/g, '-')
    .replace(/[^\w\u4e00-\u9fff-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 60);
  if (!stripped || stripped === '.' || stripped === '..') return '';
  return stripped.toLowerCase();
}

function decodeUploadFilename(raw: string): string {
  const input = String(raw || '').trim();
  if (!input) return 'skill';
  try {
    const decoded = Buffer.from(input, 'latin1').toString('utf8');
    if (decoded && !decoded.includes('\uFFFD') && /[\u4e00-\u9fff]/.test(decoded)) {
      return decoded;
    }
  } catch {
    // ignore
  }
  return input;
}

function readSkillInstallMeta(skillDir: string): SkillInstallMeta | null {
  const metaPath = path.join(skillDir, SKILL_META_FILENAME);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<SkillInstallMeta>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      installedAt: typeof parsed.installedAt === 'string' ? parsed.installedAt : '',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      origin:
        parsed.origin === 'upload-zip' ||
        parsed.origin === 'upload-md' ||
        parsed.origin === 'local-folder' ||
        parsed.origin === 'local-scan'
          ? parsed.origin
          : 'upload-md',
      originLabel: typeof parsed.originLabel === 'string' ? parsed.originLabel : '自定义技能',
      label: typeof parsed.label === 'string' ? parsed.label : undefined,
      sourcePath: typeof parsed.sourcePath === 'string' ? parsed.sourcePath : undefined,
      sourceMtimeMs: typeof parsed.sourceMtimeMs === 'number' ? parsed.sourceMtimeMs : undefined
    };
  } catch {
    return null;
  }
}

function writeSkillInstallMeta(skillDir: string, meta: SkillInstallMeta): void {
  fs.writeFileSync(path.join(skillDir, SKILL_META_FILENAME), JSON.stringify(meta, null, 2), 'utf8');
}

function getDirLatestMtimeMs(dirPath: string, depth = 0): number {
  if (depth > 4 || !fs.existsSync(dirPath)) return 0;
  let latest = 0;
  try {
    const st = fs.statSync(dirPath);
    latest = Math.max(latest, st.mtimeMs || 0);
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (SKIPPED_COPY_NAMES.has(entry.name) || entry.name.startsWith('.')) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        latest = Math.max(latest, getDirLatestMtimeMs(full, depth + 1));
      } else if (entry.isFile()) {
        latest = Math.max(latest, fs.statSync(full).mtimeMs || 0);
      }
    }
  } catch {
    // ignore unreadable sub-entries
  }
  return latest;
}

function hasSubdirFiles(dirPath: string, subName: string): boolean {
  const target = path.join(dirPath, subName);
  try {
    return fs.existsSync(target) && fs.statSync(target).isDirectory() && fs.readdirSync(target).length > 0;
  } catch {
    return false;
  }
}

function copySkillDirSafe(srcDir: string, destDir: string): void {
  const realSrc = fs.realpathSync(srcDir);
  if (!fs.existsSync(path.join(realSrc, 'SKILL.md'))) {
    throw new Error('源目录中未找到 SKILL.md，无法作为技能导入');
  }

  let fileCount = 0;
  let totalBytes = 0;
  const filesToCopy: Array<{ rel: string; src: string }> = [];

  const collect = (curDir: string, relPrefix = '', depth = 0) => {
    if (depth > 6) return;
    for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
      if (SKIPPED_COPY_NAMES.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const fullPath = path.join(curDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        try {
          const targetReal = fs.realpathSync(fullPath);
          if (!targetReal.startsWith(realSrc + path.sep) && targetReal !== realSrc) {
            continue;
          }
          const targetStat = fs.statSync(targetReal);
          if (targetStat.isDirectory()) {
            collect(targetReal, rel, depth + 1);
          } else if (targetStat.isFile()) {
            fileCount += 1;
            totalBytes += targetStat.size;
            if (fileCount > MAX_SKILL_FILES) throw new Error(`技能包文件数量超过上限（最多 ${MAX_SKILL_FILES} 个）`);
            if (totalBytes > MAX_SKILL_TOTAL_BYTES) throw new Error('技能包体积超过 20 MB 上限');
            filesToCopy.push({ rel, src: targetReal });
          }
        } catch (err) {
          if (err instanceof Error && err.message.includes('上限')) throw err;
          continue;
        }
        continue;
      }
      if (entry.isDirectory()) {
        collect(fullPath, rel, depth + 1);
      } else if (entry.isFile()) {
        const st = fs.statSync(fullPath);
        fileCount += 1;
        totalBytes += st.size;
        if (fileCount > MAX_SKILL_FILES) throw new Error(`技能包文件数量超过上限（最多 ${MAX_SKILL_FILES} 个）`);
        if (totalBytes > MAX_SKILL_TOTAL_BYTES) throw new Error('技能包体积超过 20 MB 上限');
        filesToCopy.push({ rel, src: fullPath });
      }
    }
  };
  collect(realSrc);

  const parentDir = path.dirname(destDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = path.join(parentDir, `.stage-${path.basename(destDir)}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    const stageResolved = path.resolve(stageDir);
    for (const item of filesToCopy) {
      const target = path.resolve(stageResolved, item.rel);
      if (!target.startsWith(stageResolved + path.sep)) {
        throw new Error('检测到非法文件路径，已拒绝导入');
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(item.src, target);
    }
    if (fs.existsSync(destDir)) {
      fs.rmSync(destDir, { recursive: true, force: true });
    }
    fs.renameSync(stageDir, destDir);
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    throw err;
  }
}

interface PresetLocalSkillDir {
  dirPath: string;
  label: string;
  alwaysShow: boolean;
}

function getPresetLocalSkillDirs(): PresetLocalSkillDir[] {
  const home = getLocalSkillScanHome();
  return [
    { dirPath: path.join(home, '.agents', 'skills'), label: '通用 Agent 技能 (~/.agents/skills)', alwaysShow: true },
    { dirPath: path.join(home, '.claude', 'skills'), label: 'Claude Code 技能 (~/.claude/skills)', alwaysShow: true },
    { dirPath: path.join(home, '.codex', 'skills'), label: 'Codex 技能 (~/.codex/skills)', alwaysShow: true },
    { dirPath: path.join(home, '.telo', 'skills'), label: 'Telo 外部技能 (~/.telo/skills)', alwaysShow: true },
    { dirPath: path.join(home, '.cursor', 'skills'), label: 'Cursor 技能 (~/.cursor/skills)', alwaysShow: false },
    { dirPath: path.join(home, '.openclaw', 'skills'), label: 'OpenClaw 技能 (~/.openclaw/skills)', alwaysShow: false }
  ];
}

function normalizeComparablePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

interface SkillSourceDbRow {
  dir_path: string;
  label: string;
  live_link: number;
  is_custom: number;
}

function loadUserSkillSourceRows(appDb: AppDatabase, tenantId: string, userId: string): SkillSourceDbRow[] {
  return appDb.db
    .prepare(
      `SELECT dir_path, label, live_link, is_custom
       FROM user_skill_sources
       WHERE tenant_id = ? AND user_id = ?
       ORDER BY is_custom ASC, created_at ASC`
    )
    .all(tenantId, userId) as unknown as SkillSourceDbRow[];
}

interface ResolvedSkillEntry {
  skill: SkillDTO;
  assetDir: string;
}

function buildCustomSkillEntry(opts: {
  slug: string;
  skillDir: string;
  source: SkillSourceType;
  sourceLabel: string;
  removable: boolean;
  overridesBuiltin: boolean;
  toggleMap: Map<string, boolean>;
  meta?: SkillInstallMeta | null;
}): ResolvedSkillEntry | null {
  const skillMdPath = path.join(opts.skillDir, 'SKILL.md');
  if (!fs.existsSync(skillMdPath)) return null;
  let md = '';
  try {
    md = fs.readFileSync(skillMdPath, 'utf8');
  } catch {
    return null;
  }
  const fm = parseSkillFrontmatter(md);
  const id = `sk-${opts.slug}`;
  const hasScripts = hasSubdirFiles(opts.skillDir, 'scripts');
  const label = (opts.meta?.label || fm.label || fm.name || opts.slug).trim() || opts.slug;
  const desc = (fm.description || '用户导入的自定义技能规程包。').slice(0, 140);
  const version = fm.version || 'v1.0';
  const tag =
    opts.source === 'linked'
      ? '外部联动'
      : opts.meta?.origin === 'local-scan'
        ? '本机导入'
        : '自定义技能';

  return {
    assetDir: opts.skillDir,
    skill: {
      id,
      slug: opts.slug,
      name: opts.slug,
      label,
      kind: 'skill',
      version,
      tag,
      desc,
      enabled: opts.toggleMap.has(id) ? opts.toggleMap.get(id)! : true,
      hasScripts,
      group: 'universal',
      domainLabel: fm.domainLabel || '我的技能',
      source: opts.source,
      sourceLabel: opts.sourceLabel,
      sourcePath: opts.skillDir,
      removable: opts.removable,
      overridesBuiltin: opts.overridesBuiltin || undefined,
      installedAt: opts.meta?.installedAt || undefined
    }
  };
}

function resolveAllSkillsForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): { entries: ResolvedSkillEntry[]; builtinSlugs: Set<string>; userSlugs: Set<string> } {
  const toggleRows = appDb.db
    .prepare('SELECT skill_id, enabled FROM user_skills WHERE tenant_id = ? AND user_id = ?')
    .all(tenantId, userId) as Array<{ skill_id: string; enabled: number }>;
  const toggleMap = new Map<string, boolean>(toggleRows.map((r) => [r.skill_id, Boolean(r.enabled)]));

  const bySlug = new Map<string, ResolvedSkillEntry>();
  const builtinSlugs = new Set<string>();
  const userSlugs = new Set<string>();

  // Layer 1: Built-in universal skills (assets/skills)
  const skillsDir = path.join(appDb.repoRoot, 'assets', 'skills');
  if (fs.existsSync(skillsDir)) {
    const dirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const slug of dirs) {
      const id = `sk-${slug}`;
      const assetDir = path.join(skillsDir, slug);
      const skillMdPath = path.join(assetDir, 'SKILL.md');
      const hasScripts = hasSubdirFiles(assetDir, 'scripts');
      const override = SKILL_OVERRIDES[slug];
      let desc = override?.desc || '';
      if (!desc && fs.existsSync(skillMdPath)) {
        desc = parseFrontmatterDescription(fs.readFileSync(skillMdPath, 'utf8')).slice(0, 120);
      }
      const defaultEnabled = override?.defaultEnabled ?? true;
      const key = slug.toLowerCase();
      builtinSlugs.add(key);
      bySlug.set(key, {
        assetDir,
        skill: {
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
          domainLabel: UNIVERSAL_SKILL_DOMAINS[slug] || '通用能力',
          source: 'builtin',
          sourceLabel: '官方内置',
          removable: false
        }
      });
    }
  }

  // Layer 1b: Built-in domain skills (assets/roles)
  for (const dom of DOMAIN_ROLE_SKILLS) {
    const assetDir = path.join(appDb.repoRoot, 'assets', 'roles', dom.roleAssetSlug);
    const hasScripts = hasSubdirFiles(assetDir, 'scripts');
    const key = dom.slug.toLowerCase();
    builtinSlugs.add(key);
    bySlug.set(key, {
      assetDir,
      skill: {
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
        domainLabel: dom.domainLabel,
        source: 'builtin',
        sourceLabel: '官方内置',
        removable: false
      }
    });
  }

  // Layer 2: User persistent skills directory (highest priority — survives Telo upgrades!)
  const userSkillsRoot = getUserSkillsRoot(appDb, tenantId, userId, false);
  if (fs.existsSync(userSkillsRoot)) {
    const userDirs = fs
      .readdirSync(userSkillsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const folder of userDirs) {
      const slug = normalizeSkillSlug(folder);
      if (!slug) continue;
      const skillDir = path.join(userSkillsRoot, folder);
      const meta = readSkillInstallMeta(skillDir);
      const key = slug.toLowerCase();
      const entry = buildCustomSkillEntry({
        slug,
        skillDir,
        source: 'user',
        sourceLabel: meta?.originLabel || '持久化技能',
        removable: true,
        overridesBuiltin: builtinSlugs.has(key),
        toggleMap,
        meta
      });
      if (!entry) continue;
      userSlugs.add(key);
      bySlug.set(key, entry);
    }
  }

  // Layer 3: Optional live-linked external directories (desktop/local only; never clobbers user or builtin)
  if (isLocalSkillsScanAllowed()) {
    const sourceRows = loadUserSkillSourceRows(appDb, tenantId, userId).filter((r) => Boolean(r.live_link));
    const userRootNorm = normalizeComparablePath(userSkillsRoot);
    for (const src of sourceRows) {
      const dirPath = path.resolve(src.dir_path);
      if (normalizeComparablePath(dirPath) === userRootNorm) continue;
      if (!fs.existsSync(dirPath)) continue;
      let entriesInDir: fs.Dirent[];
      try {
        entriesInDir = fs.readdirSync(dirPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of entriesInDir) {
        if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
        const slug = normalizeSkillSlug(d.name);
        if (!slug) continue;
        const key = slug.toLowerCase();
        if (bySlug.has(key)) continue; // Priority: user > builtin > linked
        const skillDir = path.join(dirPath, d.name);
        const dirLabel = src.label || path.basename(dirPath);
        const entry = buildCustomSkillEntry({
          slug,
          skillDir,
          source: 'linked',
          sourceLabel: `联动 · ${dirLabel}`,
          removable: false,
          overridesBuiltin: false,
          toggleMap
        });
        if (entry) {
          bySlug.set(key, entry);
        }
      }
    }
  }

  const allEntries = Array.from(bySlug.values());
  const sourceRank = (s?: SkillSourceType) => (s === 'user' ? 0 : s === 'linked' ? 1 : 2);
  allEntries.sort((a, b) => {
    const rankDiff = sourceRank(a.skill.source) - sourceRank(b.skill.source);
    if (rankDiff !== 0) return rankDiff;
    if (a.skill.source === 'builtin' && b.skill.source === 'builtin') {
      const gA = a.skill.group === 'domain' ? 1 : 0;
      const gB = b.skill.group === 'domain' ? 1 : 0;
      if (gA !== gB) return gA - gB;
    }
    return a.skill.slug.localeCompare(b.skill.slug);
  });

  return { entries: allEntries, builtinSlugs, userSlugs };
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
  return resolveAllSkillsForUser(appDb, tenantId, userId).entries.map((e) => e.skill);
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
  const { entries } = resolveAllSkillsForUser(appDb, tenantId, userId);
  const needle = String(skillId || '').trim().toLowerCase();
  const found = entries.find(
    ({ skill }) =>
      skill.id.toLowerCase() === needle ||
      skill.slug.toLowerCase() === needle ||
      skill.name.toLowerCase() === needle
  );
  if (!found) return null;

  const { skill, assetDir } = found;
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
  const { entries } = resolveAllSkillsForUser(appDb, tenantId, userId);
  const needle = String(skillId || '').trim().toLowerCase();
  const found = entries.find(
    ({ skill }) =>
      skill.id.toLowerCase() === needle ||
      skill.slug.toLowerCase() === needle ||
      skill.name.toLowerCase() === needle
  );
  if (!found) {
    return { ok: false, error: `未找到技能：${skillId}` };
  }
  const available = listSkillReferencesInDir(found.assetDir);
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
        : `技能「${found.skill.label}」未包含 references 参考资料。`,
      availableReferences: available
    };
  }
  if (rawRel.includes('..') || path.isAbsolute(rawRel) || /^[a-zA-Z]:/.test(rawRel)) {
    return { ok: false, error: '安全拦截：参考资料路径不得越出当前技能 references 目录。', availableReferences: available };
  }

  if (!found.assetDir) {
    return { ok: false, error: `技能「${found.skill.label}」无本地参考资料目录。`, availableReferences: available };
  }
  const refsRoot = path.resolve(found.assetDir, 'references');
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
  return { ok: true, skill: found.skill, refPath: rawRel, content };
}

export function scanLocalSkillSources(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): LocalSkillsScanResponse {
  const userSkillsDir = getUserSkillsRoot(appDb, tenantId, userId, process.env.TELO_RUNTIME_TARGET === 'desktop');
  if (!isLocalSkillsScanAllowed()) {
    return {
      supported: false,
      userSkillsDir,
      directories: [],
      discovered: []
    };
  }

  const { entries, builtinSlugs } = resolveAllSkillsForUser(appDb, tenantId, userId);
  const installedBySlug = new Map<string, ResolvedSkillEntry>(
    entries.map((e) => [e.skill.slug.toLowerCase(), e])
  );
  const dbRows = loadUserSkillSourceRows(appDb, tenantId, userId);
  const dbRowMap = new Map<string, SkillSourceDbRow>(
    dbRows.map((r) => [normalizeComparablePath(r.dir_path), r])
  );
  const userRootNorm = normalizeComparablePath(userSkillsDir);

  const dirEntries: Array<{ dirPath: string; label: string; isPreset: boolean; liveLink: boolean; exists: boolean }> = [];
  const seenDirNorms = new Set<string>();

  for (const preset of getPresetLocalSkillDirs()) {
    const resolved = path.resolve(preset.dirPath);
    const norm = normalizeComparablePath(resolved);
    if (norm === userRootNorm) continue;
    const exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    const saved = dbRowMap.get(norm);
    if (!preset.alwaysShow && !exists && !saved) continue;
    seenDirNorms.add(norm);
    dirEntries.push({
      dirPath: resolved,
      label: saved?.label || preset.label,
      isPreset: true,
      liveLink: Boolean(saved?.live_link),
      exists
    });
  }

  for (const row of dbRows) {
    const resolved = path.resolve(row.dir_path);
    const norm = normalizeComparablePath(resolved);
    if (seenDirNorms.has(norm) || norm === userRootNorm) continue;
    seenDirNorms.add(norm);
    let exists = false;
    try {
      exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
    } catch {
      exists = false;
    }
    dirEntries.push({
      dirPath: resolved,
      label: row.label || path.basename(resolved) || resolved,
      isPreset: false,
      liveLink: Boolean(row.live_link),
      exists
    });
  }

  const directories: LocalSkillSourceDirDTO[] = [];
  const discovered: DiscoveredLocalSkillDTO[] = [];

  for (const dirInfo of dirEntries) {
    let count = 0;
    if (dirInfo.exists) {
      let children: fs.Dirent[] = [];
      try {
        children = fs.readdirSync(dirInfo.dirPath, { withFileTypes: true });
      } catch {
        children = [];
      }
      for (const child of children) {
        if (!child.isDirectory() || child.name.startsWith('.') || child.name === 'node_modules') continue;
        const skillPath = path.join(dirInfo.dirPath, child.name);
        const mdPath = path.join(skillPath, 'SKILL.md');
        if (!fs.existsSync(mdPath)) continue;
        const slug = normalizeSkillSlug(child.name);
        if (!slug) continue;
        let md = '';
        try {
          md = fs.readFileSync(mdPath, 'utf8');
        } catch {
          continue;
        }
        count += 1;
        const fm = parseSkillFrontmatter(md);
        const key = slug.toLowerCase();
        const existing = installedBySlug.get(key);
        const extMtimeMs = getDirLatestMtimeMs(skillPath);

        let status: DiscoveredLocalSkillDTO['status'] = 'new';
        if (existing?.skill.source === 'user') {
          const meta = readSkillInstallMeta(existing.assetDir);
          if (
            meta?.sourcePath &&
            normalizeComparablePath(meta.sourcePath) === normalizeComparablePath(skillPath) &&
            typeof meta.sourceMtimeMs === 'number' &&
            extMtimeMs > meta.sourceMtimeMs + 1000
          ) {
            status = 'update_available';
          } else {
            status = 'imported';
          }
        } else if (
          existing?.skill.source === 'linked' &&
          normalizeComparablePath(existing.assetDir) === normalizeComparablePath(skillPath)
        ) {
          status = 'live_linked';
        } else if (builtinSlugs.has(key)) {
          status = 'builtin_conflict';
        }

        discovered.push({
          slug,
          name: slug,
          label: (fm.label || fm.name || slug).trim(),
          desc: (fm.description || '本机外部工具已安装的技能规程包。').slice(0, 140),
          sourceDir: dirInfo.dirPath,
          sourceDirLabel: dirInfo.label,
          skillPath,
          hasScripts: hasSubdirFiles(skillPath, 'scripts'),
          hasReferences: hasSubdirFiles(skillPath, 'references'),
          status,
          installedSource: existing?.skill.source,
          updatedAt: extMtimeMs ? new Date(extMtimeMs).toISOString() : new Date().toISOString()
        });
      }
    }

    directories.push({
      dirPath: dirInfo.dirPath,
      label: dirInfo.label,
      exists: dirInfo.exists,
      isPreset: dirInfo.isPreset,
      liveLink: dirInfo.liveLink,
      skillCount: count
    });
  }

  return {
    supported: true,
    userSkillsDir,
    directories,
    discovered
  };
}

function enableSkillInDb(appDb: AppDatabase, tenantId: string, userId: string, skillId: string): void {
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `INSERT INTO user_skills (tenant_id, user_id, skill_id, enabled, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(tenant_id, user_id, skill_id) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at`
    )
    .run(tenantId, userId, skillId, now);
}

function installUploadedSkill(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  file: Express.Multer.File,
  opts: { slugOverride?: string; labelOverride?: string; overwrite: boolean }
):
  | { ok: true; skill: SkillDTO; overwritten: boolean }
  | { ok: false; status: number; error: string; code?: string; slug?: string; existingLabel?: string; isBuiltin?: boolean } {
  const decodedName = decodeUploadFilename(file.originalname || 'skill');
  const ext = path.extname(decodedName).toLowerCase();
  if (ext !== '.zip' && ext !== '.md' && ext !== '.markdown') {
    return { ok: false, status: 400, error: '仅支持上传 .zip 技能包或单个 .md 技能文件' };
  }

  const { entries } = resolveAllSkillsForUser(appDb, tenantId, userId);
  const existingMap = new Map(entries.map((e) => [e.skill.slug.toLowerCase(), e.skill]));
  const userSkillsRoot = getUserSkillsRoot(appDb, tenantId, userId, true);
  const now = new Date().toISOString();

  if (ext === '.md' || ext === '.markdown') {
    const mdContent = file.buffer.toString('utf8');
    if (!mdContent.trim()) {
      return { ok: false, status: 400, error: '上传的 Markdown 技能文件内容为空' };
    }
    const fm = parseSkillFrontmatter(mdContent);
    const baseNameNoExt = path.basename(decodedName, ext);
    const candidateSlug =
      normalizeSkillSlug(opts.slugOverride || '') ||
      normalizeSkillSlug(fm.name) ||
      normalizeSkillSlug(baseNameNoExt.toLowerCase() === 'skill' ? fm.label : baseNameNoExt);
    if (!candidateSlug) {
      return { ok: false, status: 400, error: '无法从文件名或内容识别技能标识，请填写技能名称后再导入' };
    }

    const existing = existingMap.get(candidateSlug.toLowerCase());
    if (existing && !opts.overwrite) {
      return {
        ok: false,
        status: 409,
        code: 'SKILL_EXISTS',
        slug: candidateSlug,
        existingLabel: existing.label,
        isBuiltin: existing.source === 'builtin',
        error: `已存在同名技能「${existing.label}」（${candidateSlug}），确认覆盖更新吗？`
      };
    }

    const destDir = path.join(userSkillsRoot, candidateSlug);
    const prevMeta = fs.existsSync(destDir) ? readSkillInstallMeta(destDir) : null;
    fs.mkdirSync(destDir, { recursive: true });
    fs.writeFileSync(path.join(destDir, 'SKILL.md'), mdContent, 'utf8');
    writeSkillInstallMeta(destDir, {
      installedAt: prevMeta?.installedAt || now,
      updatedAt: now,
      origin: 'upload-md',
      originLabel: '上传 Markdown',
      label: opts.labelOverride?.trim() || fm.label || undefined
    });
    enableSkillInDb(appDb, tenantId, userId, `sk-${candidateSlug}`);
    const detail = getSkillDetailForUser(appDb, tenantId, userId, `sk-${candidateSlug}`);
    if (!detail) {
      return { ok: false, status: 500, error: '技能落盘后未能读取，请重试' };
    }
    return { ok: true, skill: detail.skill, overwritten: Boolean(existing) };
  }

  // ZIP archive upload
  let archiveMap: Map<string, Buffer>;
  try {
    archiveMap = readZipArchive(file.buffer);
  } catch {
    return { ok: false, status: 400, error: '无法解析 .zip 压缩包，请确认文件未损坏' };
  }
  if (archiveMap.size === 0) {
    return { ok: false, status: 400, error: '压缩包为空，未包含任何技能文件' };
  }

  const normalizedFiles: Array<{ rel: string; buf: Buffer }> = [];
  let totalBytes = 0;
  for (const [rawEntryName, buf] of archiveMap.entries()) {
    const cleanRel = rawEntryName
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    if (!cleanRel || cleanRel.endsWith('/')) continue;
    if (cleanRel.startsWith('__MACOSX/') || cleanRel.includes('/__MACOSX/')) continue;
    const parts = cleanRel.split('/').filter(Boolean);
    if (parts.some((p) => p === '..' || p === '.' || /^[a-zA-Z]:/.test(p))) {
      return { ok: false, status: 400, error: '安全拦截：压缩包包含非法路径（.. 或绝对路径）' };
    }
    if (parts.some((p) => SKIPPED_COPY_NAMES.has(p))) continue;
    totalBytes += buf.length;
    if (normalizedFiles.length + 1 > MAX_SKILL_FILES) {
      return { ok: false, status: 400, error: `技能包文件数量超过上限（最多 ${MAX_SKILL_FILES} 个）` };
    }
    if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
      return { ok: false, status: 400, error: '技能包解压后体积超过 20 MB 上限' };
    }
    normalizedFiles.push({ rel: parts.join('/'), buf });
  }

  // Locate SKILL.md at root OR inside a single top-level wrapper folder
  let strippedFiles = normalizedFiles;
  let wrapperFolderName = '';
  const hasRootSkillMd = normalizedFiles.some((f) => f.rel.toLowerCase() === 'skill.md');
  if (!hasRootSkillMd) {
    const topFolders = new Set(normalizedFiles.map((f) => f.rel.split('/')[0]).filter(Boolean));
    if (topFolders.size === 1) {
      const onlyTop = Array.from(topFolders)[0]!;
      const inner = normalizedFiles
        .filter((f) => f.rel.startsWith(`${onlyTop}/`))
        .map((f) => ({ rel: f.rel.slice(onlyTop.length + 1), buf: f.buf }))
        .filter((f) => Boolean(f.rel));
      if (inner.some((f) => f.rel.toLowerCase() === 'skill.md')) {
        wrapperFolderName = onlyTop;
        strippedFiles = inner;
      }
    }
  }

  const skillMdFile = strippedFiles.find((f) => f.rel.toLowerCase() === 'skill.md');
  if (!skillMdFile) {
    return {
      ok: false,
      status: 400,
      error: '压缩包内未找到 SKILL.md（请放在压缩包根目录或单个技能子文件夹下）'
    };
  }

  const fm = parseSkillFrontmatter(skillMdFile.buf.toString('utf8'));
  const candidateSlug =
    normalizeSkillSlug(opts.slugOverride || '') ||
    normalizeSkillSlug(fm.name) ||
    normalizeSkillSlug(wrapperFolderName) ||
    normalizeSkillSlug(path.basename(decodedName, ext));
  if (!candidateSlug) {
    return { ok: false, status: 400, error: '无法识别技能标识，请填写技能名称后再导入' };
  }

  const existing = existingMap.get(candidateSlug.toLowerCase());
  if (existing && !opts.overwrite) {
    return {
      ok: false,
      status: 409,
      code: 'SKILL_EXISTS',
      slug: candidateSlug,
      existingLabel: existing.label,
      isBuiltin: existing.source === 'builtin',
      error: `已存在同名技能「${existing.label}」（${candidateSlug}），确认覆盖更新吗？`
    };
  }

  const destDir = path.join(userSkillsRoot, candidateSlug);
  const prevMeta = fs.existsSync(destDir) ? readSkillInstallMeta(destDir) : null;
  const stageDir = path.join(
    userSkillsRoot,
    `.stage-${candidateSlug}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  );
  try {
    fs.mkdirSync(stageDir, { recursive: true });
    const stageResolved = path.resolve(stageDir);
    for (const item of strippedFiles) {
      const targetRel = item.rel.toLowerCase() === 'skill.md' ? 'SKILL.md' : item.rel;
      const targetPath = path.resolve(stageResolved, targetRel);
      if (!targetPath.startsWith(stageResolved + path.sep)) {
        throw new Error('安全拦截：检测到越界文件路径');
      }
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, item.buf);
    }
    writeSkillInstallMeta(stageDir, {
      installedAt: prevMeta?.installedAt || now,
      updatedAt: now,
      origin: 'upload-zip',
      originLabel: '上传技能包',
      label: opts.labelOverride?.trim() || fm.label || undefined
    });
    if (fs.existsSync(destDir)) {
      fs.rmSync(destDir, { recursive: true, force: true });
    }
    fs.renameSync(stageDir, destDir);
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    return { ok: false, status: 400, error: err instanceof Error ? err.message : '解包技能失败' };
  }

  enableSkillInDb(appDb, tenantId, userId, `sk-${candidateSlug}`);
  const detail = getSkillDetailForUser(appDb, tenantId, userId, `sk-${candidateSlug}`);
  if (!detail) {
    return { ok: false, status: 500, error: '技能安装后未能读取，请重试' };
  }
  return { ok: true, skill: detail.skill, overwritten: Boolean(existing) };
}

function importLocalSkillPaths(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  requests: Array<{ skillPath: string; slug?: string; overwrite?: boolean; originLabel?: string; origin?: 'local-scan' | 'local-folder' }>
): LocalSkillImportResponse {
  const userSkillsRoot = getUserSkillsRoot(appDb, tenantId, userId, true);
  const { entries } = resolveAllSkillsForUser(appDb, tenantId, userId);
  const existingMap = new Map(entries.map((e) => [e.skill.slug.toLowerCase(), e.skill]));

  const imported: SkillDTO[] = [];
  const conflicts: LocalSkillImportResponse['conflicts'] = [];
  const skipped: LocalSkillImportResponse['skipped'] = [];

  // Expand a picked folder if it's a parent container holding skill subfolders (without root SKILL.md)
  const expanded: typeof requests = [];
  for (const reqItem of requests) {
    const abs = path.resolve(String(reqItem.skillPath || '').trim());
    if (!abs || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      skipped.push({ skillPath: reqItem.skillPath, reason: '目录不存在或不是有效文件夹' });
      continue;
    }
    if (fs.existsSync(path.join(abs, 'SKILL.md'))) {
      expanded.push({ ...reqItem, skillPath: abs });
      continue;
    }
    const subSkillDirs = fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(abs, d.name, 'SKILL.md')))
      .map((d) => path.join(abs, d.name));
    if (subSkillDirs.length === 0) {
      skipped.push({ skillPath: abs, reason: '所选文件夹及其一级子目录中未找到 SKILL.md' });
      continue;
    }
    for (const sub of subSkillDirs) {
      expanded.push({
        skillPath: sub,
        overwrite: reqItem.overwrite,
        origin: reqItem.origin,
        originLabel: reqItem.originLabel
      });
    }
  }

  for (const item of expanded) {
    const absSrc = path.resolve(item.skillPath);
    const mdPath = path.join(absSrc, 'SKILL.md');
    let fm: ParsedSkillFrontmatter;
    try {
      fm = parseSkillFrontmatter(fs.readFileSync(mdPath, 'utf8'));
    } catch {
      skipped.push({ skillPath: absSrc, reason: '读取 SKILL.md 失败' });
      continue;
    }
    const slug = normalizeSkillSlug(item.slug || '') || normalizeSkillSlug(path.basename(absSrc)) || normalizeSkillSlug(fm.name);
    if (!slug) {
      skipped.push({ skillPath: absSrc, reason: '无法识别合法技能标识' });
      continue;
    }
    const existing = existingMap.get(slug.toLowerCase());
    const destDir = path.join(userSkillsRoot, slug);
    if (normalizeComparablePath(absSrc) === normalizeComparablePath(destDir)) {
      skipped.push({ skillPath: absSrc, reason: '该技能已在 Telo 持久化目录中' });
      continue;
    }

    if (existing && existing.source !== 'linked' && !item.overwrite) {
      conflicts.push({
        slug,
        label: existing.label,
        isBuiltin: existing.source === 'builtin',
        skillPath: absSrc
      });
      continue;
    }

    try {
      const prevMeta = fs.existsSync(destDir) ? readSkillInstallMeta(destDir) : null;
      const now = new Date().toISOString();
      copySkillDirSafe(absSrc, destDir);
      writeSkillInstallMeta(destDir, {
        installedAt: prevMeta?.installedAt || now,
        updatedAt: now,
        origin: item.origin || 'local-scan',
        originLabel: item.originLabel || path.basename(path.dirname(absSrc)) || '本机导入',
        label: fm.label || undefined,
        sourcePath: absSrc,
        sourceMtimeMs: getDirLatestMtimeMs(absSrc)
      });
      enableSkillInDb(appDb, tenantId, userId, `sk-${slug}`);
      const detail = getSkillDetailForUser(appDb, tenantId, userId, `sk-${slug}`);
      if (detail) {
        imported.push(detail.skill);
        existingMap.set(slug.toLowerCase(), detail.skill);
      }
    } catch (err) {
      skipped.push({ skillPath: absSrc, reason: err instanceof Error ? err.message : '导入复制失败' });
    }
  }

  return { imported, conflicts, skipped };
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
  const skillUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 }
  });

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
    const localScanSupported = isLocalSkillsScanAllowed();
    const userSkillsDir = getUserSkillsRoot(
      appDb,
      user.tenantId,
      user.id,
      process.env.TELO_RUNTIME_TARGET === 'desktop'
    );
    if (user.role === 'admin') {
      res.json({ skills: all, userSkillsDir, localScanSupported });
      return;
    }
    const gov = getTenantGovernance(appDb, user.tenantId);
    const disabledSet = new Set(gov.disabledSkillIds);
    res.json({
      skills: all.filter((s) => s.source === 'user' || !disabledSet.has(s.id)),
      userSkillsDir: localScanSupported ? userSkillsDir : undefined,
      localScanSupported
    });
  });

  router.post('/skills/upload', (req: AuthedRequest, res) => {
    skillUpload.single('file')(req, res, (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({ error: uploadErr instanceof Error ? uploadErr.message : '技能文件上传失败' });
        return;
      }
      const user = req.authUser!;
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: '请选择要上传的 .zip 技能包或 .md 技能文件' });
        return;
      }
      const body = (req.body || {}) as { slug?: string; label?: string; overwrite?: string | boolean };
      const overwrite = body.overwrite === true || body.overwrite === 'true' || body.overwrite === '1';
      const result = installUploadedSkill(appDb, user.tenantId, user.id, file, {
        slugOverride: typeof body.slug === 'string' ? body.slug : undefined,
        labelOverride: typeof body.label === 'string' ? body.label : undefined,
        overwrite
      });
      if (!result.ok) {
        res.status(result.status).json({
          error: result.error,
          code: result.code,
          slug: result.slug,
          existingLabel: result.existingLabel,
          isBuiltin: result.isBuiltin
        });
        return;
      }
      res.status(201).json({ skill: result.skill, overwritten: result.overwritten });
    });
  });

  router.get('/skills/local/scan', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const result = scanLocalSkillSources(appDb, user.tenantId, user.id);
    res.json(result);
  });

  router.post('/skills/local/directories', (req: AuthedRequest, res) => {
    if (!isLocalSkillsScanAllowed()) {
      res.status(403).json({ error: '当前为网页端服务模式，仅桌面端/本机环境支持扫描本机技能目录' });
      return;
    }
    const user = req.authUser!;
    const body = (req.body || {}) as { dirPath?: string; label?: string; liveLink?: boolean };
    const rawPath = String(body.dirPath || '').trim();
    if (!rawPath) {
      res.status(400).json({ error: '请指定本机技能目录路径' });
      return;
    }
    const resolved = path.resolve(rawPath);
    const presetMatch = getPresetLocalSkillDirs().find(
      (p) => normalizeComparablePath(p.dirPath) === normalizeComparablePath(resolved)
    );
    if (!presetMatch && (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory())) {
      res.status(400).json({ error: `目录不存在或无法访问：${resolved}` });
      return;
    }
    const userRootNorm = normalizeComparablePath(getUserSkillsRoot(appDb, user.tenantId, user.id, false));
    if (normalizeComparablePath(resolved) === userRootNorm) {
      res.status(400).json({ error: '该路径已经是 Telo 持久化技能目录，无需重复添加' });
      return;
    }

    const existingRows = loadUserSkillSourceRows(appDb, user.tenantId, user.id);
    const existing = existingRows.find(
      (r) => normalizeComparablePath(r.dir_path) === normalizeComparablePath(resolved)
    );
    const storagePath = existing?.dir_path || resolved;
    const label = String(body.label || existing?.label || presetMatch?.label || path.basename(resolved) || resolved).trim();
    const liveLink = typeof body.liveLink === 'boolean' ? (body.liveLink ? 1 : 0) : existing ? existing.live_link : 0;
    const isCustom = presetMatch ? 0 : 1;
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO user_skill_sources (tenant_id, user_id, dir_path, label, live_link, is_custom, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id, dir_path) DO UPDATE SET
           label = excluded.label,
           live_link = excluded.live_link,
           updated_at = excluded.updated_at`
      )
      .run(user.tenantId, user.id, storagePath, label, liveLink, isCustom, now, now);

    res.json(scanLocalSkillSources(appDb, user.tenantId, user.id));
  });

  router.delete('/skills/local/directories', (req: AuthedRequest, res) => {
    if (!isLocalSkillsScanAllowed()) {
      res.status(403).json({ error: '当前为网页端服务模式，不支持本机技能目录管理' });
      return;
    }
    const user = req.authUser!;
    const body = (req.body || {}) as { dirPath?: string };
    const rawPath = String(body.dirPath || req.query.dirPath || '').trim();
    if (!rawPath) {
      res.status(400).json({ error: '缺少目录路径 dirPath' });
      return;
    }
    const targetNorm = normalizeComparablePath(path.resolve(rawPath));
    const existingRows = loadUserSkillSourceRows(appDb, user.tenantId, user.id);
    const matched = existingRows.find((r) => normalizeComparablePath(r.dir_path) === targetNorm);
    if (matched) {
      appDb.db
        .prepare('DELETE FROM user_skill_sources WHERE tenant_id = ? AND user_id = ? AND dir_path = ?')
        .run(user.tenantId, user.id, matched.dir_path);
    }
    res.json(scanLocalSkillSources(appDb, user.tenantId, user.id));
  });

  router.post('/skills/local/import', (req: AuthedRequest, res) => {
    if (!isLocalSkillsScanAllowed()) {
      res.status(403).json({ error: '当前为网页端服务模式，仅桌面端/本机环境支持从本机目录导入技能' });
      return;
    }
    const user = req.authUser!;
    const body = (req.body || {}) as {
      folderPath?: string;
      overwrite?: boolean;
      items?: Array<{ skillPath: string; slug?: string; overwrite?: boolean; sourceDirLabel?: string }>;
    };
    const list = Array.isArray(body.items) && body.items.length > 0
      ? body.items.map((it) => ({
          skillPath: String(it.skillPath || ''),
          slug: it.slug,
          overwrite: Boolean(it.overwrite ?? body.overwrite),
          origin: 'local-scan' as const,
          originLabel: it.sourceDirLabel || '本机导入'
        }))
      : body.folderPath
        ? [
            {
              skillPath: String(body.folderPath),
              overwrite: Boolean(body.overwrite),
              origin: 'local-folder' as const,
              originLabel: '本机文件夹'
            }
          ]
        : [];
    if (list.length === 0) {
      res.status(400).json({ error: '请先选择至少一个要导入的本机技能目录' });
      return;
    }
    const result = importLocalSkillPaths(appDb, user.tenantId, user.id, list);
    res.json(result);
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

  router.delete('/skills/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const { entries } = resolveAllSkillsForUser(appDb, user.tenantId, user.id);
    const needle = String(req.params.id || '').trim().toLowerCase();
    const found = entries.find(
      ({ skill }) =>
        skill.id.toLowerCase() === needle ||
        skill.slug.toLowerCase() === needle ||
        skill.name.toLowerCase() === needle
    );
    if (!found) {
      res.status(404).json({ error: '未找到该技能' });
      return;
    }
    if (found.skill.source !== 'user') {
      res.status(400).json({
        error:
          found.skill.source === 'linked'
            ? '外部实时联动技能为只读，请在「扫描本机技能」中关闭对应目录联动'
            : '官方内置技能不可删除，可通过开关停用'
      });
      return;
    }
    const userRoot = path.resolve(getUserSkillsRoot(appDb, user.tenantId, user.id, false));
    const targetDir = path.resolve(found.assetDir);
    if (!targetDir.startsWith(userRoot + path.sep)) {
      res.status(400).json({ error: '安全拦截：不允许删除用户技能目录以外的路径' });
      return;
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    if (!found.skill.overridesBuiltin) {
      appDb.db
        .prepare('DELETE FROM user_skills WHERE tenant_id = ? AND user_id = ? AND skill_id = ?')
        .run(user.tenantId, user.id, found.skill.id);
    }
    res.json({ ok: true, restoredBuiltin: Boolean(found.skill.overridesBuiltin) });
  });

  return router;
}
