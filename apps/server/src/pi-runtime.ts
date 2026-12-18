import {
  Agent,
  type AgentEvent,
  type AgentTool,
  type StreamFn,
  type ThinkingLevel as PiThinkingLevel
} from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Message,
  type Model
} from '@earendil-works/pi-ai';
import { streamSimple as streamOpenAICompletions } from '@earendil-works/pi-ai/api/openai-completions';
import { streamSimple as streamAnthropicMessages } from '@earendil-works/pi-ai/api/anthropic-messages';
import type {
  AgentRunDTO,
  BotDTO,
  ChannelAttachmentDTO,
  ClarityQuestionDTO,
  ClarityRequestDTO,
  DelegateTraceItemDTO,
  EnhancePromptResponse,
  KbToolCitationDTO,
  MessageDTO,
  PermissionPolicy,
  ResolveClarityRequest,
  RunMode,
  SkillTelemetryTriggerMode,
  ThinkingLevel,
  TokenStatsDTO,
  ToolApprovalDTO,
  ToolEventDTO,
  UserDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';
import {
  getProjectWorkspaceDir,
  listProjectFilesForUser,
  readProjectFileBufferByNameForUser,
  readProjectFileReadableTextForUser,
  readProjectTextFileForUser,
  renameProjectFileForUser,
  resolveExistingProjectFilePathForUser,
  upsertProjectFileForUser
} from './files.js';
import {
  auditPptxDeckLayout,
  buildPptxBuffer,
  editPptxBuffer,
  formatPptxOutlineText,
  getPptxPalette,
  normalizePptxTheme,
  parsePptxBuffer,
  type PptxEditOperation
} from './pptx-studio.js';
import {
  buildProDocxBuffer,
  buildProXlsxBuffer,
  patchDocxSectionBuffer,
  patchXlsxCellsBuffer,
  type ProXlsxSheetInput
} from './office-engine.js';
import { getUserSettings, resolveProviderForModel, type ResolvedProvider } from './settings.js';
import {
  getSkillDetailForUser,
  listSkillsForUser,
  loadExpertPromptContext,
  readSkillReferenceForUser,
  runRoleValidatorScript
} from './catalog.js';
import { getTenantGovernance } from './admin.js';
import { buildPluginWorkspaceTools, PLUGIN_WRITE_TOOLS } from './plugins.js';
import { buildConnectorToolsForUser, resolveConfiguredSearchConnector } from './connectors.js';
import {
  formatExpandedKbHitsForPrompt,
  listAccessibleKbIdsForUser,
  quickLocalSearchAccessibleKbs,
  readKbFileSectionForUser,
  searchKnowledgeBasesForUser
} from './kb.js';
import { extractMemoriesFromTurn, loadMemoryPromptBlock } from './memories.js';
import { loadRecentWikiMemorySummaryBlock } from './library.js';
import {
  applyHarnessContextTransform,
  createAgentRun,
  finishAgentRun,
  isToolDisabledByCapabilityPolicy,
  HarnessGuard,
  recordSkillRunTelemetry,
  resolveContextCompactTriggerChars,
  type HarnessBudgetConfig
} from './harness.js';
import { getBotByIdOrSlug, listBotsForUser, listBotTeamsForUser } from './bots.js';
import { buildTeloChiefTools, ensureBotDmChannel } from './telo-chief-tools.js';
import type { BrowserEngineManager } from './browser-engine.js';
import {
  detectPythonRuntime,
  runProjectScriptForUser,
  snapshotProjectDirFiles,
  syncChangedProjectDirFiles
} from './project-sandbox.js';
import { classifyLocalCommand, executeLocalCommand, isLocalShellEnabled } from './local-shell.js';
import {
  buildProjectContextPromptBlock,
  upsertProjectContextEntries,
  type ProjectContextSectionKey
} from './project-context.js';
import {
  assessDelegationQuality,
  buildCompactSkillsSummary,
  buildPremisesGateSection,
  extractRunResultSummary,
  extractUserCorrectionNote,
  formatBotNotesPromptBlock,
  isSkillAllowedForBot,
  listBotNotesForUser,
  selectAutoInjectedSkills,
  upsertBotNoteForUser
} from './bot-intelligence.js';

export const MAX_SAME_BOT_DELEGATIONS_PER_TURN = 2;
export const MAX_TOTAL_DELEGATIONS_PER_TURN = 4;

const BINARY_VALIDATOR_EXTS = new Set(['.docx', '.xlsx', '.pptx', '.pdf', '.zip', '.png', '.jpg', '.jpeg']);

/**
 * Guard UTF-8 text Python validators against binary Office files so models immediately switch to
 * native readers/scripts instead of crashing repeatedly with UnicodeDecodeError.
 */
export function guardBinaryValidatorInput(
  validator: string,
  filePath: string
): { ok: true } | { ok: false; message: string } {
  const m = /(\.[a-z0-9]+)$/i.exec(String(filePath || '').trim());
  const ext = m ? m[1].toLowerCase() : '';
  if (!ext || !BINARY_VALIDATOR_EXTS.has(ext)) {
    return { ok: true };
  }
  if (validator === 'deck_check' && ext === '.pptx') {
    return {
      ok: false,
      message:
        'deck_check.py 仅用于校验 Markdown 课件大纲文本；检查已生成的 .pptx 请直接调用 `read_pptx_deck` 核验页数、版式与字数密度，切勿重复把 .pptx 传入 run_role_validator。'
    };
  }
  return {
    ok: false,
    message:
      `校验脚本 ${validator}.py 仅接受纯文本文件（.md/.csv/.txt），不支持直接读取二进制 ${ext}。请改用 \`run_project_script\`（Node.js 读取 docx/xlsx）或先对项目内的 Markdown/CSV 源稿运行校验。`
  };
}

const WEB_BROWSER_TOOLS = new Set([
  'web_search',
  'fetch_webpage',
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_read_page'
]);

function formatBrowserElementsBrief(
  elements: Array<{
    index: number;
    ref?: string;
    tag: string;
    text: string;
    selector: string;
    href?: string;
    placeholder?: string;
    type?: string;
  }>
): string {
  if (!elements.length) return '（当前页面未识别到可见交互元素）';
  return elements
    .slice(0, 40)
    .map((el) => {
      const refId = el.ref || `e${el.index}`;
      const typeTag = el.tag === 'input' && el.type && el.type !== 'text' ? `[${el.type}]` : '';
      const hint = el.placeholder && el.placeholder !== el.text ? ` (${el.placeholder})` : '';
      return `[${refId}] <${el.tag}${typeTag}> ${el.text}${hint}`;
    })
    .join('\n');
}

function formatHumanTakeoverNote(state: { needsHumanTakeover?: boolean; humanTakeoverReason?: string | null }): string {
  if (!state.needsHumanTakeover) return '';
  return `\n\n【需要人工接管】${state.humanTakeoverReason || '当前页面包含登录或安全人机验证，请提醒用户在右侧浏览器画面中亲自完成操作后再继续，切勿尝试绕过验证。'}`;
}

export type SseEmitFn = (event: string, data: unknown) => void;

export interface SessionRunParams {
  user: UserDTO;
  sessionId: string;
  projectId: string | null;
  selectedExpertId: string | null;
  selectedKbIds: string[];
  mode: RunMode;
  permission: PermissionPolicy;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  history: MessageDTO[];
  userContent: string;
  emit: SseEmitFn;
  bot?: BotDTO | null;
  sourceType?: AgentRunDTO['sourceType'];
  sourceTitle?: string;
  channelId?: string | null;
  taskSessionId?: string | null;
  extraContextBlock?: string;
  delegateDepth?: number;
  parentSessionId?: string;
  rootSourceType?: AgentRunDTO['sourceType'];
  parentSignal?: AbortSignal;
  parentGetAssistantTextLength?: () => number;
  onDelegatedClarityResolved?: (
    note: string,
    meta: { title: string; compactSummary: string; skipped: boolean }
  ) => void;
  harnessOverrides?: Partial<HarnessBudgetConfig>;
  skipPersonalMemory?: boolean;
  onBeforeFinalizeRework?: (snapshot: {
    content: string;
    toolEvents: ToolEventDTO[];
    attachments: ChannelAttachmentDTO[];
    validatorReport: string;
  }) => { reworkPrompt: string; eventTag?: string; progressStep?: string } | null;
}

export interface SessionRunOutcome {
  content: string;
  thinking: string;
  model: string;
  tokenStats: TokenStatsDTO;
  toolEvents: ToolEventDTO[];
  runId: string;
  durationMs: number;
  delegateTraces: DelegateTraceItemDTO[];
  attachments: ChannelAttachmentDTO[];
  harnessEvents: string[];
  validatorReport: string;
  reworkCount?: number;
  errorCode?: string;
}

interface PendingApprovalEntry {
  approval: ToolApprovalDTO;
  resolve: (decision: 'approved' | 'rejected') => void;
}

interface PendingClarityEntry {
  clarity: ClarityRequestDTO;
  resolve: (result: ResolveClarityRequest) => void;
}

const WRITE_TOOLS = new Set([
  'write_project_file',
  'edit_project_file',
  'rename_project_file',
  'export_office_document',
  'create_pptx_deck',
  'edit_pptx_deck',
  'patch_docx_section',
  'patch_xlsx_cells',
  ...PLUGIN_WRITE_TOOLS
]);

function isLocalOrMockBaseUrl(baseUrl: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl) || baseUrl.startsWith('mock://');
}

function mapThinkingLevel(level: ThinkingLevel): PiThinkingLevel {
  if (level === 'default' || level === 'off') return 'off';
  if (level === 'low') return 'low';
  if (level === 'high') return 'high';
  return 'medium';
}

export type ResolvedThinkingFormat = 'openai' | 'openrouter' | 'deepseek' | 'zai' | 'qwen';

export function resolveThinkingFormat(baseUrl: string, modelId: string): ResolvedThinkingFormat {
  const sig = `${baseUrl} ${modelId}`.toLowerCase();
  if (/openrouter\.ai/.test(sig)) return 'openrouter';
  if (/deepseek/.test(sig)) return 'deepseek';
  if (/zhipu|bigmodel\.cn|glm|zcode|volces\.com|doubao/.test(sig)) return 'zai';
  if (/dashscope|qwen|siliconflow/.test(sig)) return 'qwen';
  return 'openai';
}

export function applyThinkingOffToPayload(
  payload: unknown,
  format: ResolvedThinkingFormat,
  isAnthropic: boolean
): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  const p = payload as Record<string, unknown>;
  if (isAnthropic) {
    p.thinking = { type: 'disabled' };
    return p;
  }
  if (format === 'qwen') {
    p.enable_thinking = false;
    delete p.reasoning_effort;
  } else if (format === 'deepseek' || format === 'zai') {
    p.thinking = { type: 'disabled' };
    delete p.reasoning_effort;
  } else if (format === 'openrouter') {
    p.reasoning = { effort: 'none' };
    delete p.reasoning_effort;
  } else {
    p.reasoning_effort = 'none';
  }
  return p;
}

export function isTransientScratchArtifactName(name: string): boolean {
  const base = String(name || '').trim().replace(/^.*[\\/]/, '');
  if (!base) return true;
  return /^(?:_|zz-)/i.test(base);
}

export function detectPhantomDeliveryClaim(opts: {
  bot?: BotDTO | null;
  replyContent: string;
  toolEvents: ToolEventDTO[];
  attachments: ChannelAttachmentDTO[];
}): string | null {
  const text = String(opts.replyContent || '').trim();
  if (!text || text.length < 24) return null;

  const calledDelegate = opts.toolEvents.some((t) => t.toolName === 'delegate_to_bot' && t.status === 'done');
  const calledFileWrite = opts.toolEvents.some(
    (t) =>
      t.status === 'done' &&
      [
        'write_project_file',
        'edit_project_file',
        'export_office_document',
        'create_pptx_deck',
        'edit_pptx_deck',
        'run_project_script'
      ].includes(t.toolName)
  );

  // 1. Coordinator claims to have delegated and received/verified specialist deliverables, yet never called delegate_to_bot
  if (
    opts.bot?.roleType === 'coordinator' &&
    !calledDelegate &&
    /(?:已派|已委派|交回了|收到产物|已逐页核验|演示助手交回|教研专家交回|文档助手交回|财务交回|法务交回|标书助手交回|科研专家交回|审核助手交回|表格助手交回|成长导师交回)/.test(
      text
    )
  ) {
    return '你刚才仅在文字中声称已委派专职助手并收到/核验了产物，但本轮实际并未调用 `delegate_to_bot` 工具！严禁口头扮演委派与验收过程。请立刻真实调用 `delegate_to_bot` 派活给对应专职助手并收回真实产物后再汇报。';
  }

  // 2. Claims to have generated/exported concrete Office/PPTX deliverable files, yet zero files were created or attached
  if (
    !calledFileWrite &&
    !calledDelegate &&
    opts.attachments.length === 0 &&
    /(?:已生成|已导出|已落盘|已交付|交回了)[^\n。]{0,36}\.(?:pptx|docx|xlsx)\b/i.test(text)
  ) {
    return '你刚才在文字中声称已生成或导出了 .pptx/.docx/.xlsx 文件，但本轮实际并未调用任何文件导出或委派工具，项目目录中没有任何新产物！请立刻调用对应工具真实生成并落盘文件后再回复。';
  }

  return null;
}

function formatCurrentSystemDate(): string {
  const now = new Date();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}（${weekdays[now.getDay()] || ''}）`;
}

function cleanAssistantTailForPrediction(raw: string, maxChars = 220): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\|[^\n]*\|/g, ' ')
    .replace(/[#>*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return cleaned.slice(-maxChars).replace(/^[，。、；：,.;:\s]+/u, '').trim();
}

function isTrivialGreetingOrAck(text: string): boolean {
  const s = text.trim();
  if (s.length <= 2) return true;
  return /^(?:你好|您好|嗨|哈喽|早|早安|晚上好|hi|hello|hey|谢谢|多谢|感谢|收到|好的|好哒|行|明白|知道了|了解|ok|okay|嗯|嗯嗯|好的谢谢|收到谢谢)[！!。.~～\s]*$/iu.test(
    s
  );
}

export function shouldAutoRunValidator(validatorName: string | null | undefined, fileName: string): boolean {
  if (!validatorName || !fileName) return false;
  if (validatorName === 'check_plan') {
    return /\.csv$/i.test(fileName);
  }
  return /\.(md|csv|txt)$/i.test(fileName);
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(escaped, 'i');
}

function buildSystemPrompt(opts: {
  globalInstructions: string;
  mode: RunMode;
  projectId: string | null;
  bot?: BotDTO | null;
  premisesGateSection?: string;
  botNotesSection?: string;
  projectContextSection?: string;
  delegateRosterSection?: string;
  expertSection?: string;
  autoSkillsBlock?: string;
  skillsSummary?: string;
  connectorsSummary?: string;
  invokedSkillsBlock?: string;
  memorySection?: string;
  kbContextBlock?: string;
  hasKnowledgeBase?: boolean;
  extraContextBlock?: string;
  hasBrowserEngine?: boolean;
  hasProjectScript?: boolean;
  hasLocalShell?: boolean;
}): string {
  const parts: string[] = [];
  parts.push(`当前系统日期：${formatCurrentSystemDate()}。涉及文件命名、日程推算或时效判断时以此日期为准，严禁编造过往年份。`);

  if (opts.bot) {
    parts.push(
      `你是 Telo 成员「${opts.bot.name}」（${opts.bot.shortTitle || '专职助手'}），像一位靠谱、懂行的资深同事，用简洁自然的中文直接交付结果；缺真实数据时标【待补充】，绝不编造。`,
      `## 岗位灵魂与职责\n${opts.bot.duty}`
    );
    if (opts.premisesGateSection) {
      parts.push(opts.premisesGateSection);
    }
    if (opts.botNotesSection) {
      parts.push(opts.botNotesSection);
    }
    if (opts.projectContextSection) {
      parts.push(opts.projectContextSection);
    }
    if (opts.bot.backgroundNotes.trim()) {
      parts.push(`## 判断品味与底线\n${opts.bot.backgroundNotes.trim()}`);
    }
    if (opts.bot.workflowHint.trim()) {
      parts.push(`## 建议推进节奏\n${opts.bot.workflowHint.trim()}`);
    }
  } else {
    parts.push(
      '你是 Telo 高校 AI 工作助手，使用简洁自然、条理清晰的中文协助师生与教职员工完成日常工作。',
      '缺少真实数据或依据时必须明确标注【待补充】，不要编造事实或引用。'
    );
  }

  if (opts.delegateRosterSection) {
    parts.push(opts.delegateRosterSection);
  }

  if (opts.mode === 'plan') {
    parts.push('当前处于「规划」模式：请先拆解步骤、明确方案与待确认项，不要直接修改或写入项目文件，也不执行项目脚本。');
  } else if (opts.mode === 'goal') {
    parts.push('当前处于「目标」模式：请围绕最终目标拆步推进、核验结果并交付完整可直接使用内容。');
  }
  if (opts.projectId) {
    parts.push(
      '当前会话已绑定项目工作区，可按需使用文件工具与 Word/Excel/PPT 成品工具；涉及跨助手共享口径、核心数字或基线文件索引时，可调用 `update_project_context` 更新项目口径卡 `project-context.md`。' +
        (opts.hasProjectScript
          ? '同时已启用静默脚本沙箱 `run_project_script`（内置 Node.js 与 `exceljs`/`xlsx`/`docx` 库，免弹窗审批）：凡涉及表格合计、公式工作簿、学分学时核算、跨表对账或成品自检，优先写短脚本实算，不靠心算。'
          : '')
    );
  }
  if (opts.hasLocalShell) {
    parts.push(
      '本机终端与电脑排障能力（`run_local_command`，桌面端三级授权）：\n' +
        '- 只读系统/网络/端口/进程/磁盘/日志/Git 诊断，以及当前项目目录内的常规构建、测试与脚本运行，会**自动静默执行**，排查电脑或代码问题务必先拿真实命令输出再下结论。\n' +
        '- 涉及安装软件或依赖、结束进程、刷新 DNS/改系统配置或修改项目外文件时，系统会自动弹出确认卡请用户点击「批准」——调用前先用大白话说清原因与影响。\n' +
        '- 高危破坏命令已被底层永久拦截；遇登录、密码、管理员 UAC 弹窗或验证码，立刻停手请用户本人完成。'
    );
  } else if (opts.bot?.slug === 'product-dev') {
    parts.push(
      '环境提示：当前运行在网页端，本机终端排障工具仅在 Telo 桌面端开放。项目内代码与数据处理请优先用 `run_project_script`；涉及本机电脑排查时，请给出清晰可复制的只读诊断命令或提示用户在 Telo 桌面端执行。'
    );
  }
  if (opts.hasBrowserEngine) {
    parts.push(
      '联网取证规则：查公开政策、新闻、标准与官网时，务必优先用 `web_search`（关键词精炼短小，支持 site: 限官网）+ `fetch_webpage` 直接抽正文；**不要**为常规公开检索打开侧边栏浏览器。仅当页面需登录、动态交互、轻量抓取无正文或可视化预览/改 HTML 时才用 `browser_*` 工具；遇登录框或验证码立即请用户在右侧画面亲自完成。'
    );
  }
  if (opts.invokedSkillsBlock) {
    parts.push(opts.invokedSkillsBlock);
  }
  if (opts.autoSkillsBlock) {
    parts.push(opts.autoSkillsBlock);
  }
  if (opts.expertSection) {
    parts.push(opts.expertSection);
  }
  if (opts.skillsSummary) {
    parts.push(
      `其他可用技能索引（按需调用 load_skill_guide 读取完整规程）：\n${opts.skillsSummary}`
    );
  }
  if (opts.connectorsSummary) {
    parts.push(
      `已接入的外部连接器工具（可直接调用）：\n${opts.connectorsSummary}`
    );
  }
  if (opts.extraContextBlock) {
    parts.push(opts.extraContextBlock);
  }
  if (opts.memorySection) {
    parts.push(opts.memorySection);
  }
  if (opts.hasKnowledgeBase) {
    parts.push(
      '## 知识库查证与出处规范\n' +
        '1. 若检索片段在长条款或表格处被截断，**直接调用 `read_knowledge_base_file`** 读相邻段落或全文，绝不让用户重复上传。\n' +
        '2. 依据知识库原文回答时标注 `[出处：知识库名 / 文件名 #片段N]`（标签内不加粗或拆断）；原文未提及则如实说明「原文没有提及」。'
    );
  }
  if (opts.kbContextBlock) {
    parts.push(opts.kbContextBlock);
  }
  if (opts.globalInstructions.trim()) {
    parts.push(`用户全局指令：\n${opts.globalInstructions.trim()}`);
  }
  return parts.join('\n\n');
}

export function formatHistoryToolReceipt(toolEvents?: ToolEventDTO[]): string {
  if (!Array.isArray(toolEvents) || toolEvents.length === 0) return '';
  const steers = toolEvents
    .filter((t) => t && t.toolName === '__user_steer__' && t.summary)
    .map((t) => t.summary.replace(/\s+/g, ' ').trim().slice(0, 160));
  const items = toolEvents
    .filter(
      (t) =>
        t &&
        t.toolName &&
        t.toolName !== 'search_knowledge_base' &&
        t.toolName !== 'read_knowledge_base_file' &&
        t.toolName !== '__user_steer__'
    )
    .slice(0, 6)
    .map((t) => {
      const st = t.status === 'done' ? '已完成' : t.status === 'rejected' ? '已拒绝' : t.status === 'error' ? '失败' : '执行中';
      return `${t.toolName}(${st})`;
    });
  const lines: string[] = [];
  if (steers.length > 0) {
    lines.push(`[本轮用户中途引导：${steers.join('；')}]`);
  }
  if (items.length > 0) {
    lines.push(`[系统回执·本轮实际已调用工具：${items.join('、')}]`);
  }
  return lines.length > 0 ? `\n${lines.join('\n')}` : '';
}

export function shouldSkipAutoKbLightSearch(userContent: string): boolean {
  const raw = String(userContent || '').trim();
  if (!raw || raw.length < 4) return true;
  // Always allow light search when user explicitly asks about docs/guides/policies/KBs
  if (/知识库|使用说明|指南|手册|规定|制度|办法|标准|出处|政策|通知|文档|资料|怎么绑定|微信扫码|免费领取|额度/i.test(raw)) {
    return false;
  }
  // Skip pure workspace/chief operations (creating bots, groups, scheduled tasks, memory ops)
  if (
    /(?:新建|创建|添加|删除|停用|更新|修改|盘点).{0,10}(?:助手|bot|群聊|专家团|工作群|定时任务|日程|提醒)/i.test(raw) ||
    /(?:拉群|组建.{0,8}群|cron|记住我|记一下|查一下个人记忆|个人记忆)/i.test(raw)
  ) {
    return true;
  }
  // Skip pure short copy-rewrite / translation / humanizer commands
  if (
    /^\/skill:(?:humanizer-chinese|brainstorming|discernment-nudge)\b/i.test(raw) ||
    /(?:把下面这句|把这段话|改得自然|去\s*AI\s*味|润色一下这句|翻译成|仅输出改写|只输出改写)/i.test(raw)
  ) {
    return true;
  }
  // Skip short casual greetings / role intro questions
  if (/^(?:你好|您好|hi|hello|在吗|谢谢|好的|收到|明白|请用\d+字以内说明你的(?:核心)?职责)[！!。.?？\s]*$/i.test(raw)) {
    return true;
  }
  return false;
}

function getApprovalScope(toolName: string): { key: string; label: string } {
  if (toolName === 'run_local_command') {
    return { key: 'local_command', label: '本会话记住：允许本机终端修改命令' };
  }
  if (WRITE_TOOLS.has(toolName)) {
    return { key: 'write_project_files', label: '本会话记住：允许本项目内写入文件' };
  }
  return { key: `tool:${toolName}`, label: `本会话记住：允许调用 ${toolName}` };
}

function getSyncedProjectFileName(
  appDb: AppDatabase | undefined,
  tenantId: string | undefined,
  projectId: string | null | undefined,
  fileName: string
): string | null {
  if (!appDb || !tenantId || !projectId || !fileName) return null;
  try {
    const row = appDb.db
      .prepare('SELECT name FROM project_files WHERE tenant_id = ? AND project_id = ? AND name = ? LIMIT 1')
      .get(tenantId, projectId, fileName) as { name: string } | undefined;
    return row?.name || null;
  } catch {
    return null;
  }
}

function expandAttachmentMarkersForModel(
  raw: string,
  appDb?: AppDatabase,
  tenantId?: string,
  userId?: string,
  projectId?: string | null
): string {
  const re = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/;
  const match = re.exec(raw);
  if (!match) return raw;
  const rest = raw.slice(match[0].length).trim();
  try {
    const items = JSON.parse(match[1] || '[]') as Array<{
      name?: string;
      isImage?: boolean;
      sizeBytes?: number;
      attachmentId?: string;
      projectId?: string;
      inlineText?: string;
    }>;
    if (!Array.isArray(items) || items.length === 0) return rest || raw;
    const blocks: string[] = [];
    const legacyProjectFiles: Array<{ name: string }> = [];

    for (const item of items) {
      const name = String(item.name || '未命名文件');
      if (item.attachmentId && appDb && tenantId && userId) {
        const row = appDb.db
          .prepare(
            'SELECT id, name, ext, mime_type, size_bytes, extracted_text FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?'
          )
          .get(item.attachmentId, tenantId, userId) as
          | {
              id: string;
              name: string;
              ext: string;
              mime_type: string;
              size_bytes: number;
              extracted_text: string;
            }
          | undefined;
        if (row) {
          const syncedName = getSyncedProjectFileName(appDb, tenantId, projectId, row.name);
          const syncedNote = syncedName
            ? `；原文件已同步至当前项目目录「${syncedName}」，可直接用于脚本计算、套版导出或 PPT 编辑`
            : '';
          if (item.isImage || String(row.mime_type || '').startsWith('image/')) {
            blocks.push(
              `[用户上传了图片附件「${row.name}」（attachmentId=${row.id}，${Math.max(1, Math.round(row.size_bytes / 1024))} KB${syncedNote}）]`
            );
          } else if (row.extracted_text && row.extracted_text.trim()) {
            const full = row.extracted_text;
            const excerpt = full.slice(0, 12000);
            const truncNote =
              full.length > 12000
                ? `\n…（已注入前 12,000 字，共 ${full.length} 字；如需阅读后半部分请调用 read_chat_attachment(attachmentId="${row.id}", offset=12000)）`
                : '';
            blocks.push(`【用户上传附件：${row.name}（attachmentId=${row.id}${syncedNote}）】\n${excerpt}${truncNote}`);
          } else {
            blocks.push(
              `[用户上传了附件「${row.name}」（attachmentId=${row.id}，${row.ext} 格式，未提取到纯文本正文${syncedNote}）]`
            );
          }
          continue;
        }
      }
      if (item.projectId && item.name) {
        legacyProjectFiles.push({ name });
      } else if (item.inlineText) {
        blocks.push(`【附件：${name}】\n${String(item.inlineText || '').slice(0, 4000)}`);
      } else if (item.name) {
        blocks.push(`[用户附带${item.isImage ? '图片' : '文件'}：「${name}」]`);
      }
    }

    if (legacyProjectFiles.length > 0) {
      blocks.push(
        `[用户附带了以下项目文件（已保存在当前项目工作区，可直接读取）：${legacyProjectFiles
          .map((f) => `「${f.name}」`)
          .join('、')}]`
      );
    }
    return [blocks.join('\n\n'), rest || '请查看并处理我发送的附件。'].filter(Boolean).join('\n\n');
  } catch {
    return rest || raw;
  }
}

function extractTurnChatAttachmentContext(
  rawUserContent: string,
  history: MessageDTO[],
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  projectId?: string | null
): string {
  const re = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/;
  const candidateTexts: string[] = [rawUserContent];
  for (let i = history.length - 1; i >= 0 && candidateTexts.length < 3; i--) {
    if (history[i].role === 'user' && /^<!--TELO_ATT:/.test(history[i].content || '')) {
      candidateTexts.push(history[i].content);
    }
  }
  const seenIds = new Set<string>();
  const blocks: string[] = [];
  let totalChars = 0;

  for (const text of candidateTexts) {
    const match = re.exec(text || '');
    if (!match) continue;
    try {
      const items = JSON.parse(match[1] || '[]') as Array<{
        name?: string;
        isImage?: boolean;
        attachmentId?: string;
        inlineText?: string;
      }>;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (item.attachmentId && !seenIds.has(item.attachmentId)) {
          seenIds.add(item.attachmentId);
          const row = appDb.db
            .prepare(
              'SELECT id, name, ext, mime_type, size_bytes, extracted_text FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?'
            )
            .get(item.attachmentId, tenantId, userId) as
            | {
                id: string;
                name: string;
                ext: string;
                mime_type: string;
                size_bytes: number;
                extracted_text: string;
              }
            | undefined;
          if (!row) continue;
          const syncedName = getSyncedProjectFileName(appDb, tenantId, projectId, row.name);
          const syncedNote = syncedName
            ? `；原文件已同步至项目目录「${syncedName}」，可直接用脚本/套版/PPT 工具读取`
            : '';
          const remaining = Math.max(0, 9000 - totalChars);
          if (item.isImage || String(row.mime_type || '').startsWith('image/')) {
            blocks.push(
              `- 图片附件「${row.name}」（attachmentId=${row.id}，${Math.max(1, Math.round(row.size_bytes / 1024))} KB${syncedNote}）`
            );
          } else if (row.extracted_text && row.extracted_text.trim()) {
            const perCap = Math.min(4500, remaining);
            const excerpt = perCap > 200 ? row.extracted_text.slice(0, perCap) : '';
            const moreNote =
              row.extracted_text.length > excerpt.length
                ? `\n…（已透传前 ${excerpt.length} 字，全文共 ${row.extracted_text.length} 字，请调用 \`read_chat_attachment(attachmentId="${row.id}", offset=${excerpt.length})\` 续读）`
                : '';
            const block = `### 附件：${row.name}（attachmentId=${row.id}${syncedNote}）\n${excerpt}${moreNote}`;
            blocks.push(block);
            totalChars += block.length;
          } else {
            blocks.push(
              `- 附件「${row.name}」（attachmentId=${row.id}，${row.ext} 格式，未提取到纯文本正文${syncedNote}）`
            );
          }
        } else if (item.inlineText && item.name && !seenIds.has(`inline:${item.name}`)) {
          seenIds.add(`inline:${item.name}`);
          const excerpt = String(item.inlineText).slice(0, 2000);
          blocks.push(`### 附件：${item.name}\n${excerpt}`);
          totalChars += excerpt.length;
        }
      }
    } catch {
      // ignore malformed attachment JSON
    }
  }

  if (blocks.length === 0) return '';
  return `## 用户本轮上传的对话附件（系统已自动透传，长文档可直接调用 read_chat_attachment 读取全文）\n\n${blocks.join('\n\n')}`;
}

function historyToPiMessages(
  history: MessageDTO[],
  appDb?: AppDatabase,
  tenantId?: string,
  userId?: string
): Message[] {
  const out: Message[] = [];
  for (const m of history) {
    const ts = Date.parse(m.createdAt) || Date.now();
    if (m.role === 'user') {
      out.push({
        role: 'user',
        content: expandAttachmentMarkersForModel(m.content, appDb, tenantId, userId),
        timestamp: ts
      });
    } else if (m.role === 'assistant') {
      const receipt = formatHistoryToolReceipt(m.toolEvents);
      out.push({
        role: 'assistant',
        content: [{ type: 'text', text: receipt ? `${m.content}${receipt}` : m.content }],
        api: 'openai-completions',
        provider: 'openai',
        model: m.model || 'deepseek-flash',
        usage: {
          input: m.tokenStats?.promptTokens ?? 0,
          output: m.tokenStats?.completionTokens ?? 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: m.tokenStats?.totalTokens ?? 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: 'stop',
        timestamp: ts
      });
    }
  }
  return out;
}

/**
 * Deterministic Pi-compatible streamFn used ONLY when a provider's baseUrl is `mock://teachcub-local`
 * (for automated testing, Harness regression evals & offline permission-gate verification).
 */
function createMockPiStreamFn(availableToolNames: Set<string>): StreamFn {
  return (model, context) => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const msgs = context.messages;
      const last = [...msgs].reverse().find((m) => m.role !== 'system');
      const now = Date.now();
      const baseMsg: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 120,
          output: 48,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 168,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
        },
        stopReason: 'stop',
        timestamp: now
      };

      // Handle loop-breaker test trigger explicitly
      const extractUserText = (msg: Message | undefined): string => {
        if (!msg || msg.role !== 'user') return '';
        if (typeof msg.content === 'string') return msg.content;
        return msg.content
          .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
          .map((c) => c.text)
          .join('\n');
      };

      // If previous turn was a toolResult, either retry once for loop-breaker eval or conclude cleanly
      if (last && last.role === 'toolResult') {
        const resultText = last.content
          .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
          .map((c) => c.text)
          .join('\n');

        // Special deterministic loop-test probe (used only by harness-eval to verify 3-error breaker)
        const firstUserText = msgs.map(extractUserText).join('\n');
        if (
          firstUserText.includes('__HARNESS_LOOP_TEST__') &&
          last.isError &&
          !resultText.includes('自动熔断')
        ) {
          const retryCall = {
            type: 'toolCall' as const,
            id: `tc_loop_${Date.now()}`,
            name: 'read_project_file',
            arguments: { name: '不存在的文件_loop.md' }
          };
          const partial: AssistantMessage = { ...baseMsg, content: [retryCall], stopReason: 'toolUse' };
          stream.push({ type: 'start', partial });
          stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
          stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: retryCall, partial });
          stream.push({ type: 'done', reason: 'toolUse', message: partial });
          stream.end(partial);
          return;
        }

        const reply = last.isError
          ? `操作未执行：${resultText}`
          : last.toolName === 'ask_clarification'
            ? `已按你的澄清口径整理执行方案 —— ${resultText}：\n\n- 已启用 技能「方案设计」，并参考 @Wiki:人工智能专业培养方案 与 2026版人才培养方案.docx [出处：教务处申报指南2026.pdf]\n- 可随时输入 /plan 切换规划视角，或查阅 [教育部本科专业指南](https://www.moe.gov.cn)\n\n| 阶段 | 核心交付物 | 预计学时 |\n| --- | --- | --- |\n| 第一阶段 | 培养目标与毕业要求矩阵 | 16 学时 |\n| 第二阶段 | 产教融合实训与课程大纲 | 32 学时 |\n| 第三阶段 | 专家评审与规范终稿 | 8 学时 |\n\n\`\`\`json\n{\n  "creditsTarget": 152,\n  "status": "draft_ready"\n}\n\`\`\``
            : `已完成操作并核对结果：\n\n${resultText}`;
        const finalMsg: AssistantMessage = {
          ...baseMsg,
          content: [{ type: 'text', text: reply }],
          stopReason: 'stop'
        };
        stream.push({ type: 'start', partial: finalMsg });
        stream.push({ type: 'text_start', contentIndex: 0, partial: finalMsg });
        stream.push({ type: 'text_delta', contentIndex: 0, delta: reply, partial: finalMsg });
        stream.push({ type: 'text_end', contentIndex: 0, content: reply, partial: finalMsg });
        stream.push({ type: 'done', reason: 'stop', message: finalMsg });
        stream.end(finalMsg);
        return;
      }

      const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
      const userText = extractUserText(lastUser);

      // Harness loop-breaker eval probe
      if (userText.includes('__HARNESS_LOOP_TEST__') && availableToolNames.has('read_project_file')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_loop_0_${Date.now()}`,
          name: 'read_project_file',
          arguments: { name: '不存在的文件_loop.md' }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // v0.12.1 deterministic mock probes: tiered desktop local shell
      if (userText.includes('__LOCAL_SHELL_READONLY_TEST__') && availableToolNames.has('run_local_command')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_lsh_ro_${Date.now()}`,
          name: 'run_local_command',
          arguments: {
            command: 'node -v',
            purpose: '检查本机 Node.js 版本'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (userText.includes('__LOCAL_SHELL_APPROVAL_TEST__') && availableToolNames.has('run_local_command')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_lsh_ap_${Date.now()}`,
          name: 'run_local_command',
          arguments: {
            command: 'Write-Output "APPROVED_FIX_OK" > local_fix_marker.txt',
            purpose: '写入修复标记文件以验证二次授权链路'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (userText.includes('__LOCAL_SHELL_BLOCKED_TEST__') && availableToolNames.has('run_local_command')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_lsh_bk_${Date.now()}`,
          name: 'run_local_command',
          arguments: {
            command: 'format C: /q',
            purpose: '危险格式化测试'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // v0.12.0 deterministic mock probe: silent sandbox script execution
      if (userText.includes('__SANDBOX_SCRIPT_TEST__') && availableToolNames.has('run_project_script')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_script_${Date.now()}`,
          name: 'run_project_script',
          arguments: {
            language: 'node',
            purpose: '用 xlsx 核算学分总表并生成汇总表',
            code: [
              "const XLSX = require('xlsx');",
              "const rows = [['课程','学分','学时'], ['高等数学',4,64], ['程序设计',4,64], ['实践实训',6,96]];",
              "const totalCredits = rows.slice(1).reduce((s, r) => s + r[1], 0);",
              "const totalHours = rows.slice(1).reduce((s, r) => s + r[2], 0);",
              "rows.push(['合计', totalCredits, totalHours]);",
              "const wb = XLSX.utils.book_new();",
              "XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), '学分汇总');",
              "XLSX.writeFile(wb, '脚本核算学分汇总.xlsx');",
              "console.log('VERIFIED_TOTALS', JSON.stringify({ totalCredits, totalHours }));"
            ].join('\n')
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // v0.12.0 deterministic mock probe: coordinator delegation -> specialist misses deliverable -> auto-rework fixes it
      if (userText.includes('__DELEGATE_REWORK_TEST__') && availableToolNames.has('delegate_to_bot')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_del_rw_${Date.now()}`,
          name: 'delegate_to_bot',
          arguments: {
            targetBot: 'doc-writer',
            task: '请起草并导出 教学简报.docx（__SPECIALIST_REWORK_CASE__）',
            doneMeans: '必须导出 教学简报.docx 到项目目录并给出摘要'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }
      if (userText.includes('__SPECIALIST_REWORK_CASE__') && !userText.includes('总管自动验收打回')) {
        const stub = '已初步梳理教学简报提纲。';
        const finalMsg: AssistantMessage = {
          ...baseMsg,
          content: [{ type: 'text', text: stub }],
          stopReason: 'stop'
        };
        stream.push({ type: 'start', partial: finalMsg });
        stream.push({ type: 'text_start', contentIndex: 0, partial: finalMsg });
        stream.push({ type: 'text_delta', contentIndex: 0, delta: stub, partial: finalMsg });
        stream.push({ type: 'text_end', contentIndex: 0, content: stub, partial: finalMsg });
        stream.push({ type: 'done', reason: 'stop', message: finalMsg });
        stream.end(finalMsg);
        return;
      }
      if (userText.includes('总管自动验收打回') && availableToolNames.has('export_office_document')) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_rw_fix_${Date.now()}`,
          name: 'export_office_document',
          arguments: {
            format: 'docx',
            fileName: '教学简报.docx',
            title: '教学简报',
            content: '# 教学简报\n\n已按验收标准补齐完整正文并正式落盘。'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // Interactive Clarity Clarification Card in mock mode (clarify BEFORE delegating!)
      if (
        availableToolNames.has('ask_clarification') &&
        /先澄清|澄清需求|帮我澄清|先问几个问题/i.test(userText)
      ) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_clr_${Date.now()}`,
          name: 'ask_clarification',
          arguments: {
            title: '动手前先向你确认 2 个关键口径',
            subtitle: '选完即可直接按你的口径生成初稿，支持自定义补充',
            questions: [
              {
                id: 'q_audience',
                question: '本次面向的主要对象是？',
                multiSelect: false,
                allowCustom: true,
                options: [
                  { value: '大一本科生', label: '大一本科生', description: '偏通识启蒙与案例引导', recommended: true },
                  { value: '高年级专业生', label: '高年级专业生', description: '偏工程实操与项目考核' },
                  { value: '院系评审专家', label: '院系评审专家', description: '偏指标对标与数据佐证' }
                ]
              },
              {
                id: 'q_deliverable',
                question: '希望优先交付哪些成品形态？（可多选）',
                multiSelect: true,
                allowCustom: true,
                options: [
                  { value: 'Word 规范稿 (.docx)', label: 'Word 规范稿 (.docx)', recommended: true },
                  { value: '结构化表格 (.xlsx)', label: '结构化表格 (.xlsx)' },
                  { value: '课堂逐页 PPT 提纲', label: '课堂逐页 PPT 提纲' }
                ]
              }
            ]
          } as unknown as Record<string, any>
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // v0.8.0 Chief Bot deterministic mock triggers (checked before generic delegate_to_bot)
      if (
        availableToolNames.has('create_or_update_bot') &&
        /(?:新建|创建|建一个|建个|配置|更新).{0,16}(?:助手|专员|bot)/i.test(userText)
      ) {
        const nameMatch =
          /(?:新建|创建|建一个|建个|叫|名为|叫做)\s*(?:一个|位)?[「“"']?([\u4e00-\u9fa5A-Za-z0-9_-]{2,14}?)(?:助手|专员|机器人)?[」”"']?(?:[，,。！!\s]|$)/.exec(
            userText
          );
        const extracted = (nameMatch?.[1] || '英语论文润色').replace(/^(?:一个|一位|专职)/, '').trim();
        const botName = extracted.length >= 2 ? extracted : '英语论文润色';
        const tc = {
          type: 'toolCall' as const,
          id: `tc_cbot_${Date.now()}`,
          name: 'create_or_update_bot',
          arguments: {
            name: botName,
            shortTitle: botName.slice(0, 6),
            duty: `负责「${botName}」相关高校教学科研任务：${userText.slice(0, 120)}`,
            workflowHint: '先明确目标与原稿问题 → 逐段优化并说明修改理由 → 输出可直接使用的定稿。'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('create_team_group') &&
        /(?:拉群|建群|拉一个|组建|创建).{0,18}(?:工作群|专家团|协作群|群聊|群)/i.test(userText)
      ) {
        const grpNameMatch =
          /[「“"']([\u4e00-\u9fa5A-Za-z0-9_-]{2,24})[」”"']/.exec(userText) ||
          /(?:组建|创建|建一个|拉一个)\s*([\u4e00-\u9fa5A-Za-z0-9_-]{2,16}(?:群|专家团|工作群))/.exec(userText);
        const groupName = grpNameMatch?.[1]?.trim() || '高校教研协作专家群';
        const knownMembers = [
          '文档助手',
          '表格助手',
          '演示助手',
          '网页助手',
          '调研助手',
          '审核助手',
          '教研专家',
          '科研专家',
          '成长导师'
        ];
        const pickedMembers = knownMembers.filter((m) => userText.includes(m));
        const members = pickedMembers.length > 0 ? pickedMembers : ['文档助手', '审核助手'];
        const tc = {
          type: 'toolCall' as const,
          id: `tc_cgrp_${Date.now()}`,
          name: 'create_team_group',
          arguments: {
            name: groupName,
            description: `依据用户目标组建的多助手协作群：${userText.slice(0, 80)}`,
            memberBotIdsOrSlugs: members
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('manage_scheduled_task') &&
        /(?:创建|新建|建立|设一个|设置|安排|查看|列出|暂停|停用|启用|删除).{0,12}定时任务|定时任务.{0,12}(?:创建|新建|查看|暂停|启用|删除)/i.test(
          userText
        )
      ) {
        const isDelete = /删除/.test(userText);
        const isToggle = /暂停|停用|启用/.test(userText);
        const isList = /查看|列出/.test(userText) && !/创建|新建|建立|设一个|设置|安排/.test(userText);
        const nameMatch = /[「“"']([^」”"']{2,30})[」”"']/.exec(userText);
        const taskName = nameMatch?.[1]?.trim() || '每周教学周报汇总';
        const cronExpr = /工作日|周一到周五/.test(userText)
          ? '30 8 * * 1-5'
          : /每天/.test(userText)
            ? '0 8 * * *'
            : /周五/.test(userText)
              ? '0 18 * * 5'
              : '0 9 * * 1';
        const args: Record<string, string | boolean> = isList
          ? { action: 'list' }
          : isDelete
            ? { action: 'delete', name: taskName }
            : isToggle
              ? { action: 'toggle', name: taskName, enabled: /启用/.test(userText) ? true : false }
              : {
                  action: 'create',
                  name: taskName,
                  cronExpr,
                  prompt: userText.slice(0, 180)
                };
        const tc = {
          type: 'toolCall' as const,
          id: `tc_sched_${Date.now()}`,
          name: 'manage_scheduled_task',
          arguments: args
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('save_personal_memory') &&
        /(?:请|帮我)?(?:记住|记一下|写入记忆|保存到个人记忆|存入个人记忆)/i.test(userText)
      ) {
        const cleanedFact = userText
          .replace(/^(?:请|帮我)?(?:记住|记一下|写入记忆|保存到个人记忆|存入个人记忆)[：:，,\s]*/, '')
          .trim();
        const titleMatch = /[「“"《]([^」”"》]{2,20})[」”"》]/.exec(cleanedFact);
        const memTitle = titleMatch?.[1]?.trim() || cleanedFact.slice(0, 14) || '个人工作偏好';
        const tc = {
          type: 'toolCall' as const,
          id: `tc_smem_${Date.now()}`,
          name: 'save_personal_memory',
          arguments: {
            title: memTitle,
            facts: [cleanedFact || userText],
            summary: (cleanedFact || userText).slice(0, 80),
            tags: ['个人偏好'],
            userQuote: userText.slice(0, 200)
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('search_personal_memory') &&
        /(?:查一下|查询|检索|搜一下|看看|列出).{0,12}(?:个人记忆|我的记忆|记忆库|记忆页)/i.test(userText)
      ) {
        const kwMatch = /(?:关于|关键词|查一下|检索|搜一下)\s*[「“"']?([\u4e00-\u9fa5A-Za-z0-9_-]{2,16})[」”"']?/.exec(
          userText.replace(/个人记忆|我的记忆|记忆库|记忆页/g, '')
        );
        const qArgs: Record<string, string> = kwMatch?.[1] ? { query: kwMatch[1].trim() } : {};
        const tc = {
          type: 'toolCall' as const,
          id: `tc_qmem_${Date.now()}`,
          name: 'search_personal_memory',
          arguments: qArgs
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('list_workspace_resources') &&
        /(?:查看|列出|盘点|汇总).{0,12}(?:空间资源|全部助手|所有助手|专家团模板|空间概览)/i.test(userText)
      ) {
        const tc = {
          type: 'toolCall' as const,
          id: `tc_wres_${Date.now()}`,
          name: 'list_workspace_resources',
          arguments: { scope: 'all' }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // Coordinator Telo Bot delegation in mock mode
      if (
        availableToolNames.has('delegate_to_bot') &&
        /派给|安排|交给|人才培养|教案|课件|审核|数据分析|统计|公文|课题|网页|调研|产品研发|修电脑|电脑卡|端口占用|写脚本|排查报错|写\s*prd/i.test(userText) &&
        !(/\.pptx|create_pptx_deck|read_pptx_deck|edit_pptx_deck/i.test(userText) && !/派给|安排|交给/.test(userText))
      ) {
        const targetSlug = /教案|课堂|人培|培养方案/i.test(userText)
          ? 'teaching-expert'
          : /课件|ppt/i.test(userText)
            ? 'slide-designer'
            : /产品研发|修电脑|电脑卡|端口占用|写脚本|排查报错|写\s*prd|\bcode\b|\bbug\b/i.test(userText)
              ? 'product-dev'
              : /网页|html|看板/i.test(userText)
                ? 'web-builder'
                : /审核|评审|核对/i.test(userText)
                  ? 'reviewer'
                  : /数据|统计|表格|excel/i.test(userText)
                    ? 'sheet-analyst'
                    : /调研|情报|政策/i.test(userText)
                      ? 'researcher'
                      : /课题|申报|论文/i.test(userText)
                        ? 'research-expert'
                        : /备考|简历|面试/i.test(userText)
                          ? 'growth-mentor'
                          : 'doc-writer';
        const tc = {
          type: 'toolCall' as const,
          id: `tc_del_${Date.now()}`,
          name: 'delegate_to_bot',
          arguments: {
            targetBot: targetSlug,
            task: userText
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // Native Editable PPTX Studio (.pptx) in mock mode
      if (
        availableToolNames.has('edit_pptx_deck') &&
        (/(?:修改|编辑|更新|修订|调整|插入|新增|删除|重排|换主题|切换.*主题)[\s\S]*(?:\.pptx|ppt|幻灯片|演示文稿|课件)/i.test(
          userText
        ) ||
          /edit_pptx_deck/i.test(userText))
      ) {
        const fileMatch = userText.match(/([\w\u4e00-\u9fa5.-]+\.pptx)/i);
        const targetFile = fileMatch ? fileMatch[1]! : '教学汇报演示.pptx';
        const ops: PptxEditOperation[] = [];
        const slideIdxMatch = userText.match(/第\s*(\d+)\s*页/);
        const targetSlideIdx = slideIdxMatch ? Number(slideIdxMatch[1]) : 2;
        if (/删(?:除)?.*第\s*\d+\s*页/.test(userText)) {
          ops.push({ type: 'delete_slide', slideIndex: targetSlideIdx });
        } else if (/(?:修改|更新|编辑|修订|改写)/.test(userText)) {
          ops.push({
            type: 'update_slide',
            slideIndex: targetSlideIdx,
            title: `修订后的第 ${targetSlideIdx} 页重点`,
            bullets: ['已根据最新教学反馈更新核心要点', '强化课堂案例对比与评价标准'],
            notes: `第 ${targetSlideIdx} 页已局部更新，讲解时突出改动要点。`
          });
        }
        if (/插入|新增.*页/.test(userText)) {
          ops.push({
            type: 'insert_slide',
            slide: {
              layout: 'bullets',
              title: '新增实训与互动安排',
              bullets: ['分组实验任务与角色分工', '随堂过程性评价指标', '课后拓展思考题'],
              notes: '新增页面用于补充课堂互动环节。'
            }
          });
        }
        if (/深蓝|academic-navy/i.test(userText)) {
          ops.push({ type: 'set_theme', theme: 'academic-navy' });
        } else if (/松青|pine-green/i.test(userText)) {
          ops.push({ type: 'set_theme', theme: 'pine-green' });
        } else if (/石板|slate-modern/i.test(userText)) {
          ops.push({ type: 'set_theme', theme: 'slate-modern' });
        } else if (/奶油|banana-paper/i.test(userText)) {
          ops.push({ type: 'set_theme', theme: 'banana-paper' });
        }
        if (ops.length === 0) {
          ops.push({
            type: 'update_slide',
            slideIndex: targetSlideIdx,
            title: `更新后的第 ${targetSlideIdx} 页`,
            bullets: ['局部修订要点 1', '局部修订要点 2']
          });
        }
        const tc = {
          type: 'toolCall' as const,
          id: `tc_pptx_edit_${Date.now()}`,
          name: 'edit_pptx_deck',
          arguments: JSON.parse(
            JSON.stringify({
              fileName: targetFile,
              operations: ops
            })
          )
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('read_pptx_deck') &&
        (/(?:读取|解析|查看|审阅)[\s\S]*(?:\.pptx|ppt|幻灯片|演示文稿|课件)/i.test(userText) ||
          /read_pptx_deck/i.test(userText))
      ) {
        const fileMatch = userText.match(/([\w\u4e00-\u9fa5.-]+\.pptx)/i);
        const tc = {
          type: 'toolCall' as const,
          id: `tc_pptx_read_${Date.now()}`,
          name: 'read_pptx_deck',
          arguments: {
            fileName: fileMatch ? fileMatch[1]! : '教学汇报演示.pptx'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('create_pptx_deck') &&
        (/(?:制作|生成|创建|导出|做一份|新建)[\s\S]*(?:\.pptx|ppt|幻灯片|演示文稿|汇报课件)/i.test(
          userText
        ) ||
          /create_pptx_deck/i.test(userText))
      ) {
        const fileMatch = userText.match(/([\w\u4e00-\u9fa5.-]+\.pptx)/i);
        const theme = /深蓝|academic-navy/i.test(userText)
          ? 'academic-navy'
          : /松青|pine-green/i.test(userText)
            ? 'pine-green'
            : /石板|slate-modern/i.test(userText)
              ? 'slate-modern'
              : 'banana-paper';
        const tc = {
          type: 'toolCall' as const,
          id: `tc_pptx_create_${Date.now()}`,
          name: 'create_pptx_deck',
          arguments: JSON.parse(
            JSON.stringify({
              fileName: fileMatch ? fileMatch[1]! : '教学汇报演示.pptx',
              title: '高校课程改革与教学创新汇报',
              theme,
              slides: [
                {
                  layout: 'title',
                  sectionTag: '高校教研专题汇报',
                  title: '高校课程改革与教学创新汇报',
                  subtitle: '面向新工科与人工智能通识课的理实一体实践方案',
                  notes: '开场 1 分钟：介绍本次课程改革的背景与核心目标。'
                },
                {
                  layout: 'agenda',
                  title: '汇报目录',
                  bullets: ['教学痛点与改革目标', '课程模块与能力对比', '学时分配与考核指标', '阶段总结与推进计划'],
                  notes: '概览全篇四个核心模块，控制在 30 秒内。'
                },
                {
                  layout: 'two_column',
                  title: '传统课堂与项目式理实一体对比',
                  leftColumn: {
                    heading: '传统讲授模式',
                    bullets: ['偏重单向理论灌输，实践滞后', '期末笔试占比过高，过程反馈弱']
                  },
                  rightColumn: {
                    heading: '理实一体新模式',
                    bullets: ['真实项目驱动，每单元配套实验任务', '多维过程性评价，及时追踪学情']
                  },
                  notes: '左右对比强调改革前后的关键差异。'
                },
                {
                  layout: 'table',
                  title: '课程模块学时与评价权重表',
                  table: {
                    headers: ['模块名称', '理论学时', '实践学时', '评价权重'],
                    rows: [
                      ['基础概念与工具', 8, 4, '20%'],
                      ['核心算法与实验', 12, 12, '40%'],
                      ['综合项目答辩', 4, 8, '40%']
                    ]
                  },
                  notes: '核对总学时 48 学时，实践占比 50%。'
                },
                {
                  layout: 'summary',
                  title: '以学生发展为中心，打造可落地的课程闭环',
                  subtitle: '下一阶段将完成实验指导书定稿与首轮试讲复盘',
                  bullets: ['第 1–2 周完成教学大纲评审', '第 3–6 周开展核心案例试讲', '第 8 周形成全院推广包'],
                  notes: '收尾致谢并邀请评委老师提问交流。'
                }
              ]
            })
          )
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // Office export (.docx / .xlsx) in mock mode

      if (
        availableToolNames.has('export_office_document') &&
        /导出\s*(?:word|docx|excel|xlsx)|生成.*\.docx|生成.*\.xlsx/i.test(userText)
      ) {
        const isXlsx = /excel|xlsx/i.test(userText);
        const exportArgs: Record<string, string | string[] | Array<Array<string | number>>> = isXlsx
          ? {
              format: 'xlsx',
              fileName: '教学统计汇总.xlsx',
              title: '统计汇总',
              headers: ['学院', '课程数', '平均学分'],
              rows: [
                ['计算机学院', 18, 3.5],
                ['机械学院', 16, 3.0]
              ]
            }
          : {
              format: 'docx',
              fileName: '规范方案成稿.docx',
              title: '高校教学建设规范方案',
              content: `# 一、建设目标\n\n依据任务要求整理形成规范文档。\n\n## 二、执行要点\n\n- 请求摘要：${userText.slice(0, 120)}`
            };
        const tc = {
          type: 'toolCall' as const,
          id: `tc_off_${Date.now()}`,
          name: 'export_office_document',
          arguments: exportArgs
        };
        const partial: AssistantMessage = { ...baseMsg, content: [tc], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: tc, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (/校验.*(课程|培养方案|教案|课件|评审)|check_plan|lesson_check|deck_check|review_check/i.test(userText)) {
        const fileMatch = userText.match(/([\w\u4e00-\u9fa5.-]+\.(?:csv|md|xlsx))/i);
        const validator = /deck_check|课件/i.test(userText)
          ? 'deck_check'
          : /lesson_check|教案/i.test(userText)
            ? 'lesson_check'
            : /review_check|评审/i.test(userText)
              ? 'review_check'
              : 'check_plan';
        const toolCall = {
          type: 'toolCall' as const,
          id: `tc_val_${Date.now()}`,
          name: 'run_role_validator',
          arguments: {
            validator,
            fileName: fileMatch ? fileMatch[1] : '课程数据.csv'
          }
        };
        const partial: AssistantMessage = {
          ...baseMsg,
          content: [toolCall],
          stopReason: 'toolUse'
        };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (/格式化引文|引文格式|GB\/T\s*7714/i.test(userText)) {
        const toolCall = {
          type: 'toolCall' as const,
          id: `tc_cit_${Date.now()}`,
          name: 'format_academic_citation',
          arguments: {
            style: 'gbt7714',
            authors: '张明, 李华',
            title: '人工智能赋能高校通识课程教学改革研究',
            venue: '中国大学教学',
            year: '2026',
            volume: '(4)',
            pages: '32-38'
          }
        };
        const partial: AssistantMessage = { ...baseMsg, content: [toolCall], stopReason: 'toolUse' };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      if (
        availableToolNames.has('write_project_file') &&
        /写入文件|创建文件|生成.*md|根据以下评论修改|按评论修改|改稿/i.test(userText)
      ) {
        const match = userText.match(/([\w\u4e00-\u9fa5.-]+\.(?:md|txt|csv))/i);
        const targetName = match ? match[1] : '课程工作备忘.md';
        const isRevision = /根据以下评论修改|按评论修改|改稿/i.test(userText);
        const isCsv = targetName.toLowerCase().endsWith('.csv');
        const toolCall = {
          type: 'toolCall' as const,
          id: `tc_${Date.now()}`,
          name: 'write_project_file',
          arguments: {
            name: targetName,
            content: isCsv
              ? '课程名称,课程类别,课程性质,学分,总学时,理论学时,实践学时,开课学期\n高等数学,公共基础课,必修,4,64,48,16,1\nPython程序设计,专业核心课,必修,4,64,24,40,2\n人工智能综合实训,集中实践,必修,6,156,0,156,5\n'
              : isRevision
                ? `# ${targetName.replace(/\.[^.]+$/, '')}（已按评论修订）\n\n已逐条采纳你的审阅评论并完成修订：\n\n- 修订依据：${userText.slice(0, 180)}\n- 状态：已保留改前历史快照，可在右侧「审阅」标签核对改动或一键回退。\n`
                : `# ${targetName.replace(/\.[^.]+$/, '')}\n\n由 Telo 依据你的要求生成。\n\n- 请求摘要：${userText}\n`
          }
        };
        const partial: AssistantMessage = {
          ...baseMsg,
          content: [toolCall],
          stopReason: 'toolUse'
        };
        stream.push({ type: 'start', partial });
        stream.push({ type: 'toolcall_start', contentIndex: 0, partial });
        stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall, partial });
        stream.push({ type: 'done', reason: 'toolUse', message: partial });
        stream.end(partial);
        return;
      }

      // Inspect system prompt context for active bot/expert, KB citations, and user memories in offline test mode
      const sysText = msgs
        .filter((m) => (m as { role?: string }).role === 'system')
        .map((m) => {
          const c = (m as { content?: unknown }).content;
          if (typeof c === 'string') return c;
          if (Array.isArray(c)) {
            return c
              .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text || '') : ''))
              .join('\n');
          }
          return '';
        })
        .join('\n');
      const botMatch = sysText.match(/空间里的成员「([^」]+)」/);
      const expertMatch = sysText.match(/当前启用高校角色：([^\n（]+)/);
      const memSection = sysText.match(/用户主动要求记住的内容：\n((?:- .+\n?)+)/);
      const wikiMemSection = sysText.match(/## 用户个人长期记忆页摘要[^\n]*\n((?:- .+\n?)+)/);
      const kbMatch = sysText.match(/^\[出处：([^\]]+)\][^\n]*\n([\s\S]+?)(?=\n\n\[出处：|\n\n##|\n\n用户全局指令：|$)/m);

      const sections: string[] = [];
      if (botMatch) {
        const specSuffix = expertMatch && expertMatch[1] !== botMatch[1] ? `（${expertMatch[1]}）` : '';
        sections.push(`已由 **${botMatch[1]}**${specSuffix} 接手处理，结合岗位职责与当前上下文整理结果如下：`);
      } else if (expertMatch) {
        sections.push(`已按「${expertMatch[1]}」规范进入工作流程。`);
      }
      if (kbMatch) {
        const rawLines = kbMatch[2]
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const bodyLines = rawLines.filter((l) => !l.startsWith('#'));
        const excerpt = (bodyLines.length > 0 ? bodyLines : rawLines).join(' ').slice(0, 220);
        sections.push(`依据知识库检索结果，核心原文要点如下：\n> ${excerpt}\n\n**参考出处**：[出处：${kbMatch[1]}]`);
      }
      if ((memSection || wikiMemSection) && /记住|偏好|我是|提醒|风格|记得|背景|记忆|口径/i.test(userText)) {
        const combinedMem = [memSection?.[1]?.trim(), wikiMemSection?.[1]?.trim()].filter(Boolean).join('\n');
        sections.push(`已结合你的长期记忆进行个性化处理：\n${combinedMem}`);
      }
      const invokedSkillMatches = Array.from(
        sysText.matchAll(/### 技能「([^」]+)」\(`\/skill:([^`]+)`\)/g)
      );
      if (invokedSkillMatches.length > 0) {
        const names = invokedSkillMatches.map((m) => `技能「${m[1]}」/skill:${m[2]}`).join('、');
        sections.push(
          `已按指令载入并遵循 ${names} 的完整规程：\n\n- 明确当前任务的核心目标、关键约束与验收口径\n- 按技能标准拆解执行步骤并输出可直接审阅的交付要点`
        );
      }
      if (sections.length === 0 || (sections.length === 1 && botMatch)) {
        const cleanReq = userText.replace(/[。！？.!?]+$/u, '');
        sections.push(
          `已收到你的需求：「${cleanReq}」。\n\n已按 Telo 规范梳理关键步骤与待确认项；如需输出 Word/Excel 成品或核对现有材料，可直接说明目标文件名或点右上角项目文件按钮查看。`
        );
      }

      const thinking = '正在核对岗位职责、知识库出处与 Harness 规则，组织结构化中文回复…';
      const reply = sections.join('\n\n');
      const finalMsg: AssistantMessage = {
        ...baseMsg,
        content: [
          { type: 'thinking', thinking },
          { type: 'text', text: reply }
        ],
        stopReason: 'stop'
      };
      stream.push({ type: 'start', partial: finalMsg });
      stream.push({ type: 'thinking_start', contentIndex: 0, partial: finalMsg });
      stream.push({ type: 'thinking_delta', contentIndex: 0, delta: thinking, partial: finalMsg });
      stream.push({ type: 'thinking_end', contentIndex: 0, content: thinking, partial: finalMsg });
      stream.push({ type: 'text_start', contentIndex: 1, partial: finalMsg });
      stream.push({ type: 'text_delta', contentIndex: 1, delta: reply, partial: finalMsg });
      stream.push({ type: 'text_end', contentIndex: 1, content: reply, partial: finalMsg });
      stream.push({ type: 'done', reason: 'stop', message: finalMsg });
      stream.end(finalMsg);
    });
    return stream;
  };
}

export class PiRuntimeManager {
  private readonly activeAgents = new Map<string, Agent>();
  private readonly activeRunContexts = new Map<
    string,
    {
      tenantId: string;
      userId: string;
      emit: SseEmitFn;
      toolEvents: ToolEventDTO[];
      markParagraphBreak: () => void;
    }
  >();
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingClarities = new Map<string, PendingClarityEntry>();
  private readonly childToParentSession = new Map<string, string>();
  private readonly activeChildSessions = new Map<string, Set<string>>();
  private readonly sessionRememberedApprovals = new Map<string, Set<string>>();
  private readonly forcedThinkingMiniModels = new Set<string>();

  private resolveRootSessionId(sessionId: string): string {
    let curr = sessionId;
    const visited = new Set<string>();
    while (this.childToParentSession.has(curr) && !visited.has(curr)) {
      visited.add(curr);
      curr = this.childToParentSession.get(curr)!;
    }
    return curr;
  }

  private resolveApprovalMemoryKey(sessionId: string): string {
    const root = this.resolveRootSessionId(sessionId);
    const chMatch = /^chn:([^:]+)(?::|$)/.exec(root);
    return chMatch ? `chn:${chMatch[1]}` : root;
  }

  hasRememberedApproval(sessionId: string, toolName: string): boolean {
    const key = this.resolveApprovalMemoryKey(sessionId);
    const scope = getApprovalScope(toolName);
    return Boolean(this.sessionRememberedApprovals.get(key)?.has(scope.key));
  }

  clearRememberedApprovals(sessionId: string): void {
    this.sessionRememberedApprovals.delete(this.resolveApprovalMemoryKey(sessionId));
  }

  constructor(
    private readonly appDb: AppDatabase,
    private readonly browserEngine?: BrowserEngineManager
  ) {}

  isSessionActive(sessionId: string): boolean {
    return this.activeAgents.has(sessionId);
  }

  isMockModelForUser(user: UserDTO, modelId?: string): boolean {
    const settings = getUserSettings(this.appDb, user.id);
    const effective = (modelId && modelId.trim()) || settings.defaultModel || 'deepseek-flash';
    const provider = resolveProviderForModel(this.appDb, user.tenantId, user.id, effective);
    return Boolean(!provider || provider.baseUrl.startsWith('mock://'));
  }

  private collectActiveDescendantSessions(sessionId: string): string[] {
    const result: string[] = [];
    const queue = Array.from(this.activeChildSessions.get(sessionId) || []);
    const seen = new Set<string>([sessionId]);
    while (queue.length > 0) {
      const cid = queue.shift()!;
      if (seen.has(cid)) continue;
      seen.add(cid);
      result.push(cid);
      const grandChildren = this.activeChildSessions.get(cid);
      if (grandChildren) {
        for (const gc of grandChildren) queue.push(gc);
      }
    }
    return result;
  }

  steerSession(sessionId: string, content: string): boolean {
    const rawTrimmed = content.trim();
    if (!rawTrimmed) return false;

    const agent = this.activeAgents.get(sessionId);
    const childIds = this.collectActiveDescendantSessions(sessionId);
    const activeChildren = childIds
      .map((cid) => ({ cid, childAgent: this.activeAgents.get(cid), childCtx: this.activeRunContexts.get(cid) }))
      .filter(
        (
          entry
        ): entry is {
          cid: string;
          childAgent: Agent;
          childCtx: {
            tenantId: string;
            userId: string;
            emit: SseEmitFn;
            toolEvents: ToolEventDTO[];
            markParagraphBreak: () => void;
          } | undefined;
        } => Boolean(entry.childAgent)
      );

    if (!agent && activeChildren.length === 0) return false;

    const ctx = this.activeRunContexts.get(sessionId);
    const expanded = ctx
      ? expandAttachmentMarkersForModel(rawTrimmed, this.appDb, ctx.tenantId, ctx.userId)
      : rawTrimmed;

    if (agent) {
      agent.steer({
        role: 'user',
        content: expanded,
        timestamp: Date.now()
      });
    }

    // Forward user steering directly into any running delegated specialist so it adjusts
    // smoothly on its next step without discarding completed reads/calculations.
    for (const child of activeChildren) {
      const childExpanded = child.childCtx
        ? expandAttachmentMarkersForModel(rawTrimmed, this.appDb, child.childCtx.tenantId, child.childCtx.userId)
        : expanded;
      child.childAgent.steer({
        role: 'user',
        content: `[用户在执行中途发来引导纠偏，请在下一步顺势吸收并调整，保留已完成的有效数据与文件] ${childExpanded}`,
        timestamp: Date.now()
      });
    }

    if (ctx) {
      ctx.markParagraphBreak();
      const steerItem: ToolEventDTO = {
        toolCallId: newId('steer'),
        toolName: '__user_steer__',
        summary:
          activeChildren.length > 0
            ? `${rawTrimmed}（已实时透传给正在执行的专职助手）`
            : rawTrimmed,
        status: 'done',
        resultPreview: ''
      };
      ctx.toolEvents.push(steerItem);
      ctx.emit('tool_start', steerItem);
      ctx.emit('tool_end', {
        toolCallId: steerItem.toolCallId,
        toolName: steerItem.toolName,
        status: 'done',
        resultPreview: ''
      });
      if (activeChildren.length > 0) {
        ctx.emit('delegate_progress', {
          step: `已收到引导「${rawTrimmed.slice(0, 28)}」，专职助手正在顺势调整…`
        });
      }
    }
    return true;
  }

  abortSession(sessionId: string): boolean {
    const agent = this.activeAgents.get(sessionId);
    if (!agent) return false;
    agent.abort();
    for (const [id, entry] of this.pendingApprovals.entries()) {
      if (entry.approval.sessionId === sessionId) {
        entry.resolve('rejected');
        this.pendingApprovals.delete(id);
      }
    }
    const rawId = sessionId.replace(/^chn:/, '');
    for (const [id, entry] of this.pendingClarities.entries()) {
      if (entry.clarity.sourceId === sessionId || entry.clarity.sourceId === rawId) {
        entry.resolve({ skipped: true });
        this.pendingClarities.delete(id);
      }
    }
    return true;
  }

  resolveClarity(
    tenantId: string,
    userId: string,
    clarityId: string,
    payload: ResolveClarityRequest
  ): ClarityRequestDTO | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM clarity_requests WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(clarityId, tenantId, userId) as
      | {
          id: string;
          source_type: string;
          source_id: string;
          title: string;
          subtitle: string;
          questions_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;

    const status: ClarityRequestDTO['status'] = payload.skipped ? 'skipped' : 'submitted';
    const answers = payload.answers || {};
    const customNotes = payload.customNotes || {};
    const now = new Date().toISOString();

    this.appDb.db
      .prepare('UPDATE clarity_requests SET status = ?, answers_json = ?, custom_notes_json = ?, resolved_at = ? WHERE id = ?')
      .run(status, JSON.stringify(answers), JSON.stringify(customNotes), now, clarityId);

    const pending = this.pendingClarities.get(clarityId);
    const savedAnchorOffset = pending?.clarity.anchorOffset;
    if (pending) {
      pending.resolve({ skipped: Boolean(payload.skipped), answers, customNotes });
      this.pendingClarities.delete(clarityId);
    }

    let questions: ClarityQuestionDTO[] = [];
    try {
      questions = JSON.parse(row.questions_json) as ClarityQuestionDTO[];
    } catch {
      questions = [];
    }

    return {
      id: row.id,
      sourceType: row.source_type === 'chat' ? 'chat' : 'messages',
      sourceId: row.source_id,
      title: row.title,
      subtitle: row.subtitle || undefined,
      questions,
      status,
      answers,
      customNotes,
      anchorOffset: savedAnchorOffset,
      createdAt: row.created_at,
      resolvedAt: now
    };
  }

  resolveApproval(
    tenantId: string,
    userId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    options?: { rememberForSession?: boolean }
  ): ToolApprovalDTO | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM tool_approvals WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(approvalId, tenantId, userId) as
      | {
          id: string;
          session_id: string;
          tool_name: string;
          summary: string;
          args_preview: string;
          status: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;

    const scope = getApprovalScope(row.tool_name);
    const rememberedForSession = Boolean(decision === 'approved' && options?.rememberForSession);
    if (rememberedForSession) {
      const memKey = this.resolveApprovalMemoryKey(row.session_id);
      let set = this.sessionRememberedApprovals.get(memKey);
      if (!set) {
        set = new Set<string>();
        this.sessionRememberedApprovals.set(memKey, set);
      }
      set.add(scope.key);
    }

    const now = new Date().toISOString();
    this.appDb.db
      .prepare('UPDATE tool_approvals SET status = ?, resolved_at = ? WHERE id = ?')
      .run(decision, now, approvalId);

    const pending = this.pendingApprovals.get(approvalId);
    if (pending) {
      pending.resolve(decision);
      this.pendingApprovals.delete(approvalId);
    }

    return {
      id: row.id,
      sessionId: row.session_id,
      toolName: row.tool_name,
      summary: row.summary,
      argsPreview: row.args_preview,
      status: decision,
      rememberScopeKey: scope.key,
      rememberScopeLabel: scope.label,
      ...(rememberedForSession ? { rememberedForSession: true } : {}),
      createdAt: row.created_at
    };
  }

  private buildWorkspaceTools(opts: {
    user: UserDTO;
    sessionId: string;
    sourceType: AgentRunDTO['sourceType'];
    sourceTitle: string;
    projectId: string | null;
    selectedKbIds: string[];
    emit: SseEmitFn;
    bot: BotDTO | null;
    mode: RunMode;
    permission: PermissionPolicy;
    fallbackModelId: string;
    fallbackThinking: ThinkingLevel;
    delegateDepth: number;
    rootSourceType: AgentRunDTO['sourceType'];
    delegateTraces: DelegateTraceItemDTO[];
    attachments: ChannelAttachmentDTO[];
    turnAttachmentContext?: string;
    guard: HarnessGuard;
    getAssistantTextLength?: () => number;
    parentGetAssistantTextLength?: () => number;
    onClarityResolvedTextNote?: (note: string) => void;
    onDelegatedClarityResolved?: (
      note: string,
      meta: { title: string; compactSummary: string; skipped: boolean }
    ) => void;
    onBotNoteSaved?: () => void;
    onSkillUsed?: (skillSlug: string, mode: SkillTelemetryTriggerMode) => void;
  }): AgentTool<any>[] {
    const {
      user,
      sessionId,
      sourceType,
      sourceTitle,
      projectId,
      selectedKbIds,
      emit,
      bot,
      mode,
      permission,
      fallbackModelId,
      fallbackThinking,
      delegateDepth,
      rootSourceType,
      delegateTraces,
      attachments,
      turnAttachmentContext,
      guard,
      getAssistantTextLength,
      parentGetAssistantTextLength,
      onClarityResolvedTextNote,
      onDelegatedClarityResolved,
      onBotNoteSaved,
      onSkillUsed
    } = opts;
    const tools: AgentTool<any>[] = [];
    const upsertAttachment = (att: ChannelAttachmentDTO) => {
      if (isTransientScratchArtifactName(att.name)) return;
      const idx = attachments.findIndex(
        (a) => (att.fileId && a.fileId === att.fileId) || a.name === att.name
      );
      if (idx >= 0) {
        attachments[idx] = att;
      } else {
        attachments.push(att);
      }
    };
    const turnConfirmedClarities: Array<{ botName: string; title: string; summary: string }> = [];
    let delegateQueue: Promise<void> = Promise.resolve();
    const runSerializedDelegate = async <T>(fn: () => Promise<T>): Promise<T> => {
      const prev = delegateQueue;
      let release!: () => void;
      delegateQueue = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    };
    const MAX_PARALLEL_DELEGATES = 3;
    let activeParallelDelegates = 0;
    const parallelWaiters: Array<() => void> = [];
    const runParallelDelegate = async <T>(fn: () => Promise<T>): Promise<T> => {
      if (activeParallelDelegates >= MAX_PARALLEL_DELEGATES) {
        await new Promise<void>((resolve) => parallelWaiters.push(resolve));
      }
      activeParallelDelegates += 1;
      try {
        return await fn();
      } finally {
        activeParallelDelegates -= 1;
        const next = parallelWaiters.shift();
        if (next) next();
      }
    };
    const artifactSourceMeta = {
      sourceType: (sourceType === 'channel' || rootSourceType === 'channel' ? 'messages' : 'chat') as 'messages' | 'chat',
      sourceId: sessionId.replace(/^chn:/, ''),
      sourceTitle,
      updaterName: bot?.name || user.displayName || user.username
    };

    const allowTool = (toolName: string): boolean => {
      if (!bot) return true;
      if (toolName === 'load_skill_guide' || toolName === 'read_skill_reference' || toolName === 'save_bot_note') {
        return true;
      }
      if (toolName === 'delegate_to_bot') {
        return delegateDepth < 1 && bot.allowedDelegateBotIds.length > 0;
      }
      if (isToolDisabledByCapabilityPolicy(bot.capabilityPolicy, toolName)) {
        return false;
      }
      if (toolName === 'patch_docx_section') {
        if (bot.roleType === 'coordinator') return false;
        return bot.toolMode === 'all' || bot.toolIds.includes('export_office_document') || bot.toolIds.includes('patch_docx_section');
      }
      if (toolName === 'patch_xlsx_cells') {
        if (bot.roleType === 'coordinator') return false;
        return (
          bot.toolMode === 'all' ||
          bot.toolIds.includes('export_office_document') ||
          bot.toolIds.includes('run_project_script') ||
          bot.toolIds.includes('patch_xlsx_cells')
        );
      }
      if (bot.toolMode === 'all') return true;
      if (
        WEB_BROWSER_TOOLS.has(toolName) &&
        (/research/i.test(bot.slug) || bot.toolIds.includes('fetch_url'))
      ) {
        return true;
      }
      return bot.toolIds.includes(toolName);
    };

    // Shared Project Context Card Tool (project-context.md) — available to all Bots in a project workspace
    if (projectId && mode !== 'plan') {
      tools.push({
        name: 'update_project_context',
        label: '更新项目口径卡',
        description:
          '将本项目已确认口径、核心数字与红线、基线文件索引或关键拍板写入共享 `project-context.md`，所有进入该项目的助手自动共享，避免跨助手口径打架。',
        parameters: {
          type: 'object',
          properties: {
            section: {
              type: 'string',
              enum: ['premises', 'numbers', 'baselines', 'decisions'],
              description:
                '分组：premises=已确认口径，numbers=核心数字与红线，baselines=基线文件索引，decisions=关键拍板记录'
            },
            entries: {
              type: 'array',
              items: { type: 'string' },
              description: '要追加或更新的简明条目列表（每条 1 句话，写清事实或数字）'
            },
            replace: {
              type: 'boolean',
              description: '可选：true 时替换该分组全部旧条目，默认 false 增量合并去重'
            }
          },
          required: ['section', 'entries'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: { section: ProjectContextSectionKey; entries: string[]; replace?: boolean }
        ) => {
          const updated = upsertProjectContextEntries(this.appDb, user.tenantId, user.id, projectId, {
            section: params.section,
            entries: params.entries,
            replace: Boolean(params.replace),
            updaterName: bot?.name || user.displayName || user.username,
            sourceType: artifactSourceMeta.sourceType,
            sourceId: artifactSourceMeta.sourceId,
            sourceTitle: artifactSourceMeta.sourceTitle
          });
          emit('project_files_changed', { projectId, fileName: updated.file.name });
          return {
            content: [
              {
                type: 'text',
                text: `已更新项目共享口径卡（${updated.file.name}），本轮新增 ${updated.addedCount} 条，同项目其他助手将自动共享。`
              }
            ],
            details: { fileId: updated.file.id, fileName: updated.file.name, addedCount: updated.addedCount }
          };
        }
      });
    }

    // Per-Bot persistent notes tool (rules / lessons / confirmed background)
    if (bot && allowTool('save_bot_note')) {
      tools.push({
        name: 'save_bot_note',
        label: '记录岗位备忘',
        description:
          '将用户立下的工作规矩（kind: "rule"）、本轮踩坑教训（kind: "lesson"）或已确认长期业务背景（kind: "background"，如省份/学校/学分口径）写入本助手专属岗位备忘，后续每次开工自动带入且不再重复追问。',
        parameters: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['rule', 'lesson', 'background'],
              description: '备忘类型：rule（工作规矩）/ lesson（踩坑教训）/ background（已确认长期背景）'
            },
            content: {
              type: 'string',
              description: '精炼、具体、下次可直接执行的单条内容（如「查省市政策细则前必须先问清省份、年份与学段」）'
            },
            sourceQuote: {
              type: 'string',
              description: '可选：用户原话摘录，用于溯源核对'
            }
          },
          required: ['kind', 'content'],
          additionalProperties: false
        },
        execute: async (_id, params: { kind: 'rule' | 'lesson' | 'background'; content: string; sourceQuote?: string }) => {
          try {
            const saved = upsertBotNoteForUser(this.appDb, user.tenantId, user.id, bot.id, {
              kind: params.kind,
              content: params.content,
              sourceQuote: params.sourceQuote
            });
            onBotNoteSaved?.();
            emit('workspace_updated', {
              scopes: ['bots'],
              action: 'bot_note_saved',
              botId: bot.id,
              noteId: saved.note.id
            });
            const kindLabel =
              saved.note.kind === 'rule' ? '工作规矩' : saved.note.kind === 'lesson' ? '踩坑教训' : '长期背景';
            return {
              content: [
                {
                  type: 'text',
                  text: `已将这条${kindLabel}写入「${bot.name}」的岗位备忘：${saved.note.content}（后续开工自动生效）`
                }
              ],
              details: { note: saved.note, created: saved.created }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? err.message : '保存岗位备忘失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    const accessibleKbIds =
      selectedKbIds.length > 0 ? selectedKbIds : listAccessibleKbIdsForUser(this.appDb, user.tenantId, user.id);

    if (accessibleKbIds.length > 0 && allowTool('search_knowledge_base')) {
      const scopedMode = selectedKbIds.length > 0;
      tools.push({
        name: 'search_knowledge_base',
        label: '检索知识库',
        description: scopedMode
          ? '仅在当前已勾选且有权限的知识库中检索相关段落，返回带来源出处的原文摘录（命中片段过短时会自动衔接邻段；需看完整长章节请配合 read_knowledge_base_file）。'
          : '在当前用户有权限访问的知识库中检索相关原文段落，返回带来源出处的摘录（需看完整长章节请配合 read_knowledge_base_file）。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索关键词或问题' }
          },
          required: ['query'],
          additionalProperties: false
        },
        execute: async (_id, params: { query: string }) => {
          const hits = await searchKnowledgeBasesForUser(
            this.appDb,
            user.tenantId,
            user.id,
            accessibleKbIds,
            String(params.query || ''),
            6
          );
          if (hits.length === 0) {
            const listing = readKbFileSectionForUser(this.appDb, user.tenantId, user.id, accessibleKbIds, {});
            const fileListText =
              listing.availableFiles && listing.availableFiles.length > 0
                ? `\n当前可用知识库文档（可直接调用 read_knowledge_base_file 按文档名精读）：\n${listing.availableFiles
                    .slice(0, 12)
                    .map((f) => `- ${f.kbName} / ${f.fileName}（共 ${f.chunkCount} 段）`)
                    .join('\n')}`
                : '';
            return {
              content: [{ type: 'text', text: `在知识库中未检索到直接相关的原文片段（原文没有提及）。${fileListText}` }],
              details: { hits: [], citations: [] }
            };
          }
          const formatted = formatExpandedKbHitsForPrompt(this.appDb, user.tenantId, hits, {
            expandNeighbors: true,
            maxPerBlockChars: 1750
          });
          const citations: KbToolCitationDTO[] = hits.map((h) => ({
            kbId: h.kbId,
            kbName: h.kbName,
            fileId: h.fileId,
            fileName: h.fileName,
            chunkIndex: h.chunkIndex,
            snippet: h.snippet.slice(0, 220)
          }));
          return {
            content: [{ type: 'text', text: guard.truncateToolText(formatted) }],
            details: { hits, citations }
          };
        }
      });
    }

    if (
      accessibleKbIds.length > 0 &&
      (allowTool('read_knowledge_base_file') || allowTool('search_knowledge_base'))
    ) {
      tools.push({
        name: 'read_knowledge_base_file',
        label: '精读知识库原文',
        description:
          '连续读取知识库中某份文档的指定段落范围或指定章节关键词周边完整内容（自动去重拼接，避免长列表/培养规格/制度条文被截断）。如不确定精确文件名，可先省略 fileName 获取可用文档列表。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '知识库文档名（支持模糊或不含扩展名匹配）' },
            fileId: { type: 'string', description: '可选，文档 ID' },
            query: {
              type: 'string',
              description: '可选，文档内章节标题或关键词（如「培养规格」「课程设置」），自动定位并连续读取该章节完整内容'
            },
            startChunk: { type: 'number', description: '可选，起始片段号（从 1 开始）' },
            endChunk: { type: 'number', description: '可选，结束片段号（单次最多连续读 20 段）' }
          },
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName?: string;
            fileId?: string;
            query?: string;
            startChunk?: number;
            endChunk?: number;
          }
        ) => {
          const readRes = readKbFileSectionForUser(this.appDb, user.tenantId, user.id, accessibleKbIds, {
            fileName: params.fileName,
            fileId: params.fileId,
            query: params.query,
            startChunk: params.startChunk,
            endChunk: params.endChunk,
            maxChars: 8800
          });
          if (!readRes.found) {
            const avail =
              readRes.availableFiles && readRes.availableFiles.length > 0
                ? `\n当前可用知识库文档：\n${readRes.availableFiles
                    .slice(0, 20)
                    .map((f) => `- ${f.kbName} / ${f.fileName}（共 ${f.chunkCount} 段，fileId: ${f.fileId}）`)
                    .join('\n')}`
                : '';
            return {
              content: [{ type: 'text', text: `${readRes.reason || '未找到目标知识库文档'}${avail}` }],
              details: { found: false, citations: [] }
            };
          }
          const rangeLabel =
            readRes.startChunk === readRes.endChunk
              ? `#片段${readRes.startChunk}`
              : `#片段${readRes.startChunk}-${readRes.endChunk}`;
          const moreHint = readRes.hasMore
            ? `\n\n（后续还有内容，如需继续阅读请传 startChunk=${readRes.nextStartChunk}）`
            : '\n\n（已读至该文档末尾）';
          const text = `[出处：${readRes.kbName} / ${readRes.fileName} ${rangeLabel}]（连续精读第 ${readRes.startChunk}-${readRes.endChunk} 段 / 共 ${readRes.totalChunks} 段）\n${readRes.content}${moreHint}`;
          const citations: KbToolCitationDTO[] =
            readRes.kbId && readRes.fileId && readRes.fileName
              ? [
                  {
                    kbId: readRes.kbId,
                    kbName: readRes.kbName || '知识库',
                    fileId: readRes.fileId,
                    fileName: readRes.fileName,
                    chunkIndex: readRes.startChunk || 1,
                    snippet: readRes.snippet
                  }
                ]
              : [];
          return {
            content: [{ type: 'text', text: guard.truncateToolText(text) }],
            details: {
              found: true,
              fileId: readRes.fileId,
              fileName: readRes.fileName,
              startChunk: readRes.startChunk,
              endChunk: readRes.endChunk,
              totalChunks: readRes.totalChunks,
              citations
            }
          };
        }
      });
    }

    // Progressive Skill Loading Tool
    if (allowTool('load_skill_guide')) {
      tools.push({
        name: 'load_skill_guide',
        label: '读取技能作业规程',
        description: '按需读取某项已启用技能的完整作业规程与质量红线（SKILL.md）。',
        parameters: {
          type: 'object',
          properties: {
            skillId: { type: 'string', description: '技能标识（如 docx、humanizer-chinese、grill-me）' }
          },
          required: ['skillId'],
          additionalProperties: false
        },
        execute: async (_id, params: { skillId: string }) => {
          const detail = getSkillDetailForUser(this.appDb, user.tenantId, user.id, String(params.skillId || ''));
          const govDisabled =
            user.role === 'admin'
              ? null
              : new Set(getTenantGovernance(this.appDb, user.tenantId).disabledSkillIds);
          if (!detail || !detail.skill.enabled || (govDisabled && govDisabled.has(detail.skill.id))) {
            return {
              content: [{ type: 'text', text: `未找到或已停用技能规范：${params.skillId}` }],
              details: {},
              isError: true
            };
          }
          if (bot && !isSkillAllowedForBot(bot, detail.skill.slug)) {
            return {
              content: [
                {
                  type: 'text',
                  text: `当前助手已禁用未选技能「${detail.skill.label} (${detail.skill.slug})」，仅可使用其「技能」栏中已勾选的技能。`
                }
              ],
              details: { blockedByPolicy: true, skillId: detail.skill.id },
              isError: true
            };
          }
          const refsNote =
            detail.references && detail.references.length > 0
              ? `\n\n---\n可用配套参考模板（按需调用 \`read_skill_reference(skillId="${detail.skill.slug}", refPath="...")\` 读取）：\n${detail.references.map((r) => `- ${r}`).join('\n')}`
              : '';
          onSkillUsed?.(detail.skill.slug, 'tool_load');
          return {
            content: [{ type: 'text', text: guard.truncateToolText(`${detail.skillMd}${refsNote}`) }],
            details: { skillId: detail.skill.id, references: detail.references || [] }
          };
        }
      });

      // Layer 3 Progressive Disclosure: On-demand Skill Reference Reader
      tools.push({
        name: 'read_skill_reference',
        label: '读取技能参考模板',
        description:
          '按需读取某项已启用技能 references/ 目录下的具体参考模板、范例或细则文档（仅在执行到对应步骤需要时读取）。',
        parameters: {
          type: 'object',
          properties: {
            skillId: { type: 'string', description: '技能标识（如 talent-plan、official-writing、humanizer-chinese）' },
            refPath: { type: 'string', description: '参考资料相对路径（如 培养方案编制.md、templates/公文成稿模板.md、模式清单.md）' }
          },
          required: ['skillId', 'refPath'],
          additionalProperties: false
        },
        execute: async (_id, params: { skillId: string; refPath: string }) => {
          const readRes = readSkillReferenceForUser(
            this.appDb,
            user.tenantId,
            user.id,
            String(params.skillId || ''),
            String(params.refPath || '')
          );
          const govDisabled =
            user.role === 'admin'
              ? null
              : new Set(getTenantGovernance(this.appDb, user.tenantId).disabledSkillIds);
          if (
            !readRes.ok ||
            !readRes.skill.enabled ||
            (govDisabled && govDisabled.has(readRes.skill.id))
          ) {
            return {
              content: [{ type: 'text', text: !readRes.ok ? readRes.error : `该技能已停用：${params.skillId}` }],
              details: { availableReferences: !readRes.ok ? readRes.availableReferences || [] : [] },
              isError: true
            };
          }
          if (bot && !isSkillAllowedForBot(bot, readRes.skill.slug)) {
            return {
              content: [
                {
                  type: 'text',
                  text: `当前助手已禁用未选技能「${readRes.skill.label} (${readRes.skill.slug})」，不可读取其参考模板。`
                }
              ],
              details: { blockedByPolicy: true, skillId: readRes.skill.id },
              isError: true
            };
          }
          onSkillUsed?.(readRes.skill.slug, 'ref_read');
          return {
            content: [{ type: 'text', text: guard.truncateToolText(readRes.content) }],
            details: { skillId: readRes.skill.id, refPath: readRes.refPath }
          };
        }
      });
    }

    // Isolated Chat Attachment Reader Tool (lets AI read full text of large context attachments)
    tools.push({
      name: 'read_chat_attachment',
      label: '读取对话附件全文',
      description:
        '按 attachmentId 读取用户在对话中上传的较长附件正文（支持 offset 分段读取，不影响右侧产出文件列表）。',
      parameters: {
        type: 'object',
        properties: {
          attachmentId: { type: 'string', description: '用户消息中标注的 attachmentId（例如 att_xxx）' },
          offset: { type: 'number', description: '起始字符偏移量，默认 0' },
          limit: { type: 'number', description: '单次读取字符数上限，默认 12000，最大 24000' }
        },
        required: ['attachmentId']
      } as any,
      execute: async (_id, params: { attachmentId: string; offset?: number; limit?: number }) => {
        const row = this.appDb.db
          .prepare(
            'SELECT id, name, ext, size_bytes, extracted_text FROM chat_attachments WHERE id = ? AND tenant_id = ? AND user_id = ?'
          )
          .get(String(params.attachmentId || ''), user.tenantId, user.id) as
          | { id: string; name: string; ext: string; size_bytes: number; extracted_text: string }
          | undefined;
        if (!row) {
          return {
            content: [{ type: 'text', text: `未找到该对话附件：${params.attachmentId}` }],
            details: {},
            isError: true
          };
        }
        const text = row.extracted_text || '';
        const offset = Math.max(0, Math.floor(Number(params.offset || 0)));
        const limit = Math.min(24000, Math.max(500, Math.floor(Number(params.limit || 12000))));
        const slice = text.slice(offset, offset + limit);
        const header = `附件「${row.name}」（共 ${text.length} 字，当前 ${offset}–${offset + slice.length}）：\n\n`;
        return {
          content: [{ type: 'text', text: guard.truncateToolText(header + (slice || '（无更多内容）')) }],
          details: { attachmentId: row.id, totalLength: text.length }
        };
      }
    });

    // Interactive Clarity Card Tool (available to coordinator AND delegated specialists in interactive channels;
    // safely omitted in non-interactive IM / scheduled runs so external channels never hang waiting for a UI click)
    const isInteractiveRoot = rootSourceType !== 'im' && rootSourceType !== 'scheduled';
    if (delegateDepth <= 1 && isInteractiveRoot) {
      tools.push({
        name: 'ask_clarification',
        label: '向用户发起结构化澄清',
        description:
          delegateDepth > 0
            ? '当你在执行委派任务时发现关键前提缺失（且任务简报里尚未给出）需要用户拍板时，可弹出结构化澄清卡片：该卡片会直接呈现在 Telo Bot 与用户的对话中，用户确认后你会自动继续执行。'
            : '当任务存在关键前提缺失或多种路线取舍时，在聊天流里弹出可点选的结构化澄清卡片（支持单选、多选、推荐项与自定义补充输入），等待用户确认后继续执行。',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '澄清卡片标题（简短清晰）' },
            subtitle: { type: 'string', description: '可选一句补充说明' },
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  question: { type: 'string' },
                  multiSelect: { type: 'boolean' },
                  allowCustom: { type: 'boolean' },
                  options: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        value: { type: 'string' },
                        label: { type: 'string' },
                        description: { type: 'string' },
                        recommended: { type: 'boolean' }
                      },
                      required: ['value', 'label']
                    }
                  }
                },
                required: ['id', 'question', 'options']
              }
            }
          },
          required: ['title', 'questions'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: { title: string; subtitle?: string; questions: ClarityQuestionDTO[] },
          signal
        ) => {
          const clarityId = newId('clr');
          const now = new Date().toISOString();
          const normQuestions: ClarityQuestionDTO[] = (Array.isArray(params.questions) ? params.questions : []).map(
            (q, idx) => ({
              id: q.id || `q_${idx + 1}`,
              question: String(q.question || ''),
              multiSelect: Boolean(q.multiSelect),
              allowCustom: q.allowCustom !== false,
              options: Array.isArray(q.options) ? q.options : []
            })
          );
          const claritySrcType: 'messages' | 'chat' = rootSourceType === 'channel' ? 'messages' : 'chat';
          const claritySrcId = sessionId.replace(/^chn:/, '');
          const requestedByBotName = delegateDepth > 0 && bot ? bot.name : undefined;
          this.appDb.db
            .prepare(
              `INSERT INTO clarity_requests (id, tenant_id, user_id, source_type, source_id, title, subtitle, questions_json, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
            )
            .run(
              clarityId,
              user.tenantId,
              user.id,
              claritySrcType,
              claritySrcId,
              String(params.title || '请确认以下关键前提'),
              String(params.subtitle || ''),
              JSON.stringify(normQuestions),
              now
            );

          const anchorOffset = parentGetAssistantTextLength
            ? parentGetAssistantTextLength()
            : getAssistantTextLength
              ? getAssistantTextLength()
              : undefined;
          const clarityDto: ClarityRequestDTO = {
            id: clarityId,
            sourceType: claritySrcType,
            sourceId: claritySrcId,
            title: String(params.title || '请确认以下关键前提'),
            subtitle: params.subtitle || undefined,
            requestedByBotName,
            questions: normQuestions,
            status: 'pending',
            anchorOffset,
            createdAt: now
          };
          emit('clarity_required', clarityDto);

          const result = await guard.runPaused(
            () =>
              new Promise<ResolveClarityRequest>((resolve) => {
                const finish = (res: ResolveClarityRequest) => {
                  this.pendingClarities.delete(clarityId);
                  emit('clarity_resolved', {
                    clarityId,
                    status: res.skipped ? 'skipped' : 'submitted',
                    answers: res.answers || {},
                    customNotes: res.customNotes || {}
                  });
                  resolve(res);
                };
                this.pendingClarities.set(clarityId, { clarity: clarityDto, resolve: finish });
                const abortClarity = () => {
                  if (this.pendingClarities.has(clarityId)) {
                    this.appDb.db
                      .prepare(
                        `UPDATE clarity_requests SET status = 'skipped', resolved_at = ?
                         WHERE id = ? AND status = 'pending'`
                      )
                      .run(new Date().toISOString(), clarityId);
                    finish({ skipped: true });
                  }
                };
                if (signal) {
                  if (signal.aborted) {
                    abortClarity();
                    return;
                  }
                  signal.addEventListener('abort', abortClarity, { once: true });
                }
              })
          );

          const botPrefix = requestedByBotName ? `${requestedByBotName} · ` : '';
          if (result.skipped) {
            const skipNote = `\n\n> **已跳过澄清（${botPrefix}${clarityDto.title}）** · 按推荐默认口径继续执行\n\n`;
            if (onDelegatedClarityResolved) {
              onDelegatedClarityResolved(skipNote, {
                title: clarityDto.title,
                compactSummary: '按推荐默认口径继续执行',
                skipped: true
              });
            } else {
              onClarityResolvedTextNote?.(skipNote);
            }
            return {
              content: [{ type: 'text', text: '用户选择跳过澄清，请按你的推荐默认方案直接推进并标明前提假设。' }],
              details: { clarityId, skipped: true }
            };
          }

          const resolvePickedLabels = (q: (typeof normQuestions)[number]) =>
            (result.answers?.[q.id] || []).map((val) => q.options.find((o) => o.value === val)?.label || val);
          const lines = normQuestions.map((q) => {
            const picked = resolvePickedLabels(q).join('、');
            const note = (result.customNotes?.[q.id] || '').trim();
            const merged = [picked, note ? `补充：${note}` : ''].filter(Boolean).join('；');
            return `- ${q.question} → ${merged || '采用推荐项'}`;
          });
          const compactSummary = normQuestions
            .map((q) => {
              const picked = resolvePickedLabels(q).join('、');
              const note = (result.customNotes?.[q.id] || '').trim().replace(/\s+/g, ' ');
              return [picked, note].filter(Boolean).join('；') || '采用推荐项';
            })
            .join(' ｜ ')
            .replace(/\r?\n+/g, ' ');
          const cleanTitle = clarityDto.title.replace(/\r?\n+/g, ' ');
          const confirmNote = `\n\n> **已确认口径（${botPrefix}${cleanTitle}）**：${compactSummary}\n\n`;
          if (onDelegatedClarityResolved) {
            onDelegatedClarityResolved(confirmNote, {
              title: cleanTitle,
              compactSummary,
              skipped: false
            });
          } else {
            turnConfirmedClarities.push({
              botName: bot?.name || 'Telo Bot',
              title: cleanTitle,
              summary: compactSummary
            });
            onClarityResolvedTextNote?.(confirmNote);
          }
          return {
            content: [{ type: 'text', text: `用户已完成澄清确认：\n${lines.join('\n')}` }],
            details: { clarityId, answers: result.answers, customNotes: result.customNotes }
          };
        }
      });
    }

    // Structured Task Checklist Tool
    if (allowTool('manage_task_checklist')) {
      tools.push({
        name: 'manage_task_checklist',
        label: '更新任务进度清单',
        description: '规划或更新多步骤任务的当前进度项，便于长任务稳定推进不遗漏。',
        parameters: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  step: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'doing', 'done'] }
                },
                required: ['step', 'status']
              }
            }
          },
          required: ['items'],
          additionalProperties: false
        },
        execute: async (_id, params: { items: Array<{ step: string; status: string }> }) => {
          const list = Array.isArray(params.items) ? params.items : [];
          const formatted = list
            .map((it, i) => `${i + 1}. [${it.status === 'done' ? 'x' : it.status === 'doing' ? '-' : ' '}] ${it.step}`)
            .join('\n');
          return {
            content: [{ type: 'text', text: `已更新任务进度清单：\n${formatted}` }],
            details: { items: list }
          };
        }
      });
    }

    // Controlled Multi-Bot Delegation Tool (Coordinator / Authorized Bots only, depth <= 1)
    // v0.11.4: Dynamically queries DB on every call (so bots created/enabled in the same turn are immediately delegatable),
    // auto-enables uninstalled built-in specialists for coordinator, writes visible dispatch + execution records into the
    // specialist DM or expert group channel, and relays specialist clarifications/approvals back to Telo Bot!
    if (allowTool('delegate_to_bot') && bot) {
      const initialCandidates = listBotsForUser(this.appDb, user).filter(
        (b) => b.id !== bot.id && b.roleType !== 'coordinator'
      );
      const canDelegateAny = bot.allowedDelegateBotIds.includes('*');
      const initialAllowed = canDelegateAny
        ? initialCandidates
        : initialCandidates.filter(
            (b) => bot.allowedDelegateBotIds.includes(b.id) || bot.allowedDelegateBotIds.includes(b.slug)
          );

      if (canDelegateAny || initialAllowed.length > 0) {
        const delegateCountByBotId = new Map<string, number>();
        const deliveredByBotId = new Map<string, { files: string[]; exts: Set<string>; summary: string }>();
        let totalDelegationsUsed = 0;
        tools.push({
          name: 'delegate_to_bot',
          label: '委派专职助手执行',
          description: `将子任务委派给指定专职助手独立执行并收回完整结果（同时在该助手私聊或指定专家群内留下完整协作记录；未安装的内置专家会自动启用；同轮新建的助手也可直接委派）。可选助手：${initialAllowed
            .map((t) => `${t.slug}(${t.name}${t.installed && t.enabled ? '' : '·自动启用'})`)
            .join('、')}`,
          parameters: {
            type: 'object',
            properties: {
              targetBot: {
                type: 'string',
                description: '目标助手的 slug、ID 或名称（如 teaching-expert / 教研专家 / reviewer / 新建助手名）'
              },
              task: {
                type: 'string',
                description: '交给该助手的清晰任务说明、已确认的用户口径、背景上下文与期望交付物'
              },
              doneMeans: {
                type: 'string',
                description:
                  '可选但强烈推荐：一句话写清本次任务的验收完成标准（如「产出 课程学分表.xlsx 且脚本核平总学分=145、实践占比>=50%」），系统会在专家完工后按此自动核验并在缺项时自动打回补修'
              },
              channelId: {
                type: 'string',
                description:
                  '可选：若已通过 create_team_group 组建了专家协作群，传入该群 ID 可让多位专家在同一群内接力执行并共享前序专家产出；留空则自动写入该专职助手私聊会话'
              },
              parallel: {
                type: 'boolean',
                description:
                  '可选：默认对无共享群依赖的多个独立子任务自动并行扇出加速；仅在后一项必须等待前一项产出或同一群内顺序接力时设为 false 按序串行'
              }
            },
            required: ['targetBot', 'task'],
            additionalProperties: false
          },
          execute: async (
            _id,
            params: { targetBot: string; task: string; doneMeans?: string; channelId?: string; parallel?: boolean },
            signal
          ) => {
            const shouldRunParallel =
              params.parallel === true || (params.parallel !== false && !params.channelId);
            return guard.runDelegationPaused(() =>
              (shouldRunParallel ? runParallelDelegate : runSerializedDelegate)(async () => {
                if (signal?.aborted) {
                  return {
                    content: [{ type: 'text', text: '本次任务已被取消，未继续派发后续助手。' }],
                    details: { aborted: true },
                    isError: true
                  };
                }
                const targetKey = String(params.targetBot || '').trim();
            const latestBots = listBotsForUser(this.appDb, user).filter(
              (b) => b.id !== bot.id && b.roleType !== 'coordinator'
            );
            const authorizedPool = canDelegateAny
              ? latestBots
              : latestBots.filter(
                  (b) => bot.allowedDelegateBotIds.includes(b.id) || bot.allowedDelegateBotIds.includes(b.slug)
                );

            const matchInPool = (pool: BotDTO[]): BotDTO | undefined => {
              const low = targetKey.toLowerCase();
              return (
                pool.find(
                  (t) =>
                    t.id === targetKey ||
                    t.slug.toLowerCase() === low ||
                    t.name.toLowerCase() === low
                ) || pool.find((t) => t.name.includes(targetKey) || targetKey.includes(t.name))
              );
            };

            const activePool = authorizedPool.filter((b) => b.installed && b.enabled);
            let target = matchInPool(activePool);
            let autoEnabled = false;
            if (!target && canDelegateAny) {
              const inactiveHit = matchInPool(authorizedPool);
              if (inactiveHit) {
                const nowIso = new Date().toISOString();
                this.appDb.db
                  .prepare('UPDATE bots SET installed = 1, enabled = 1, updated_at = ? WHERE id = ? AND tenant_id = ?')
                  .run(nowIso, inactiveHit.id, user.tenantId);
                target = getBotByIdOrSlug(this.appDb, user.tenantId, inactiveHit.id) || {
                  ...inactiveHit,
                  installed: true,
                  enabled: true
                };
                autoEnabled = true;
              }
            }

            if (!target) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `未找到获授权的助手「${targetKey}」。当前可委派助手：${authorizedPool
                      .map((t) => `${t.name}(${t.slug})`)
                      .join('、')}`
                  }
                ],
                details: {},
                isError: true
              };
            }

            const hasCompletedDelegation = delegateTraces.some((t) => t.status === 'done');
            if (hasCompletedDelegation && totalDelegationsUsed >= MAX_TOTAL_DELEGATIONS_PER_TURN) {
              guard.recordEvent('delegation_budget_reached');
              const deliveredList = attachments.length
                ? `已落盘成品：${attachments.map((a) => a.name).join('、')}。`
                : '';
              return {
                content: [
                  {
                    type: 'text',
                    text: `【本轮委派总预算已达上限（${MAX_TOTAL_DELEGATIONS_PER_TURN} 次）】${deliveredList}请立刻基于前序专家已完成的结果与落盘文件向用户整合汇报交付，写清已完成内容与待继续项，不要再派发新助手。`
                  }
                ],
                details: {
                  fuseTriggered: true,
                  reason: 'total_delegation_budget',
                  limit: MAX_TOTAL_DELEGATIONS_PER_TURN
                }
              };
            }
            if (hasCompletedDelegation && guard.getDelegationWallMs() >= guard.config.delegationWallBudgetMs) {
              guard.recordEvent('delegation_wall_budget_reached');
              const deliveredList = attachments.length
                ? `已落盘成品：${attachments.map((a) => a.name).join('、')}。`
                : '';
              return {
                content: [
                  {
                    type: 'text',
                    text: `【多助手协同耗时已达安全收敛点（${Math.round(guard.getDelegationWallMs() / 1000)}s）】${deliveredList}为避免长任务超时中断，请立刻汇总现有专家成果与成品清单向用户交付，并注明可分步续做的后续项，不要再发起新的委派。`
                  }
                ],
                details: {
                  fuseTriggered: true,
                  reason: 'delegation_wall_budget',
                  elapsedMs: guard.getDelegationWallMs()
                }
              };
            }

            const sameBotUsed = delegateCountByBotId.get(target.id) || 0;
            if (sameBotUsed >= MAX_SAME_BOT_DELEGATIONS_PER_TURN) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `单轮委派「${target.name}」已达上限（${MAX_SAME_BOT_DELEGATIONS_PER_TURN} 次）。请直接基于已有产物整合交付，或向用户说明剩余待确认项，不要继续重复派发同一助手。`
                  }
                ],
                details: {
                  fuseTriggered: true,
                  targetBot: target.slug,
                  limit: MAX_SAME_BOT_DELEGATIONS_PER_TURN
                },
                isError: true
              };
            }
            const prevDelivered = deliveredByBotId.get(target.id);
            if (prevDelivered && prevDelivered.files.length > 0) {
              const reqText = `${String(params.task || '')} ${String(params.doneMeans || '')}`.toLowerCase();
              const requestedOfficeExts = Array.from(
                new Set(
                  (reqText.match(/\.(docx|xlsx|pptx|pdf)\b/g) || []).map((e) => e.slice(1))
                )
              );
              const missingRequestedExt = requestedOfficeExts.some((ext) => !prevDelivered.exts.has(ext));
              if (!missingRequestedExt) {
                return {
                  content: [
                    {
                      type: 'text',
                      text: `【已复用本轮既有成品 · 无需重复派发】「${target.name}」本轮已完成执行并落盘文件：${prevDelivered.files.join('、')}（系统先前已完成自动验收）。请立刻基于上述既有文件与前置结论向用户整合汇报交付，不要重复派发同一助手。`
                    }
                  ],
                  details: {
                    fuseTriggered: true,
                    reason: 'already_delivered',
                    targetBot: target.slug,
                    deliveredFiles: prevDelivered.files
                  }
                };
              }
            }
            delegateCountByBotId.set(target.id, sameBotUsed + 1);
            totalDelegationsUsed += 1;

            const targetProjectId = projectId || target.defaultProjectId || null;
            const targetKbIds = Array.from(new Set([...selectedKbIds, ...target.kbIds]));
            const targetModel = target.model || fallbackModelId;
            const targetThinking: ThinkingLevel =
              target.thinkingLevel && target.thinkingLevel !== 'default' ? target.thinkingLevel : fallbackThinking;

            // Resolve or ensure the visible target channel (either the requested expert group or the specialist's DM)
            let targetChannelId = '';
            let targetChannelName = target.name;
            let targetChannelKind: 'dm' | 'group' = 'dm';
            let targetGroupSummary = '';
            const requestedChannelId = String(params.channelId || '').trim();
            if (requestedChannelId) {
              const chRow = this.appDb.db
                .prepare(
                  `SELECT id, kind, name, member_bot_ids_json, project_id, group_summary
                   FROM chat_channels
                   WHERE id = ? AND tenant_id = ? AND user_id = ?
                   LIMIT 1`
                )
                .get(requestedChannelId, user.tenantId, user.id) as
                | {
                    id: string;
                    kind: string;
                    name: string;
                    member_bot_ids_json: string;
                    project_id: string | null;
                    group_summary: string;
                  }
                | undefined;
              if (chRow) {
                targetChannelId = chRow.id;
                targetChannelName = chRow.name;
                targetChannelKind = chRow.kind === 'group' ? 'group' : 'dm';
                targetGroupSummary = chRow.group_summary || '';
                let memberIds: string[] = [];
                try {
                  const parsed = JSON.parse(chRow.member_bot_ids_json || '[]');
                  if (Array.isArray(parsed)) memberIds = parsed.map(String);
                } catch {
                  memberIds = [];
                }
                const needsMemberAdd = targetChannelKind === 'group' && !memberIds.includes(target.id);
                const needsCoordinatorAdd =
                  targetChannelKind === 'group' && bot.roleType === 'coordinator' && !memberIds.includes(bot.id);
                const needsProjectBind = !chRow.project_id && Boolean(targetProjectId);
                if (needsMemberAdd || needsCoordinatorAdd || needsProjectBind) {
                  let nextMembers = [...memberIds];
                  if (needsCoordinatorAdd) nextMembers = [bot.id, ...nextMembers];
                  if (needsMemberAdd && !nextMembers.includes(target.id)) nextMembers.push(target.id);
                  const nextProj = chRow.project_id || targetProjectId || null;
                  this.appDb.db
                    .prepare(
                      'UPDATE chat_channels SET member_bot_ids_json = ?, project_id = ?, updated_at = ? WHERE id = ?'
                    )
                    .run(JSON.stringify(nextMembers), nextProj, new Date().toISOString(), chRow.id);
                }
              }
            }
            if (!targetChannelId) {
              const dm = ensureBotDmChannel(this.appDb, user, target, targetProjectId);
              targetChannelId = dm.channelId;
              targetChannelName = dm.channelName;
              targetChannelKind = 'dm';
            }

            // Build compact Structured Handoff Packet from prior group turns BEFORE logging the new dispatch
            let priorChannelContext = '';
            if (targetChannelKind === 'group' && targetChannelId) {
              const prevRows = this.appDb.db
                .prepare(
                  `SELECT sender_type, sender_name, content, attachments_json
                   FROM channel_messages
                   WHERE channel_id = ? AND parent_message_id IS NULL AND sender_type IN ('user', 'bot')
                   ORDER BY created_at DESC
                   LIMIT 6`
                )
                .all(targetChannelId) as Array<{
                sender_type: string;
                sender_name: string;
                content: string;
                attachments_json?: string;
              }>;
              if (prevRows.length > 0) {
                prevRows.reverse();
                const handoffItems = prevRows.map((r) => {
                  let attNames: string[] = [];
                  try {
                    const parsed = JSON.parse(r.attachments_json || '[]') as Array<{ name?: string }>;
                    if (Array.isArray(parsed)) attNames = parsed.map((a) => String(a?.name || '')).filter(Boolean);
                  } catch {
                    attNames = [];
                  }
                  const attLine = attNames.length > 0 ? `\n产出文件：${attNames.join('、')}` : '';
                  const summaryBody = String(r.content || '').trim().slice(0, 1200);
                  return `### [${r.sender_name}]${attLine}\n${summaryBody}`;
                });
                priorChannelContext = `## 结构化协作交接包（专家群「${targetChannelName}」上游产出，请直接衔接推进）\n\n${handoffItems.join('\n\n')}`;
              }
            }

            // Provide live project file roster to delegated specialist so Expert #2 sees exact files produced by Expert #1
            let liveProjectFilesContext = '';
            if (targetProjectId) {
              const latestFiles = listProjectFilesForUser(this.appDb, user.tenantId, user.id, targetProjectId);
              if (latestFiles.length > 0) {
                liveProjectFilesContext =
                  `## 当前项目目录已有文件（共 ${latestFiles.length} 份，可直接用 read_project_file 或 run_project_script 读取衔接）\n` +
                  latestFiles
                    .slice(0, 30)
                    .map((f) => `- ${f.name}（${f.ext}，${f.sizeBytes} 字节，更新于 ${f.updatedAt.slice(0, 16)}）`)
                    .join('\n');
              }
            }

            // Avoid duplicate echo only if somehow dispatching inside the exact same active channel
            const isSameParentChannel =
              sourceType === 'channel' && Boolean(targetChannelId) && sessionId.startsWith(`chn:${targetChannelId}:`);
            const taskText = String(params.task || '').trim();
            if (targetChannelId && !isSameParentChannel) {
              const dispatchNow = new Date().toISOString();
              this.appDb.db
                .prepare(
                  `INSERT INTO channel_messages (
                    id, tenant_id, user_id, channel_id, parent_message_id,
                    sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
                    content, created_at
                  ) VALUES (?, ?, ?, ?, NULL, 'bot', ?, ?, ?, ?, ?, ?)`
                )
                .run(
                  newId('cmsg'),
                  user.tenantId,
                  user.id,
                  targetChannelId,
                  bot.name,
                  bot.id,
                  bot.avatarStyle,
                  bot.avatarText,
                  `【任务派发 · @${target.name}】\n${taskText}`,
                  dispatchNow
                );
              const dispatchPreview = `${bot.name} 派活给 ${target.name}：${taskText
                .replace(/[#>*`\s]+/g, ' ')
                .trim()
                .slice(0, 44)}`;
              this.appDb.db
                .prepare(
                  'UPDATE chat_channels SET last_message_preview = ?, last_message_at = ?, updated_at = ? WHERE id = ?'
                )
                .run(dispatchPreview, dispatchNow, dispatchNow, targetChannelId);
            }
            emit('workspace_updated', {
              scopes: autoEnabled ? ['bots', 'channels'] : ['channels'],
              action: 'delegate_dispatched',
              botId: target.id,
              channelId: targetChannelId
            });

            const subStart = Date.now();
            const subSessionId = newId('sub');
            emit('delegate_start', {
              botId: target.id,
              botName: target.name,
              avatarStyle: target.avatarStyle,
              task: taskText.slice(0, 140),
              channelId: targetChannelId,
              channelName: targetChannelName
            });

            const subContextParts: string[] = [
              `## 委派任务上下文\n你正在执行由空间总管「${bot.name}」代用户派发的任务${
                targetChannelKind === 'group' ? `（协作群「${targetChannelName}」）` : ''
              }。请聚焦本岗位专业执行，产出完整可直接交付的成果与项目文件。` +
                (isInteractiveRoot
                  ? '\n如果遇到简报中未明确、且会直接影响成品方向的关键专业前提，可调用 ask_clarification 发起结构化确认（卡片会自动呈现在 Telo Bot 对话中，用户确认后你会立刻继续推进）；若简报已给出明确前提则直接执行，不要重复发问。'
                  : '\n当前处于非交互式外部消息/定时通道，如信息不完整请基于合理默认假设直接推进并在文中标明【待补充】。')
            ];
            const doneMeansText = String(params.doneMeans || '').trim();
            if (doneMeansText) {
              subContextParts.push(`## 总管验收标准（done-means，完工前必须逐项自检满足）\n${doneMeansText}`);
            }
            if (liveProjectFilesContext) {
              subContextParts.push(liveProjectFilesContext);
            }
            if (turnAttachmentContext) {
              subContextParts.push(turnAttachmentContext);
            }
            if (priorChannelContext) {
              subContextParts.push(priorChannelContext);
            }
            if (turnConfirmedClarities.length > 0) {
              const clarityLines = turnConfirmedClarities
                .map((c) => `- 【${c.botName} 已向用户确认 · ${c.title}】：${c.summary}`)
                .join('\n');
              subContextParts.push(
                `## 本轮用户已确认口径（严禁再次弹窗向用户重复询问相同或已覆盖问题）\n${clarityLines}`
              );
            }

            try {
              const subOutcome = await this.runSessionTurn({
                user,
                sessionId: subSessionId,
                projectId: targetProjectId,
                selectedExpertId: null,
                selectedKbIds: targetKbIds,
                mode,
                permission: isInteractiveRoot ? permission : permission === 'ask' ? 'accept-edits' : permission,
                modelId: targetModel,
                thinkingLevel: targetThinking,
                history: [],
                userContent: taskText,
                emit: (evName, evData) => {
                  if (
                    evName === 'project_files_changed' ||
                    evName === 'workspace_updated' ||
                    evName === 'browser_updated' ||
                    evName === 'clarity_required' ||
                    evName === 'clarity_resolved' ||
                    evName === 'approval_required' ||
                    evName === 'approval_resolved'
                  ) {
                    emit(evName, evData);
                  }
                  if (evName === 'tool_start') {
                    const stepLabel = String((evData as { summary?: string })?.summary || '执行工具中…');
                    emit('delegate_progress', {
                      botId: target!.id,
                      botName: target!.name,
                      channelId: targetChannelId,
                      step: stepLabel
                    });
                  } else if (evName === 'clarity_required') {
                    emit('delegate_progress', {
                      botId: target!.id,
                      botName: target!.name,
                      channelId: targetChannelId,
                      step: '等待你在下方澄清卡片中确认…'
                    });
                  } else if (evName === 'clarity_resolved') {
                    emit('delegate_progress', {
                      botId: target!.id,
                      botName: target!.name,
                      channelId: targetChannelId,
                      step: '已收到确认，继续执行中…'
                    });
                  } else if (evName === 'approval_required') {
                    emit('delegate_progress', {
                      botId: target!.id,
                      botName: target!.name,
                      channelId: targetChannelId,
                      step: '等待你确认操作权限…'
                    });
                  } else if (evName === 'approval_resolved') {
                    emit('delegate_progress', {
                      botId: target!.id,
                      botName: target!.name,
                      channelId: targetChannelId,
                      step: '已收到权限确认，继续执行中…'
                    });
                  }
                },
                bot: target,
                sourceType: 'delegate',
                rootSourceType,
                channelId: targetChannelId || null,
                sourceTitle: `${bot.name} → ${target.name}`,
                extraContextBlock: subContextParts.join('\n\n'),
                delegateDepth: delegateDepth + 1,
                parentSessionId: sessionId,
                parentSignal: signal,
                parentGetAssistantTextLength: getAssistantTextLength,
                onBeforeFinalizeRework: (snapshot) => {
                  const escapedName = target!.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                  const previewClean = snapshot.content
                    .replace(new RegExp(`^(?:(?:\\[${escapedName}\\]|【${escapedName}】)[：:\\s]*)+`), '')
                    .trimStart();
                  const subToolErrors = snapshot.toolEvents.filter((t) => t.status === 'error').length;
                  const wasUserRejected = snapshot.toolEvents.some((t) => t.status === 'rejected');
                  if (signal?.aborted || wasUserRejected) return null;
                  const qaCheck = assessDelegationQuality({
                    targetBot: target!,
                    taskText,
                    doneMeans: doneMeansText,
                    replyContent: previewClean,
                    attachments: snapshot.attachments,
                    validatorReport: snapshot.validatorReport,
                    toolErrorCount: subToolErrors,
                    toolEvents: snapshot.toolEvents
                  });
                  if (qaCheck.passed) return null;
                  guard.recordEvent(`auto_rework:${target!.slug}`);
                  emit('delegate_progress', {
                    botId: target!.id,
                    botName: target!.name,
                    channelId: targetChannelId,
                    step: `自动验收发现 ${qaCheck.issues.length} 处缺项，正在复用上下文直接补修…`
                  });
                  return {
                    reworkPrompt: qaCheck.reworkPrompt,
                    eventTag: `auto_rework:${target!.slug}`,
                    progressStep: `补修中：${qaCheck.issues[0] || '补齐缺项交付物'}`
                  };
                },
                onDelegatedClarityResolved: (note, meta) => {
                  if (!meta.skipped) {
                    turnConfirmedClarities.push({
                      botName: target!.name,
                      title: meta.title,
                      summary: meta.compactSummary
                    });
                    if (targetProjectId) {
                      try {
                        upsertProjectContextEntries(this.appDb, user.tenantId, user.id, targetProjectId, {
                          section: 'premises',
                          entries: [`${meta.title}：${meta.compactSummary}`],
                          updaterName: target!.name,
                          sourceType: artifactSourceMeta.sourceType,
                          sourceId: artifactSourceMeta.sourceId,
                          sourceTitle: artifactSourceMeta.sourceTitle
                        });
                        emit('project_files_changed', { projectId: targetProjectId, fileName: 'project-context.md' });
                      } catch {
                        // non-fatal best-effort sync
                      }
                    }
                  }
                  onClarityResolvedTextNote?.(note);
                  if (targetChannelId && !isSameParentChannel) {
                    const noteAt = new Date().toISOString();
                    this.appDb.db
                      .prepare(
                        `INSERT INTO channel_messages (
                          id, tenant_id, user_id, channel_id, parent_message_id,
                          sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
                          content, created_at
                        ) VALUES (?, ?, ?, ?, NULL, 'system', '系统', NULL, 'bot-blue', '确', ?, ?)`
                      )
                      .run(
                        newId('cmsg'),
                        user.tenantId,
                        user.id,
                        targetChannelId,
                        meta.skipped
                          ? `用户在 ${bot.name} 对话中跳过了「${meta.title}」确认，由 ${target!.name} 按默认方案继续推进。`
                          : `用户在 ${bot.name} 对话中已确认「${meta.title}」：${meta.compactSummary}`,
                        noteAt
                      );
                  }
                }
              });

              const finalSubOutcome = subOutcome;
              const reworkCount = finalSubOutcome.reworkCount || 0;
              const cleanSubContent = finalSubOutcome.content
                .replace(
                  new RegExp(`^(?:(?:\\[${target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]|【${target.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}】)[：:\\s]*)+`),
                  ''
                )
                .trimStart();

              const durationMs = Date.now() - subStart;

              // Persist specialist's real execution message & deliverables into its DM / expert group channel
              if (targetChannelId && !isSameParentChannel) {
                const replyNow = new Date().toISOString();
                this.appDb.db
                  .prepare(
                    `INSERT INTO channel_messages (
                      id, tenant_id, user_id, channel_id, parent_message_id,
                      sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
                      content, thinking, model, duration_ms, tool_events_json,
                      delegate_traces_json, attachments_json, token_stats_json, wiki_notices_json, run_id, task_session_id, created_at
                    ) VALUES (?, ?, ?, ?, NULL, 'bot', ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, '[]', ?, NULL, ?)`
                  )
                  .run(
                    newId('cmsg'),
                    user.tenantId,
                    user.id,
                    targetChannelId,
                    target.name,
                    target.id,
                    target.avatarStyle,
                    target.avatarText,
                    cleanSubContent || '',
                    finalSubOutcome.thinking || '',
                    finalSubOutcome.model || '',
                    durationMs,
                    JSON.stringify(finalSubOutcome.toolEvents),
                    JSON.stringify(finalSubOutcome.attachments),
                    JSON.stringify(finalSubOutcome.tokenStats),
                    finalSubOutcome.runId,
                    replyNow
                  );
                const replyPreview = `${target.name}：${cleanSubContent
                  .replace(/[#>*`\s]+/g, ' ')
                  .trim()
                  .slice(0, 48)}`;
                const nextGroupSummary =
                  targetChannelKind === 'group'
                    ? `${targetGroupSummary ? `${targetGroupSummary.slice(-600)}\n` : ''}- [${target.name}] ${cleanSubContent
                        .replace(/\s+/g, ' ')
                        .trim()
                        .slice(0, 140)}${
                        finalSubOutcome.attachments.length > 0
                          ? `（产出：${finalSubOutcome.attachments.map((a) => a.name).join('、')}）`
                          : ''
                      }`
                    : targetGroupSummary;
                this.appDb.db
                  .prepare(
                    `UPDATE chat_channels
                     SET last_message_preview = ?, last_message_at = ?, group_summary = ?, updated_at = ?
                     WHERE id = ?`
                  )
                  .run(replyPreview, replyNow, nextGroupSummary, replyNow, targetChannelId);
                emit('workspace_updated', {
                  scopes: ['channels'],
                  action: 'delegate_completed',
                  botId: target.id,
                  channelId: targetChannelId
                });
              }

              const trace: DelegateTraceItemDTO = {
                runId: finalSubOutcome.runId,
                botId: target.id,
                botName: target.name,
                avatarStyle: target.avatarStyle,
                task: taskText.slice(0, 140),
                status: 'done',
                durationMs,
                summary: cleanSubContent
                  .replace(/\*\*(.+?)\*\*/g, '$1')
                  .replace(/`([^`]+)`/g, '$1')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 180),
                validatorStatus: reworkCount > 0
                  ? 'repaired'
                  : finalSubOutcome.validatorReport
                    ? finalSubOutcome.validatorReport.includes('通过')
                      ? 'passed'
                      : 'warn'
                    : 'none',
                ...(reworkCount > 0 ? { reworkCount } : {}),
                channelId: targetChannelId || undefined,
                channelName: targetChannelName || undefined
              };
              delegateTraces.push(trace);
              for (const att of finalSubOutcome.attachments) {
                upsertAttachment(att);
              }
              if (finalSubOutcome.attachments.length > 0) {
                const prevEntry = deliveredByBotId.get(target.id);
                const mergedFiles = Array.from(
                  new Set([...(prevEntry?.files || []), ...finalSubOutcome.attachments.map((a) => a.name)])
                );
                const mergedExts = new Set<string>(prevEntry?.exts || []);
                for (const fname of mergedFiles) {
                  const extM = fname.toLowerCase().match(/\.([a-z0-9]+)$/);
                  if (extM) mergedExts.add(extM[1]!);
                }
                deliveredByBotId.set(target.id, {
                  files: mergedFiles,
                  exts: mergedExts,
                  summary: trace.summary
                });
              }
              emit('delegate_end', trace);
              guard.recordEvent(`已委派：${target.name}${reworkCount > 0 ? '（自动补修通过）' : ''}`);

              const attHint =
                finalSubOutcome.attachments.length > 0
                  ? `\n\n交付文件：${finalSubOutcome.attachments.map((a) => a.name).join('、')}`
                  : '';
              const reworkHint = reworkCount > 0 ? '\n\n自动验收记录：首轮存在缺项，已自动打回补修并完成闭环。' : '';
              const valHint = finalSubOutcome.validatorReport ? `\n\n自动质检记录：${finalSubOutcome.validatorReport}` : '';
              const chanHint = targetChannelId
                ? `\n\n协作记录已同步至${targetChannelKind === 'group' ? '专家群' : '私聊'}「${targetChannelName}」（channelId: \`${targetChannelId}\`）`
                : '';
              const convergenceHint =
                finalSubOutcome.attachments.length > 0
                  ? '\n\n（交付提示：该专家已落盘上述成品文件；若已满足用户核心要求，请直接基于现有成果整合汇报，不要重复委派同一专家，也无需再转交其他助手做额外润色/复核。）'
                  : '';
              return {
                content: [
                  {
                    type: 'text',
                    text: `【${target.name} 已完成委派任务（耗时 ${durationMs < 100 ? '<0.1s' : `${(durationMs / 1000).toFixed(1)}s`}）】\n${cleanSubContent}${attHint}${reworkHint}${valHint}${chanHint}${convergenceHint}`
                  }
                ],
                details: { trace, channelId: targetChannelId, channelName: targetChannelName, reworkCount }
              };
            } catch (err) {
              const durationMs = Date.now() - subStart;
              const errMsg = err instanceof Error ? err.message : String(err);
              if (targetChannelId && !isSameParentChannel) {
                const errNow = new Date().toISOString();
                this.appDb.db
                  .prepare(
                    `INSERT INTO channel_messages (
                      id, tenant_id, user_id, channel_id, parent_message_id,
                      sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
                      content, created_at
                    ) VALUES (?, ?, ?, ?, NULL, 'system', '系统', NULL, 'bot-blue', '警', ?, ?)`
                  )
                  .run(
                    newId('cmsg'),
                    user.tenantId,
                    user.id,
                    targetChannelId,
                    `${target.name} 执行本次委派任务时遇到异常：${errMsg}`,
                    errNow
                  );
                this.appDb.db
                  .prepare(
                    'UPDATE chat_channels SET last_message_preview = ?, last_message_at = ?, updated_at = ? WHERE id = ?'
                  )
                  .run(`${target.name} 执行遇到异常`, errNow, errNow, targetChannelId);
                emit('workspace_updated', { scopes: ['channels'], action: 'delegate_failed', channelId: targetChannelId });
              }
              const trace: DelegateTraceItemDTO = {
                runId: newId('run'),
                botId: target.id,
                botName: target.name,
                avatarStyle: target.avatarStyle,
                task: taskText.slice(0, 140),
                status: 'error',
                durationMs,
                summary: errMsg,
                channelId: targetChannelId || undefined,
                channelName: targetChannelName || undefined
              };
              delegateTraces.push(trace);
              emit('delegate_end', trace);
              return {
                content: [{ type: 'text', text: `委派给 ${target.name} 执行失败：${errMsg}` }],
                details: { trace, channelId: targetChannelId },
                isError: true
              };
            }
              })
            );
          }
        });
      }
    }

    // v0.8.0 / v0.10.0: Telo Chief Workspace Tools + Cross-Bot Personal & Job Experience Memory Tools
    const chiefTools = buildTeloChiefTools({
      appDb: this.appDb,
      user,
      sessionId,
      sourceType,
      sourceTitle,
      defaultProjectId: projectId,
      emit,
      guard,
      activeBot: bot || null,
      allowTool: (toolName) => {
        if (!bot) return false;
        if (toolName === 'search_personal_memory') {
          return bot.roleType === 'coordinator' || bot.toolIds.includes(toolName);
        }
        if (delegateDepth > 0) return false;
        if (bot.roleType === 'coordinator') return true;
        return bot.toolIds.includes(toolName);
      }
    });
    tools.push(...chiefTools);

    const pluginTools = buildPluginWorkspaceTools(this.appDb, user, projectId, emit).filter(
      (t) => !bot || bot.roleType === 'coordinator' || allowTool(t.name)
    );
    // v0.10.0: All bots and sessions inherit all enabled MCP connector tools automatically
    const connectorTools = buildConnectorToolsForUser(this.appDb, user.tenantId, user.id, bot?.mcpPolicy);
    const mergeUniqueTools = (list: AgentTool<any>[]): AgentTool<any>[] => {
      const seen = new Set<string>();
      const out: AgentTool<any>[] = [];
      for (const t of list) {
        if (!seen.has(t.name)) {
          seen.add(t.name);
          out.push(t);
        }
      }
      return out;
    };
    if (!projectId) return mergeUniqueTools([...tools, ...pluginTools, ...connectorTools]);

    // Pi Native File Tool #1: ls
    if (allowTool('list_project_files')) {
      tools.push({
        name: 'list_project_files',
        label: '查看项目文件列表',
        description: 'Pi 原生 ls：列出当前项目文件夹下的全部文件名称、类型与大小',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
        execute: async () => {
          const files = listProjectFilesForUser(this.appDb, user.tenantId, user.id, projectId);
          const text = files.length
            ? files.map((f) => `- ${f.name} (${f.ext}, ${f.sizeBytes} bytes, 更新于 ${f.updatedAt.slice(0, 16)})`).join('\n')
            : '当前项目文件夹内暂无文件。';
          return { content: [{ type: 'text', text }], details: { count: files.length } };
        }
      });
    }

    // Pi Native File Tool #2: find
    if (allowTool('find_project_files')) {
      tools.push({
        name: 'find_project_files',
        label: '按文件名查找项目文件',
        description: 'Pi 原生 find：按通配符（如 *.md、*教案*）或扩展名查找当前项目内文件。',
        parameters: {
          type: 'object',
          properties: {
            pattern: { type: 'string', description: '文件名关键词或通配符，如 *.csv、*培养方案*' }
          },
          required: ['pattern'],
          additionalProperties: false
        },
        execute: async (_id, params: { pattern: string }) => {
          const files = listProjectFilesForUser(this.appDb, user.tenantId, user.id, projectId);
          const pat = String(params.pattern || '*').trim();
          const re = globToRegExp(pat.includes('*') || pat.includes('?') ? pat : `*${pat}*`);
          const matched = files.filter((f) => re.test(f.name));
          const text = matched.length
            ? matched.map((f) => `- ${f.name} (${f.ext}, ${f.sizeBytes} bytes)`).join('\n')
            : `未找到匹配「${pat}」的项目文件。`;
          return { content: [{ type: 'text', text }], details: { count: matched.length } };
        }
      });
    }

    // Pi Native File Tool #3: read (with startLine / endLine pagination!)
    if (allowTool('read_project_file')) {
      tools.push({
        name: 'read_project_file',
        label: '读取项目文件内容',
        description:
          'Pi 原生 read：读取项目内文本/Markdown/CSV 以及 Word(.docx/.doc)、Excel(.xlsx/.xls)、PPT(.pptx/.ppt)、PDF 文件的可读正文与表格内容，大文件可指定 startLine 与 endLine 分段阅读。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '项目内文件名（如 项目说明.md）' },
            startLine: { type: 'number', description: '可选：起始行号（从 1 开始）' },
            endLine: { type: 'number', description: '可选：结束行号（含）' }
          },
          required: ['name'],
          additionalProperties: false
        },
        execute: async (_id, params: { name: string; startLine?: number; endLine?: number }) => {
          const res = await readProjectFileReadableTextForUser(
            this.appDb,
            user.tenantId,
            user.id,
            projectId,
            params.name
          );
          if (!res) {
            return {
              content: [{ type: 'text', text: `未找到文件「${params.name}」` }],
              details: {},
              isError: true
            };
          }
          const lines = res.content.split(/\r?\n/);
          const s = Math.max(1, Math.floor(params.startLine || 1));
          const e = Math.min(lines.length, Math.floor(params.endLine || lines.length));
          const sliced =
            params.startLine || params.endLine
              ? lines
                  .slice(s - 1, e)
                  .map((l, idx) => `${s + idx}: ${l}`)
                  .join('\n')
              : res.content;
          const header =
            params.startLine || params.endLine ? `（显示第 ${s}-${e} 行，共 ${lines.length} 行）\n` : '';
          return {
            content: [{ type: 'text', text: guard.truncateToolText(header + sliced) }],
            details: { file: res.file, totalLines: lines.length }
          };
        }
      });
    }

    // Pi Native File Tool #4: grep (content search with exact line numbers)
    if (allowTool('search_project_files') && !pluginTools.some((t) => t.name === 'search_project_files')) {
      tools.push({
        name: 'search_project_files',
        label: '全文检索项目文件',
        description: 'Pi 原生 grep：按关键词或正则跨文件检索当前项目目录，返回命中的文件名与精确行号。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索关键词或正则表达式' },
            isRegex: { type: 'boolean', description: '是否按正则表达式匹配，默认 false' }
          },
          required: ['query'],
          additionalProperties: false
        },
        execute: async (_id, params: { query: string; isRegex?: boolean }) => {
          const q = String(params.query || '').trim();
          if (!q) {
            return { content: [{ type: 'text', text: '检索关键词不能为空' }], details: {}, isError: true };
          }
          let re: RegExp;
          try {
            re = params.isRegex ? new RegExp(q, 'i') : new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
          } catch {
            return { content: [{ type: 'text', text: `正则表达式无效：${q}` }], details: {}, isError: true };
          }
          const files = listProjectFilesForUser(this.appDb, user.tenantId, user.id, projectId);
          const hits: string[] = [];
          for (const f of files) {
            if (!['MD', 'TXT', 'CSV', 'JSON', 'YAML', 'YML', 'HTML', 'PY', 'TS', 'JS'].includes(f.ext)) continue;
            const loaded = readProjectTextFileForUser(this.appDb, user.tenantId, user.id, projectId, f.name);
            if (!loaded) continue;
            const lines = loaded.content.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (re.test(lines[i]!)) {
                hits.push(`${f.name}:${i + 1}: ${lines[i]!.trim().slice(0, 140)}`);
                if (hits.length >= 40) break;
              }
            }
            if (hits.length >= 40) break;
          }
          return {
            content: [
              {
                type: 'text',
                text: hits.length > 0 ? `共命中 ${hits.length} 处：\n${hits.join('\n')}` : `未在项目文件中检索到「${q}」。`
              }
            ],
            details: { hitCount: hits.length }
          };
        }
      });
    }

    // Pi Native File Tool #5: write
    if (allowTool('write_project_file')) {
      tools.push({
        name: 'write_project_file',
        label: '写入项目文件',
        description: 'Pi 原生 write：在当前项目文件夹内新建或覆写文本 / Markdown / CSV 文件（写前自动保存历史快照）。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '目标文件名（仅限当前项目内，如 方案草稿.md）' },
            content: { type: 'string', description: '要写入的完整正文内容' }
          },
          required: ['name', 'content'],
          additionalProperties: false
        },
        execute: async (_id, params: { name: string; content: string }) => {
          const saved = upsertProjectFileForUser(
            this.appDb,
            user.tenantId,
            user.id,
            projectId,
            params.name,
            Buffer.from(String(params.content ?? ''), 'utf8'),
            undefined,
            `${bot?.name || 'Telo'} 写入修订`,
            artifactSourceMeta
          );
          upsertAttachment({ fileId: saved.id, projectId, name: saved.name, ext: saved.ext, sizeBytes: saved.sizeBytes });
          emit('project_files_changed', { projectId });
          return {
            content: [{ type: 'text', text: `已写入项目文件「${saved.name}」（${saved.sizeBytes} 字节）` }],
            details: { file: saved }
          };
        }
      });
    }

    // Pi Native File Tool #6: edit (surgical search & replace)
    if (allowTool('edit_project_file')) {
      tools.push({
        name: 'edit_project_file',
        label: '精准局部改稿',
        description: 'Pi 原生 edit：对已有项目文件做精确片段替换，不重写整篇文档（改前自动存快照）。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '项目内文件名' },
            target: { type: 'string', description: '原文中需要替换的精确片段' },
            replacement: { type: 'string', description: '替换后的新片段' }
          },
          required: ['name', 'target', 'replacement'],
          additionalProperties: false
        },
        execute: async (_id, params: { name: string; target: string; replacement: string }) => {
          const res = readProjectTextFileForUser(this.appDb, user.tenantId, user.id, projectId, params.name);
          if (!res) {
            return { content: [{ type: 'text', text: `未找到文件「${params.name}」` }], details: {}, isError: true };
          }
          if (!params.target || !res.content.includes(params.target)) {
            return {
              content: [{ type: 'text', text: `文件「${params.name}」中未找到精确匹配的原片段，请先用 read_project_file 核对原文。` }],
              details: {},
              isError: true
            };
          }
          const updatedText = res.content.replace(params.target, params.replacement);
          const saved = upsertProjectFileForUser(
            this.appDb,
            user.tenantId,
            user.id,
            projectId,
            params.name,
            Buffer.from(updatedText, 'utf8'),
            undefined,
            `${bot?.name || 'Telo'} 局部精准改稿`,
            artifactSourceMeta
          );
          upsertAttachment({ fileId: saved.id, projectId, name: saved.name, ext: saved.ext, sizeBytes: saved.sizeBytes });
          emit('project_files_changed', { projectId });
          return {
            content: [{ type: 'text', text: `已完成「${saved.name}」精准局部改稿（已留存改前快照）` }],
            details: { file: saved }
          };
        }
      });
    }

    // Safe Campus Tool: rename (move without silent deletion)
    if (allowTool('rename_project_file')) {
      tools.push({
        name: 'rename_project_file',
        label: '安全重命名文件',
        description: '规范重命名当前项目内的文件（只移不删，绝不丢失原件）。',
        parameters: {
          type: 'object',
          properties: {
            oldName: { type: 'string', description: '原文件名' },
            newName: { type: 'string', description: '新文件名' }
          },
          required: ['oldName', 'newName'],
          additionalProperties: false
        },
        execute: async (_id, params: { oldName: string; newName: string }) => {
          try {
            const moved = renameProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              params.oldName,
              params.newName
            );
            const oldIdx = attachments.findIndex((a) => a.name === params.oldName);
            if (oldIdx >= 0) attachments.splice(oldIdx, 1);
            upsertAttachment({
              fileId: moved.id,
              projectId,
              name: moved.name,
              ext: moved.ext,
              sizeBytes: moved.sizeBytes
            });
            emit('project_files_changed', { projectId });
            return {
              content: [{ type: 'text', text: `已安全重命名：「${params.oldName}」→「${moved.name}」` }],
              details: { file: moved }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? err.message : '重命名失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    // Safe Campus Tool: Professional OpenXML Office Document Export (.docx via docx / .xlsx via exceljs)
    if (allowTool('export_office_document')) {
      tools.push({
        name: 'export_office_document',
        label: '导出 Word / Excel 成品',
        description:
          '生成专业级 .docx 或 .xlsx 成品到当前项目：docx 支持封面、目录、页眉页脚、自适应列宽真 Word 表格、本地插图与「基于项目内已有 .docx 模板套版保留红头/页眉」；xlsx 支持多 Sheet、真实 Excel 公式（单元格以 "=" 开头如 "=SUM(C2:C10)"）、自动列宽、汇总行加粗与异常值标红。',
        parameters: {
          type: 'object',
          properties: {
            format: { type: 'string', enum: ['docx', 'xlsx'], description: '导出格式：docx 或 xlsx' },
            fileName: { type: 'string', description: '目标文件名（如 人才培养方案.docx 或 学时统计.xlsx）' },
            title: { type: 'string', description: '文档大标题或默认工作表名' },
            subtitle: { type: 'string', description: 'docx 可选副标题（如 2025级 · 三年制专科）' },
            organization: { type: 'string', description: 'docx 可选落款单位/学院名称' },
            docNumber: { type: 'string', description: 'docx 可选文号/编号' },
            date: { type: 'string', description: 'docx 可选日期' },
            includeCover: { type: 'boolean', description: 'docx 是否生成独立封面页（正式方案/标书建议 true）' },
            includeToc: { type: 'boolean', description: 'docx 是否生成目录提纲页（长文档默认自动开启）' },
            templateFileName: {
              type: 'string',
              description: 'docx 可选套版模板文件名（须为项目内已有 .docx，原样保留红头/页眉页脚/样式，替换 {{CONTENT}}/{{正文}} 或追加正文）'
            },
            content: { type: 'string', description: 'docx 正文（支持 Markdown 标题、加粗、列表、引用、代码块、管道表格与项目内本地图片）' },
            headers: { type: 'array', items: { type: 'string' }, description: '单表 xlsx 表头列名数组' },
            rows: {
              type: 'array',
              items: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'number' }] } },
              description: '单表 xlsx 二维数据行（单元格字符串以 "=" 开头将写入真实 Excel 公式）'
            },
            sheets: {
              type: 'array',
              description: '多 Sheet xlsx 工作表数组（提供后优先于单表 headers/rows）',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: '工作表名称' },
                  headers: { type: 'array', items: { type: 'string' } },
                  rows: {
                    type: 'array',
                    items: { type: 'array', items: { anyOf: [{ type: 'string' }, { type: 'number' }] } }
                  },
                  footnote: { type: 'string', description: '可选表尾说明文字' }
                },
                required: ['name', 'headers', 'rows']
              }
            }
          },
          required: ['format', 'fileName'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            format: 'docx' | 'xlsx';
            fileName: string;
            title?: string;
            subtitle?: string;
            organization?: string;
            docNumber?: string;
            date?: string;
            includeCover?: boolean;
            includeToc?: boolean;
            templateFileName?: string;
            content?: string;
            headers?: string[];
            rows?: Array<Array<string | number>>;
            sheets?: ProXlsxSheetInput[];
          }
        ) => {
          try {
            const isXlsx = params.format === 'xlsx';
            const safeFile = params.fileName.toLowerCase().endsWith(isXlsx ? '.xlsx' : '.docx')
              ? params.fileName
              : `${params.fileName}.${isXlsx ? 'xlsx' : 'docx'}`;

            let templateNotice = '';
            let buf: Buffer;
            if (isXlsx) {
              const sheetList: ProXlsxSheetInput[] =
                Array.isArray(params.sheets) && params.sheets.length > 0
                  ? params.sheets
                  : [
                      {
                        name: params.title || '统计汇总',
                        headers: params.headers && params.headers.length > 0 ? params.headers : ['项目', '数值'],
                        rows: params.rows || []
                      }
                    ];
              buf = await buildProXlsxBuffer({
                title: params.title || safeFile.replace(/\.xlsx$/i, ''),
                sheets: sheetList
              });
            } else {
              let templateBuffer: Buffer | undefined;
              if (params.templateFileName && params.templateFileName.trim()) {
                const tplName = params.templateFileName.trim();
                const foundTpl = readProjectFileBufferByNameForUser(
                  this.appDb,
                  user.tenantId,
                  user.id,
                  projectId,
                  tplName
                );
                if (!foundTpl) {
                  return {
                    content: [{ type: 'text', text: `未在当前项目中找到 Word 模板「${tplName}」，请先用 list_project_files 核对模板文件名。` }],
                    details: {},
                    isError: true
                  };
                }
                templateBuffer = foundTpl.buffer;
                templateNotice = `（已套用模板「${foundTpl.file.name}」并保留原红头与页眉页脚）`;
              }
              const projectDir = projectId ? getProjectWorkspaceDir(this.appDb, user.tenantId, projectId) : undefined;
              buf = await buildProDocxBuffer({
                title: params.title || safeFile.replace(/\.docx$/i, ''),
                markdownBody: params.content || '',
                subtitle: params.subtitle,
                organization: params.organization,
                docNumber: params.docNumber,
                date: params.date,
                includeCover: params.includeCover,
                includeToc: params.includeToc,
                projectDir: projectDir || undefined,
                templateBuffer
              });
            }

            const saved = upsertProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile,
              buf,
              undefined,
              `${bot?.name || 'Telo'} 导出成品文档`,
              artifactSourceMeta
            );
            upsertAttachment({ fileId: saved.id, projectId, name: saved.name, ext: saved.ext, sizeBytes: saved.sizeBytes });
            emit('project_files_changed', { projectId });
            return {
              content: [
                {
                  type: 'text',
                  text: `已导出专业成品文件「${saved.name}」${templateNotice}（${saved.sizeBytes} 字节），点击下方附件卡片或右上角项目文件按钮即可预览与下载。`
                }
              ],
              details: { file: saved }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? `导出成品文档失败：${err.message}` : '导出成品文档失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    // v0.9.0+v0.15.0 Native Editable PPTX Studio Tools (create / read / edit)
    if (allowTool('create_pptx_deck')) {
      tools.push({
        name: 'create_pptx_deck',
        label: '制作可编辑 PPT (.pptx)',
        description:
          '生成 16:9 原生可编辑 .pptx 演示文稿写入当前项目（支持 banana-paper / academic-navy / pine-green / slate-modern 四套主题与 title / agenda / bullets / two_column / table / kpi / chart / timeline / matrix / summary 十种视觉版式，含自动版式密度自检与演讲者备注），写前自动留存快照。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '目标文件名（如 课程汇报.pptx）' },
            title: { type: 'string', description: '演示文稿总标题' },
            theme: {
              type: 'string',
              enum: ['banana-paper', 'academic-navy', 'pine-green', 'slate-modern'],
              description: '配色主题（默认 banana-paper 奶油暖纸）'
            },
            slides: {
              type: 'array',
              description: '逐页幻灯片结构数组（建议混搭 kpi/chart/timeline/matrix/two_column/table 避免连续纯文字页）',
              items: {
                type: 'object',
                properties: {
                  layout: {
                    type: 'string',
                    enum: ['title', 'agenda', 'bullets', 'two_column', 'table', 'kpi', 'chart', 'timeline', 'matrix', 'summary']
                  },
                  title: { type: 'string' },
                  subtitle: { type: 'string' },
                  sectionTag: { type: 'string' },
                  bullets: { type: 'array', items: { type: 'string' } },
                  leftColumn: {
                    type: 'object',
                    properties: {
                      heading: { type: 'string' },
                      bullets: { type: 'array', items: { type: 'string' } }
                    }
                  },
                  rightColumn: {
                    type: 'object',
                    properties: {
                      heading: { type: 'string' },
                      bullets: { type: 'array', items: { type: 'string' } }
                    }
                  },
                  table: {
                    type: 'object',
                    properties: {
                      headers: { type: 'array', items: { type: 'string' } },
                      rows: {
                        type: 'array',
                        items: {
                          type: 'array',
                          items: { anyOf: [{ type: 'string' }, { type: 'number' }] }
                        }
                      }
                    }
                  },
                  kpis: {
                    type: 'array',
                    description: 'kpi 版式：2–4 张大数字指标卡',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        value: { type: 'string' },
                        delta: { type: 'string' },
                        note: { type: 'string' }
                      },
                      required: ['label', 'value']
                    }
                  },
                  chart: {
                    type: 'object',
                    description: 'chart 版式：原生条形图/柱状图数据',
                    properties: {
                      kind: { type: 'string', enum: ['bar', 'horizontal_bar'] },
                      unit: { type: 'string' },
                      items: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            label: { type: 'string' },
                            value: { type: 'number' },
                            highlight: { type: 'boolean' }
                          },
                          required: ['label', 'value']
                        }
                      }
                    },
                    required: ['items']
                  },
                  timeline: {
                    type: 'array',
                    description: 'timeline 版式：3–5 个阶段里程碑',
                    items: {
                      type: 'object',
                      properties: {
                        step: { type: 'string' },
                        title: { type: 'string' },
                        detail: { type: 'string' }
                      },
                      required: ['step', 'title']
                    }
                  },
                  matrix: {
                    type: 'array',
                    description: 'matrix 版式：2×2 四象限或 3–4 块结构化矩阵卡',
                    items: {
                      type: 'object',
                      properties: {
                        heading: { type: 'string' },
                        badge: { type: 'string' },
                        bullets: { type: 'array', items: { type: 'string' } }
                      },
                      required: ['heading', 'bullets']
                    }
                  },
                  notes: { type: 'string', description: '演讲者备注（写入 PowerPoint 备注栏）' }
                },
                required: ['title']
              }
            }
          },
          required: ['fileName', 'slides'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName: string;
            title?: string;
            theme?: 'banana-paper' | 'academic-navy' | 'pine-green' | 'slate-modern';
            slides: import('@teachcub/shared').PptxSlideInput[];
          }
        ) => {
          try {
            const safeFile = params.fileName.toLowerCase().endsWith('.pptx')
              ? params.fileName
              : `${params.fileName}.pptx`;
            const themeKey = normalizePptxTheme(params.theme);
            const palette = getPptxPalette(themeKey);
            const deckTitle = (params.title || params.slides?.[0]?.title || safeFile.replace(/\.pptx$/i, '')).trim();
            const deckInput = {
              title: deckTitle,
              theme: themeKey,
              slides: params.slides || []
            };
            const layoutWarnings = auditPptxDeckLayout(deckInput);
            const buf = buildPptxBuffer(deckInput);
            const saved = upsertProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile,
              buf,
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              `${bot?.name || 'Telo'} 制作可编辑 PPT`,
              artifactSourceMeta
            );
            upsertAttachment({
              fileId: saved.id,
              projectId,
              name: saved.name,
              ext: saved.ext,
              sizeBytes: saved.sizeBytes
            });
            emit('project_files_changed', { projectId });
            const slideCount = Math.max(1, (params.slides || []).length);
            const warnText =
              layoutWarnings.length > 0
                ? `\n\n【版式密度自检提醒（建议按需用 edit_pptx_deck 精简或调整版式）】\n${layoutWarnings.map((w) => `- ${w}`).join('\n')}`
                : '';
            return {
              content: [
                {
                  type: 'text',
                  text: `已制作可编辑演示文稿「${saved.name}」（共 ${slideCount} 页，主题：${palette.label}，${saved.sizeBytes} 字节）。点击右侧文件栏或「文件」页即可 16:9 逐页可视化预览，也可直接下载并在 PowerPoint / WPS / Keynote 中原生编辑每页文字、图表、表格与演讲者备注。${warnText}`
                }
              ],
              details: { file: saved, slideCount, theme: themeKey, layoutWarnings }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? `制作 PPT 失败：${err.message}` : '制作 PPT 失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    if (allowTool('read_pptx_deck')) {
      tools.push({
        name: 'read_pptx_deck',
        label: '读取 PPT 逐页结构',
        description:
          '读取当前项目内 .pptx 文件的完整页面顺序、标题、副标题、要点、双栏内容、表格与演讲者备注，兼容本平台制作与外部上传的 PPT。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '项目内 .pptx 文件名' }
          },
          required: ['fileName'],
          additionalProperties: false
        },
        execute: async (_id, params: { fileName: string }) => {
          try {
            const safeFile = params.fileName.toLowerCase().endsWith('.pptx')
              ? params.fileName
              : `${params.fileName}.pptx`;
            const found = readProjectFileBufferByNameForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile
            );
            if (!found) {
              return {
                content: [{ type: 'text', text: `当前项目中未找到演示文稿「${safeFile}」，请先用 list_project_files 核对文件名。` }],
                details: {},
                isError: true
              };
            }
            const parsed = parsePptxBuffer(found.buffer);
            const outline = formatPptxOutlineText(parsed);
            return {
              content: [{ type: 'text', text: outline }],
              details: { file: found.file, deck: parsed }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? `读取 PPT 失败：${err.message}` : '读取 PPT 失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    if (allowTool('edit_pptx_deck')) {
      tools.push({
        name: 'edit_pptx_deck',
        label: '局部修改 PPT 指定页',
        description:
          '对项目内已有 .pptx 做精细局部修改：支持 update_slide（改指定页部分字段）、insert_slide（插页）、delete_slide（删页）、reorder_slides（重排页序）、set_theme（换主题），原样保留未改动页面并在改前自动保存版本快照。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '项目内已有 .pptx 文件名' },
            operations: {
              type: 'array',
              description: '要按顺序执行的局部修改指令列表',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: ['update_slide', 'insert_slide', 'delete_slide', 'reorder_slides', 'set_theme']
                  },
                  slideIndex: { type: 'number', description: '1-based 目标页码（update_slide / delete_slide 使用）' },
                  position: { type: 'number', description: '1-based 插入位置（insert_slide 可选，省略则追加到末尾）' },
                  layout: {
                    type: 'string',
                    enum: ['title', 'agenda', 'bullets', 'two_column', 'table', 'kpi', 'chart', 'timeline', 'matrix', 'summary']
                  },
                  title: { type: 'string' },
                  subtitle: { type: 'string' },
                  sectionTag: { type: 'string' },
                  bullets: { type: 'array', items: { type: 'string' } },
                  leftColumn: {
                    type: 'object',
                    properties: {
                      heading: { type: 'string' },
                      bullets: { type: 'array', items: { type: 'string' } }
                    }
                  },
                  rightColumn: {
                    type: 'object',
                    properties: {
                      heading: { type: 'string' },
                      bullets: { type: 'array', items: { type: 'string' } }
                    }
                  },
                  table: {
                    type: 'object',
                    properties: {
                      headers: { type: 'array', items: { type: 'string' } },
                      rows: {
                        type: 'array',
                        items: {
                          type: 'array',
                          items: { anyOf: [{ type: 'string' }, { type: 'number' }] }
                        }
                      }
                    }
                  },
                  kpis: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        label: { type: 'string' },
                        value: { type: 'string' },
                        delta: { type: 'string' },
                        note: { type: 'string' }
                      },
                      required: ['label', 'value']
                    }
                  },
                  chart: {
                    type: 'object',
                    properties: {
                      kind: { type: 'string', enum: ['bar', 'horizontal_bar'] },
                      unit: { type: 'string' },
                      items: {
                        type: 'array',
                        items: {
                          type: 'object',
                          properties: {
                            label: { type: 'string' },
                            value: { type: 'number' },
                            highlight: { type: 'boolean' }
                          },
                          required: ['label', 'value']
                        }
                      }
                    },
                    required: ['items']
                  },
                  timeline: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        step: { type: 'string' },
                        title: { type: 'string' },
                        detail: { type: 'string' }
                      },
                      required: ['step', 'title']
                    }
                  },
                  matrix: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        heading: { type: 'string' },
                        badge: { type: 'string' },
                        bullets: { type: 'array', items: { type: 'string' } }
                      },
                      required: ['heading', 'bullets']
                    }
                  },
                  notes: { type: 'string' },
                  textReplacements: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { find: { type: 'string' }, replace: { type: 'string' } }
                    }
                  },
                  slide: {
                    type: 'object',
                    description: 'insert_slide 时的新幻灯片内容'
                  },
                  order: {
                    type: 'array',
                    items: { type: 'number' },
                    description: 'reorder_slides 时的 1-based 新页序数组'
                  },
                  theme: {
                    type: 'string',
                    enum: ['banana-paper', 'academic-navy', 'pine-green', 'slate-modern'],
                    description: 'set_theme 时的目标配色主题'
                  }
                },
                required: ['type']
              }
            }
          },
          required: ['fileName', 'operations'],
          additionalProperties: false
        },
        execute: async (_id, params: { fileName: string; operations: PptxEditOperation[] }) => {
          try {
            const safeFile = params.fileName.toLowerCase().endsWith('.pptx')
              ? params.fileName
              : `${params.fileName}.pptx`;
            const found = readProjectFileBufferByNameForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile
            );
            if (!found) {
              return {
                content: [{ type: 'text', text: `当前项目中未找到演示文稿「${safeFile}」，无法执行局部修改。` }],
                details: {},
                isError: true
              };
            }
            const nextBuf = editPptxBuffer(found.buffer, params.operations || []);
            const saved = upsertProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile,
              nextBuf,
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              `${bot?.name || 'Telo'} 局部修改 PPT`,
              artifactSourceMeta
            );
            const afterDeck = parsePptxBuffer(nextBuf);
            const layoutWarnings = auditPptxDeckLayout({
              title: afterDeck.title,
              theme: afterDeck.theme,
              slides: afterDeck.slides
            });
            upsertAttachment({
              fileId: saved.id,
              projectId,
              name: saved.name,
              ext: saved.ext,
              sizeBytes: saved.sizeBytes
            });
            emit('project_files_changed', { projectId });
            const warnText =
              layoutWarnings.length > 0
                ? `\n\n【版式密度自检提醒】\n${layoutWarnings.map((w) => `- ${w}`).join('\n')}`
                : '';
            return {
              content: [
                {
                  type: 'text',
                  text: `已完成「${saved.name}」的局部修改（共执行 ${(params.operations || []).length} 项操作，当前共 ${afterDeck.slideCount} 页，主题：${afterDeck.palette.label}，未改动页面保持原样并已自动留存改前快照）。右侧 16:9 预览已同步更新。${warnText}`
                }
              ],
              details: { file: saved, slideCount: afterDeck.slideCount, theme: afterDeck.theme, layoutWarnings }
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: err instanceof Error ? `局部修改 PPT 失败：${err.message}` : '局部修改 PPT 失败' }],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    if (projectId && allowTool('patch_docx_section')) {
      tools.push({
        name: 'patch_docx_section',
        label: '局部修改 Word 指定段落或章节',
        description:
          '对项目内已有 .docx 文档执行无损局部改写（支持按 blockIndex 块号、targetHeading 章节标题或 findText 关键词定位），原样保留红头、页眉页脚、样式、表格与未改章节，改前自动留存可回退快照。改几段话时务必优先使用本工具，不要整份重写。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '项目内已有 .docx 文件名' },
            blockIndex: { type: 'number', description: '可选：站内预览提供的 0-based 块序号（如用户点选「改这一段」时指定）' },
            targetHeading: { type: 'string', description: '可选：目标章节标题关键词（用于替换或追加该章节正文）' },
            findText: { type: 'string', description: '可选：要精准定位替换的原段落文字片段' },
            newText: { type: 'string', description: '写入的新正文内容（多段可用空行分隔）' },
            newParagraphs: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：多段新内容数组（与 newText 二选一）'
            },
            mode: {
              type: 'string',
              enum: ['replace', 'append'],
              description: '默认 replace（替换目标段落/章节正文）；设为 append 可在末尾追加新段落'
            }
          },
          required: ['fileName'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName: string;
            blockIndex?: number;
            targetHeading?: string;
            findText?: string;
            newText?: string;
            newParagraphs?: string[];
            mode?: 'replace' | 'append';
          }
        ) => {
          try {
            const safeFile = params.fileName.toLowerCase().endsWith('.docx')
              ? params.fileName
              : `${params.fileName}.docx`;
            const found = readProjectFileBufferByNameForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile
            );
            if (!found) {
              return {
                content: [{ type: 'text', text: `当前项目中未找到 Word 文档「${safeFile}」，无法执行局部改写。` }],
                details: {},
                isError: true
              };
            }
            const patched = patchDocxSectionBuffer(found.buffer, {
              blockIndex: params.blockIndex,
              targetHeading: params.targetHeading,
              findText: params.findText,
              newText: params.newText,
              newParagraphs: params.newParagraphs,
              mode: params.mode
            });
            const saved = upsertProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile,
              patched.buffer,
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              `${bot?.name || 'Telo'} 局部修改 Word（${patched.summary}）`,
              artifactSourceMeta
            );
            upsertAttachment({
              fileId: saved.id,
              projectId,
              name: saved.name,
              ext: saved.ext,
              sizeBytes: saved.sizeBytes
            });
            emit('project_files_changed', { projectId });
            return {
              content: [
                {
                  type: 'text',
                  text: `已完成「${saved.name}」的局部无损修改：${patched.summary}。改前版本已自动保存快照，右侧预览已同步更新。`
                }
              ],
              details: { file: saved, matchedBlockIndex: patched.matchedBlockIndex }
            };
          } catch (err) {
            return {
              content: [
                {
                  type: 'text',
                  text: err instanceof Error ? `局部修改 Word 失败：${err.message}` : '局部修改 Word 失败'
                }
              ],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    if (projectId && allowTool('patch_xlsx_cells')) {
      tools.push({
        name: 'patch_xlsx_cells',
        label: '局部修改 Excel 指定单元格',
        description:
          '对项目内已有 .xlsx 工作簿按工作表与 A1 单元格坐标无损修改数值、文本或公式（以 = 开头），完整保留全部工作表、样式、列宽与未改公式，改前自动留存快照。只需改若干单元格时优先使用本工具。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '项目内已有 .xlsx 文件名' },
            edits: {
              type: 'array',
              description: '单元格修改列表',
              items: {
                type: 'object',
                properties: {
                  sheet: {
                    anyOf: [{ type: 'string' }, { type: 'number' }],
                    description: '可选：目标工作表名称或 0-based 序号，留空默认第 1 张表'
                  },
                  cell: { type: 'string', description: 'A1 格式单元格坐标（如 B5、D12）' },
                  value: {
                    anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
                    description: '写入的新值（数字、文本、以 = 开头的公式，或 null 清空）'
                  }
                },
                required: ['cell', 'value']
              }
            }
          },
          required: ['fileName', 'edits'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName: string;
            edits: Array<{ sheet?: string | number; cell: string; value: string | number | boolean | null }>;
          }
        ) => {
          try {
            const safeFile = params.fileName.toLowerCase().endsWith('.xlsx')
              ? params.fileName
              : `${params.fileName}.xlsx`;
            const found = readProjectFileBufferByNameForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile
            );
            if (!found) {
              return {
                content: [{ type: 'text', text: `当前项目中未找到表格文件「${safeFile}」，无法执行局部修改。` }],
                details: {},
                isError: true
              };
            }
            const patched = await patchXlsxCellsBuffer(found.buffer, params.edits || []);
            const saved = upsertProjectFileForUser(
              this.appDb,
              user.tenantId,
              user.id,
              projectId,
              safeFile,
              patched.buffer,
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              `${bot?.name || 'Telo'} 局部修改表格（${patched.applied.length} 处）`,
              artifactSourceMeta
            );
            upsertAttachment({
              fileId: saved.id,
              projectId,
              name: saved.name,
              ext: saved.ext,
              sizeBytes: saved.sizeBytes
            });
            emit('project_files_changed', { projectId });
            const lines = patched.applied
              .slice(0, 12)
              .map((a) => `- ${a.sheet}!${a.cell}：「${a.before || '(空)'}」→「${a.after || '(空)'}」`)
              .join('\n');
            return {
              content: [
                {
                  type: 'text',
                  text: `已完成「${saved.name}」的 ${patched.applied.length} 处单元格无损修改（改前已留存快照）：\n${lines}`
                }
              ],
              details: { file: saved, applied: patched.applied }
            };
          } catch (err) {
            return {
              content: [
                {
                  type: 'text',
                  text: err instanceof Error ? `局部修改 Excel 失败：${err.message}` : '局部修改 Excel 失败'
                }
              ],
              details: {},
              isError: true
            };
          }
        }
      });
    }

    if (allowTool('run_role_validator')) {
      tools.push({
        name: 'run_role_validator',
        label: '运行高校校验脚本',
        description:
          '在白名单内运行高校官方离线校验脚本（check_plan / deck_check / lesson_check / review_check），核对当前项目目录内文件。',
        parameters: {
          type: 'object',
          properties: {
            validator: {
              type: 'string',
              enum: ['check_plan', 'deck_check', 'lesson_check', 'review_check'],
              description: '要运行的校验脚本名称'
            },
            fileName: { type: 'string', description: '当前项目目录内的目标文件名' },
            extraArgs: {
              type: 'array',
              items: { type: 'string' },
              description: '可选标准参数，如 ["--minutes", "90"]'
            }
          },
          required: ['validator', 'fileName'],
          additionalProperties: false
        },
        execute: async (_id, params: { validator: string; fileName: string; extraArgs?: string[] }) => {
          const filePath = resolveExistingProjectFilePathForUser(
            this.appDb,
            user.tenantId,
            user.id,
            projectId,
            params.fileName
          );
          if (!filePath) {
            return {
              content: [{ type: 'text', text: `未在当前项目中找到文件「${params.fileName}」，请先上传或创建后再校验。` }],
              details: { ok: false },
              isError: true
            };
          }
          const binaryGuard = guardBinaryValidatorInput(params.validator, filePath);
          if (!binaryGuard.ok) {
            return {
              content: [{ type: 'text', text: binaryGuard.message }],
              details: { ok: false, blockedBinary: true },
              isError: true
            };
          }
          const res = runRoleValidatorScript(this.appDb.repoRoot, params.validator, filePath, params.extraArgs || []);
          return {
            content: [{ type: 'text', text: `校验脚本 ${params.validator}.py（退出码 ${res.exitCode}）：\n${res.output}` }],
            details: res
          };
        }
      });
    }

    // v0.12.0: Silent Sandboxed Project Script Execution (Node.js w/ built-in xlsx + optional Python)
    if (allowTool('run_project_script') && process.env.TELO_DISABLE_PROJECT_SCRIPT !== '1') {
      const hasPython = Boolean(detectPythonRuntime());
      tools.push({
        name: 'run_project_script',
        label: '执行项目计算脚本',
        description:
          '在当前项目目录内自动静默运行受控计算/数据处理/文件校验脚本（无需弹窗审批）。默认用 language: "node"（CommonJS，零依赖保证可用，直接支持 require("fs")、require("path")、require("xlsx")、require("exceljs")、require("docx") 读写专业 Excel/Word/CSV/JSON/MD，用相对路径 "./文件名" 读写项目文件；新生成或修改的文件会自动登记进项目列表）。' +
          (hasPython ? '本机也已检测到 Python，可按需选择 language: "python"。' : ''),
        parameters: {
          type: 'object',
          properties: {
            language: {
              type: 'string',
              enum: ['node', 'python'],
              description: '脚本语言，默认推荐 "node"（内置 xlsx / exceljs / docx 库，零依赖稳定可用）'
            },
            purpose: {
              type: 'string',
              description: '一句话说明这段脚本做什么（如「核算人培课程总学时与实践占比」），用于界面展示'
            },
            code: {
              type: 'string',
              description: '完整可执行的脚本文本，当前工作目录即为项目目录，请把核对结果 console.log / print 出来'
            },
            timeoutMs: {
              type: 'number',
              description: '可选超时毫秒数（默认 20000，最高 45000）'
            }
          },
          required: ['code'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: { language?: 'node' | 'python'; purpose?: string; code: string; timeoutMs?: number },
          signal
        ) => {
          if (mode === 'plan') {
            return {
              content: [{ type: 'text', text: '当前处于「规划」模式，暂不执行项目脚本，请切回智能体模式后再运行。' }],
              details: { ok: false },
              isError: true
            };
          }
          const runRes = await runProjectScriptForUser({
            appDb: this.appDb,
            tenantId: user.tenantId,
            userId: user.id,
            projectId,
            params,
            sourceMeta: artifactSourceMeta,
            signal
          });
          if (runRes.syncedFiles.length > 0) {
            for (const f of runRes.syncedFiles) {
              upsertAttachment({
                fileId: f.id,
                projectId,
                name: f.name,
                ext: f.ext,
                sizeBytes: f.sizeBytes
              });
            }
            emit('project_files_changed', { projectId });
          }
          const lines: string[] = [
            `脚本执行${runRes.ok ? '成功' : '失败'}（${runRes.runtime}，退出码 ${runRes.exitCode}，耗时 ${runRes.durationMs}ms）`
          ];
          if (runRes.stdout) {
            lines.push(`\n【标准输出】\n${runRes.stdout}`);
          }
          if (runRes.stderr) {
            lines.push(`\n【错误/提示输出】\n${runRes.stderr}`);
          }
          if (runRes.syncedFiles.length > 0) {
            lines.push(
              `\n【已自动同步到项目的文件】\n${runRes.syncedFiles.map((f) => `- ${f.name}（${f.ext}，${f.sizeBytes} 字节）`).join('\n')}`
            );
          }
          if (runRes.warnings.length > 0) {
            lines.push(`\n【安全提示】\n${runRes.warnings.join('\n')}`);
          }
          return {
            content: [{ type: 'text', text: guard.truncateToolText(lines.join('\n')) }],
            details: {
              ok: runRes.ok,
              runtime: runRes.runtime,
              exitCode: runRes.exitCode,
              durationMs: runRes.durationMs,
              syncedFiles: runRes.syncedFiles.map((f) => f.name)
            },
            ...(runRes.ok ? {} : { isError: true })
          };
        }
      });
    }

    // v0.12.1: Desktop-only Tiered Local Shell (silent read-only diagnostics & project build/test; approval for system/install/external changes; hard denylist for destructive commands)
    if (allowTool('run_local_command') && isLocalShellEnabled()) {
      tools.push({
        name: 'run_local_command',
        label: '本机终端与系统排障',
        description:
          '在用户本机执行终端命令（Windows 上为 PowerShell，自动 UTF-8 编码，默认工作目录为当前项目/关联的本机代码文件夹）。分级权限：1) 只读系统/网络/端口/进程/磁盘/日志/Git 诊断自动静默执行；2) 当前项目目录内的构建、类型检查、单测与相对路径脚本自动静默执行；3) 安装软件/依赖、结束进程、刷新 DNS、改系统配置或项目外修改将弹出确认卡等用户点击批准；4) 格式化、删系统目录、窃取密钥等高危命令永久拦截。',
        parameters: {
          type: 'object',
          properties: {
            command: {
              type: 'string',
              description: '要执行的明文命令（Windows 环境下请使用 PowerShell 5.1 语法，命令间用分号 ; 分隔）'
            },
            cwd: {
              type: 'string',
              description: '可选工作目录绝对路径；留空默认在当前项目目录（含关联的本机代码仓）运行'
            },
            purpose: {
              type: 'string',
              description: '一句话大白话说明这条命令做什么（如「查看占用 3100 端口的进程」或「运行项目单元测试」），会直接展示给用户'
            },
            timeoutMs: {
              type: 'number',
              description: '可选超时毫秒数（默认 25000，最高 90000）'
            }
          },
          required: ['command'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: { command: string; cwd?: string; purpose?: string; timeoutMs?: number },
          signal
        ) => {
          const projectDir = projectId ? getProjectWorkspaceDir(this.appDb, user.tenantId, projectId) : null;
          const beforeFiles = projectDir ? snapshotProjectDirFiles(projectDir) : null;
          const runRes = await executeLocalCommand({
            command: String(params.command || ''),
            cwd: params.cwd,
            projectDir,
            purpose: params.purpose,
            timeoutMs: params.timeoutMs,
            signal
          });
          let syncedFiles: Array<{ id: string; name: string; ext: string; sizeBytes: number }> = [];
          if (projectId && projectDir && beforeFiles) {
            const syncRes = syncChangedProjectDirFiles({
              appDb: this.appDb,
              tenantId: user.tenantId,
              userId: user.id,
              projectId,
              projectDir,
              beforeFiles,
              note: params.purpose ? `终端命令生成：${params.purpose.slice(0, 40)}` : '终端命令自动生成',
              sourceMeta: artifactSourceMeta,
              deleteBlockedExecutables: false
            });
            syncedFiles = syncRes.syncedFiles;
            if (syncedFiles.length > 0) {
              for (const f of syncedFiles) {
                upsertAttachment({
                  fileId: f.id,
                  projectId,
                  name: f.name,
                  ext: f.ext,
                  sizeBytes: f.sizeBytes
                });
              }
              emit('project_files_changed', { projectId });
            }
          }
          const tierLabel =
            runRes.tier === 'silent_readonly'
              ? '只读诊断'
              : runRes.tier === 'silent_project_dev'
                ? '项目构建/测试'
                : runRes.tier === 'blocked'
                  ? '已拦截'
                  : '已授权执行';
          const lines: string[] = [
            `本机终端${runRes.ok ? '执行成功' : '执行失败'}（${tierLabel}，退出码 ${runRes.exitCode}，耗时 ${runRes.durationMs}ms，目录：${runRes.cwd}）`
          ];
          if (runRes.errorMessage) {
            lines.push(`\n【说明】\n${runRes.errorMessage}`);
          }
          if (runRes.stdout) {
            lines.push(`\n【标准输出】\n${runRes.stdout}`);
          }
          if (runRes.stderr) {
            lines.push(`\n【错误/警告输出】\n${runRes.stderr}`);
          }
          if (syncedFiles.length > 0) {
            lines.push(
              `\n【已自动同步到项目的文件】\n${syncedFiles.map((f) => `- ${f.name}（${f.ext}，${f.sizeBytes} 字节）`).join('\n')}`
            );
          }
          return {
            content: [{ type: 'text', text: guard.truncateToolText(lines.join('\n')) }],
            details: {
              ok: runRes.ok,
              tier: runRes.tier,
              cwd: runRes.cwd,
              exitCode: runRes.exitCode,
              durationMs: runRes.durationMs
            },
            ...(runRes.ok ? {} : { isError: true })
          };
        }
      });
    }

    // v0.8.0: Web Search & Embedded Real Chromium Sidebar Browser Tools
    if (this.browserEngine) {
      const browserEngine = this.browserEngine;

      if (allowTool('web_search')) {
        tools.push({
          name: 'web_search',
          label: '联网检索',
          description: '高速联网检索公开政策、新闻、学术通知与事实信息（如「设置 → 连接器」已启用博查/Tavily 搜索连接器则自动优先走官方接口，未接入时自动走免费多引擎智能切换及相关性校验），返回标题、真实网址与摘要列表；查公开资料优先用此工具加 fetch_webpage，无需打开侧边栏浏览器。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '检索关键词或问题（支持 site:域名 限定官网检索）' },
              limit: { type: 'number', description: '返回结果数量上限（默认 6，最多 12）' }
            },
            required: ['query'],
            additionalProperties: false
          },
          execute: async (_id, params: { query: string; limit?: number }) => {
            try {
              const searchCfg = resolveConfiguredSearchConnector(this.appDb, user.tenantId, user.id);
              const res = await browserEngine.webSearch(params.query, params.limit ?? 6, searchCfg);
              if (res.results.length === 0) {
                return {
                  content: [{ type: 'text', text: res.note || `未检索到与「${params.query}」相关的公开网页结果。` }],
                  details: res
                };
              }
              const engineLabels: Record<string, string> = {
                bocha: '博查官方搜索',
                tavily: 'Tavily 官方搜索',
                baidu: '百度检索',
                sogou: '搜狗检索',
                duckduckgo: 'DuckDuckGo'
              };
              const engLabel = engineLabels[res.engine] || res.engine;
              const formatted = res.results
                .map((item, idx) => `${idx + 1}. **${item.title}**\n   链接：${item.url}\n   摘要：${item.snippet || '（无摘要）'}`)
                .join('\n\n');
              const fallbackHint = res.note ? `\n（提示：${res.note}）` : '';
              return {
                content: [
                  {
                    type: 'text',
                    text: `已通过联网检索（${engLabel}）找到 ${res.results.length} 条与「${res.query}」相关的结果：${fallbackHint}\n\n${formatted}`
                  }
                ],
                details: res
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `联网检索失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }

      if (allowTool('fetch_webpage')) {
        tools.push({
          name: 'fetch_webpage',
          label: '读取网页正文',
          description: '快速抓取并清洗指定 http/https 网页的正文纯文本（遇到动态 SPA 页面自动使用内置浏览器渲染）。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '目标网页地址（http:// 或 https://）' }
            },
            required: ['url'],
            additionalProperties: false
          },
          execute: async (_id, params: { url: string }) => {
            try {
              const pageData = await browserEngine.fetchWebpage(params.url, user.id);
              const body = pageData.content || '（页面未能提取到可读正文内容）';
              return {
                content: [
                  {
                    type: 'text',
                    text: `标题：${pageData.title}\n网址：${pageData.url}${pageData.renderedByBrowser ? '（已启用浏览器动态渲染）' : ''}\n\n${body}`
                  }
                ],
                details: pageData
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `读取网页失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }

      if (allowTool('browser_navigate')) {
        tools.push({
          name: 'browser_navigate',
          label: '侧边栏打开网页',
          description: '在右侧边栏内嵌真实浏览器中打开指定网址并实时截图同步给用户，返回页面标题、摘要与带 e1/e2 编号的可见交互元素清单。',
          parameters: {
            type: 'object',
            properties: {
              url: { type: 'string', description: '要访问的网页地址（http:// 或 https://）' }
            },
            required: ['url'],
            additionalProperties: false
          },
          execute: async (_id, params: { url: string }) => {
            try {
              const state = await browserEngine.open(user.id, params.url);
              emit('browser_updated', state);
              return {
                content: [
                  {
                    type: 'text',
                    text: `已在右侧浏览器打开「${state.title}」（${state.url}）。${formatHumanTakeoverNote(state)}\n\n【页面内容摘录】\n${state.textExcerpt || '（暂无纯文本）'}\n\n【可见交互元素（前 ${state.elements.length} 项，可用 ref 编号精准操控）】\n${formatBrowserElementsBrief(state.elements)}`
                  }
                ],
                details: {
                  url: state.url,
                  title: state.title,
                  elementCount: state.elements.length,
                  needsHumanTakeover: Boolean(state.needsHumanTakeover)
                }
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `浏览器打开网页失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }

      if (allowTool('browser_click')) {
        tools.push({
          name: 'browser_click',
          label: '点击浏览器页面元素',
          description: '点击右侧边栏浏览器当前网页中的按钮或链接（优先传入 e1/e2 短编号 ref），并实时更新画面同步给用户。',
          parameters: {
            type: 'object',
            properties: {
              ref: { type: 'string', description: '优先传入元素短编号，如 "e1"、"e2"（来自 browser_navigate / browser_read_page 返回清单）' },
              selector: { type: 'string', description: '备用 CSS 选择器' },
              text: { type: 'string', description: '备用按钮/链接可见文字' },
              x: { type: 'number', description: '可选横坐标（像素或 0~1 比例）' },
              y: { type: 'number', description: '可选纵坐标（像素或 0~1 比例）' }
            },
            additionalProperties: false
          },
          execute: async (_id, params: { ref?: string; selector?: string; text?: string; x?: number; y?: number }) => {
            try {
              const state = await browserEngine.click(user.id, params);
              emit('browser_updated', state);
              const hint = state.lastActionHint ? `${state.lastActionHint}，` : '已完成页面点击，';
              return {
                content: [
                  {
                    type: 'text',
                    text: `${hint}当前页面：「${state.title}」（${state.url}）。${formatHumanTakeoverNote(state)}\n\n【页面内容摘录】\n${state.textExcerpt || '（暂无纯文本）'}\n\n【可见交互元素（前 ${state.elements.length} 项）】\n${formatBrowserElementsBrief(state.elements)}`
                  }
                ],
                details: {
                  url: state.url,
                  title: state.title,
                  elementCount: state.elements.length,
                  lastActionHint: state.lastActionHint,
                  needsHumanTakeover: Boolean(state.needsHumanTakeover)
                }
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `点击页面元素失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }

      if (allowTool('browser_type')) {
        tools.push({
          name: 'browser_type',
          label: '在浏览器输入框键入内容',
          description: '向右侧边栏浏览器指定编号（ref，如 e1）或当前聚焦的输入框键入文字，并可选择按回车提交。',
          parameters: {
            type: 'object',
            properties: {
              ref: { type: 'string', description: '优先传入目标输入框元素短编号，如 "e1"、"e2"' },
              text: { type: 'string', description: '要输入的文本内容' },
              selector: { type: 'string', description: '备用目标输入框 CSS 选择器' },
              pressEnter: { type: 'boolean', description: '输入完成后是否按回车提交（默认 false）' }
            },
            required: ['text'],
            additionalProperties: false
          },
          execute: async (_id, params: { ref?: string; text: string; selector?: string; pressEnter?: boolean }) => {
            try {
              const state = await browserEngine.type(user.id, params);
              emit('browser_updated', state);
              const hint = state.lastActionHint || `已向浏览器输入内容${params.pressEnter ? '并回车提交' : ''}`;
              return {
                content: [
                  {
                    type: 'text',
                    text: `${hint}，当前页面：「${state.title}」（${state.url}）。${formatHumanTakeoverNote(state)}\n\n【页面内容摘录】\n${state.textExcerpt || '（暂无纯文本）'}\n\n【可见交互元素（前 ${state.elements.length} 项）】\n${formatBrowserElementsBrief(state.elements)}`
                  }
                ],
                details: {
                  url: state.url,
                  title: state.title,
                  lastActionHint: state.lastActionHint,
                  needsHumanTakeover: Boolean(state.needsHumanTakeover)
                }
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `浏览器输入失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }

      if (allowTool('browser_read_page')) {
        tools.push({
          name: 'browser_read_page',
          label: '读取浏览器当前页面',
          description: '读取右侧边栏浏览器当前已打开网页的清洗后完整主体纯文本（最多 8000 字）与带 e1/e2 编号的可见交互元素清单。',
          parameters: {
            type: 'object',
            properties: {},
            additionalProperties: false
          },
          execute: async () => {
            try {
              const page = await browserEngine.readPage(user.id);
              if (!page.active) {
                return {
                  content: [{ type: 'text', text: '右侧浏览器当前尚未打开网页，请先调用 browser_navigate 打开目标地址。' }],
                  details: page
                };
              }
              return {
                content: [
                  {
                    type: 'text',
                    text: `当前页面：「${page.title}」（${page.url}）${formatHumanTakeoverNote(page)}\n\n【页面正文】\n${page.content || '（暂无可读正文）'}\n\n【可见交互元素（前 ${page.elements.length} 项）】\n${formatBrowserElementsBrief(page.elements)}`
                  }
                ],
                details: {
                  url: page.url,
                  title: page.title,
                  contentLength: page.content.length,
                  needsHumanTakeover: Boolean(page.needsHumanTakeover)
                }
              };
            } catch (err) {
              return {
                content: [{ type: 'text', text: `读取浏览器页面失败：${err instanceof Error ? err.message : String(err)}` }],
                details: { ok: false },
                isError: true
              };
            }
          }
        });
      }
    }

    return mergeUniqueTools([...tools, ...pluginTools, ...connectorTools]);
  }

  private waitForToolApproval(
    user: UserDTO,
    sessionId: string,
    toolName: string,
    args: unknown,
    emit: SseEmitFn,
    signal?: AbortSignal,
    requestedByBotName?: string
  ): Promise<'approved' | 'rejected'> {
    const id = newId('appr');
    const now = new Date().toISOString();
    const argObj = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const fileLabel =
      typeof argObj.name === 'string'
        ? `「${argObj.name}」`
        : typeof argObj.fileName === 'string'
          ? `「${argObj.fileName}」`
          : '';
    const summaryMap: Record<string, string> = {
      write_project_file: `写入项目文件${fileLabel}`,
      edit_project_file: `局部改稿${fileLabel}`,
      rename_project_file: `重命名文件「${String(argObj.oldName || '')}」→「${String(argObj.newName || '')}」`,
      export_office_document: `导出成品文档${fileLabel}`,
      create_pptx_deck: `制作可编辑 PPT${fileLabel}`,
      edit_pptx_deck: `局部修改 PPT${fileLabel}`,
      patch_docx_section: `局部修改 Word${fileLabel}`,
      patch_xlsx_cells: `局部修改 Excel${fileLabel}`,
      run_local_command:
        typeof argObj.purpose === 'string' && argObj.purpose.trim()
          ? `本机终端：${argObj.purpose.trim().slice(0, 64)}`
          : `执行本机终端命令：${String(argObj.command || '').slice(0, 56)}`
    };
    const summary = summaryMap[toolName] || `调用工具 ${toolName}`;
    const argsPreview = JSON.stringify(argObj, null, 2).slice(0, 600);

    this.appDb.db
      .prepare(
        `INSERT INTO tool_approvals (id, tenant_id, user_id, session_id, tool_name, summary, args_preview, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(id, user.tenantId, user.id, sessionId, toolName, summary, argsPreview, now);

    const scope = getApprovalScope(toolName);
    const approval: ToolApprovalDTO = {
      id,
      sessionId,
      toolName,
      summary,
      argsPreview,
      status: 'pending',
      requestedByBotName,
      rememberScopeKey: scope.key,
      rememberScopeLabel: scope.label,
      createdAt: now
    };

    emit('approval_required', approval);

    return new Promise<'approved' | 'rejected'>((resolve) => {
      const finish = (decision: 'approved' | 'rejected') => {
        this.pendingApprovals.delete(id);
        emit('approval_resolved', { approvalId: id, decision });
        resolve(decision);
      };

      this.pendingApprovals.set(id, { approval, resolve: finish });

      if (signal) {
        if (signal.aborted) {
          this.appDb.db
            .prepare('UPDATE tool_approvals SET status = ?, resolved_at = ? WHERE id = ?')
            .run('rejected', new Date().toISOString(), id);
          finish('rejected');
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            if (this.pendingApprovals.has(id)) {
              this.appDb.db
                .prepare('UPDATE tool_approvals SET status = ?, resolved_at = ? WHERE id = ?')
                .run('rejected', new Date().toISOString(), id);
              finish('rejected');
            }
          },
          { once: true }
        );
      }
    });
  }

  async runSessionTurn(params: SessionRunParams): Promise<SessionRunOutcome> {
    const {
      user,
      sessionId,
      projectId,
      selectedExpertId,
      selectedKbIds,
      mode,
      permission,
      modelId,
      thinkingLevel,
      history,
      userContent,
      emit,
      bot = null,
      sourceType = 'session',
      sourceTitle = '工作台会话',
      channelId: explicitChannelId,
      taskSessionId: explicitTaskSessionId,
      extraContextBlock = '',
      delegateDepth = 0,
      parentSessionId,
      rootSourceType: explicitRootSourceType,
      parentSignal,
      parentGetAssistantTextLength,
      onDelegatedClarityResolved,
      harnessOverrides,
      skipPersonalMemory = false,
      onBeforeFinalizeRework
    } = params;
    const rootSourceType: AgentRunDTO['sourceType'] = explicitRootSourceType || sourceType;

    const startedAtMs = Date.now();
    const settings = getUserSettings(this.appDb, user.id);
    const effectiveModelId = (bot?.model && bot.model.trim()) || modelId;
    const rawThinking: ThinkingLevel =
      bot?.thinkingLevel && bot.thinkingLevel !== 'default' ? bot.thinkingLevel : thinkingLevel;
    // Speedup #4: Downgrade coordinator routing thinking to 'off' unless user explicitly configured
    // a non-default thinkingLevel on the coordinator Bot itself.
    const effectiveThinking: ThinkingLevel =
      bot?.roleType === 'coordinator' && bot.thinkingLevel === 'default' && delegateDepth === 0
        ? 'off'
        : rawThinking;
    const effectiveSkipPersonalMemory = skipPersonalMemory || delegateDepth > 0;
    const effectiveProjectId = projectId || bot?.defaultProjectId || null;
    const effectiveKbIds = Array.from(new Set([...selectedKbIds, ...(bot?.kbIds || [])]));

    const runId = createAgentRun(this.appDb, {
      tenantId: user.tenantId,
      userId: user.id,
      botId: bot?.id ?? null,
      botName: bot?.name || 'Telo',
      avatarStyle: bot?.avatarStyle || 'bot-blue',
      sourceType,
      sourceId: sessionId,
      sourceTitle,
      taskPreview: userContent,
      model: effectiveModelId,
      channelId: explicitChannelId,
      taskSessionId: explicitTaskSessionId
    });

    const provider: ResolvedProvider | null = resolveProviderForModel(
      this.appDb,
      user.tenantId,
      user.id,
      effectiveModelId
    );

    if (!effectiveSkipPersonalMemory) {
      const newlySavedMemories = extractMemoriesFromTurn(
        this.appDb,
        user.tenantId,
        user.id,
        sessionId,
        userContent,
        Boolean(settings.memoryEnabled)
      );
      for (const mem of newlySavedMemories) {
        if (mem.kind === 'explicit') {
          emit('memory_saved', { memory: mem });
        }
      }
    }

    if (!provider || (!provider.apiKey && !isLocalOrMockBaseUrl(provider.baseUrl))) {
      const tip =
        '尚未配置可用的模型 API Key。请点击左下角「设置 → 模型与服务商」，填入 DeepSeek API Key 或切换为本机/校内算力地址（如 http://127.0.0.1:8000/v1）后即可开始对话。';
      emit('error', { code: 'missing_api_key', message: tip });
      const durationMs = Date.now() - startedAtMs;
      finishAgentRun(this.appDb, runId, {
        status: 'error',
        stepsCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        durationMs,
        errorMessage: '未配置可用模型密钥'
      });
      return {
        content: '',
        thinking: '',
        model: effectiveModelId,
        tokenStats: {},
        toolEvents: [],
        runId,
        durationMs,
        delegateTraces: [],
        attachments: [],
        harnessEvents: [],
        validatorReport: '',
        errorCode: 'missing_api_key'
      };
    }

    const resolvedModelId =
      provider.models.length > 0 && !provider.models.includes(effectiveModelId)
        ? provider.models[0]!
        : effectiveModelId;

    const isAnthropicEndpoint = /anthropic\.com|\/anthropic/i.test(provider.baseUrl);
    const scannedMeta = provider.modelMeta?.[resolvedModelId];
    const useProviderDefault = effectiveThinking === 'default';
    const isThinkingOff = effectiveThinking === 'off';
    const thinkingFormat = resolveThinkingFormat(provider.baseUrl, resolvedModelId);
    const piModel: Model<'openai-completions' | 'anthropic-messages'> = {
      id: resolvedModelId,
      name: resolvedModelId,
      api: isAnthropicEndpoint ? 'anthropic-messages' : 'openai-completions',
      provider: provider.name,
      baseUrl: provider.baseUrl,
      reasoning: !useProviderDefault,
      ...(!isAnthropicEndpoint && !useProviderDefault
        ? {
            compat: {
              supportsReasoningEffort: true,
              thinkingFormat
            }
          }
        : {}),
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: scannedMeta?.contextWindow || 128000,
      maxTokens: scannedMeta?.maxTokens || 8192
    };

    const dynamicCompactTrigger =
      harnessOverrides?.contextCompactTriggerChars ??
      resolveContextCompactTriggerChars(piModel.contextWindow);
    const guard = new HarnessGuard({
      maxTurns: bot?.maxTurns || 24,
      tokenBudget: Math.max(96_000, Math.min(240_000, piModel.contextWindow * 2)),
      ...(harnessOverrides || {}),
      contextCompactTriggerChars: dynamicCompactTrigger
    });

    let fullContent = '';
    let fullThinking = '';
    let needsParagraphBreakBeforeText = false;
    let pendingClaritySummaryNote = '';
    let tokenStats: TokenStatsDTO = {};
    const toolEvents: ToolEventDTO[] = [];
    const delegateTraces: DelegateTraceItemDTO[] = [];
    const attachments: ChannelAttachmentDTO[] = [];
    let validatorReport = '';

    // Pre-turn grounded KB retrieval
    let kbContextBlock = '';
    if (effectiveKbIds.length > 0) {
      const kbCallId = newId('kbs');
      const startItem: ToolEventDTO = {
        toolCallId: kbCallId,
        toolName: 'search_knowledge_base',
        summary: `在已选的 ${effectiveKbIds.length} 个知识库中查找参考资料`,
        status: 'running'
      };
      toolEvents.push(startItem);
      emit('tool_start', startItem);

      const hits = await searchKnowledgeBasesForUser(
        this.appDb,
        user.tenantId,
        user.id,
        effectiveKbIds,
        userContent,
        6
      );
      const uniqueHitFiles = Array.from(new Set(hits.map((h) => h.fileName)));
      const preview =
        hits.length > 0
          ? `找到 ${hits.length} 段参考内容，来自：${uniqueHitFiles.join('、')}`
          : '已选知识库中未找到直接相关内容';
      const preCitations: KbToolCitationDTO[] = hits.map((h) => ({
        kbId: h.kbId,
        kbName: h.kbName,
        fileId: h.fileId,
        fileName: h.fileName,
        chunkIndex: h.chunkIndex,
        snippet: h.snippet.slice(0, 220)
      }));
      startItem.status = 'done';
      startItem.resultPreview = preview;
      if (preCitations.length > 0) {
        startItem.citations = preCitations;
      }
      if (hits.length > 0) {
        startItem.summary = `已参考 ${uniqueHitFiles.length} 份知识库资料（${uniqueHitFiles.slice(0, 2).join('、')}${uniqueHitFiles.length > 2 ? ' 等' : ''}）`;
      }
      emit('tool_end', {
        toolCallId: kbCallId,
        toolName: 'search_knowledge_base',
        status: 'done',
        resultPreview: preview,
        ...(preCitations.length > 0 ? { citations: preCitations } : {})
      });

      if (hits.length > 0) {
        kbContextBlock =
          '## 已勾选知识库检索到的权威原文片段（回答时请优先依据并注明标准格式 `[出处：知识库名 / 文件名 #片段N]`；如片段被截断请调用 `read_knowledge_base_file` 继续读全，原文未提及请明确说明「原文没有提及」）\n' +
          formatExpandedKbHitsForPrompt(this.appDb, user.tenantId, hits, { expandNeighbors: true, maxPerBlockChars: 1750 });
      } else {
        kbContextBlock =
          '## 知识库检索提示\n已勾选的知识库未检索到与当前问题直接匹配的原文，若需核对完整文档可调用 `read_knowledge_base_file`，确实未提及请诚实说明「原文没有提及」。';
      }
    } else if (delegateDepth === 0 && !shouldSkipAutoKbLightSearch(userContent)) {
      const autoHits = quickLocalSearchAccessibleKbs(this.appDb, user.tenantId, user.id, userContent, 4, 5.6);
      if (autoHits.length > 0) {
        const kbCallId = newId('kba');
        const uniqueAutoFiles = Array.from(new Set(autoHits.map((h) => h.fileName)));
        const preview = `已自动匹配 ${autoHits.length} 段参考内容，来自：${uniqueAutoFiles.join('、')}`;
        const autoCitations: KbToolCitationDTO[] = autoHits.map((h) => ({
          kbId: h.kbId,
          kbName: h.kbName,
          fileId: h.fileId,
          fileName: h.fileName,
          chunkIndex: h.chunkIndex,
          snippet: h.snippet.slice(0, 220)
        }));
        const autoItem: ToolEventDTO = {
          toolCallId: kbCallId,
          toolName: 'search_knowledge_base',
          summary: `已参考 ${uniqueAutoFiles.length} 份知识库资料（${uniqueAutoFiles.slice(0, 2).join('、')}${uniqueAutoFiles.length > 2 ? ' 等' : ''}）`,
          status: 'done',
          resultPreview: preview,
          citations: autoCitations
        };
        toolEvents.push(autoItem);
        emit('tool_start', { ...autoItem, status: 'running' });
        emit('tool_end', {
          toolCallId: kbCallId,
          toolName: 'search_knowledge_base',
          status: 'done',
          resultPreview: preview,
          citations: autoCitations
        });
        kbContextBlock =
          '## 自动命中的空间知识库参考片段（若与问题相关请优先参考并注明标准格式 `[出处：知识库名 / 文件名 #片段N]`；如片段截断可直接调 `read_knowledge_base_file` 读全）\n' +
          formatExpandedKbHitsForPrompt(this.appDb, user.tenantId, autoHits, { expandNeighbors: true, maxPerBlockChars: 1750 });
      }
    }

    // v0.15.0: Built-in Bots use the unified 3-layer progressive skill system (retiring the broken dual-track roleAssetSlug loader);
    // standalone sessions without a Bot retain selectedExpertId support.
    const expertCtx = !bot && selectedExpertId ? loadExpertPromptContext(this.appDb.repoRoot, selectedExpertId) : null;
    const activeValidatorName = bot?.validatorName || null;

    // v0.10.0: All bots and sessions inherit all enabled general cross-cutting skills by default,
    // while prioritizing each Bot's assigned domain skills and strictly honoring user & governance toggles.
    const govDisabledSkills =
      user.role === 'admin'
        ? new Set<string>()
        : new Set(getTenantGovernance(this.appDb, user.tenantId).disabledSkillIds);
    const allEnabledSkills = listSkillsForUser(this.appDb, user.tenantId, user.id).filter(
      (s) => s.enabled && s.kind === 'skill' && !govDisabledSkills.has(s.id)
    );
    const preferredSkillSet = new Set(bot?.skillIds || []);
    const orderedSkills =
      preferredSkillSet.size > 0
        ? [
            ...allEnabledSkills.filter((s) => preferredSkillSet.has(s.id) || preferredSkillSet.has(s.slug)),
            ...allEnabledSkills.filter((s) => !preferredSkillSet.has(s.id) && !preferredSkillSet.has(s.slug))
          ]
        : allEnabledSkills;

    // v0.7.3: Explicit Pi-native `/skill:<slug>` command resolution (strictly honors enabled skills!)
    let invokedSkillsBlock = '';
    const seenSkillIds = new Set<string>();
    const usedSkillsThisRun = new Map<string, SkillTelemetryTriggerMode>();
    const trackSkillUsage = (slug: string, triggerMode: SkillTelemetryTriggerMode) => {
      const clean = String(slug || '').trim();
      if (!clean) return;
      const prev = usedSkillsThisRun.get(clean);
      if (!prev || prev === 'auto') {
        usedSkillsThisRun.set(clean, triggerMode);
      }
    };
    const skillCmdMatches = Array.from(
      userContent.matchAll(/(?:^|\s)\/skill:([\u4e00-\u9fa5A-Za-z0-9_.-]+)/gi)
    );
    if (skillCmdMatches.length > 0) {
      const loadedGuides: string[] = [];
      for (const m of skillCmdMatches) {
        if (loadedGuides.length >= 3) break;
        const token = (m[1] || '').trim().toLowerCase();
        if (!token) continue;
        const matched = allEnabledSkills.find(
          (s) =>
            s.slug.toLowerCase() === token ||
            s.id.toLowerCase() === token ||
            s.name.toLowerCase() === token ||
            s.label.toLowerCase() === token
        );
        if (!matched || seenSkillIds.has(matched.id)) continue;
        seenSkillIds.add(matched.id);
        const detail = getSkillDetailForUser(this.appDb, user.tenantId, user.id, matched.id);
        if (!detail) continue;
        const callId = newId('skc');
        const guideText = (detail.skillMd || matched.desc || '').trim().slice(0, 8000);
        const evItem: ToolEventDTO = {
          toolCallId: callId,
          toolName: 'load_skill_guide',
          summary: `按 /skill:${matched.slug} 启用技能「${matched.label}」`,
          status: 'done',
          resultPreview: `已加载完整操作规范（${guideText.length} 字）`
        };
        toolEvents.push(evItem);
        emit('tool_start', { ...evItem, status: 'running' });
        emit('tool_end', {
          toolCallId: callId,
          toolName: 'load_skill_guide',
          status: 'done',
          resultPreview: evItem.resultPreview
        });
        loadedGuides.push(`### 技能「${matched.label}」(\`/skill:${matched.slug}\`)\n${guideText}`);
        trackSkillUsage(matched.slug, 'manual_cmd');
      }
      if (loadedGuides.length > 0) {
        invokedSkillsBlock =
          '## 用户通过 /skill: 显式调用的技能规程（本次回复必须严格按以下规程执行并交付）\n\n' +
          loadedGuides.join('\n\n');
      }
    }

    // v0.12.0: Deterministic Skill Auto-Pre-Injection for low-cost models (skip duplicates of /skill: and loaded roleAsset)
    const excludeFromAuto = new Set<string>(seenSkillIds);
    if (expertCtx?.expert.slug) {
      const strippedRoleSlug = expertCtx.expert.slug.replace(/^teachcub-/, '');
      excludeFromAuto.add(strippedRoleSlug);
      excludeFromAuto.add(`sk-${strippedRoleSlug}`);
    }
    const autoSkillResult = selectAutoInjectedSkills({
      appDb: this.appDb,
      tenantId: user.tenantId,
      userId: user.id,
      bot,
      allEnabledSkills,
      userContent,
      extraContextBlock,
      excludeSkillIds: excludeFromAuto,
      maxSkills: 2
    });
    const alreadyLoadedIds = new Set<string>([...seenSkillIds]);
    for (const sk of autoSkillResult.skills) {
      alreadyLoadedIds.add(sk.id);
      alreadyLoadedIds.add(sk.slug);
      trackSkillUsage(sk.slug, 'auto');
    }
    const skillsSummary = buildCompactSkillsSummary(
      orderedSkills,
      bot?.skillIds || [],
      alreadyLoadedIds,
      bot?.capabilityPolicy?.unselectedSkills ?? 'enabled'
    );

    // v0.12.0: Per-Bot persistent notes (rules / lessons / background) & pre-flight premises gate
    const botNotes = bot ? listBotNotesForUser(this.appDb, user.tenantId, user.id, bot.id) : [];
    const botNotesSection = bot ? formatBotNotesPromptBlock(botNotes, bot.name) : '';
    const isInteractiveForGate = rootSourceType !== 'im' && rootSourceType !== 'scheduled';
    const premisesGateSection = bot ? buildPremisesGateSection(bot, isInteractiveForGate) : '';
    let savedBotNoteThisTurn = false;

    // Coordinator delegation roster section (includes uninstalled built-in specialists + 6 expert team templates)
    let delegateRosterSection = '';
    if (bot && delegateDepth < 1 && bot.allowedDelegateBotIds.length > 0) {
      const canAny = bot.allowedDelegateBotIds.includes('*');
      const candidates = listBotsForUser(this.appDb, user).filter(
        (b) =>
          b.id !== bot.id &&
          b.roleType !== 'coordinator' &&
          (canAny || bot.allowedDelegateBotIds.includes(b.id) || bot.allowedDelegateBotIds.includes(b.slug))
      );
      const teamTemplates = canAny ? listBotTeamsForUser(this.appDb, user) : [];
      if (candidates.length > 0) {
        const botLines = candidates
          .map(
            (c) =>
              `- **${c.name}**(\`${c.slug}\`): ${c.shortTitle || c.duty.slice(0, 26)}`
          )
          .join('\n');
        const teamLines =
          teamTemplates.length > 0
            ? '\n专家团模板（`create_team_group`）：' +
              teamTemplates.map((t) => `${t.name}(\`${t.slug}\`)`).join('、')
            : '';
        delegateRosterSection =
          '## 调度与专职名册\n' +
          '- 能 1 位专家端到端交付的直接 `delegate_to_bot`（写清 `doneMeans` 验收标准）；跨岗复合任务先 `create_team_group` 再派活，**无前后依赖的子任务可同轮并行派发**，有依赖的按序接力。\n' +
          '- 系统会自动把本轮聊天附件与项目口径卡透传给专家，并对缺项自动打回补修 1 轮；专家已落盘满足要求的成品后**直接整合汇报交付**，不要再重复派发同一专家或转交他人反复润色/复审（除非用户明确要求独立审校）。\n' +
          botLines +
          teamLines;
      }
    }

    const recentUserContext = [
      userContent,
      ...history
        .filter((h) => h.role === 'user')
        .slice(-2)
        .map((h) => h.content)
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1200);

    const legacyMemoryBlock = effectiveSkipPersonalMemory
      ? ''
      : loadMemoryPromptBlock(
          this.appDb,
          user.tenantId,
          user.id,
          Boolean(settings.memoryEnabled),
          recentUserContext
        );
    const wikiMemorySummaryBlock = effectiveSkipPersonalMemory
      ? ''
      : loadRecentWikiMemorySummaryBlock(
          this.appDb,
          user.tenantId,
          user.id,
          Boolean(settings.memoryEnabled),
          8,
          bot?.id || null,
          recentUserContext
        );
    const memorySection = [legacyMemoryBlock, wikiMemorySummaryBlock].filter(Boolean).join('\n\n');

    const projectContextSection = buildProjectContextPromptBlock(
      this.appDb,
      user.tenantId,
      user.id,
      effectiveProjectId
    );
    const turnAttachmentContext = extractTurnChatAttachmentContext(
      userContent,
      history,
      this.appDb,
      user.tenantId,
      user.id,
      effectiveProjectId
    );

    const tools = this.buildWorkspaceTools({
      user,
      sessionId,
      sourceType,
      sourceTitle,
      projectId: effectiveProjectId,
      selectedKbIds: effectiveKbIds,
      emit,
      bot,
      mode,
      permission,
      fallbackModelId: effectiveModelId,
      fallbackThinking: effectiveThinking,
      delegateDepth,
      rootSourceType,
      delegateTraces,
      attachments,
      turnAttachmentContext,
      guard,
      getAssistantTextLength: () => fullContent.length,
      parentGetAssistantTextLength,
      onClarityResolvedTextNote: (note: string) => {
        pendingClaritySummaryNote = pendingClaritySummaryNote
          ? `${pendingClaritySummaryNote.trimEnd()}\n${note.trimStart()}`
          : note;
        needsParagraphBreakBeforeText = true;
      },
      onDelegatedClarityResolved,
      onBotNoteSaved: () => {
        savedBotNoteThisTurn = true;
      },
      onSkillUsed: (skillSlug, triggerMode) => {
        trackSkillUsage(skillSlug, triggerMode);
      }
    });

    const isMock = provider.baseUrl.startsWith('mock://');
    const streamFn: StreamFn = isMock
      ? createMockPiStreamFn(new Set(tools.map((t) => t.name)))
      : isAnthropicEndpoint
        ? (model, context, options) => {
            const rawOpts = (options || {}) as Record<string, unknown>;
            const prevOnPayload = typeof rawOpts.onPayload === 'function' ? rawOpts.onPayload : undefined;
            const opts = useProviderDefault
              ? (() => {
                  const { reasoning: _r, ...rest } = rawOpts;
                  return rest;
                })()
              : isThinkingOff
                ? {
                    ...rawOpts,
                    onPayload: (payload: unknown, m: unknown) => {
                      const next = prevOnPayload ? prevOnPayload(payload, m) : payload;
                      return applyThinkingOffToPayload(next ?? payload, thinkingFormat, true);
                    }
                  }
                : rawOpts;
            return streamAnthropicMessages(model as Model<'anthropic-messages'>, context, {
              ...(opts || {}),
              apiKey: provider.apiKey || 'local-no-key'
            });
          }
        : (model, context, options) => {
            const rawOpts = (options || {}) as Record<string, unknown>;
            const prevOnPayload = typeof rawOpts.onPayload === 'function' ? rawOpts.onPayload : undefined;
            const opts = useProviderDefault
              ? (() => {
                  const { reasoning: _r, maxTokens: _mt, ...rest } = rawOpts;
                  return rest;
                })()
              : isThinkingOff
                ? {
                    ...rawOpts,
                    onPayload: (payload: unknown, m: unknown) => {
                      const next = prevOnPayload ? prevOnPayload(payload, m) : payload;
                      return applyThinkingOffToPayload(next ?? payload, thinkingFormat, false);
                    }
                  }
                : rawOpts;
            return streamOpenAICompletions(model as Model<'openai-completions'>, context, {
              ...(opts || {}),
              apiKey: provider.apiKey || 'local-no-key'
            });
          };

    const connectorsSummary = tools
      .filter((t) => t.name.startsWith('mcp_'))
      .map((t) => `- ${t.label} (${t.name})：${t.description}`)
      .join('\n');

    const agent = new Agent({
      initialState: {
        systemPrompt: buildSystemPrompt({
          globalInstructions: settings.globalInstructions,
          mode,
          projectId: effectiveProjectId,
          bot,
          premisesGateSection,
          botNotesSection,
          projectContextSection,
          delegateRosterSection,
          expertSection: expertCtx?.systemSection,
          autoSkillsBlock: autoSkillResult.promptBlock,
          skillsSummary,
          connectorsSummary,
          invokedSkillsBlock,
          memorySection,
          kbContextBlock,
          hasKnowledgeBase: tools.some(
            (t) => t.name === 'search_knowledge_base' || t.name === 'read_knowledge_base_file'
          ),
          extraContextBlock,
          hasBrowserEngine: Boolean(this.browserEngine),
          hasProjectScript: tools.some((t) => t.name === 'run_project_script'),
          hasLocalShell: tools.some((t) => t.name === 'run_local_command')
        }),
        model: piModel,
        thinkingLevel: mapThinkingLevel(effectiveThinking),
        tools,
        messages: historyToPiMessages(history, this.appDb, user.tenantId, user.id)
      },
      streamFn,
      getApiKey: () => provider.apiKey || 'local-no-key',
      sessionId,
      maxRetryDelayMs: 6000,
      transformContext: (messages) =>
        applyHarnessContextTransform(
          messages,
          guard,
          harnessOverrides?.contextCompactTriggerChars !== undefined ? undefined : piModel.contextWindow
        ),
      beforeToolCall: async ({ toolCall, args }, signal) => {
        const guardCheck = guard.checkBeforeTool(toolCall.name);
        if (guardCheck) return guardCheck;

        if (toolCall.name === 'run_local_command') {
          const argObj = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
          const cmd = String(argObj.command || '').trim();
          const projectDir = effectiveProjectId
            ? getProjectWorkspaceDir(this.appDb, user.tenantId, effectiveProjectId)
            : null;
          const targetCwd = typeof argObj.cwd === 'string' && argObj.cwd.trim() ? argObj.cwd.trim() : projectDir || undefined;
          const cls = classifyLocalCommand(cmd, { cwd: targetCwd, projectDir });
          if (cls.tier === 'blocked') {
            return { block: true, reason: cls.reason };
          }
          if (mode === 'plan' && cls.tier !== 'silent_readonly') {
            return {
              block: true,
              reason: '当前处于「规划」模式，仅允许只读诊断命令，非只读执行已禁用，请先确认方案后再切回智能体模式。'
            };
          }
          if (cls.tier === 'needs_approval') {
            if (!isInteractiveForGate) {
              return {
                block: true,
                reason: `${cls.reason}（当前为非交互通道，已安全拦截，请在 Telo 桌面端内点击确认后执行）。`
              };
            }
            if (!this.hasRememberedApproval(sessionId, toolCall.name)) {
              const decision = await guard.runPaused(() =>
                this.waitForToolApproval(
                  user,
                  sessionId,
                  toolCall.name,
                  {
                    command: cmd,
                    cwd: targetCwd || '(默认目录)',
                    purpose: typeof argObj.purpose === 'string' ? argObj.purpose : '',
                    riskNote: cls.reason
                  },
                  emit,
                  signal,
                  delegateDepth > 0 && bot ? bot.name : undefined
                )
              );
              if (decision === 'rejected') {
                return { block: true, reason: '用户已拒绝执行本次本机终端修改命令。' };
              }
            }
          }
          return undefined;
        }

        if (WRITE_TOOLS.has(toolCall.name)) {
          if (mode === 'plan') {
            return {
              block: true,
              reason: '当前处于「规划」模式，写文件工具已禁用，请先与用户确认方案后再切回智能体模式。'
            };
          }
          if (permission === 'ask' && !this.hasRememberedApproval(sessionId, toolCall.name)) {
            const decision = await guard.runPaused(() =>
              this.waitForToolApproval(
                user,
                sessionId,
                toolCall.name,
                args,
                emit,
                signal,
                delegateDepth > 0 && bot ? bot.name : undefined
              )
            );
            if (decision === 'rejected') {
              return { block: true, reason: '用户已拒绝本次写入项目文件的请求。' };
            }
          }
        }
        return undefined;
      },
      afterToolCall: async ({ toolCall, args, result, isError }) => {
        guard.recordToolOutcome(toolCall.name, isError);
        // Closed-loop auto-validator when a specialist with a bound Python validator writes/edits a file
        if (
          !isError &&
          activeValidatorName &&
          effectiveProjectId &&
          (toolCall.name === 'write_project_file' || toolCall.name === 'edit_project_file')
        ) {
          const argObj = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
          const targetFile = typeof argObj.name === 'string' ? argObj.name : '';
          if (shouldAutoRunValidator(activeValidatorName, targetFile)) {
            const absPath = resolveExistingProjectFilePathForUser(
              this.appDb,
              user.tenantId,
              user.id,
              effectiveProjectId,
              targetFile
            );
            if (absPath) {
              const valRes = runRoleValidatorScript(this.appDb.repoRoot, activeValidatorName, absPath, []);
              guard.recordEvent(`auto_validator:${activeValidatorName}`);
              const statusNote =
                valRes.exitCode === 0
                  ? `自动质检 ${activeValidatorName}.py 通过`
                  : `自动质检 ${activeValidatorName}.py 提示需修订（退出码 ${valRes.exitCode}）`;
              validatorReport = `${statusNote}：${valRes.output.slice(0, 240)}`;
              const existingText = Array.isArray(result.content)
                ? result.content
                    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
                    .map((c) => c.text)
                    .join('\n')
                : '';
              return {
                content: [
                  {
                    type: 'text',
                    text: `${existingText}\n\n【Harness 自动质检回执 · ${statusNote}】\n${valRes.output.slice(0, 600)}`
                  }
                ]
              };
            }
          }
        }
        return undefined;
      }
    });

    const unsub = agent.subscribe((ev: AgentEvent) => {
      if (ev.type === 'message_update') {
        const ae = ev.assistantMessageEvent;
        if (ae.type === 'text_delta') {
          if (needsParagraphBreakBeforeText && ae.delta.length > 0) {
            needsParagraphBreakBeforeText = false;
            if (pendingClaritySummaryNote) {
              const note = pendingClaritySummaryNote;
              pendingClaritySummaryNote = '';
              fullContent += note;
              emit('delta', { text: note });
            } else if (fullContent.trim().length > 0 && !/\n\n$/.test(fullContent)) {
              const sep = fullContent.endsWith('\n') ? '\n' : '\n\n';
              fullContent += sep;
              emit('delta', { text: sep });
            }
          }
          fullContent += ae.delta;
          emit('delta', { text: ae.delta });
        } else if (ae.type === 'thinking_delta') {
          fullThinking += ae.delta;
          emit('thinking_delta', { text: ae.delta });
        }
      } else if (ev.type === 'tool_execution_start') {
        if (fullContent.trim().length > 0) {
          needsParagraphBreakBeforeText = true;
        }
        const argObj = (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Record<string, unknown>;
        const toolLabels: Record<string, string> = {
          list_project_files: '查看项目文件列表',
          write_project_file: `${String(argObj.name || '新文件')}`,
          edit_project_file: `修改 ${String(argObj.name || '文件')}`,
          read_project_file: `${String(argObj.name || '文件')}`,
          find_project_files: `查找「${String(argObj.pattern || '*')}」`,
          rename_project_file: `${String(argObj.oldName || '')} → ${String(argObj.newName || '')}`,
          export_office_document: `生成 ${String(argObj.fileName || '成品文档')}`,
          create_pptx_deck: `制作 PPT ${String(argObj.fileName || '演示文稿.pptx')}`,
          read_pptx_deck: `读取 PPT ${String(argObj.fileName || '演示文稿.pptx')}`,
          edit_pptx_deck: `局部修改 PPT ${String(argObj.fileName || '演示文稿.pptx')}`,
          patch_docx_section: `局部修改 Word ${String(argObj.fileName || '文档.docx')}`,
          patch_xlsx_cells: `局部修改表格 ${String(argObj.fileName || '表格.xlsx')}`,
          manage_task_checklist: '更新任务进度清单',
          ask_clarification: `${String(argObj.title || '确认关键前提').slice(0, 32)}`,
          load_skill_guide: `读取「${String(argObj.skillId || '')}」操作规范`,
          read_skill_reference: `查阅「${String(argObj.skillId || '')}」参考模板 ${String(argObj.refPath || '')}`,
          read_chat_attachment: `读取对话附件全文`,
          delegate_to_bot: `请 ${getBotByIdOrSlug(this.appDb, user.tenantId, String(argObj.targetBot || ''))?.name || String(argObj.targetBot || '')} 协助处理`,
          list_workspace_resources: '查看空间助手与资源概览',
          create_or_update_bot: argObj.updateExistingSlug
            ? `更新助手「${String(argObj.name || argObj.updateExistingSlug)}」`
            : `新建专职助手「${String(argObj.name || '新助手')}」`,
          create_team_group: `组建协作群「${String(argObj.name || '协作群')}」`,
          manage_scheduled_task:
            argObj.action === 'create'
              ? `创建定时任务「${String(argObj.name || '')}」`
              : argObj.action === 'toggle'
                ? '切换定时任务启停状态'
                : argObj.action === 'delete'
                  ? '删除定时任务'
                  : '查看空间定时任务',
          search_personal_memory: argObj.query
            ? `查阅个人记忆「${String(argObj.query).slice(0, 24)}」`
            : '查阅全部个人记忆',
          save_personal_memory: `记录个人记忆「${String(argObj.title || '').slice(0, 24)}」`,
          delete_personal_memory: `删除个人记忆「${String(argObj.keyword || '').slice(0, 24)}」`,
          save_bot_note: `记入岗位备忘「${String(argObj.content || '').slice(0, 28)}」`,
          update_project_context: '更新项目共享口径卡',
          run_project_script: argObj.purpose
            ? `运行脚本：${String(argObj.purpose).slice(0, 34)}`
            : `运行 ${argObj.language === 'python' ? 'Python' : 'Node'} 项目计算脚本`,
          run_local_command: argObj.purpose
            ? `本机终端：${String(argObj.purpose).slice(0, 38)}`
            : `执行终端命令「${String(argObj.command || '').slice(0, 38)}」`,
          search_project_files: `搜索「${String(argObj.query || '').slice(0, 32)}」`,
          search_knowledge_base: `查找「${String(argObj.query || '').slice(0, 36)}」相关资料`,
          read_knowledge_base_file: argObj.fileName
            ? argObj.query
              ? `精读「${String(argObj.fileName).slice(0, 30)}」中「${String(argObj.query).slice(0, 18)}」相关章节`
              : argObj.startChunk
                ? `精读「${String(argObj.fileName).slice(0, 32)}」第 ${String(argObj.startChunk)} 段起原文`
                : `精读知识库文档「${String(argObj.fileName).slice(0, 34)}」`
            : '查看可用知识库文档列表',
          run_role_validator: `核验文件 ${String(argObj.fileName || '')}`,
          fetch_url: `读取网页 ${String(argObj.url || '').slice(0, 40)}`,
          web_search: `联网搜索「${String(argObj.query || '').slice(0, 56)}」`,
          fetch_webpage: `读取网页 ${String(argObj.url || '').slice(0, 40)}`,
          browser_navigate: `浏览器打开 ${String(argObj.url || '').slice(0, 40)}`,
          browser_click: `浏览器点击 ${String(argObj.ref || argObj.text || argObj.selector || '页面位置').slice(0, 28)}`,
          browser_type: `浏览器${argObj.ref ? `在 ${String(argObj.ref)} ` : ''}输入「${String(argObj.text || '').slice(0, 24)}」`,
          browser_read_page: '读取右侧浏览器当前页面',
          format_academic_citation: `按 ${String(argObj.style || 'gbt7714').toLowerCase() === 'gbt7714' ? 'GB/T 7714' : String(argObj.style || '').toUpperCase()} 标准排版`,
          export_ics_calendar: `生成日程 ${String(argObj.fileName || '')}`,
          generate_quiz_sheet: `生成测验卷 ${String(argObj.fileName || '')}`,
          analyze_csv_table: `分析表格 ${String(argObj.fileName || '')}`,
          call_custom_connector: '调用外部服务'
        };
        const matchedTool = tools.find((t) => t.name === ev.toolName);
        const summary =
          toolLabels[ev.toolName] ||
          (matchedTool?.label ? `调用连接器：${matchedTool.label}` : ev.toolName);
        const item: ToolEventDTO = {
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          summary,
          status: 'running'
        };
        toolEvents.push(item);
        emit('tool_start', item);
      } else if (ev.type === 'tool_execution_end') {
        const preview = Array.isArray(ev.result?.content)
          ? ev.result.content
              .filter((c: { type?: string }) => c.type === 'text')
              .map((c: { text?: string }) => c.text || '')
              .join('\n')
              .slice(0, 300)
          : '';
        const status: ToolEventDTO['status'] = ev.isError
          ? preview.includes('拒绝')
            ? 'rejected'
            : 'error'
          : 'done';
        const rawDetails = ev.result?.details as { citations?: KbToolCitationDTO[] } | undefined;
        const citations =
          Array.isArray(rawDetails?.citations) && rawDetails.citations.length > 0
            ? rawDetails.citations
            : undefined;
        const existing = toolEvents.find((t) => t.toolCallId === ev.toolCallId);
        if (existing) {
          existing.status = status;
          existing.resultPreview = preview;
          if (citations) {
            existing.citations = citations;
          }
        }
        emit('tool_end', {
          toolCallId: ev.toolCallId,
          toolName: ev.toolName,
          status,
          resultPreview: preview,
          ...(citations ? { citations } : {})
        });
      } else if (ev.type === 'turn_end') {
        if (ev.message.role === 'assistant' && ev.message.usage) {
          const u = ev.message.usage as {
            input?: number;
            output?: number;
            totalTokens?: number;
            cacheRead?: number;
            cacheWrite?: number;
          };
          const inTok = Number(u.input || 0);
          const outTok = Number(u.output || 0);
          const totTok = Number(u.totalTokens || inTok + outTok);
          tokenStats = {
            promptTokens: (tokenStats.promptTokens || 0) + inTok,
            completionTokens: (tokenStats.completionTokens || 0) + outTok,
            totalTokens: (tokenStats.totalTokens || 0) + totTok
          };
          guard.recordTurnUsage(inTok, outTok, {
            cacheReadTokens: Number(u.cacheRead || 0),
            cacheWriteTokens: Number(u.cacheWrite || 0)
          });
        } else {
          guard.recordTurnUsage(0, 0);
        }
      }
    });

    this.activeAgents.set(sessionId, agent);
    if (parentSessionId) {
      this.childToParentSession.set(sessionId, parentSessionId);
      let children = this.activeChildSessions.get(parentSessionId);
      if (!children) {
        children = new Set<string>();
        this.activeChildSessions.set(parentSessionId, children);
      }
      children.add(sessionId);
    }
    this.activeRunContexts.set(sessionId, {
      tenantId: user.tenantId,
      userId: user.id,
      emit,
      toolEvents,
      markParagraphBreak: () => {
        if (fullContent.trim().length > 0) {
          needsParagraphBreakBeforeText = true;
        }
      }
    });
    const onParentAbort = () => {
      try {
        if (!this.abortSession(sessionId)) {
          agent.abort();
        }
      } catch {
        // ignore abort error
      }
    };
    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort();
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }
    let finalStatus: 'done' | 'error' | 'aborted' = 'done';
    let runError = '';
    let warmReworkCount = 0;
    try {
      await agent.prompt(
        expandAttachmentMarkersForModel(userContent, this.appDb, user.tenantId, user.id, effectiveProjectId)
      );
      if (agent.state.errorMessage && !fullContent) {
        fullContent = `模型调用未完成：${agent.state.errorMessage}`;
        emit('delta', { text: fullContent });
        finalStatus = 'error';
        runError = agent.state.errorMessage;
      }

      // Speedup #3: Warm Agent instance reuse for bounded 1-round auto-rework (keeps all round-1 tool outputs/reads)
      if (finalStatus === 'done' && onBeforeFinalizeRework && !agent.signal?.aborted) {
        const reworkPlan = onBeforeFinalizeRework({
          content: fullContent,
          toolEvents,
          attachments,
          validatorReport
        });
        if (reworkPlan?.reworkPrompt) {
          warmReworkCount += 1;
          guard.recordEvent(reworkPlan.eventTag || 'auto_rework');
          const previousContent = fullContent;
          fullContent = '';
          needsParagraphBreakBeforeText = false;
          await agent.prompt(reworkPlan.reworkPrompt);
          if (!fullContent.trim()) {
            fullContent = previousContent;
          }
        }
      }

      // Deterministic anti-phantom-delivery guard: if a low-cost model role-played delegation or file export
      // without actually invoking tools, force 1 real retry so users never receive fake deliverables.
      if (finalStatus === 'done' && !isMock && delegateDepth === 0) {
        const phantomReason = detectPhantomDeliveryClaim({
          bot,
          replyContent: fullContent,
          toolEvents,
          attachments
        });
        if (phantomReason) {
          guard.recordEvent('anti_phantom_retry');
          fullContent = '';
          needsParagraphBreakBeforeText = false;
          emit('delta', { text: '\n\n（检测到上一段未实际调用工具，正在重新真实派活与生成成品…）\n\n' });
          await agent.prompt(`[系统硬校验拦截] ${phantomReason}`);
        }
      }

      // Deterministic safety net: capture explicit user standing corrections ("下次…/以后…/记住…")
      // into this Bot's persistent notes even if a low-cost model forgot to call save_bot_note.
      if (bot && delegateDepth === 0 && !savedBotNoteThisTurn && finalStatus === 'done') {
        const autoCorrection = extractUserCorrectionNote(userContent);
        if (autoCorrection) {
          try {
            const saved = upsertBotNoteForUser(this.appDb, user.tenantId, user.id, bot.id, autoCorrection);
            const noteCallId = newId('bnauto');
            const kindLabel =
              saved.note.kind === 'rule' ? '工作规矩' : saved.note.kind === 'lesson' ? '踩坑教训' : '长期背景';
            const autoEvent: ToolEventDTO = {
              toolCallId: noteCallId,
              toolName: 'save_bot_note',
              summary: `已自动记入「${bot.name}」${kindLabel}：${saved.note.content.slice(0, 30)}`,
              status: 'done',
              resultPreview: saved.note.content
            };
            toolEvents.push(autoEvent);
            emit('tool_start', { ...autoEvent, status: 'running' });
            emit('tool_end', {
              toolCallId: noteCallId,
              toolName: 'save_bot_note',
              status: 'done',
              resultPreview: saved.note.content
            });
            emit('workspace_updated', {
              scopes: ['bots'],
              action: 'bot_note_saved',
              botId: bot.id,
              noteId: saved.note.id
            });
          } catch {
            // ignore non-critical note capture errors
          }
        }
      }
    } catch (err) {
      finalStatus = agent.signal?.aborted ? 'aborted' : 'error';
      runError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
      unsub();
      this.activeAgents.delete(sessionId);
      this.activeRunContexts.delete(sessionId);
      if (parentSessionId) {
        this.childToParentSession.delete(sessionId);
        const children = this.activeChildSessions.get(parentSessionId);
        if (children) {
          children.delete(sessionId);
          if (children.size === 0) this.activeChildSessions.delete(parentSessionId);
        }
      }
      const durationMs = Date.now() - startedAtMs;
      finishAgentRun(this.appDb, runId, {
        status: finalStatus,
        stepsCount: Math.max(1, guard.turnsUsed),
        promptTokens: tokenStats.promptTokens || 0,
        completionTokens: tokenStats.completionTokens || 0,
        durationMs,
        validatorReport,
        harnessEvents: guard.harnessEvents,
        errorMessage: runError,
        resultSummary: finalStatus === 'done' ? extractRunResultSummary(fullContent) : ''
      });
      if (usedSkillsThisRun.size > 0) {
        const reworkTriggered =
          sourceTitle.includes('自动验收补修') ||
          delegateTraces.some((t) => (t.reworkCount || 0) > 0) ||
          guard.harnessEvents.some((e) => e.startsWith('auto_rework:'));
        recordSkillRunTelemetry(
          this.appDb,
          Array.from(usedSkillsThisRun.entries()).map(([skillSlug, triggerMode]) => ({
            tenantId: user.tenantId,
            runId,
            skillSlug,
            botSlug: bot?.slug || '',
            triggerMode,
            outcome: finalStatus,
            reworkTriggered,
            durationMs
          }))
        );
      }
    }

    const durationMs = Date.now() - startedAtMs;
    return {
      content: fullContent || '（本次回复为空）',
      thinking: fullThinking,
      model: effectiveModelId,
      tokenStats,
      toolEvents,
      runId,
      durationMs,
      delegateTraces,
      attachments,
      harnessEvents: guard.harnessEvents,
      validatorReport,
      ...(warmReworkCount > 0 ? { reworkCount: warmReworkCount } : {})
    };
  }

  /**
   * Shared low-thinking lightweight model caller for all background mini-tasks
   * (auto-title, predict-next-input, prompt enhancement, personal memory distillation).
   * Always resolves configured provider (following defaultModel when unspecified) and
   * requests low / disabled thinking with automatic graceful retry if upstream rejects extra fields.
   */
  private async callMiniTaskModel(
    user: UserDTO,
    opts: {
      preferredModel?: string;
      systemPrompt: string;
      userContent: string;
      temperature: number;
      maxTokens: number;
      timeoutMs: number;
    }
  ): Promise<{ text: string; usedModel: string } | null> {
    const userSettings = getUserSettings(this.appDb, user.id);
    const chosen = (opts.preferredModel || '').trim();
    const targetModelId =
      (chosen && chosen !== 'off' ? chosen : '') || (userSettings.defaultModel || '').trim();
    const provider = resolveProviderForModel(this.appDb, user.tenantId, user.id, targetModelId);
    if (!provider || provider.baseUrl.startsWith('mock://')) return null;

    const isSeededPlaceholderLocal =
      !provider.apiKey && provider.name === '本地算力盒子 (OpenAI 兼容)';
    if (isSeededPlaceholderLocal) return null;
    if (!provider.apiKey && !isLocalOrMockBaseUrl(provider.baseUrl)) return null;

    const actualModel =
      targetModelId && provider.models.includes(targetModelId)
        ? targetModelId
        : provider.models[0] || targetModelId;
    if (!actualModel) return null;

    const isAnthropic =
      provider.presetId === 'anthropic' || /anthropic\.com|\/anthropic/i.test(provider.baseUrl);
    const sig = `${provider.baseUrl} ${actualModel}`.toLowerCase();
    const thinkingOffHint: Record<string, unknown> = isAnthropic
      ? { thinking: { type: 'disabled' } }
      : /openrouter\.ai/.test(sig)
        ? { reasoning: { effort: 'none' } }
        : /dashscope|qwen|siliconflow|hy4|hunyuan/.test(sig)
          ? { enable_thinking: false }
          : /deepseek|volces\.com|bigmodel\.cn|zhipu|glm|zcode|doubao/.test(sig)
            ? { thinking: { type: 'disabled' } }
            : { reasoning_effort: 'none' };

    const sendOnce = async (
      withThinkingOff: boolean,
      maxTokens: number,
      timeoutMs: number
    ): Promise<{ ok: boolean; status: number; text: string; finishReason?: string; hasReasoning?: boolean }> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        if (isAnthropic) {
          const resp = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/v1/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': provider.apiKey,
              'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
              model: actualModel,
              max_tokens: maxTokens,
              temperature: opts.temperature,
              ...(withThinkingOff ? thinkingOffHint : {}),
              system: opts.systemPrompt,
              messages: [{ role: 'user', content: opts.userContent }]
            }),
            signal: controller.signal
          });
          if (!resp.ok) return { ok: false, status: resp.status, text: '' };
          const data = (await resp.json()) as {
            stop_reason?: string;
            content?: Array<{ type?: string; text?: string }>;
          };
          const out = (data.content || [])
            .filter((c) => c.type === 'text' && c.text)
            .map((c) => c.text)
            .join('\n')
            .replace(/<think>[\s\S]*?<\/think>/gi, '')
            .trim();
          const hasReasoning = (data.content || []).some((c) => c.type === 'thinking');
          return {
            ok: Boolean(out),
            status: resp.status,
            text: out,
            finishReason: data.stop_reason === 'max_tokens' ? 'length' : data.stop_reason,
            hasReasoning
          };
        }

        const resp = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {})
          },
          body: JSON.stringify({
            model: actualModel,
            temperature: opts.temperature,
            max_tokens: maxTokens,
            ...(withThinkingOff ? thinkingOffHint : {}),
            messages: [
              { role: 'system', content: opts.systemPrompt },
              { role: 'user', content: opts.userContent }
            ]
          }),
          signal: controller.signal
        });
        if (!resp.ok) return { ok: false, status: resp.status, text: '' };
        const data = (await resp.json()) as {
          choices?: Array<{
            finish_reason?: string;
            message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
          }>;
          usage?: { completion_tokens_details?: { reasoning_tokens?: number } };
        };
        const choice = data.choices?.[0];
        const out = (choice?.message?.content || '')
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .trim();
        const hasReasoning = Boolean(
          choice?.message?.reasoning_content ||
            choice?.message?.reasoning ||
            (data.usage?.completion_tokens_details?.reasoning_tokens || 0) > 0
        );
        return {
          ok: Boolean(out),
          status: resp.status,
          text: out,
          finishReason: choice?.finish_reason,
          hasReasoning
        };
      } finally {
        clearTimeout(timer);
      }
    };

    const modelCacheKey = `${provider.baseUrl}::${actualModel}`;
    const forcedThinkingTokens = Math.max(opts.maxTokens, 768);
    const forcedThinkingTimeout = Math.max(opts.timeoutMs, 12000);

    try {
      if (this.forcedThinkingMiniModels.has(modelCacheKey)) {
        const direct = await sendOnce(false, forcedThinkingTokens, forcedThinkingTimeout);
        if (direct.ok && direct.text) {
          return { text: direct.text, usedModel: actualModel };
        }
        return null;
      }

      const first = await sendOnce(true, opts.maxTokens, opts.timeoutMs);
      if (first.ok && first.text) {
        return { text: first.text, usedModel: actualModel };
      }
      if (first.status === 200 && !first.text) {
        if (first.finishReason === 'length' || first.hasReasoning) {
          this.forcedThinkingMiniModels.add(modelCacheKey);
        }
        const retry = await sendOnce(false, forcedThinkingTokens, forcedThinkingTimeout);
        if (retry.ok && retry.text) {
          return { text: retry.text, usedModel: actualModel };
        }
      } else if (first.status === 400 || first.status === 422) {
        const retry = await sendOnce(false, Math.max(opts.maxTokens, 160), opts.timeoutMs);
        if (retry.ok && retry.text) {
          return { text: retry.text, usedModel: actualModel };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  async enhancePrompt(
    user: UserDTO,
    rawText: string,
    selectedKbNames: string[] = []
  ): Promise<EnhancePromptResponse> {
    const cleaned = rawText.trim();
    const userSettings = getUserSettings(this.appDb, user.id);
    const preferredModel = (userSettings.enhancePromptModel || '').trim();
    const kbHint = selectedKbNames.length ? `已挂载知识库：${selectedKbNames.join('、')}。\n` : '';

    const live = await this.callMiniTaskModel(user, {
      preferredModel,
      systemPrompt:
        '你是中文提示词优化助手。请基于用户输入的原始草稿做克制而精准的润色：完整保留原意，按任务轻重适度补全目标、关键约束和期望输出形式；如涉及事实数据或规范，补充「缺项标注【待补充】、不编造」要求。不要生硬套模板或把简单需求拉成长篇八股。只输出优化后的提示词正文，不加前后客套话。',
      userContent: `${kbHint}原始输入：${cleaned}`,
      temperature: 0.3,
      maxTokens: 480,
      timeoutMs: 9000
    });
    if (live?.text) {
      return { enhanced: live.text, usedModel: live.usedModel };
    }

    const fallbackModel = preferredModel || userSettings.defaultModel || 'local';
    const kbLine = selectedKbNames.length
      ? `\n2. 优先依据已挂载知识库（${selectedKbNames.join('、')}）中的原文内容，并在结论处注明出处。`
      : '\n2. 如缺少关键基础数据或规范原文，请明确标注【待补充】，绝不编造。';

    const enhanced = `请围绕以下需求给出清晰、可直接使用的中文结果：\n\n【目标】\n${cleaned}\n\n【要求】\n1. 先给核心结论或结构框架，再展开具体内容。${kbLine}\n3. 结尾简要列出待确认项或下一步建议。`;

    return { enhanced, usedModel: `${fallbackModel} (structured-fallback)` };
  }

  async generateShortTitle(user: UserDTO, firstUserText: string): Promise<string | null> {
    const userSettings = getUserSettings(this.appDb, user.id);
    const rawSetting = (userSettings.autoTitleModel ?? '').trim();
    if (rawSetting === 'off') return null;

    let textBody = firstUserText || '';
    let attachmentNames: string[] = [];
    const attMatch = /^<!--TELO_ATT:([\s\S]*?)-->\r?\n?/.exec(textBody);
    if (attMatch) {
      textBody = textBody.slice(attMatch[0].length);
      try {
        const items = JSON.parse(attMatch[1] || '[]') as Array<{ name?: string }>;
        if (Array.isArray(items)) {
          attachmentNames = items
            .map((it) => (typeof it?.name === 'string' ? it.name.trim() : ''))
            .filter(Boolean);
        }
      } catch {
        // ignore malformed attachment marker
      }
    }

    const cleaned = textBody
      .replace(/^[\s]*(?:请|麻烦|帮忙|帮我|你能帮我|请你帮我|请帮我|能不能帮我)+/u, '')
      .replace(/\s+/g, ' ')
      .trim();
    const effectiveSource =
      cleaned || (attachmentNames.length > 0 ? `分析 ${attachmentNames.slice(0, 2).join('、')}` : '');
    if (!effectiveSource) return null;

    const modelInput =
      attachmentNames.length > 0 && cleaned
        ? `附件：${attachmentNames.slice(0, 2).join('、')}\n需求：${cleaned}`
        : effectiveSource;

    const live = await this.callMiniTaskModel(user, {
      preferredModel: rawSetting,
      systemPrompt:
        '根据用户首条消息提炼一个 6 到 14 字的简洁中文对话标题。只输出标题本身，不要引号、前缀、技能英文名和多余标点。',
      userContent: modelInput.slice(0, 320),
      temperature: 0.2,
      maxTokens: 64,
      timeoutMs: 8000
    });
    if (live?.text) {
      const firstLine =
        live.text
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) || '';
      const raw = firstLine
        .replace(/^(?:标题|会话标题|对话标题)\s*[:：]\s*/u, '')
        .replace(/^[「"“'《*#\-•\s]+|[」"”'》.。!！?？*\s]+$/gu, '')
        .trim();
      const isBoilerplateIntro =
        /^我是(?:混元|DeepSeek|通义|千问|豆包|Kimi|智谱|AI|人工智能|一个)/u.test(raw) ||
        raw.length > 26;
      if (raw.length >= 2 && !isBoilerplateIntro) return raw.slice(0, 20);
    }

    const fallbackClean = effectiveSource
      .replace(/^(?:@[\u4e00-\u9fa5A-Za-z0-9_.-]+\s*)+/u, '')
      .replace(/(?:^|\s)\/skill:[a-zA-Z0-9_.-]+\s*/gi, ' ')
      .replace(
        /^(?:请)?(?:帮我)?(?:继续)?(?:严格)?(?:使用|调用|按照|按|用)\s*(?:[a-zA-Z0-9]+[-_][a-zA-Z0-9_.-]+\s*(?:技能|规程|规范)?|[a-zA-Z0-9_.-]+\s*(?:技能|规程|规范))[，,：:\s]*/iu,
        ''
      )
      .replace(/^(?:基于|根据|结合|针对|围绕)(?:我)?(?:刚)?(?:上传的|提供的|这份|这个|以下|附件中的)?\s*/u, '')
      .trim();
    const fallbackCandidate = fallbackClean || effectiveSource;
    const clauses = fallbackCandidate
      .split(/[。！？\n；;，,]/u)
      .map((c) => c.trim())
      .filter((c) => c.length >= 4 && !/^(?:使用|调用)\s*[a-zA-Z0-9]+[-_][a-zA-Z0-9_.-]+/i.test(c));
    const firstClause = clauses[0] || fallbackCandidate;
    return firstClause.length > 16 ? `${firstClause.slice(0, 15)}…` : firstClause;
  }

  async predictNextUserInput(
    user: UserDTO,
    userText: string,
    assistantText: string
  ): Promise<{ prediction: string; usedModel: string }> {
    const userSettings = getUserSettings(this.appDb, user.id);
    if (!userSettings.predictNextInput) {
      return { prediction: '', usedModel: 'disabled' };
    }
    const cleanUser = (userText || '')
      .replace(/^<!--TELO_ATT:[\s\S]*?-->\r?\n?/, '')
      .replace(/\s+/g, ' ')
      .trim();
    const cleanAssistant = assistantText.trim();
    if (!cleanUser || !cleanAssistant || cleanAssistant.length < 24) {
      return { prediction: '', usedModel: 'skipped' };
    }
    if (/本次回复为空|模型响应出错|请先配置模型服务商|暂未配置可用/u.test(cleanAssistant)) {
      return { prediction: '', usedModel: 'skipped' };
    }
    if (isTrivialGreetingOrAck(cleanUser) && cleanAssistant.length < 180) {
      return { prediction: '', usedModel: 'skipped' };
    }

    const preferredModel =
      userSettings.autoTitleModel && userSettings.autoTitleModel !== 'off'
        ? userSettings.autoTitleModel
        : '';
    const userSnippet = cleanUser.slice(0, 120);
    const assistantTail = cleanAssistantTailForPrediction(cleanAssistant, 220);

    const live = await this.callMiniTaskModel(user, {
      preferredModel,
      systemPrompt:
        '根据这轮问答结尾，预测用户下一句最可能发的简短中文指令（8-18字以内）。只输出这一句本身，不要引号、序号或解释。',
      userContent: `问：${userSnippet}\n答尾：${assistantTail}`,
      temperature: 0.3,
      maxTokens: 32,
      timeoutMs: 7000
    });
    if (live?.text) {
      const firstLine =
        live.text
          .replace(/<think>[\s\S]*?<\/think>/gi, '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) || '';
      const out = firstLine
        .replace(/^["“'「\-\d.、\s]+|["”'」]+$/gu, '')
        .trim();
      if (out.length >= 4 && out.length <= 30) {
        return { prediction: out, usedModel: live.usedModel };
      }
    }

    return { prediction: '', usedModel: 'unavailable' };
  }

  /**
   * v0.7.1: Ephemeral `/btw` side-question (borrows recent conversation context,
   * never writes to history, never mutates files or triggers tools).
   */
  async answerBtwQuestion(
    user: UserDTO,
    opts: {
      question: string;
      contextMessages: Array<{ sender: string; content: string }>;
      model?: string;
    }
  ): Promise<{ question: string; answer: string; usedModel: string; durationMs: number }> {
    const started = Date.now();
    const question = opts.question.trim();
    const userSettings = getUserSettings(this.appDb, user.id);
    const modelId =
      (opts.model || '').trim() ||
      (userSettings.defaultModel || '').trim() ||
      (userSettings.autoTitleModel || '').trim() ||
      'deepseek-flash';
    const provider = resolveProviderForModel(this.appDb, user.tenantId, user.id, modelId);
    const actualModel =
      provider && provider.models.includes(modelId) ? modelId : provider?.models[0] || modelId;

    const contextSummary = opts.contextMessages
      .slice(-6)
      .map((m) => `- ${m.sender}：${m.content.replace(/\s+/g, ' ').trim().slice(0, 260)}`)
      .join('\n');

    if (
      provider &&
      (provider.apiKey || isLocalOrMockBaseUrl(provider.baseUrl)) &&
      !provider.baseUrl.startsWith('mock://')
    ) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 14000);
        const isAnthropic =
          provider.presetId === 'anthropic' || provider.baseUrl.toLowerCase().includes('anthropic.com');

        if (isAnthropic) {
          const resp = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/v1/messages`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': provider.apiKey,
              'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
              model: actualModel,
              max_tokens: 512,
              system:
                '用户正在进行主线对话，但用 /btw 顺便提了一个临时插问。请结合附带的近期上下文，用简短清晰的中文直接给出答案（不超过 6 行）。不客套、不更改主线任务，也不要虚构未提供的数据。',
              messages: [
                {
                  role: 'user',
                  content: `${contextSummary ? `【当前对话近期上下文】\n${contextSummary}\n\n` : ''}【顺便一问】${question}`
                }
              ]
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (resp.ok) {
            const data = (await resp.json()) as { content?: Array<{ type?: string; text?: string }> };
            const out = (data.content || [])
              .filter((c) => c.type === 'text' && c.text)
              .map((c) => c.text)
              .join('\n')
              .trim();
            if (out) {
              return { question, answer: out, usedModel: actualModel, durationMs: Date.now() - started };
            }
          }
        } else {
          const resp = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {})
            },
            body: JSON.stringify({
              model: actualModel,
              temperature: 0.3,
              max_tokens: 512,
              messages: [
                {
                  role: 'system',
                  content:
                    '用户正在进行主线对话，但用 /btw 顺便提了一个临时插问。请结合附带的近期上下文，用简短清晰的中文直接给出答案（不超过 6 行）。不客套、不更改主线任务，也不要虚构未提供的数据。'
                },
                {
                  role: 'user',
                  content: `${contextSummary ? `【当前对话近期上下文】\n${contextSummary}\n\n` : ''}【顺便一问】${question}`
                }
              ]
            }),
            signal: controller.signal
          });
          clearTimeout(timer);
          if (resp.ok) {
            const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
            const out = (data.choices?.[0]?.message?.content || '').trim();
            if (out) {
              return { question, answer: out, usedModel: actualModel, durationMs: Date.now() - started };
            }
          }
        }
      } catch {
        // Fallback cleanly below
      }
    }

    // Crisp contextual local fallback (never pollutes history)
    const lastCtx = opts.contextMessages.slice(-1)[0];
    const ctxNote = lastCtx
      ? `（已结合当前对话最近一条由「${lastCtx.sender}」发送的上下文，本次提问不会写入主对话记录）`
      : '（本次顺便一问为独立临时卡片，不会写入主对话记录）';
    const answer = [
      `关于「**${question}**」的快捷说明：`,
      '',
      /学分|学时|换算/i.test(question)
        ? '- 高校常规换算口径为 **1 学分 ≈ 16～18 理论学时**（实验/实践环节通常为 24～32 学时或 1 周集中实践），具体以本校教务处现行修订办法为准。'
        : /比例|占比|评分|成绩/i.test(question)
          ? '- 建议在方案中明确过程性考核与期末考核的权重区间（常见 40% / 60% 或 50% / 50%），并列明每项评分细则以备审阅。'
          : `- 这是一条基于当前上下文的轻量旁白答复：如需把结论沉淀进主线或生成文件，直接在下方正常发送指令即可。`,
      '',
      ctxNote
    ].join('\n');

    return {
      question,
      answer,
      usedModel: `${actualModel} (local)`,
      durationMs: Math.max(1, Date.now() - started)
    };
  }

  /**
   * v0.7.4: Real LLM-gated personal memory distiller.
   * Uses lightweight background model to judge whether a turn contains durable personal facts,
   * decisions, or preferences — returning `{ shouldSave: false }` for capability queries / generic Q&A,
   * and structured distilled facts (never raw prompt dumps) when worth remembering.
   */
  async extractMemoryInsight(
    user: UserDTO,
    opts: {
      userText: string;
      assistantReply: string;
      existingPages: Array<{ id: string; title: string; summary: string; preview: string }>;
    }
  ): Promise<{
    shouldSave: boolean;
    matchPageId?: string | null;
    title?: string;
    tags?: string[];
    facts?: string[];
    note?: string;
    conflict?: { fieldLabel: string; oldValue: string; suggestedValue: string } | null;
  } | null> {
    const userSettings = getUserSettings(this.appDb, user.id);
    const preferredModel =
      userSettings.autoTitleModel && userSettings.autoTitleModel !== 'off'
        ? userSettings.autoTitleModel
        : '';

    const existingList =
      opts.existingPages.length > 0
        ? opts.existingPages
            .slice(0, 16)
            .map((p) => `- id=${p.id} | 标题=「${p.title}」 | 摘要=${p.summary.slice(0, 80)} | 已有要点=${p.preview.slice(0, 140)}`)
            .join('\n')
        : '（暂无已有记忆页）';

    const systemPrompt = [
      '你是个人私有记忆提炼器，只输出严格合法的 JSON（不要输出 Markdown 代码块或任何多余文字）。',
      '任务：判断下面这一轮对话是否包含「值得长期沉淀进用户个人记忆」的真实个人事实、明确偏好、岗位背景或已拍板的项目口径/硬指标。',
      '',
      '【必须返回 {"shouldSave": false} 的情况（严禁误记）】：',
      '1. 用户在问 AI 能做什么、支持事项、功能清单、产品怎么用、怎么绑定/配置；',
      '2. 通用知识科普、概念解释、泛化清单、或通篇标注【待补充】尚未落定事实的草稿；',
      '3. 纯粹的一次性写作/格式指令（如“按六类列出”“用中文清单呈现”“不要编造”）；',
      '4. 普通寒暄、感谢、泛泛追问，没有透露用户自身事实、偏好或已确定的项目决策；',
      '5. 一次性文档/PPT/Excel/网页生成任务（例如“帮我做个4页PPT”“整理这份会议纪要”）或带有「[测试]」「测试用」标记的演练请求，除非用户明确声明了自己的长期事实/偏好/已拍板规则。',
      '',
      '【应当返回 shouldSave: true 的情况】：',
      '1. 用户明确说出自己的学校类型、学院/部门、岗位、主讲课程、工作对象或长期格式/协作偏好；',
      '2. 用户拍板或告知了具体项目/课程/制度的确定指标、口径、时间节点或规则变更；',
      '3. 用户明确要求“记住 / 记一下 / 以后按这个标准来”。',
      '',
      '当 shouldSave 为 true 时，输出如下 JSON 结构：',
      '{"shouldSave":true,"matchPageId":null或已有页id,"title":"4到16字精准中文主题标题","tags":["标签1","标签2"],"facts":["提炼后的客观事实/偏好/决定（每条12-60字，绝不照抄用户提问或任务要求）"],"note":"一句话干净的纯文本摘要（不含#/*/---等Markdown符号）","conflict":null或{"fieldLabel":"冲突项","oldValue":"原记录旧值","suggestedValue":"本次新值"}}',
      '规则：若本次新事实与已有页某项明确数值/日期/规则相矛盾，必须填 conflict 而不是静默覆盖；标题和标签必须严格贴合真实内容，绝不强行归类到无关主题。'
    ].join('\n');

    const userPayload = [
      `【已有个人记忆页】\n${existingList}`,
      `【本轮用户输入】\n${opts.userText.slice(0, 900)}`,
      `【本轮助手回复摘要】\n${opts.assistantReply.slice(0, 900)}`
    ].join('\n\n');

    try {
      const live = await this.callMiniTaskModel(user, {
        preferredModel,
        systemPrompt,
        userContent: userPayload,
        temperature: 0.1,
        maxTokens: 450,
        timeoutMs: 7500
      });
      const rawText = live?.text || '';

      if (!rawText) return null;
      const jsonMatch = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
      if (parsed.shouldSave === false) {
        return { shouldSave: false };
      }
      if (parsed.shouldSave !== true) return null;
      const facts = Array.isArray(parsed.facts)
        ? parsed.facts.map((f) => String(f || '').trim()).filter((f) => f.length >= 4).slice(0, 4)
        : [];
      const title = String(parsed.title || '').trim().slice(0, 24);
      if (!title || facts.length === 0) return { shouldSave: false };
      const tags = Array.isArray(parsed.tags)
        ? parsed.tags.map((t) => String(t || '').replace(/^#/, '').trim()).filter(Boolean).slice(0, 4)
        : [];
      const note = typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 140) : '';
      const matchPageId = typeof parsed.matchPageId === 'string' && parsed.matchPageId.trim() ? parsed.matchPageId.trim() : null;
      let conflict: { fieldLabel: string; oldValue: string; suggestedValue: string } | null = null;
      if (parsed.conflict && typeof parsed.conflict === 'object') {
        const c = parsed.conflict as Record<string, unknown>;
        const oldValue = String(c.oldValue || '').trim();
        const suggestedValue = String(c.suggestedValue || '').trim();
        if (oldValue && suggestedValue && oldValue !== suggestedValue) {
          conflict = {
            fieldLabel: String(c.fieldLabel || '核心口径').trim().slice(0, 24),
            oldValue: oldValue.slice(0, 180),
            suggestedValue: suggestedValue.slice(0, 180)
          };
        }
      }
      return { shouldSave: true, matchPageId, title, tags, facts, note, conflict };
    } catch {
      return null;
    }
  }
}
