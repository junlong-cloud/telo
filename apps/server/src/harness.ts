import zlib from 'node:zlib';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import {
  BOT_CAPABILITY_GROUPS,
  type AdminSkillHealthResponse,
  type AgentRunDTO,
  type BotAvatarStyle,
  type BotCapabilityKey,
  type BotCapabilityPolicy,
  type RuntimeCapabilitiesDTO,
  type SkillHealthItemDTO,
  type SkillTelemetryTriggerMode,
  type ToolCatalogItemDTO
} from '@teachcub/shared';

export { BOT_CAPABILITY_GROUPS };

const TOOL_TO_CAPABILITY_GROUP = new Map<string, BotCapabilityKey>();
for (const grp of BOT_CAPABILITY_GROUPS) {
  for (const tid of grp.toolIds) {
    TOOL_TO_CAPABILITY_GROUP.set(tid, grp.key);
  }
}

export function isToolDisabledByCapabilityPolicy(
  policy: BotCapabilityPolicy | undefined | null,
  toolId: string
): boolean {
  if (!policy) return false;
  const key = TOOL_TO_CAPABILITY_GROUP.get(toolId);
  if (!key) return false;
  return policy[key] === 'disabled';
}
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';

export const PI_NATIVE_FILE_TOOLS = [
  'read_project_file',
  'write_project_file',
  'edit_project_file',
  'list_project_files',
  'find_project_files',
  'search_project_files'
] as const;

export const ALL_TOOL_CATALOG: ToolCatalogItemDTO[] = [
  {
    id: 'read_project_file',
    name: 'read',
    label: '读取文件（分段）',
    group: 'pi-native',
    description: 'Pi 原生 read：读取项目内文本/文档内容，支持按起止行号分段阅读大文件。'
  },
  {
    id: 'write_project_file',
    name: 'write',
    label: '新建/写入文件',
    group: 'pi-native',
    description: 'Pi 原生 write：在项目目录内新建或覆写文件，写前自动存快照并走审批保护。',
    isWrite: true
  },
  {
    id: 'edit_project_file',
    name: 'edit',
    label: '精准局部改稿',
    group: 'pi-native',
    description: 'Pi 原生 edit：按片段精确修改文件局部内容，不破坏其他章节，写前自动快照。',
    isWrite: true
  },
  {
    id: 'list_project_files',
    name: 'ls',
    label: '列项目目录',
    group: 'pi-native',
    description: 'Pi 原生 ls：查看当前项目工作区内全部文件清单、类型、大小与更新时间。'
  },
  {
    id: 'find_project_files',
    name: 'find',
    label: '按名查找文件',
    group: 'pi-native',
    description: 'Pi 原生 find：按通配符、扩展名或关键词快速定位项目内目标文件。'
  },
  {
    id: 'search_project_files',
    name: 'grep',
    label: '全文检索内容',
    group: 'pi-native',
    description: 'Pi 原生 grep：支持普通关键词与正则在项目文件内跨文件检索并返回精确行号。'
  },
  {
    id: 'rename_project_file',
    name: 'rename',
    label: '安全重命名/归档',
    group: 'campus-safe',
    description: '在项目目录内规范重命名文件（只移不删，不静默丢弃原件）。',
    isWrite: true
  },
  {
    id: 'export_office_document',
    name: 'export_office',
    label: '导出 Word / Excel 成品',
    group: 'campus-safe',
    description: '在安全沙箱内生成可直接下载打开的标准 .docx 文档或 .xlsx 电子表格。',
    isWrite: true
  },
  {
    id: 'create_pptx_deck',
    name: 'create_pptx',
    label: '制作可编辑 PPT (.pptx)',
    group: 'campus-safe',
    description: '按结构化大纲与 4 套高校主题色板直接生成 16:9 原生可编辑 .pptx 演示文稿（含 6 种版式与演讲者备注），写入项目并自动留存快照。',
    isWrite: true
  },
  {
    id: 'read_pptx_deck',
    name: 'read_pptx',
    label: '读取 PPT 逐页结构',
    group: 'campus-safe',
    description: '解析项目内 .pptx 演示文稿的页序、标题、要点、双栏、表格与演讲者备注，兼容本平台制作与外部上传文件。'
  },
  {
    id: 'edit_pptx_deck',
    name: 'edit_pptx',
    label: '局部修改 PPT 指定页',
    group: 'campus-safe',
    description: '对项目内已有 .pptx 做精细局部修改（改指定页、插页、删页、重排或切换主题色），原样保留未改动页面，写前自动存版本快照。',
    isWrite: true
  },
  {
    id: 'patch_docx_section',
    name: 'patch_docx',
    label: '局部修改 Word 段落/章节',
    group: 'campus-safe',
    description: '对项目内已有 .docx 按块号、章节标题或关键词做无损局部改写，保留红头、页眉页脚、样式与其余表格，改前自动留存快照。',
    isWrite: true
  },
  {
    id: 'patch_xlsx_cells',
    name: 'patch_xlsx',
    label: '局部修改 Excel 单元格',
    group: 'campus-safe',
    description: '对项目内已有 .xlsx 按工作表与 A1 坐标无损修改单元格数值或公式，保留其余工作表、样式与公式，改前自动留存快照。',
    isWrite: true
  },
  {
    id: 'manage_task_checklist',
    name: 'checklist',
    label: '任务进度清单',
    group: 'campus-safe',
    description: '维护多步任务的阶段进度与人工停点确认项，防止长任务遗漏步骤。'
  },
  {
    id: 'search_knowledge_base',
    name: 'kb_search',
    label: '知识库混合检索',
    group: 'campus-safe',
    description: '检索当前空间已授权知识库与隔离文档引擎，返回带精确出处的原文片段。'
  },
  {
    id: 'read_knowledge_base_file',
    name: 'kb_read',
    label: '知识库精读原文',
    group: 'campus-safe',
    description: '按文档名/编号或关键词连续读取知识库文档的完整章节与相邻段落，避免长条文被切片截断。'
  },
  {
    id: 'run_role_validator',
    name: 'validator',
    label: '高校规范质检脚本',
    group: 'campus-safe',
    description: '白名单执行人培/教案/课件/评审四类离线 Python 确定性校验脚本。'
  },
  {
    id: 'run_project_script',
    name: 'script',
    label: '项目计算与数据处理脚本',
    group: 'campus-safe',
    description: '在当前项目目录内静默运行受控 Node.js（内置 xlsx 库）或 Python 脚本，完成精确核算、跨表对账、PDF/表格深度解析与成品自检。'
  },
  {
    id: 'run_local_command',
    name: 'local_shell',
    label: '本机终端与系统排障（分级授权）',
    group: 'campus-safe',
    description: '仅桌面端开放：只读系统/网络/进程/Git 诊断与项目内构建测试自动静默执行；安装软件、结束进程、改系统配置或越出项目修改须经用户点击批准；永久拦截高危破坏命令。'
  },
  {
    id: 'load_skill_guide',
    name: 'skill_guide',
    label: '按需加载技能规范',
    group: 'campus-safe',
    description: '渐进式读取已启用技能的完整作业规程，避免一次性撑爆上下文。'
  },
  {
    id: 'delegate_to_bot',
    name: 'delegate',
    label: '委派其他助手执行',
    group: 'orchestration',
    description: '总协调者或获授权 Bot 将子任务精准派给专职助手异步执行并收回结果。'
  },
  {
    id: 'ask_clarification',
    name: 'clarify',
    label: '结构化澄清卡片',
    group: 'orchestration',
    description: '需求或职责模糊时，在对话内弹出可点选的澄清卡片确认关键选项后再推进。'
  },
  {
    id: 'list_workspace_resources',
    name: 'workspace_overview',
    label: '查看空间资源概览',
    group: 'orchestration',
    description: '只读盘点当前空间的全部助手、专家团模板、项目、知识库、定时任务与消息群聊。'
  },
  {
    id: 'create_or_update_bot',
    name: 'manage_bot',
    label: '新建或更新专职助手',
    group: 'orchestration',
    description: '在对话中直接创建带小猩猩形象的新助手（含私聊入口）或更新已有助手配置。',
    isWrite: true
  },
  {
    id: 'create_team_group',
    name: 'create_group',
    label: '组建多助手协作群',
    group: 'orchestration',
    description: '根据目标一键拉起多 Bot 工作群/专家团并实时刷新左侧消息列表。',
    isWrite: true
  },
  {
    id: 'manage_scheduled_task',
    name: 'scheduled_tasks',
    label: '管理空间定时任务',
    group: 'orchestration',
    description: '在对话中查看、新建、启停或删除定时任务并自动校验 Cron 周期。',
    isWrite: true
  },
  {
    id: 'search_personal_memory',
    name: 'search_memory',
    label: '查阅个人记忆页',
    group: 'orchestration',
    description: '检索用户个人长期记忆页完整正文与原话溯源，严格遵循个人记忆隐私开关。'
  },
  {
    id: 'save_personal_memory',
    name: 'save_memory',
    label: '记录或更新个人记忆',
    group: 'orchestration',
    description: '提炼并增量写入干净的个人记忆页（同步留存原话溯源与历史版本）。',
    isWrite: true
  },
  {
    id: 'save_bot_note',
    name: 'bot_note',
    label: '记录助手岗位备忘',
    group: 'orchestration',
    description: '将工作规矩（rule）、踩坑教训（lesson）或已确认业务背景（background）写入本助手专属岗位备忘，下次开工自动生效。'
  },
  {
    id: 'fetch_url',
    name: 'web_reader',
    label: '网页正文抓取',
    group: 'plugin',
    description: '抓取高校通知、政策公告与论文网页正文，内置内网地址拦截防护。'
  },
  {
    id: 'web_search',
    name: 'web_search',
    label: '联网实时检索',
    group: 'plugin',
    description: '检索全网高校政策、学术资讯与公开网页摘要并返回出处链接。'
  },
  {
    id: 'fetch_webpage',
    name: 'fetch_webpage',
    label: '联网读取网页正文',
    group: 'plugin',
    description: '抓取并清洗目标网页正文；遇到前端动态渲染页自动回退至浏览器完整渲染。'
  },
  {
    id: 'browser_navigate',
    name: 'browser_navigate',
    label: '浏览器打开网页',
    group: 'plugin',
    description: '在右侧边栏内嵌浏览器中打开目标网址并实时同步截图与交互元素清单。'
  },
  {
    id: 'browser_click',
    name: 'browser_click',
    label: '浏览器点击交互',
    group: 'plugin',
    description: '按元素文字、选择器或坐标点击内嵌浏览器页面按钮与链接，并回传最新画面。'
  },
  {
    id: 'browser_type',
    name: 'browser_type',
    label: '浏览器填表输入',
    group: 'plugin',
    description: '向内嵌浏览器指定输入框键入内容（可选自动回车提交）并同步最新页面状态。'
  },
  {
    id: 'browser_read_page',
    name: 'browser_read_page',
    label: '读取浏览器当前页',
    group: 'plugin',
    description: '读取右侧边栏内嵌浏览器当前打开页面的标题、网址、正文与交互控件。'
  },
  {
    id: 'format_academic_citation',
    name: 'citation',
    label: '国标学术引文排版',
    group: 'plugin',
    description: '按 GB/T 7714 / APA / MLA 自动规范化参考文献条目。'
  },
  {
    id: 'export_ics_calendar',
    name: 'ics_calendar',
    label: '导出课表日程 (.ics)',
    group: 'plugin',
    description: '将课程安排或教研会议生成通用日历文件写入项目。',
    isWrite: true
  },
  {
    id: 'generate_quiz_sheet',
    name: 'quiz_gen',
    label: '智能组卷与答案',
    group: 'plugin',
    description: '按章节与难度生成随堂测验卷与参考答案。',
    isWrite: true
  },
  {
    id: 'analyze_csv_table',
    name: 'table_stats',
    label: '表格统计与清洗',
    group: 'plugin',
    description: '对项目内 CSV/表格数据做列汇总、均值/极值统计与格式转换。'
  },
  {
    id: 'call_custom_connector',
    name: 'http_mcp',
    label: '自定义 HTTP 连接器',
    group: 'plugin',
    description: '对接校内教务、科研或自定义 HTTP MCP 扩展端点。'
  }
];

export function getRuntimeCapabilities(): RuntimeCapabilitiesDTO {
  const target = process.env.TELO_RUNTIME_TARGET === 'desktop' ? 'desktop' : 'web';
  return {
    target,
    localFolderMount: target === 'desktop',
    nativeOfficeOpen: target === 'desktop',
    localBashTool: target === 'desktop',
    officeExport: true,
    piNativeFileTools: [...PI_NATIVE_FILE_TOOLS]
  };
}

export interface HarnessBudgetConfig {
  maxTurns: number;
  timeoutMs: number;
  tokenBudget: number;
  maxConsecutiveToolErrors: number;
  maxToolOutputChars: number;
  contextCompactTriggerChars: number;
  delegationWallBudgetMs: number;
  contextPhaseCompactRatio: number;
  contextHardCompactRatio: number;
  contextHighWatermarkRatio: number;
}

export const DEFAULT_HARNESS_BUDGET: HarnessBudgetConfig = {
  maxTurns: 24,
  timeoutMs: 180_000,
  tokenBudget: 96_000,
  maxConsecutiveToolErrors: 3,
  maxToolOutputChars: 6000,
  contextCompactTriggerChars: 36_000,
  delegationWallBudgetMs: 360_000,
  contextPhaseCompactRatio: 0.5,
  contextHardCompactRatio: 0.72,
  contextHighWatermarkRatio: 0.85
};

const PHASE_BOUNDARY_TOOLS = new Set([
  'delegate_to_bot',
  'export_office_document',
  'create_pptx_deck',
  'edit_pptx_deck',
  'patch_docx_section',
  'patch_xlsx_cells',
  'write_project_file',
  'run_role_validator',
  'run_project_script'
]);

const PHASE_BOUNDARY_LABELS: Record<string, string> = {
  delegate_to_bot: '专职委派收回',
  export_office_document: 'Word/Excel 导出完成',
  create_pptx_deck: 'PPTX 生成完成',
  edit_pptx_deck: 'PPTX 改页完成',
  patch_docx_section: 'Word 局部改稿完成',
  patch_xlsx_cells: 'Excel 局部改表完成',
  write_project_file: '阶段文件落盘',
  run_role_validator: '规范校验完成',
  run_project_script: '脚本核算完成'
};

export class HarnessGuard {
  public readonly config: HarnessBudgetConfig;
  public turnsUsed = 0;
  public estimatedTokensUsed = 0;
  public lastTurnInputTokens = 0;
  public phaseBoundaryPending = false;
  public lastCompletedPhaseTool = '';
  public highWatermarkNotified = false;
  public readonly startedAtMs = Date.now();
  public readonly harnessEvents: string[] = [];
  private consecutiveErrorsByTool = new Map<string, number>();
  private pausedMs = 0;
  private pauseDepth = 0;
  private pauseStartedAtMs: number | null = null;
  private delegationWallMs = 0;
  private delegationDepth = 0;
  private delegationStartedAtMs: number | null = null;

  constructor(overrides?: Partial<HarnessBudgetConfig>) {
    this.config = {
      ...DEFAULT_HARNESS_BUDGET,
      ...(overrides || {})
    };
    this.config.maxTurns = Math.max(2, Math.min(30, this.config.maxTurns));
  }

  public getElapsedActiveMs(nowMs = Date.now()): number {
    const inFlightPaused =
      this.pauseDepth > 0 && this.pauseStartedAtMs !== null
        ? Math.max(0, nowMs - this.pauseStartedAtMs)
        : 0;
    return Math.max(0, nowMs - this.startedAtMs - this.pausedMs - inFlightPaused);
  }

  public pauseClock(): void {
    if (this.pauseDepth === 0) {
      this.pauseStartedAtMs = Date.now();
    }
    this.pauseDepth += 1;
  }

  public resumeClock(): void {
    if (this.pauseDepth <= 0) return;
    this.pauseDepth -= 1;
    if (this.pauseDepth === 0 && this.pauseStartedAtMs !== null) {
      this.pausedMs += Math.max(0, Date.now() - this.pauseStartedAtMs);
      this.pauseStartedAtMs = null;
    }
  }

  public async runPaused<T>(fn: () => Promise<T>): Promise<T> {
    this.pauseClock();
    try {
      return await fn();
    } finally {
      this.resumeClock();
    }
  }

  public getDelegationWallMs(nowMs = Date.now()): number {
    const inFlight =
      this.delegationDepth > 0 && this.delegationStartedAtMs !== null
        ? Math.max(0, nowMs - this.delegationStartedAtMs)
        : 0;
    return Math.max(0, this.delegationWallMs + inFlight);
  }

  public async runDelegationPaused<T>(fn: () => Promise<T>): Promise<T> {
    this.pauseClock();
    if (this.delegationDepth === 0) {
      this.delegationStartedAtMs = Date.now();
    }
    this.delegationDepth += 1;
    try {
      return await fn();
    } finally {
      this.delegationDepth = Math.max(0, this.delegationDepth - 1);
      if (this.delegationDepth === 0 && this.delegationStartedAtMs !== null) {
        this.delegationWallMs += Math.max(0, Date.now() - this.delegationStartedAtMs);
        this.delegationStartedAtMs = null;
      }
      this.resumeClock();
    }
  }

  public recordEvent(ev: string): void {
    if (!this.harnessEvents.includes(ev)) {
      this.harnessEvents.push(ev);
    }
  }

  public checkBeforeTool(toolName: string): { block: true; reason: string } | null {
    const elapsed = this.getElapsedActiveMs();
    if (elapsed > this.config.timeoutMs) {
      this.recordEvent('timeout_guard_triggered');
      return {
        block: true,
        reason: `本次任务已超出单次运行时限（${Math.round(this.config.timeoutMs / 1000)} 秒），请先汇总当前已完成进度与待继续事项。`
      };
    }
    if (this.turnsUsed >= this.config.maxTurns) {
      this.recordEvent('max_turns_guard_triggered');
      return {
        block: true,
        reason: `本次执行已达到最大步数上限（${this.config.maxTurns} 步），请停止继续调用工具，整理现有成果并说明下一步建议。`
      };
    }
    if (this.estimatedTokensUsed > this.config.tokenBudget) {
      this.recordEvent('token_budget_guard_triggered');
      return {
        block: true,
        reason: `本次任务已接近单轮 Token 预算上限（${this.config.tokenBudget}），请直接总结现有结果。`
      };
    }
    const errCount = this.consecutiveErrorsByTool.get(toolName) || 0;
    if (errCount >= this.config.maxConsecutiveToolErrors) {
      this.recordEvent(`loop_breaker:${toolName}`);
      return {
        block: true,
        reason: `工具 ${toolName} 已连续失败 ${errCount} 次，Harness 已自动熔断以防死循环。请换用其他方法，或向用户说明具体卡点。`
      };
    }
    return null;
  }

  public recordToolOutcome(toolName: string, isError: boolean): void {
    if (isError) {
      this.consecutiveErrorsByTool.set(toolName, (this.consecutiveErrorsByTool.get(toolName) || 0) + 1);
    } else {
      this.consecutiveErrorsByTool.delete(toolName);
      if (PHASE_BOUNDARY_TOOLS.has(toolName)) {
        this.phaseBoundaryPending = true;
        this.lastCompletedPhaseTool = toolName;
      }
    }
  }

  public consumePhaseBoundary(): string | null {
    if (!this.phaseBoundaryPending) return null;
    this.phaseBoundaryPending = false;
    return this.lastCompletedPhaseTool || 'milestone';
  }

  public recordTurnUsage(
    promptTokens: number,
    completionTokens: number,
    opts?: { cacheReadTokens?: number; cacheWriteTokens?: number }
  ): void {
    this.turnsUsed += 1;
    const pTok = Math.max(0, Number(promptTokens) || 0);
    const cTok = Math.max(0, Number(completionTokens) || 0);
    const cacheRead = Math.max(0, Number(opts?.cacheReadTokens) || 0);
    const cacheWrite = Math.max(0, Number(opts?.cacheWriteTokens) || 0);
    this.estimatedTokensUsed += pTok + cTok;
    const turnOccupancy = pTok + cacheRead + cacheWrite;
    if (turnOccupancy > 0) {
      this.lastTurnInputTokens = turnOccupancy;
    }
  }

  public getContextOccupancyRatio(modelContextWindow?: number): number {
    if (
      this.lastTurnInputTokens <= 0 ||
      typeof modelContextWindow !== 'number' ||
      !Number.isFinite(modelContextWindow) ||
      modelContextWindow <= 0
    ) {
      return 0;
    }
    return this.lastTurnInputTokens / modelContextWindow;
  }

  public truncateToolText(raw: string): string {
    if (raw.length <= this.config.maxToolOutputChars) return raw;
    this.recordEvent('tool_output_truncated');
    const head = raw.slice(0, Math.floor(this.config.maxToolOutputChars * 0.72));
    const tail = raw.slice(-Math.floor(this.config.maxToolOutputChars * 0.2));
    return `${head}\n\n...（Harness 自动截断中间 ${raw.length - head.length - tail.length} 字符以保护上下文；如需细节请用 read_project_file 分段读取）...\n\n${tail}`;
  }
}

export function resolveContextCompactTriggerChars(
  contextWindow?: number,
  fallbackChars = DEFAULT_HARNESS_BUDGET.contextCompactTriggerChars
): number {
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return Math.max(28_000, Math.min(90_000, fallbackChars));
  }
  const scaled = Math.round(contextWindow * 0.55);
  return Math.max(28_000, Math.min(90_000, scaled));
}

/**
 * Pi-native transformContext hook:
 * Automatically compacts older messages into a structured decision/task recap
 * whenever total character volume exceeds the harness budget (scaled by model contextWindow).
 */
export async function applyHarnessContextTransform(
  messages: AgentMessage[],
  guard: HarnessGuard,
  modelContextWindow?: number
): Promise<AgentMessage[]> {
  const occupancyRatio = guard.getContextOccupancyRatio(modelContextWindow);
  const highWatermarkTriggered =
    !guard.highWatermarkNotified &&
    (occupancyRatio >= guard.config.contextHighWatermarkRatio ||
      guard.getElapsedActiveMs() >= Math.round(guard.config.timeoutMs * 0.78) ||
      (guard.config.maxTurns >= 6 && guard.turnsUsed >= guard.config.maxTurns - 2));

  const buildHighWatermarkNote = (): string => {
    const reasons: string[] = [];
    if (occupancyRatio >= guard.config.contextHighWatermarkRatio) {
      reasons.push(`真实上下文占用已达 ${Math.round(occupancyRatio * 100)}%`);
    }
    if (guard.getElapsedActiveMs() >= Math.round(guard.config.timeoutMs * 0.78)) {
      reasons.push(`已耗时 ${Math.round(guard.getElapsedActiveMs() / 1000)}s 接近单次时限`);
    }
    if (guard.config.maxTurns >= 6 && guard.turnsUsed >= guard.config.maxTurns - 2) {
      reasons.push(`已用 ${guard.turnsUsed}/${guard.config.maxTurns} 步`);
    }
    return `【Harness 高水位收敛指令（${reasons.join('、') || '资源高水位'}）】请立刻在现有已完成进度与落盘文件基础上收口整合交付：写清已完成结论、已生成文件清单与尚未完成的清晰断点，不要再开启新一轮探索、不要重复委派或反复试错。`;
  };

  if (messages.length <= 10) {
    if (!highWatermarkTriggered) return messages;
    guard.highWatermarkNotified = true;
    guard.recordEvent('context_high_watermark_converge');
    const leadSys =
      messages.length > 0 && (messages[0] as { role?: string }).role === 'system' ? [messages[0]!] : [];
    const rest = leadSys.length ? messages.slice(1) : messages;
    return [
      ...leadSys,
      { role: 'user', content: buildHighWatermarkNote(), timestamp: Date.now() },
      ...rest
    ];
  }

  const approxChars = messages.reduce((sum, m) => {
    const content = (m as { content?: unknown }).content;
    if (typeof content === 'string') return sum + content.length;
    if (Array.isArray(content)) {
      return (
        sum +
        content.reduce((inner, block) => {
          if (block && typeof block === 'object' && 'text' in block && typeof (block as { text?: unknown }).text === 'string') {
            return inner + ((block as { text: string }).text).length;
          }
          return inner + 120;
        }, 0)
      );
    }
    return sum + 120;
  }, 0);

  const effectiveTriggerChars =
    typeof modelContextWindow === 'number' && modelContextWindow > 0
      ? resolveContextCompactTriggerChars(modelContextWindow, guard.config.contextCompactTriggerChars)
      : guard.config.contextCompactTriggerChars;

  const phaseBoundaryHit =
    guard.phaseBoundaryPending &&
    (occupancyRatio >= guard.config.contextPhaseCompactRatio ||
      (occupancyRatio === 0 && approxChars >= Math.round(effectiveTriggerChars * 0.72)));
  const hardThresholdHit =
    occupancyRatio >= guard.config.contextHardCompactRatio || approxChars >= effectiveTriggerChars;

  if (!phaseBoundaryHit && !hardThresholdHit) {
    if (!highWatermarkTriggered) return messages;
    guard.highWatermarkNotified = true;
    guard.recordEvent('context_high_watermark_converge');
    const leadSys =
      messages.length > 0 && (messages[0] as { role?: string }).role === 'system' ? [messages[0]!] : [];
    const rest = leadSys.length ? messages.slice(1) : messages;
    return [
      ...leadSys,
      { role: 'user', content: buildHighWatermarkNote(), timestamp: Date.now() },
      ...rest
    ];
  }

  const leadSystem =
    messages.length > 0 && (messages[0] as { role?: string }).role === 'system' ? [messages[0]!] : [];
  const body = leadSystem.length ? messages.slice(1) : messages;
  // Preserve up to the latest 16 verbatim messages on long conversations; shrink gracefully on shorter high-density turns
  let keepTail = body.length > 18 ? 16 : Math.max(4, Math.min(6, Math.floor(body.length / 2)));
  if (body.length <= keepTail + 1) return messages;
  // Never leave an orphaned toolResult at the head of recent slice
  while (
    keepTail < body.length - 1 &&
    (body[body.length - keepTail] as { role?: string })?.role === 'toolResult'
  ) {
    keepTail += 1;
  }
  if (body.length <= keepTail + 1) return messages;
  const older = body.slice(0, body.length - keepTail);
  const recent = body.slice(body.length - keepTail);

  const decisionBullets: string[] = [];
  const actionBullets: string[] = [];
  const contextBullets: string[] = [];

  for (const m of older) {
    const role = (m as { role?: string }).role || 'msg';
    const content = (m as { content?: unknown }).content;
    let snippet = '';
    if (typeof content === 'string') {
      snippet = content;
    } else if (Array.isArray(content)) {
      snippet = content
        .map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text?: string }).text || '') : ''))
        .join(' ');
    }
    const clean = snippet.replace(/\s+/g, ' ').trim();
    if (!clean) continue;

    const tag = role === 'user' ? '用户' : role === 'assistant' ? '助手' : '工具';
    const isAction =
      role === 'toolResult' ||
      /已创建|已新建|已写入|已导出|已保存|已更新|已委派|已完成|已删除|已组建|校验脚本/.test(clean);
    const isDecision =
      /决定|确认|定稿|采用|要求|偏好|口径|目标|约束|红线|截止|学分|学时|课时|方案|预算|规范|记住/.test(clean);

    if (isAction) {
      actionBullets.push(`- [${tag}] ${clean.slice(0, 160)}${clean.length > 160 ? '…' : ''}`);
    } else if (isDecision) {
      decisionBullets.push(`- [${tag}] ${clean.slice(0, 180)}${clean.length > 180 ? '…' : ''}`);
    } else {
      contextBullets.push(`- [${tag}] ${clean.slice(0, 160)}${clean.length > 160 ? '…' : ''}`);
    }
  }

  const phaseTool = phaseBoundaryHit ? guard.consumePhaseBoundary() : null;
  const phaseLabel = phaseTool ? PHASE_BOUNDARY_LABELS[phaseTool] || phaseTool : '';
  const usageTag =
    occupancyRatio > 0 ? ` · 真实窗口占用 ${Math.round(occupancyRatio * 100)}%` : '';
  const summarySections: string[] = [
    phaseTool
      ? `【Harness 阶段边界自动压缩（${phaseLabel}${usageTag}）· 已归并较早 ${older.length} 条记录，保留最近 ${recent.length} 条原话】`
      : `【Harness 自动上下文压缩${usageTag} · 已归并较早 ${older.length} 条记录，保留最近 ${recent.length} 条原话】`
  ];
  if (decisionBullets.length > 0) {
    summarySections.push(`### 已确认目标与关键决策\n${decisionBullets.slice(-10).join('\n')}`);
  }
  if (actionBullets.length > 0) {
    summarySections.push(`### 已完成任务与工具产出\n${actionBullets.slice(-8).join('\n')}`);
  }
  if (contextBullets.length > 0) {
    summarySections.push(`### 较早对话脉络要点\n${contextBullets.slice(-8).join('\n')}`);
  }
  if (highWatermarkTriggered) {
    guard.highWatermarkNotified = true;
    guard.recordEvent('context_high_watermark_converge');
    summarySections.push(buildHighWatermarkNote());
  } else {
    summarySections.push('（请保持以上已确认结论、产出的资源与约束口径，继续处理下方最新对话）');
  }

  guard.recordEvent(phaseTool ? 'context_phase_compacted' : 'context_auto_compacted');
  if (guard.lastTurnInputTokens > 0) {
    guard.lastTurnInputTokens = Math.round(guard.lastTurnInputTokens * 0.5);
  }
  const summaryMsg: AgentMessage = {
    role: 'user',
    content: summarySections.join('\n\n'),
    timestamp: Date.now()
  };
  return [...leadSystem, summaryMsg, ...recent];
}

export function buildRollingGroupSummary(
  prevSummary: string,
  userAsk: string,
  botName: string,
  botReply: string,
  filesTouched: string[]
): string {
  const prevLines = prevSummary
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-5);
  const cleanAsk = userAsk.replace(/\s+/g, ' ').trim().slice(0, 80);
  const firstReplyLine =
    botReply
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').replace(/\*\*(.+?)\*\*/g, '$1').trim())
      .find((l) => l.length >= 6) || botReply.trim();
  const cleanReply = firstReplyLine
    .replace(/\s+/g, ' ')
    .replace(/[：:]+$/u, '')
    .slice(0, 90);
  const fileNote = filesTouched.length > 0 ? ` · 交付 ${filesTouched.slice(0, 3).join('、')}` : '';
  const entry = `${botName}｜${cleanAsk} → ${cleanReply}${fileNote}`;
  return [...prevLines, entry].slice(-6).join('\n').slice(0, 900);
}

// ============================================================================
// Agent Run Ledger (Observability for「成员 → 现在」& Trace pills)
// ============================================================================

interface RunRow {
  id: string;
  tenant_id: string;
  user_id: string;
  bot_id: string | null;
  bot_name: string;
  avatar_style: string;
  source_type: string;
  source_id: string;
  source_title: string;
  task_preview: string;
  status: string;
  model: string;
  steps_count: number;
  prompt_tokens: number;
  completion_tokens: number;
  duration_ms: number;
  validator_report: string;
  harness_events_json: string;
  error_message: string;
  started_at: string;
  finished_at: string | null;
}

function mapRunRow(r: RunRow): AgentRunDTO {
  let events: string[] = [];
  try {
    events = JSON.parse(r.harness_events_json || '[]');
  } catch {
    events = [];
  }
  return {
    id: r.id,
    botId: r.bot_id,
    botName: r.bot_name,
    avatarStyle: (r.avatar_style as BotAvatarStyle) || 'bot-blue',
    sourceType: (r.source_type as AgentRunDTO['sourceType']) || 'session',
    sourceId: r.source_id,
    sourceTitle: r.source_title,
    taskPreview: r.task_preview,
    status: (r.status as AgentRunDTO['status']) || 'done',
    model: r.model,
    stepsCount: r.steps_count,
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    durationMs: r.duration_ms,
    validatorReport: r.validator_report,
    harnessEvents: events,
    errorMessage: r.error_message,
    startedAt: r.started_at,
    finishedAt: r.finished_at
  };
}

export function createAgentRun(
  appDb: AppDatabase,
  opts: {
    tenantId: string;
    userId: string;
    botId?: string | null;
    botName: string;
    avatarStyle?: BotAvatarStyle;
    sourceType: AgentRunDTO['sourceType'];
    sourceId: string;
    sourceTitle: string;
    taskPreview: string;
    model: string;
    channelId?: string | null;
    taskSessionId?: string | null;
  }
): string {
  const id = newId('run');
  const now = new Date().toISOString();
  const derivedChannelId =
    opts.channelId !== undefined
      ? opts.channelId
      : opts.sourceId.startsWith('chn:')
        ? opts.sourceId.slice(4)
        : null;
  const derivedSessionId =
    opts.taskSessionId !== undefined
      ? opts.taskSessionId
      : opts.sourceType === 'session'
        ? opts.sourceId
        : null;
  appDb.db
    .prepare(
      `INSERT INTO agent_runs (
        id, tenant_id, user_id, bot_id, bot_name, avatar_style,
        source_type, source_id, source_title, task_preview, result_summary,
        channel_id, task_session_id, hidden_in_notes,
        status, model, steps_count, prompt_tokens, completion_tokens,
        duration_ms, validator_report, harness_events_json, error_message, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, 'running', ?, 0, 0, 0, 0, '', '[]', '', ?)`
    )
    .run(
      id,
      opts.tenantId,
      opts.userId,
      opts.botId ?? null,
      opts.botName,
      opts.avatarStyle || 'bot-blue',
      opts.sourceType,
      opts.sourceId,
      opts.sourceTitle.slice(0, 120),
      opts.taskPreview.replace(/\s+/g, ' ').trim().slice(0, 180),
      derivedChannelId,
      derivedSessionId,
      opts.model,
      now
    );
  return id;
}

export function finishAgentRun(
  appDb: AppDatabase,
  runId: string,
  update: {
    status: 'done' | 'error' | 'aborted';
    stepsCount: number;
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
    validatorReport?: string;
    harnessEvents?: string[];
    errorMessage?: string;
    resultSummary?: string;
  }
): void {
  const now = new Date().toISOString();
  appDb.db
    .prepare(
      `UPDATE agent_runs
       SET status = ?, steps_count = ?, prompt_tokens = ?, completion_tokens = ?,
           duration_ms = ?, validator_report = ?, harness_events_json = ?,
           error_message = ?, result_summary = ?, finished_at = ?
       WHERE id = ?`
    )
    .run(
      update.status,
      update.stepsCount,
      update.promptTokens,
      update.completionTokens,
      update.durationMs,
      (update.validatorReport || '').slice(0, 600),
      JSON.stringify(update.harnessEvents || []),
      (update.errorMessage || '').slice(0, 400),
      (update.resultSummary || '').slice(0, 200),
      now,
      runId
    );
}

export function cleanupInterruptedRuns(
  appDb: AppDatabase
): { abortedRuns: number; skippedClarities: number; rejectedApprovals: number } {
  const now = new Date().toISOString();
  const r1 = appDb.db
    .prepare(
      `UPDATE agent_runs
       SET status = 'aborted',
           error_message = CASE WHEN COALESCE(error_message, '') = '' THEN '服务重启中断' ELSE error_message END,
           finished_at = ?
       WHERE status = 'running'`
    )
    .run(now);
  const r2 = appDb.db
    .prepare(
      `UPDATE clarity_requests
       SET status = 'skipped', resolved_at = ?
       WHERE status = 'pending'`
    )
    .run(now);
  const r3 = appDb.db
    .prepare(
      `UPDATE tool_approvals
       SET status = 'rejected', resolved_at = ?
       WHERE status = 'pending'`
    )
    .run(now);
  return {
    abortedRuns: Number(r1.changes || 0),
    skippedClarities: Number(r2.changes || 0),
    rejectedApprovals: Number(r3.changes || 0)
  };
}

export function listRecentAgentRuns(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  limit = 30
): AgentRunDTO[] {
  const rows = appDb.db
    .prepare(
      `SELECT * FROM agent_runs
       WHERE tenant_id = ? AND user_id = ?
       ORDER BY started_at DESC
       LIMIT ?`
    )
    .all(tenantId, userId, limit) as unknown as RunRow[];
  return rows.map(mapRunRow);
}

// ============================================================================
// Lightweight Privacy-Safe Skill Health Telemetry (No Prompt Text / Zero PII)
// ============================================================================

const SAFE_TELEMETRY_ID_RE = /^[A-Za-z0-9._:@/-]{1,96}$/;
const VALID_TRIGGER_MODES = new Set<SkillTelemetryTriggerMode>([
  'auto',
  'manual_cmd',
  'tool_load',
  'ref_read'
]);

export function sanitizeTelemetryIdentifier(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 96 || !SAFE_TELEMETRY_ID_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export interface SkillRunTelemetryInput {
  tenantId: string;
  runId: string;
  skillSlug: string;
  botSlug?: string;
  triggerMode: SkillTelemetryTriggerMode;
  outcome: 'done' | 'error' | 'aborted';
  reworkTriggered?: boolean;
  durationMs: number;
}

export function recordSkillRunTelemetry(
  appDb: AppDatabase,
  entries: SkillRunTelemetryInput[]
): number {
  if (!entries || entries.length === 0) return 0;
  let inserted = 0;
  const now = new Date().toISOString();
  try {
    const stmt = appDb.db.prepare(
      `INSERT INTO skill_run_telemetry (
        id, tenant_id, run_id, skill_slug, bot_slug, trigger_mode,
        outcome, rework_triggered, duration_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const item of entries) {
      const safeSlug = sanitizeTelemetryIdentifier(item.skillSlug);
      if (!safeSlug) continue;
      const safeBot = item.botSlug ? sanitizeTelemetryIdentifier(item.botSlug) || '' : '';
      const mode: SkillTelemetryTriggerMode = VALID_TRIGGER_MODES.has(item.triggerMode)
        ? item.triggerMode
        : 'auto';
      const outcome =
        item.outcome === 'error' || item.outcome === 'aborted' ? item.outcome : 'done';
      const dur = Math.max(0, Math.round(Number(item.durationMs) || 0));
      stmt.run(
        newId('skt'),
        item.tenantId,
        item.runId,
        safeSlug,
        safeBot,
        mode,
        outcome,
        item.reworkTriggered ? 1 : 0,
        dur,
        now
      );
      inserted += 1;
    }
  } catch {
    // Best-effort telemetry: never block or fail a real agent run
  }
  return inserted;
}

export function getSkillHealthSummary(
  appDb: AppDatabase,
  tenantId: string,
  opts?: {
    days?: number;
    catalogSkills?: Array<{ slug: string; label: string; domainLabel?: string }>;
  }
): AdminSkillHealthResponse {
  const windowDays = Math.max(1, Math.min(365, Math.round(opts?.days ?? 30)));
  const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();

  interface TelemetryRow {
    skill_slug: string;
    trigger_mode: string;
    outcome: string;
    rework_triggered: number;
    duration_ms: number;
    created_at: string;
  }

  const rows = appDb.db
    .prepare(
      `SELECT skill_slug, trigger_mode, outcome, rework_triggered, duration_ms, created_at
       FROM skill_run_telemetry
       WHERE tenant_id = ? AND created_at >= ?
       ORDER BY created_at DESC`
    )
    .all(tenantId, cutoffIso) as unknown as TelemetryRow[];

  const catalogMap = new Map<string, { label: string; domainLabel: string }>();
  for (const sk of opts?.catalogSkills || []) {
    catalogMap.set(sk.slug, { label: sk.label, domainLabel: sk.domainLabel || '' });
  }

  const aggMap = new Map<
    string,
    {
      totalRuns: number;
      successRuns: number;
      errorRuns: number;
      abortedRuns: number;
      reworkRuns: number;
      totalDurationMs: number;
      triggerBreakdown: Record<SkillTelemetryTriggerMode, number>;
      lastUsedAt: string | null;
    }
  >();

  for (const r of rows) {
    let acc = aggMap.get(r.skill_slug);
    if (!acc) {
      acc = {
        totalRuns: 0,
        successRuns: 0,
        errorRuns: 0,
        abortedRuns: 0,
        reworkRuns: 0,
        totalDurationMs: 0,
        triggerBreakdown: { auto: 0, manual_cmd: 0, tool_load: 0, ref_read: 0 },
        lastUsedAt: null
      };
      aggMap.set(r.skill_slug, acc);
    }
    acc.totalRuns += 1;
    if (r.outcome === 'done') acc.successRuns += 1;
    else if (r.outcome === 'error') acc.errorRuns += 1;
    else acc.abortedRuns += 1;
    if (r.rework_triggered) acc.reworkRuns += 1;
    acc.totalDurationMs += Math.max(0, Number(r.duration_ms) || 0);
    const mode: SkillTelemetryTriggerMode = VALID_TRIGGER_MODES.has(r.trigger_mode as SkillTelemetryTriggerMode)
      ? (r.trigger_mode as SkillTelemetryTriggerMode)
      : 'auto';
    acc.triggerBreakdown[mode] += 1;
    if (!acc.lastUsedAt || r.created_at > acc.lastUsedAt) {
      acc.lastUsedAt = r.created_at;
    }
  }

  const allSlugs = new Set<string>([...catalogMap.keys(), ...aggMap.keys()]);
  const items: SkillHealthItemDTO[] = [];
  let activeSkillCount = 0;
  let unusedSkillCount = 0;
  let watchSkillCount = 0;

  for (const slug of allSlugs) {
    const meta = catalogMap.get(slug);
    const acc = aggMap.get(slug);
    if (!acc || acc.totalRuns === 0) {
      unusedSkillCount += 1;
      items.push({
        skillSlug: slug,
        label: meta?.label || slug,
        domainLabel: meta?.domainLabel || '',
        totalRuns: 0,
        successRuns: 0,
        errorRuns: 0,
        abortedRuns: 0,
        reworkRuns: 0,
        successRate: 0,
        reworkRate: 0,
        avgDurationMs: 0,
        triggerBreakdown: { auto: 0, manual_cmd: 0, tool_load: 0, ref_read: 0 },
        lastUsedAt: null,
        status: 'unused'
      });
      continue;
    }

    activeSkillCount += 1;
    const successRate = Number((acc.successRuns / acc.totalRuns).toFixed(4));
    const reworkRate = Number((acc.reworkRuns / acc.totalRuns).toFixed(4));
    const status: SkillHealthItemDTO['status'] =
      acc.totalRuns >= 2 && (successRate < 0.75 || reworkRate >= 0.4) ? 'watch' : 'healthy';
    if (status === 'watch') watchSkillCount += 1;

    items.push({
      skillSlug: slug,
      label: meta?.label || slug,
      domainLabel: meta?.domainLabel || '',
      totalRuns: acc.totalRuns,
      successRuns: acc.successRuns,
      errorRuns: acc.errorRuns,
      abortedRuns: acc.abortedRuns,
      reworkRuns: acc.reworkRuns,
      successRate,
      reworkRate,
      avgDurationMs: Math.round(acc.totalDurationMs / acc.totalRuns),
      triggerBreakdown: acc.triggerBreakdown,
      lastUsedAt: acc.lastUsedAt,
      status
    });
  }

  items.sort((a, b) => {
    if (b.totalRuns !== a.totalRuns) return b.totalRuns - a.totalRuns;
    return a.skillSlug.localeCompare(b.skillSlug);
  });

  return {
    windowDays,
    totalCatalogSkills: catalogMap.size || allSlugs.size,
    activeSkillCount,
    unusedSkillCount,
    watchSkillCount,
    totalSkillRuns: rows.length,
    skills: items
  };
}

// ============================================================================
// Pure-Node OpenXML (.docx & .xlsx) Builders for Safe Campus Office Export
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderDocxInlineRuns(
  text: string,
  opts: { font?: string; sizeHalfPt?: number; bold?: boolean; color?: string } = {}
): string {
  const font = opts.font || '仿宋';
  const sz = opts.sizeHalfPt ?? 22;
  const baseBold = Boolean(opts.bold);
  const colorXml = opts.color ? `<w:color w:val="${opts.color}"/>` : '';
  const raw = String(text ?? '');
  if (!raw) return '';

  const tokenRe = /\*\*(.+?)\*\*|`([^`]+)`/g;
  const runs: string[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  const pushRun = (chunk: string, isBold: boolean, isCode = false) => {
    if (!chunk) return;
    const rFont = isCode ? 'Consolas' : font;
    const boldXml = isBold ? '<w:b/>' : '';
    const shadeXml = isCode ? '<w:shd w:val="clear" w:color="auto" w:fill="F2EFE9"/>' : '';
    runs.push(
      `<w:r><w:rPr>${boldXml}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/><w:rFonts w:ascii="${rFont}" w:hAnsi="${rFont}" w:eastAsia="${font}"/>${colorXml}${shadeXml}</w:rPr><w:t xml:space="preserve">${escapeXml(chunk)}</w:t></w:r>`
    );
  };

  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > cursor) {
      pushRun(raw.slice(cursor, match.index), baseBold, false);
    }
    if (match[1] !== undefined) {
      pushRun(match[1], true, false);
    } else if (match[2] !== undefined) {
      pushRun(match[2], baseBold, true);
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < raw.length) {
    pushRun(raw.slice(cursor), baseBold, false);
  }
  return runs.join('');
}

function splitMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim();
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i]!;
    if (ch === '\\' && stripped[i + 1] === '|') {
      buf += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf.trim());
  return cells;
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  return /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed);
}

function buildDocxTableXml(headers: string[], rows: string[][]): string {
  const colCount = Math.max(
    1,
    headers.length,
    ...rows.map((r) => r.length)
  );
  const printableWidthDxa = 9026; // A4 (11906) - 2 * 1440 margins
  const colWidthDxa = Math.max(600, Math.floor(printableWidthDxa / colCount));
  const gridXml = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidthDxa}"/>`).join('');

  const buildCell = (cellText: string, isHeader: boolean, isZebra: boolean): string => {
    const fill = isHeader ? 'F2EFE9' : isZebra ? 'FAF9F6' : '';
    const shdXml = fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '';
    const runs = renderDocxInlineRuns(cellText, {
      font: isHeader ? '微软雅黑' : '仿宋',
      sizeHalfPt: 20,
      bold: isHeader
    });
    const jcXml = isHeader ? '<w:jc w:val="center"/>' : '';
    return `<w:tc><w:tcPr><w:tcW w:w="${colWidthDxa}" w:type="dxa"/>${shdXml}<w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr>${jcXml}<w:spacing w:before="40" w:after="40" w:line="260" w:lineRule="auto"/></w:pPr>${runs}</w:p></w:tc>`;
  };

  const normalizeRow = (r: string[]): string[] =>
    Array.from({ length: colCount }, (_, idx) => (r[idx] ?? '').replace(/<br\s*\/?>/gi, ' / '));

  const headerCellsXml = normalizeRow(headers)
    .map((c) => buildCell(c, true, false))
    .join('');
  const headerTrXml = `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${headerCellsXml}</w:tr>`;

  const bodyTrsXml = rows
    .map((row, rIdx) => {
      const cellsXml = normalizeRow(row)
        .map((c) => buildCell(c, false, rIdx % 2 === 1))
        .join('');
      return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cellsXml}</w:tr>`;
    })
    .join('');

  return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblLayout w:type="autofit"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="BFBAB0"/><w:left w:val="single" w:sz="4" w:space="0" w:color="BFBAB0"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="BFBAB0"/><w:right w:val="single" w:sz="4" w:space="0" w:color="BFBAB0"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="D8D3C9"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="D8D3C9"/></w:tblBorders><w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${gridXml}</w:tblGrid>${headerTrXml}${bodyTrsXml}</w:tbl><w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>`;
}

export function buildDocxBuffer(title: string, markdownBody: string): Buffer {
  const lines = markdownBody.replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];

  if (title.trim()) {
    blocks.push(
      `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/><w:rFonts w:ascii="微软雅黑" w:hAnsi="微软雅黑" w:eastAsia="微软雅黑"/></w:rPr><w:t>${escapeXml(title.trim())}</w:t></w:r></w:p>`
    );
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      blocks.push('<w:p><w:pPr><w:spacing w:after="40"/></w:pPr></w:p>');
      continue;
    }

    // Native Word <w:tbl> conversion for GFM Markdown pipe tables
    if (trimmed.includes('|') && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1]!)) {
      const headers = splitMarkdownTableRow(trimmed);
      if (headers.length >= 2) {
        const tableRows: string[][] = [];
        let j = i + 2;
        while (j < lines.length) {
          const rowLine = lines[j]!.trim();
          if (!rowLine || !rowLine.includes('|') || /^#{1,6}\s+/.test(rowLine)) break;
          if (isMarkdownTableSeparator(rowLine)) {
            j += 1;
            continue;
          }
          tableRows.push(splitMarkdownTableRow(rowLine));
          j += 1;
        }
        blocks.push(buildDocxTableXml(headers, tableRows));
        i = j - 1;
        continue;
      }
    }

    // Horizontal rule
    if (/^([-*_]){3,}$/.test(trimmed)) {
      blocks.push(
        '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D0CBBF"/></w:pBdr><w:spacing w:before="80" w:after="120"/></w:pPr></w:p>'
      );
      continue;
    }

    // Headings (# .. ####)
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1]!.length;
      const sz = level === 1 ? 30 : level === 2 ? 26 : level === 3 ? 24 : 22;
      const before = level === 1 ? 220 : level === 2 ? 180 : 140;
      const runs = renderDocxInlineRuns(hMatch[2]!.trim(), {
        font: '微软雅黑',
        sizeHalfPt: sz,
        bold: true
      });
      blocks.push(
        `<w:p><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="100"/></w:pPr>${runs}</w:p>`
      );
      continue;
    }

    // Blockquote (> ...)
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      const runs = renderDocxInlineRuns(quoteMatch[1]!.trim(), {
        font: '仿宋',
        sizeHalfPt: 21,
        color: '4A4A4A'
      });
      blocks.push(
        `<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="C5BFA8"/></w:pBdr><w:ind w:left="280"/><w:spacing w:line="300" w:lineRule="auto" w:after="80"/></w:pPr>${runs}</w:p>`
      );
      continue;
    }

    // Bullet list (- / * / •)
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const runs = renderDocxInlineRuns(`• ${bulletMatch[1]!.trim()}`, {
        font: '仿宋',
        sizeHalfPt: 22
      });
      blocks.push(
        `<w:p><w:pPr><w:ind w:left="420" w:hanging="200"/><w:spacing w:line="320" w:lineRule="auto" w:after="60"/></w:pPr>${runs}</w:p>`
      );
      continue;
    }

    // Numbered list (1. / 1、)
    const numMatch = /^(\d+[.、)])\s+(.+)$/.exec(trimmed);
    if (numMatch) {
      const runs = renderDocxInlineRuns(`${numMatch[1]} ${numMatch[2]!.trim()}`, {
        font: '仿宋',
        sizeHalfPt: 22
      });
      blocks.push(
        `<w:p><w:pPr><w:ind w:left="460" w:hanging="260"/><w:spacing w:line="320" w:lineRule="auto" w:after="60"/></w:pPr>${runs}</w:p>`
      );
      continue;
    }

    // Standard body paragraph with inline **bold** / `code`
    const runs = renderDocxInlineRuns(line, { font: '仿宋', sizeHalfPt: 22 });
    blocks.push(
      `<w:p><w:pPr><w:spacing w:line="320" w:lineRule="auto" w:after="80"/></w:pPr>${runs}</w:p>`
    );
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${blocks.join('\n    ')}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'word/document.xml', content: documentXml }
  ]);
}

function colIndexToLetter(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function buildXlsxBuffer(sheetName: string, headers: string[], rows: Array<Array<string | number>>): Buffer {
  const safeSheet = (sheetName || 'Sheet1').replace(/[\\/?*[\]:]/g, '').slice(0, 28) || 'Sheet1';
  const allRows: Array<Array<string | number>> = [headers, ...rows];

  const rowXmls = allRows.map((cells, rIdx) => {
    const rNum = rIdx + 1;
    const cellXmls = cells.map((val, cIdx) => {
      const ref = `${colIndexToLetter(cIdx)}${rNum}`;
      const numVal = typeof val === 'number' ? val : Number(val);
      if (rIdx > 0 && val !== '' && Number.isFinite(numVal) && /^-?\d+(\.\d+)?$/.test(String(val).trim())) {
        return `<c r="${ref}"><v>${numVal}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(val ?? ''))}</t></is></c>`;
    });
    return `<row r="${rNum}">${cellXmls.join('')}</row>`;
  });

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXmls.join('')}</sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${escapeXml(safeSheet)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rootRels },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: wbRels },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml }
  ]);
}
