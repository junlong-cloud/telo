export type UserRole = 'admin' | 'teacher' | 'student';
export type AuthSource = 'local' | 'sso';
export type RunMode = 'agent' | 'plan' | 'goal';
export type PermissionPolicy = 'ask' | 'accept-edits' | 'auto';
export type ThinkingLevel = 'default' | 'off' | 'low' | 'medium' | 'high';

export interface RuntimeCapabilitiesDTO {
  target: 'web' | 'desktop';
  localFolderMount: boolean;
  nativeOfficeOpen: boolean;
  localBashTool: boolean;
  officeExport: boolean;
  piNativeFileTools: string[];
}

export interface HealthResponse {
  ok: true;
  brand?: string;
  version: string;
  piEngine: string;
  runtimeTarget?: 'web' | 'desktop';
  capabilities?: RuntimeCapabilitiesDTO;
  timestamp: string;
}

export interface UserDTO {
  id: string;
  tenantId: string;
  username: string;
  displayName: string;
  role: UserRole;
  authSource: AuthSource;
  createdAt: string;
}

export interface AuthMeResponse {
  user: UserDTO | null;
  autoLoggedIn?: boolean;
  authModes: {
    local: boolean;
    campusSsoEnabled: boolean;
    campusSsoName?: string;
    desktopLocalAutoLogin?: boolean;
  };
}

export interface RegisterRequest {
  username: string;
  password: string;
  displayName?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface UserSettingsDTO {
  language: string;
  themeMode?: 'light' | 'dark' | 'system';
  fontFamily: string;
  fontSize: string;
  sidebarScheduled: boolean;
  sidebarExperts: boolean;
  sidebarSkills: boolean;
  sidebarKb: boolean;
  showThinking: boolean;
  autoCollapseThinking: boolean;
  transcriptDensity: 'comfortable' | 'compact';
  contextDisplay: 'remaining' | 'used';
  defaultMode: RunMode;
  defaultPermission: PermissionPolicy;
  defaultModel: string;
  thinkingLevel: ThinkingLevel;
  globalInstructions: string;
  memoryEnabled: boolean;
  keepAwake?: boolean;
  preventScreenSleep?: boolean;
  autoTitleModel?: string;
  predictNextInput?: boolean;
  enhancePromptModel?: string;
  desktopCloseToTray?: boolean;
}

export interface ScanProviderModelsRequest {
  baseUrl: string;
  apiKey?: string;
  presetId?: string;
}

export interface ScannedModelItemDTO {
  id: string;
  label?: string;
  recommended?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export interface ModelMetaEntryDTO {
  contextWindow?: number;
  maxTokens?: number;
}

export interface ScanProviderModelsResponse {
  ok: boolean;
  latencyMs: number;
  detectedProtocol: 'openai' | 'anthropic' | 'mock';
  suggestedName: string;
  models: ScannedModelItemDTO[];
  message: string;
}

export interface PredictNextInputRequest {
  userText: string;
  assistantText: string;
}

export interface PredictNextInputResponse {
  prediction: string;
  usedModel: string;
}

export interface BtwRequest {
  question: string;
  channelId?: string;
  sessionId?: string;
  model?: string;
}

export interface BtwResponse {
  question: string;
  answer: string;
  usedModel: string;
  durationMs: number;
}

export interface ChannelMessageQuoteDTO {
  id: string;
  senderName: string;
  excerpt: string;
}

export interface UpdateKbFileContentRequest {
  content: string;
}

export type ProviderAuthType = 'api-key' | 'subscription';
export type ProviderCategory = 'llm' | 'classifier';

export interface ModelProviderDTO {
  id: string;
  name: string;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  models: string[];
  modelMeta?: Record<string, ModelMetaEntryDTO>;
  isDefault: boolean;
  status: string;
  authType?: ProviderAuthType;
  category?: ProviderCategory;
  presetId?: string;
  subscriptionAccount?: string;
  createdAt: string;
}

export interface CreateProviderRequest {
  name: string;
  baseUrl: string;
  apiKey?: string;
  models: string[];
  modelMeta?: Record<string, ModelMetaEntryDTO>;
  isDefault?: boolean;
  authType?: ProviderAuthType;
  category?: ProviderCategory;
  presetId?: string;
  subscriptionAccount?: string;
}

export interface UpdateProviderRequest {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
  models?: string[];
  modelMeta?: Record<string, ModelMetaEntryDTO>;
  isDefault?: boolean;
  authType?: ProviderAuthType;
  category?: ProviderCategory;
  presetId?: string;
  subscriptionAccount?: string;
}

export interface StorageInfoDTO {
  dataDir: string;
  configuredDataDir: string;
  pendingRestart: boolean;
  cacheBytes: number;
  cacheItemCount: number;
  dbBytes: number;
  uploadsBytes: number;
}

export interface UpdateStoragePathRequest {
  dataDir: string;
}

export interface ClearCacheResponse {
  ok: true;
  freedBytes: number;
  storage: StorageInfoDTO;
}

export interface ProjectGroupDTO {
  id: string;
  name: string;
  collapsed: boolean;
  sortOrder: number;
  createdAt: string;
}

export interface ProjectDTO {
  id: string;
  groupId: string | null;
  name: string;
  description: string;
  fileCount: number;
  isBotWorkspace?: boolean;
  ownerBotId?: string | null;
  localPath?: string | null;
  pinned?: boolean;
  createdAt: string;
}

export interface ProjectFileDTO {
  id: string;
  projectId: string;
  name: string;
  mimeType: string;
  ext: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ProjectFileContentResponse {
  file: ProjectFileDTO;
  content: string;
  isText: boolean;
}

export interface ProjectFileLocalPathResponse {
  fileId: string;
  projectId: string;
  name: string;
  absPath: string;
  folderPath: string;
  exists: boolean;
  mountedLocal: boolean;
}

export interface ProjectLocalPathResponse {
  projectId: string;
  name: string;
  folderPath: string;
  mountedLocal: boolean;
  exists: boolean;
}

export interface KbToolCitationDTO {
  kbId: string;
  kbName: string;
  fileId: string;
  fileName: string;
  chunkIndex: number;
  snippet?: string;
}

export interface ToolEventDTO {
  toolCallId: string;
  toolName: string;
  summary: string;
  status: 'running' | 'done' | 'rejected' | 'error';
  resultPreview?: string;
  citations?: KbToolCitationDTO[];
}

export interface ToolApprovalDTO {
  id: string;
  sessionId: string;
  toolName: string;
  summary: string;
  argsPreview: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedByBotName?: string;
  rememberScopeKey?: string;
  rememberScopeLabel?: string;
  rememberedForSession?: boolean;
  createdAt: string;
}

export interface TokenStatsDTO {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface MessageDTO {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  thinking?: string;
  model?: string;
  tokenStats?: TokenStatsDTO;
  toolEvents?: ToolEventDTO[];
  wikiNotices?: WikiNoticeDTO[];
  attachments?: ChannelAttachmentDTO[];
  createdAt: string;
}

export interface SessionDTO {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  mode: RunMode;
  permission: PermissionPolicy;
  model: string;
  thinkingLevel: ThinkingLevel;
  selectedKbIds: string[];
  selectedExpertId: string | null;
  pinned?: boolean;
  archived?: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface CreateSessionRequest {
  projectId?: string | null;
  title?: string;
  mode?: RunMode;
  permission?: PermissionPolicy;
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

export interface UpdateSessionRequest {
  title?: string;
  projectId?: string | null;
  mode?: RunMode;
  permission?: PermissionPolicy;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  selectedKbIds?: string[];
  selectedExpertId?: string | null;
  pinned?: boolean;
  archived?: boolean;
}

export interface SessionDetailResponse {
  session: SessionDTO;
  messages: MessageDTO[];
  pendingApprovals: ToolApprovalDTO[];
}

export interface EnhancePromptRequest {
  text: string;
  selectedKbNames?: string[];
}

export interface EnhancePromptResponse {
  enhanced: string;
  usedModel: string;
}

// ============================================================================
// v0.2.0: Experts (12 roles), Skills (21 skills + plugins/MCP), Knowledge Bases, Memories
// ============================================================================

export type ExpertKind = 'expert' | 'assistant' | 'butler';

export interface ExpertStepDTO {
  t: string;
  stop?: boolean;
}

export interface ExpertDTO {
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
  hasValidatorScript: boolean;
  validatorName?: string;
}

export interface ExpertDetailResponse {
  expert: ExpertDTO;
  skillMd: string;
  references: string[];
}

export type SkillKind = 'skill' | 'plugin' | 'mcp';

export type SkillSourceType = 'builtin' | 'user' | 'linked';

export interface SkillDTO {
  id: string;
  slug: string;
  name: string;
  label: string;
  kind: SkillKind;
  version: string;
  tag: string;
  desc: string;
  enabled: boolean;
  hasScripts: boolean;
  group?: 'universal' | 'domain';
  domainLabel?: string;
  source?: SkillSourceType;
  sourceLabel?: string;
  sourcePath?: string;
  removable?: boolean;
  overridesBuiltin?: boolean;
  installedAt?: string;
}

export interface SkillListResponse {
  skills: SkillDTO[];
  userSkillsDir?: string;
  localScanSupported?: boolean;
}

export interface SkillDetailResponse {
  skill: SkillDTO;
  skillMd: string;
  references?: string[];
}

export interface LocalSkillSourceDirDTO {
  dirPath: string;
  label: string;
  exists: boolean;
  isPreset: boolean;
  liveLink: boolean;
  skillCount: number;
}

export interface DiscoveredLocalSkillDTO {
  slug: string;
  name: string;
  label: string;
  desc: string;
  sourceDir: string;
  sourceDirLabel: string;
  skillPath: string;
  hasScripts: boolean;
  hasReferences: boolean;
  status: 'new' | 'imported' | 'update_available' | 'builtin_conflict' | 'live_linked';
  installedSource?: SkillSourceType;
  updatedAt: string;
}

export interface LocalSkillsScanResponse {
  supported: boolean;
  userSkillsDir: string;
  directories: LocalSkillSourceDirDTO[];
  discovered: DiscoveredLocalSkillDTO[];
}

export interface SkillUploadResponse {
  skill: SkillDTO;
  overwritten: boolean;
}

export interface LocalSkillImportResponse {
  imported: SkillDTO[];
  conflicts: Array<{ slug: string; label: string; isBuiltin: boolean; skillPath: string }>;
  skipped: Array<{ skillPath: string; reason: string }>;
}

export type KbScope = 'personal' | 'shared';

export interface KnowledgeBaseDTO {
  id: string;
  name: string;
  description: string;
  scope: KbScope;
  fileCount: number;
  engine: 'weknora' | 'local';
  isOfficial?: boolean;
  vectorChunkCount?: number;
  totalChunkCount?: number;
  vectorModel?: string;
  hybridReady?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KbFileContentResponse {
  file: KbFileDTO;
  content: string;
  isText: boolean;
}

export interface KbFileDTO {
  id: string;
  kbId: string;
  name: string;
  fileType: string;
  ext: string;
  sizeBytes: number;
  uploaderName: string;
  chunkCount: number;
  status: 'ready' | 'indexing' | 'error';
  updatedAt: string;
}

export interface KbEngineStatusDTO {
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  externalReachable: boolean;
  mode: 'weknora' | 'local-fallback';
  statusText: string;
}

export interface UpdateKbEngineRequest {
  baseUrl?: string;
  apiKey?: string;
}

export interface KbSearchHitDTO {
  kbId: string;
  kbName: string;
  fileId: string;
  fileName: string;
  chunkIndex: number;
  snippet: string;
  score: number;
  retrievalMode?: 'hybrid' | 'vector' | 'keyword' | 'reranked' | 'external';
}

export interface KbRebuildVectorsResponse {
  kbId: string;
  totalChunks: number;
  embeddedChunks: number;
  skippedChunks: number;
  model: string;
  durationMs: number;
  message: string;
}

export interface CreateKbRequest {
  name: string;
  description?: string;
  scope?: KbScope;
}

export interface UpdateKbRequest {
  name?: string;
  description?: string;
  scope?: KbScope;
}

export interface MemoryItemDTO {
  id: string;
  content: string;
  kind: 'explicit' | 'implicit';
  createdAt: string;
  updatedAt: string;
}

export interface MemoriesResponse {
  enabled: boolean;
  explicitMemories: MemoryItemDTO[];
  implicitCount: number;
}

// ============================================================================
// v0.3.0: Multimodal File Preview, Annotations & Snapshots, Admin Backend, Scheduled Tasks
// ============================================================================

export type PreviewFileKind = 'markdown' | 'text' | 'docx' | 'pptx' | 'pdf' | 'image' | 'table' | 'binary';

export interface SpreadsheetCellDTO {
  col: number;
  ref: string;
  value: string;
  formula?: string;
  editable: boolean;
}

export interface SpreadsheetRowDTO {
  rowNumber: number;
  cells: SpreadsheetCellDTO[];
}

export interface SpreadsheetSheetPreviewDTO {
  name: string;
  index: number;
  totalRows: number;
  totalCols: number;
  offsetRow: number;
  limitRows: number;
  headers: string[];
  rows: SpreadsheetRowDTO[];
}

export interface SpreadsheetPreviewDTO {
  sheetNames: string[];
  activeSheetIndex: number;
  activeSheetName: string;
  editable: boolean;
  sheet: SpreadsheetSheetPreviewDTO;
}

export interface DocxRunDTO {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export interface DocxBlockDTO {
  id: string;
  blockIndex: number;
  kind: 'heading' | 'paragraph' | 'list_item' | 'table';
  level?: number;
  text?: string;
  runs?: DocxRunDTO[];
  sectionTitle?: string;
  table?: {
    headers: string[];
    rows: string[][];
  };
}

export interface DocxPreviewDTO {
  title: string;
  headings: Array<{ blockIndex: number; level: number; text: string }>;
  blocks: DocxBlockDTO[];
  totalBlocks: number;
  truncated: boolean;
}

export interface XlsxCellPatchItem {
  sheet?: string | number;
  cell: string;
  value: string | number | boolean | null;
}

export interface XlsxPatchRequest {
  edits: XlsxCellPatchItem[];
  reason?: string;
}

export interface XlsxPatchResponse {
  file: ProjectFileDTO;
  applied: Array<{ sheet: string; cell: string; before: string; after: string }>;
  spreadsheet: SpreadsheetPreviewDTO | null;
}

export type PptxDirectEditOperationDTO =
  | {
      type: 'update_slide';
      slideIndex: number;
      title?: string;
      subtitle?: string;
      sectionTag?: string;
      bullets?: string[];
      notes?: string;
      textReplacements?: Array<{ find: string; replace: string }>;
    }
  | {
      type: 'delete_slide';
      slideIndex: number;
    }
  | {
      type: 'reorder_slides';
      order: number[];
    }
  | {
      type: 'set_theme';
      theme: PptxThemeKey;
    };

export interface PptxDirectEditRequest {
  operations: PptxDirectEditOperationDTO[];
  reason?: string;
}

export interface PptxDirectEditResponse {
  file: ProjectFileDTO;
  deck: PptxDeckPreviewResponse;
}

export interface ProjectFilePreviewResponse {
  file: ProjectFileDTO;
  kind: PreviewFileKind;
  content: string;
  isText: boolean;
  rawUrl: string;
  table?: {
    headers: string[];
    rows: string[][];
  };
  spreadsheet?: SpreadsheetPreviewDTO;
  docxPreview?: DocxPreviewDTO;
}

export type AnnotationMode = 'text' | 'box' | 'brush' | 'cell';

export interface FileAnnotationAnchor {
  // Text selection (MD / TXT / DOCX)
  quote?: string;
  startOffset?: number;
  endOffset?: number;
  // Image box (normalized 0..1)
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  // Image freehand brush polyline (normalized 0..1 points)
  points?: Array<{ x: number; y: number }>;
  // Table cell / range (0-based row/col)
  rowStart?: number;
  rowEnd?: number;
  colStart?: number;
  colEnd?: number;
  cellLabel?: string;
}

export interface FileAnnotationDTO {
  id: string;
  projectId: string;
  fileId: string;
  fileName: string;
  mode: AnnotationMode;
  anchor: FileAnnotationAnchor;
  comment: string;
  status: 'open' | 'resolved';
  createdAt: string;
}

export interface CreateFileAnnotationRequest {
  mode: AnnotationMode;
  anchor: FileAnnotationAnchor;
  comment: string;
}

export interface FileSnapshotDTO {
  id: string;
  projectId: string;
  fileId: string;
  fileName: string;
  reason: string;
  beforeContent: string;
  afterContent: string;
  createdAt: string;
}

export interface AdminUserDTO {
  id: string;
  tenantId: string;
  username: string;
  displayName: string;
  role: UserRole;
  authSource: AuthSource;
  disabled: boolean;
  allowedExpertIds: string[] | null; // null = follow tenant global catalog
  dailyMessageCount: number;
  createdAt: string;
}

export interface AdminCreateUserRequest {
  username: string;
  password: string;
  displayName?: string;
  role: UserRole;
}

export interface AdminUpdateUserRequest {
  displayName?: string;
  role?: UserRole;
  disabled?: boolean;
  allowedExpertIds?: string[] | null;
  newPassword?: string;
}

export type CampusSsoProtocol = 'cas' | 'oauth2' | 'oidc' | 'dingtalk';

export interface TenantSsoConfigDTO {
  enabled: boolean;
  protocol: CampusSsoProtocol;
  providerName: string;
  issuerUrl: string;
  clientId: string;
  hasClientSecret: boolean;
  clientSecretMasked: string;
  callbackUrl: string;
}

export interface TenantGovernanceDTO {
  defaultModel: string;
  dailyMessageQuota: number;
  allowUserCustomProviders: boolean;
  disabledExpertIds: string[];
  disabledSkillIds: string[];
  sso: TenantSsoConfigDTO;
}

export interface AdminSharedKbDTO {
  id: string;
  name: string;
  description: string;
  fileCount: number;
  accessMode: 'all' | 'restricted';
  allowedUserIds: string[];
  updatedAt: string;
}

export interface AdminOverviewResponse {
  stats: {
    totalUsers: number;
    activeUsers: number;
    totalSessions: number;
    totalProjects: number;
    totalKbs: number;
    todayMessages: number;
  };
  users: AdminUserDTO[];
  governance: TenantGovernanceDTO;
  sharedKbs: AdminSharedKbDTO[];
}

export type SkillTelemetryTriggerMode = 'auto' | 'manual_cmd' | 'tool_load' | 'ref_read';

export interface SkillHealthItemDTO {
  skillSlug: string;
  label: string;
  domainLabel: string;
  totalRuns: number;
  successRuns: number;
  errorRuns: number;
  abortedRuns: number;
  reworkRuns: number;
  successRate: number;
  reworkRate: number;
  avgDurationMs: number;
  triggerBreakdown: Record<SkillTelemetryTriggerMode, number>;
  lastUsedAt: string | null;
  status: 'healthy' | 'watch' | 'unused';
}

export interface AdminSkillHealthResponse {
  windowDays: number;
  totalCatalogSkills: number;
  activeSkillCount: number;
  unusedSkillCount: number;
  watchSkillCount: number;
  totalSkillRuns: number;
  skills: SkillHealthItemDTO[];
}

export type ScheduleRepeatKind =
  | 'interval'
  | 'once'
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'biweekly'
  | 'monthly'
  | 'yearly';

export type ScheduleIntervalUnit = 'minutes' | 'hours' | 'days';

export interface ScheduleConfigDTO {
  repeat: ScheduleRepeatKind;
  /** HH:mm (24h), used by once/daily/weekdays/weekly/biweekly/monthly/yearly/interval(days) */
  time?: string;
  /** Used by 'interval' */
  intervalValue?: number;
  /** Used by 'interval' */
  intervalUnit?: ScheduleIntervalUnit;
  /** Used by 'once': YYYY-MM-DD */
  onceDate?: string;
  /** Used by 'weekly' | 'biweekly': 1..7 (1=周一 ... 7=周日) */
  daysOfWeek?: number[];
  /** Anchor YYYY-MM-DD for 'biweekly' or 'interval' */
  anchorDate?: string;
  /** Used by 'monthly' | 'yearly': 1..31 */
  dayOfMonth?: number;
  /** Used by 'yearly': 1..12 */
  monthOfYear?: number;
  /** Optional validity window start YYYY-MM-DD (inclusive); null = immediately effective */
  validFrom?: string | null;
  /** Optional validity window end YYYY-MM-DD (inclusive); null = 长期有效 */
  validUntil?: string | null;
}

export interface ScheduledTaskDTO {
  id: string;
  name: string;
  cronExpr: string;
  scheduleConfig: ScheduleConfigDTO;
  scheduleLabel: string;
  prompt: string;
  projectId: string | null;
  projectName: string | null;
  expertId: string | null;
  selectedKbIds: string[];
  model: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: 'idle' | 'running' | 'success' | 'error';
  nextRunHint: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateScheduledTaskRequest {
  name: string;
  cronExpr?: string;
  scheduleConfig?: ScheduleConfigDTO;
  scheduleLabel?: string;
  prompt: string;
  projectId?: string | null;
  expertId?: string | null;
  selectedKbIds?: string[];
  model?: string;
  enabled?: boolean;
}

export interface UpdateScheduledTaskRequest {
  name?: string;
  cronExpr?: string;
  scheduleConfig?: ScheduleConfigDTO;
  scheduleLabel?: string;
  prompt?: string;
  projectId?: string | null;
  expertId?: string | null;
  selectedKbIds?: string[];
  model?: string;
  enabled?: boolean;
}

export interface ScheduledTaskRunDTO {
  id: string;
  taskId: string;
  triggerType: 'manual' | 'cron';
  status: 'running' | 'success' | 'error';
  output: string;
  errorMessage?: string;
  sessionId?: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

// ---------- v0.4.0 Multi-Platform IM & Pi Web Plugin Marketplace ----------

export type ImPlatform = 'wechat' | 'dingtalk' | 'feishu' | 'wecom' | 'qq';
export type ImAccessMode = 'owner_only' | 'allowlist' | 'open';

export interface ImBotDTO {
  id: string;
  platform: ImPlatform;
  name: string;
  enabled: boolean;
  status: 'connected' | 'pending_qr' | 'paused' | 'error';
  statusLabel: string;
  appId: string;
  hasAppSecret: boolean;
  appSecretMasked: string;
  webhookUrl: string;
  hasWebhookSecret: boolean;
  inboundWebhookPath: string;
  projectId: string | null;
  expertId: string | null;
  selectedKbIds: string[];
  model: string;
  accessMode: ImAccessMode;
  allowlist: string[];
  enableChat: boolean;
  notifyTaskDone: boolean;
  notifyScheduled: boolean;
  lastActiveAt: string | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateImBotRequest {
  platform: ImPlatform;
  name: string;
  appId?: string;
  appSecret?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  projectId?: string | null;
  expertId?: string | null;
  selectedKbIds?: string[];
  model?: string;
  accessMode?: ImAccessMode;
  allowlist?: string[];
  enableChat?: boolean;
  notifyTaskDone?: boolean;
  notifyScheduled?: boolean;
  enabled?: boolean;
}

export interface UpdateImBotRequest extends Partial<CreateImBotRequest> {}

export interface ImQrSessionDTO {
  sessionId: string;
  botId: string;
  platform: ImPlatform;
  qrSvgDataUrl: string;
  bindCode: string;
  expiresAt: string;
  hint: string;
}

export interface ImMessageLogDTO {
  id: string;
  botId: string;
  direction: 'inbound' | 'outbound';
  sender: string;
  content: string;
  reply: string;
  status: 'ok' | 'blocked' | 'error';
  sessionId: string | null;
  createdAt: string;
}

export interface ImTestPushResponse {
  ok: boolean;
  mode: 'live_webhook' | 'local_simulation';
  message: string;
  log: ImMessageLogDTO;
}

export type WebPluginCategory = '文档与教学' | '科研与论文' | '联网与资料' | '连接器与扩展';

export interface WebPluginDTO {
  id: string;
  name: string;
  label: string;
  summary: string;
  category: WebPluginCategory;
  kind: 'plugin' | 'connector';
  version: string;
  runtime: 'web-server';
  tools: Array<{ name: string; label: string; description: string; isWrite?: boolean }>;
  installed: boolean;
  enabled: boolean;
  configurable?: boolean;
  config?: {
    endpointUrl?: string;
    hasAuthToken?: boolean;
    authTokenMasked?: string;
  };
  installedAt?: string | null;
}

export interface InstallPluginRequest {
  enabled?: boolean;
  endpointUrl?: string;
  authToken?: string;
}

export interface UpdatePluginRequest {
  enabled?: boolean;
  endpointUrl?: string;
  authToken?: string;
}

export interface CompactSessionResponse {
  ok: true;
  compactedCount: number;
  remainingCount: number;
  summaryPreview: string;
}

// ---------- v0.5.0 Telo Multi-Bot Members, Teams, Message Channels & Harness ----------

export * from './avatar.js';
import type { BotAvatarConfig } from './avatar.js';

export type BotRoleType = 'coordinator' | 'specialist';
export type BotVisibility = 'all' | 'admins' | 'owner';
export type BotAvatarStyle =
  | 'bot-blue'
  | 'star-amber'
  | 'shield-indigo'
  | 'book-teal'
  | 'slide-violet'
  | 'flask-cyan'
  | 'doc-emerald'
  | 'mic-rose'
  | 'chart-orange'
  | 'note-slate'
  | 'grad-sky'
  | 'brief-pink'
  | 'search-lime'
  | 'pen-coral';

export type CapabilityAccessMode = 'enabled' | 'on_demand' | 'disabled';

export interface BotCapabilityPolicy {
  unselectedSkills: CapabilityAccessMode;
  officeExport: CapabilityAccessMode;
  scriptSandbox: CapabilityAccessMode;
  webResearch: CapabilityAccessMode;
  browser: CapabilityAccessMode;
  scheduled: CapabilityAccessMode;
  localShell: CapabilityAccessMode;
}

export type BotCapabilityKey = keyof BotCapabilityPolicy;

export interface BotCapabilityGroupMeta {
  key: BotCapabilityKey;
  label: string;
  description: string;
  toolIds: string[];
  desktopOnly?: boolean;
}

export const BOT_CAPABILITY_GROUPS: BotCapabilityGroupMeta[] = [
  {
    key: 'unselectedSkills',
    label: '未选技能',
    description: '「技能」栏未单独勾选的其他技能',
    toolIds: []
  },
  {
    key: 'officeExport',
    label: '办公文档导出',
    description: '生成与修改 Word、Excel、PPTX 成品与母版套版',
    toolIds: ['export_office_document', 'create_pptx_deck', 'read_pptx_deck', 'edit_pptx_deck']
  },
  {
    key: 'scriptSandbox',
    label: '代码与脚本沙箱',
    description: '静默运行脚本核算数据、校验规范与批量处理',
    toolIds: ['run_project_script', 'run_role_validator', 'analyze_csv_table']
  },
  {
    key: 'webResearch',
    label: '联网检索与抓页',
    description: '多引擎搜索公开政策、论文与网页正文',
    toolIds: ['web_search', 'fetch_webpage', 'fetch_url']
  },
  {
    key: 'browser',
    label: '操控浏览器',
    description: '操作侧边栏内嵌浏览器浏览页面、点击与截图',
    toolIds: ['browser_navigate', 'browser_click', 'browser_type', 'browser_read_page']
  },
  {
    key: 'scheduled',
    label: '定时任务',
    description: '创建与管理定时自动执行的盯盘或提醒任务',
    toolIds: ['manage_scheduled_task']
  },
  {
    key: 'localShell',
    label: '本机终端与系统排障',
    description: '诊断本机环境与执行终端命令（仅桌面端可用）',
    toolIds: ['run_local_command'],
    desktopOnly: true
  }
];

export const DEFAULT_BOT_CAPABILITY_POLICY: BotCapabilityPolicy = {
  unselectedSkills: 'enabled',
  officeExport: 'enabled',
  scriptSandbox: 'enabled',
  webResearch: 'enabled',
  browser: 'enabled',
  scheduled: 'enabled',
  localShell: 'disabled'
};

export type BotMcpPolicy =
  | { mode: 'all' }
  | { mode: 'none' }
  | { mode: 'selected'; connectorIds: string[] };

export const DEFAULT_BOT_MCP_POLICY: BotMcpPolicy = { mode: 'all' };

function normCapMode(v: unknown, fallback: CapabilityAccessMode): CapabilityAccessMode {
  if (v === 'enabled' || v === 'on_demand' || v === 'disabled') return v;
  return fallback;
}

export function normalizeBotCapabilityPolicy(
  raw?: Partial<BotCapabilityPolicy> | null,
  fallback: BotCapabilityPolicy = DEFAULT_BOT_CAPABILITY_POLICY
): BotCapabilityPolicy {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    unselectedSkills: normCapMode(src.unselectedSkills, fallback.unselectedSkills),
    officeExport: normCapMode(src.officeExport, fallback.officeExport),
    scriptSandbox: normCapMode(src.scriptSandbox, fallback.scriptSandbox),
    webResearch: normCapMode(src.webResearch, fallback.webResearch),
    browser: normCapMode(src.browser, fallback.browser),
    scheduled: normCapMode(src.scheduled, fallback.scheduled),
    localShell: normCapMode(src.localShell, fallback.localShell)
  };
}

export function normalizeBotMcpPolicy(raw?: unknown): BotMcpPolicy {
  if (!raw || typeof raw !== 'object') return { mode: 'all' };
  const obj = raw as { mode?: unknown; connectorIds?: unknown };
  if (obj.mode === 'none') return { mode: 'none' };
  if (obj.mode === 'selected') {
    const ids = Array.isArray(obj.connectorIds) ? obj.connectorIds.map((x) => String(x)).filter(Boolean) : [];
    return { mode: 'selected', connectorIds: Array.from(new Set(ids)) };
  }
  return { mode: 'all' };
}

export interface BotDTO {
  id: string;
  slug: string;
  name: string;
  shortTitle: string;
  avatarStyle: BotAvatarStyle;
  avatarText: string;
  avatarConfig?: BotAvatarConfig;
  roleType: BotRoleType;
  duty: string;
  requiredPremises?: string;
  doneMeans?: string;
  backgroundNotes: string;
  workflowHint: string;
  model: string;
  thinkingLevel: ThinkingLevel | 'default';
  creditSource: 'auto' | 'space' | 'personal';
  visibility: BotVisibility;
  defaultProjectId: string | null;
  allowedDelegateBotIds: string[];
  skillIds: string[];
  toolMode: 'all' | 'selected';
  toolIds: string[];
  capabilityPolicy: BotCapabilityPolicy;
  mcpPolicy: BotMcpPolicy;
  kbIds: string[];
  validatorName: string | null;
  roleAssetSlug: string | null;
  maxTurns: number;
  enabled: boolean;
  installed: boolean;
  isBuiltin: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BotTeamMemberPreview {
  botSlug: string;
  botId?: string;
  name: string;
  roleBadge?: string;
  summary: string;
  avatarStyle: BotAvatarStyle;
  avatarText: string;
  avatarConfig?: BotAvatarConfig;
  installed: boolean;
}

export interface BotTeamDTO {
  id: string;
  slug: string;
  name: string;
  category: 'workflow' | 'department';
  summary: string;
  coordinatorLabel: string;
  samplePrompts: string[];
  members: BotTeamMemberPreview[];
  allInstalled: boolean;
  installedCount: number;
}

export interface CreateBotRequest {
  name: string;
  shortTitle?: string;
  avatarStyle?: BotAvatarStyle;
  avatarText?: string;
  avatarConfig?: BotAvatarConfig;
  duty: string;
  requiredPremises?: string;
  doneMeans?: string;
  backgroundNotes?: string;
  workflowHint?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel | 'default';
  creditSource?: 'auto' | 'space' | 'personal';
  visibility?: BotVisibility;
  defaultProjectId?: string | null;
  allowedDelegateBotIds?: string[];
  skillIds?: string[];
  toolMode?: 'all' | 'selected';
  toolIds?: string[];
  capabilityPolicy?: Partial<BotCapabilityPolicy>;
  mcpPolicy?: BotMcpPolicy;
  kbIds?: string[];
  validatorName?: string | null;
  maxTurns?: number;
}

export interface UpdateBotRequest extends Partial<CreateBotRequest> {
  enabled?: boolean;
  installed?: boolean;
}

export type BotNoteKind = 'rule' | 'lesson' | 'background';

export interface BotNoteDTO {
  id: string;
  botId: string;
  kind: BotNoteKind;
  content: string;
  sourceQuote: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateBotNoteRequest {
  kind?: BotNoteKind;
  content?: string;
}

export interface BotActivityJumpTarget {
  kind: 'channel' | 'session';
  id: string;
}

export interface BotActivityItemDTO {
  runId: string;
  title: string;
  summary: string;
  status: 'running' | 'done' | 'error' | 'aborted';
  sourceType: 'dm' | 'group' | 'session' | 'delegate' | 'scheduled' | 'im';
  sourceLabel: string;
  jumpTarget: BotActivityJumpTarget | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface BotActivityResponse {
  runningCount: number;
  completedCount: number;
  recentSessions: BotActivityItemDTO[];
  doneItems: BotActivityItemDTO[];
}

export interface ToolCatalogItemDTO {
  id: string;
  name: string;
  label: string;
  group: 'pi-native' | 'campus-safe' | 'plugin' | 'orchestration';
  description: string;
  isWrite?: boolean;
}

export type ChannelKind = 'dm' | 'group';

export interface ChannelMemberBotPreview {
  id: string;
  slug: string;
  name: string;
  shortTitle: string;
  avatarStyle: BotAvatarStyle;
  avatarText: string;
  avatarConfig?: BotAvatarConfig;
  roleType: BotRoleType;
}

export interface ChatChannelDTO {
  id: string;
  kind: ChannelKind;
  name: string;
  description: string;
  avatarStyle: BotAvatarStyle;
  avatarText: string;
  memberBotIds: string[];
  memberBots: ChannelMemberBotPreview[];
  projectId: string | null;
  projectName: string | null;
  kbIds: string[];
  groupSummary: string;
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadCount: number;
  pinned: boolean;
  pinnedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DelegateTraceItemDTO {
  runId: string;
  botId: string;
  botName: string;
  avatarStyle: BotAvatarStyle;
  task: string;
  status: 'running' | 'done' | 'error';
  durationMs: number;
  summary: string;
  validatorStatus?: 'passed' | 'repaired' | 'warn' | 'none';
  reworkCount?: number;
  channelId?: string;
  channelName?: string;
  currentStep?: string;
}

export interface ChannelAttachmentDTO {
  fileId?: string;
  projectId?: string;
  name: string;
  ext: string;
  sizeBytes?: number;
}

export interface ChannelMessageDTO {
  id: string;
  channelId: string;
  parentMessageId: string | null;
  replyCount: number;
  senderType: 'user' | 'bot' | 'system';
  senderName: string;
  senderBotId: string | null;
  senderAvatarStyle?: BotAvatarStyle;
  senderAvatarText?: string;
  content: string;
  thinking?: string;
  model?: string;
  durationMs?: number;
  toolEvents?: ToolEventDTO[];
  delegateTraces?: DelegateTraceItemDTO[];
  attachments?: ChannelAttachmentDTO[];
  tokenStats?: TokenStatsDTO;
  wikiNotices?: WikiNoticeDTO[];
  replyTo?: ChannelMessageQuoteDTO | null;
  runId?: string | null;
  taskSessionId?: string | null;
  createdAt: string;
}

export interface CreateChannelRequest {
  kind: ChannelKind;
  name: string;
  description?: string;
  memberBotIds: string[];
  projectId?: string | null;
  kbIds?: string[];
}

export interface UpdateChannelRequest {
  name?: string;
  description?: string;
  memberBotIds?: string[];
  projectId?: string | null;
  kbIds?: string[];
  groupSummary?: string;
  pinned?: boolean;
  unreadCount?: number;
}

export interface AgentRunDTO {
  id: string;
  botId: string | null;
  botName: string;
  avatarStyle: BotAvatarStyle;
  sourceType: 'channel' | 'session' | 'delegate' | 'scheduled' | 'im';
  sourceId: string;
  sourceTitle: string;
  taskPreview: string;
  resultSummary?: string;
  channelId?: string | null;
  taskSessionId?: string | null;
  status: 'running' | 'done' | 'error' | 'aborted';
  model: string;
  stepsCount: number;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  validatorReport: string;
  harnessEvents: string[];
  errorMessage: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface SteerSessionResponse {
  ok: true;
  queued: boolean;
  mode: 'steered' | 'idle';
  message: string;
}

// ============================================================================
// v0.6.0: Unified Library (Artifacts + KB + Personal Wiki & Graph)
// ============================================================================

export type ArtifactCategory =
  | 'doc'
  | 'sheet'
  | 'slide'
  | 'webcode'
  | 'image'
  | 'other';

export interface LibraryArtifactDTO {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  ext: string;
  category: ArtifactCategory;
  categoryLabel: string;
  sourceType: 'messages' | 'chat' | 'upload';
  sourceId: string | null;
  sourceTitle: string;
  updaterName: string;
  sizeBytes: number;
  updatedAt: string;
  previewUrl: string;
  downloadUrl: string;
}

export interface WikiSourceSnapshotDTO {
  id: string;
  pageId: string;
  sourceType: 'messages' | 'chat';
  sourceId: string;
  sourceTitle: string;
  sourceStatus: 'active' | 'archived' | 'deleted';
  userQuote: string;
  assistantConclusion: string;
  capturedAt: string;
}

export type WikiConflictStatus = 'pending' | 'kept' | 'replaced' | 'merged' | 'outdated';

export interface WikiConflictDTO {
  id: string;
  pageId: string;
  pageTitle: string;
  fieldLabel: string;
  oldValue: string;
  suggestedValue: string;
  sourceType: 'messages' | 'chat';
  sourceId: string;
  sourceTitle: string;
  userQuote: string;
  status: WikiConflictStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface WikiRevisionDTO {
  id: string;
  pageId: string;
  title: string;
  content: string;
  tags: string[];
  note: string;
  createdAt: string;
}

export interface WikiPageDTO {
  id: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  origin: 'ai' | 'manual';
  botId?: string | null;
  botName?: string | null;
  sourceCount: number;
  pendingConflictCount: number;
  revisionCount: number;
  linkedPageIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WikiPageDetailResponse {
  page: WikiPageDTO;
  sources: WikiSourceSnapshotDTO[];
  conflicts: WikiConflictDTO[];
  revisions: WikiRevisionDTO[];
}

export interface WikiGraphNodeDTO {
  id: string;
  title: string;
  tags: string[];
  origin: 'ai' | 'manual';
  sourceCount: number;
  pendingConflictCount: number;
  updatedAt: string;
}

export interface WikiGraphEdgeDTO {
  source: string;
  target: string;
  label: string;
}

export interface WikiGraphDTO {
  nodes: WikiGraphNodeDTO[];
  edges: WikiGraphEdgeDTO[];
}

export interface CreateWikiPageRequest {
  title: string;
  content: string;
  tags?: string[];
  summary?: string;
  botId?: string | null;
  botName?: string | null;
}

export interface UpdateWikiPageRequest {
  title?: string;
  content?: string;
  tags?: string[];
  summary?: string;
  note?: string;
}

export interface ResolveWikiConflictRequest {
  action: 'keep' | 'replace' | 'merge' | 'outdated';
  mergedContent?: string;
}

export interface WikiNoticeDTO {
  kind: 'created' | 'updated' | 'conflict';
  pageId: string;
  pageTitle: string;
  conflictId?: string;
  summary: string;
}

export interface ProjectHandoffDTO {
  projectId: string;
  projectName: string;
  content: string;
  updatedAt: string;
}

// ============================================================================
// v0.6.0: KB Retrieval 3-Model Config (Embedding / Rerank / VLM)
// ============================================================================

export type KbModelSlot = 'embedding' | 'rerank' | 'vlm';

export interface KbModelSlotConfigDTO {
  slot: KbModelSlot;
  enabled: boolean;
  providerName: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  updatedAt: string;
}

export interface KbFreeModelGuideItemDTO {
  slot: KbModelSlot;
  title: string;
  provider: string;
  model: string;
  baseUrl: string;
  signupUrl: string;
  freeTierNote: string;
}

export interface KbModelsConfigResponse {
  slots: Record<KbModelSlot, KbModelSlotConfigDTO>;
  freeRecommendations: KbFreeModelGuideItemDTO[];
  guideMarkdown: string;
}

export interface UpdateKbModelSlotRequest {
  slot: KbModelSlot;
  enabled?: boolean;
  providerName?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

// ============================================================================
// v0.6.0: Interactive Clarity Clarification Cards
// ============================================================================

export interface ClarityOptionDTO {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface ClarityQuestionDTO {
  id: string;
  question: string;
  multiSelect?: boolean;
  allowCustom?: boolean;
  options: ClarityOptionDTO[];
}

export interface ClarityRequestDTO {
  id: string;
  sourceType: 'messages' | 'chat';
  sourceId: string;
  title: string;
  subtitle?: string;
  requestedByBotName?: string;
  questions: ClarityQuestionDTO[];
  status: 'pending' | 'submitted' | 'skipped';
  answers?: Record<string, string[]>;
  customNotes?: Record<string, string>;
  anchorOffset?: number;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface ResolveClarityRequest {
  skipped?: boolean;
  answers?: Record<string, string[]>;
  customNotes?: Record<string, string>;
}

// ============================================================================
// v0.6.0: IM QR-First Platform Binding (dsh-im protocol aligned)
// ============================================================================

export interface ImPlatformBindRowDTO {
  platform: ImPlatform;
  label: string;
  subtitle: string;
  helpTip: string;
  supportsQr: boolean;
  qrProtocolLabel: string;
  bound: boolean;
  botId: string | null;
  botName: string;
  status: 'bound' | 'unbound' | 'pending_qr' | 'error';
  pollerActive?: boolean;
  ilinkBotId?: string | null;
  lastActiveAt: string | null;
  webhookUrl: string | null;
  msgCount: number;
}

export interface ImQuickQrStartResponse {
  bot: ImBotDTO;
  ticket: string;
  platform: ImPlatform;
  platformLabel: string;
  qrSvg: string;
  qrLink: string;
  protocolNote: string;
  liveUpstream: boolean;
  expiresAt: string;
}

export interface ImQuickQrStatusResponse {
  ticket: string;
  status: 'wait' | 'scaned' | 'confirmed' | 'expired' | 'error';
  message: string;
  bot?: ImBotDTO;
  platforms?: ImPlatformBindRowDTO[];
}

export type WorkspaceUpdateScope = 'bots' | 'channels' | 'scheduled' | 'wiki';

export interface WorkspaceUpdatedEventDTO {
  scopes: WorkspaceUpdateScope[];
  action?: string;
  botId?: string;
  botName?: string;
  channelId?: string;
  taskId?: string;
  pageId?: string;
}

// ============================================================================
// v0.8.0 / v0.9.0: Web Search, Embedded Sidebar Browser Engine & Visual Annotator
// ============================================================================

export interface BrowserInteractiveElementDTO {
  index: number;
  ref: string;
  tag: string;
  role?: string;
  text: string;
  placeholder?: string;
  href?: string;
  selector: string;
  type?: string;
}

export interface BrowserTabDTO {
  id: string;
  title: string;
  url: string;
  active: boolean;
  loading?: boolean;
}

export interface WebPageAnnotationItemDTO {
  id: string;
  index: number;
  mode: 'element' | 'region';
  comment: string;
  fileName?: string;
  url?: string;
  tagName?: string;
  selector?: string;
  elementText?: string;
  rectSummary?: string;
}

export interface BrowserStateDTO {
  active: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  viewportWidth: number;
  viewportHeight: number;
  screenshotDataUrl: string | null;
  textExcerpt: string;
  elements: BrowserInteractiveElementDTO[];
  tabs?: BrowserTabDTO[];
  activeTabId?: string | null;
  persistentProfile?: boolean;
  needsHumanTakeover?: boolean;
  humanTakeoverReason?: string | null;
  lastActionHint?: string | null;
  updatedAt: string;
  error?: string | null;
}

export type BrowserActionType =
  | 'back'
  | 'forward'
  | 'reload'
  | 'click'
  | 'type'
  | 'scroll'
  | 'close'
  | 'new_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'clear_profile';

export interface BrowserActionRequest {
  action: BrowserActionType;
  ref?: string;
  tabId?: string;
  url?: string;
  x?: number;
  y?: number;
  normalized?: boolean;
  selector?: string;
  text?: string;
  pressEnter?: boolean;
  deltaY?: number;
}

export interface BrowserReadPageResponse {
  active: boolean;
  url: string;
  title: string;
  content: string;
  elements: BrowserInteractiveElementDTO[];
  needsHumanTakeover?: boolean;
  humanTakeoverReason?: string | null;
  updatedAt: string;
}

export interface WebSearchResultDTO {
  title: string;
  url: string;
  snippet: string;
  source?: string;
}

export interface KbCitationResolveResponse {
  found: boolean;
  citation: string;
  kbId?: string;
  kbName?: string;
  fileId?: string;
  fileName?: string;
  fileType?: string;
  ext?: string;
  updatedAt?: string;
  content?: string;
  matchedChunkIndex?: number;
  totalChunks?: number;
  highlightSnippet?: string;
  highlightStart?: number;
  highlightEnd?: number;
  reason?: string;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

// ============================================================================
// v0.9.0: Native Editable PPTX Studio (Build / Parse / Partial Edit / Preview)
// ============================================================================

export type PptxThemeKey = 'academic-navy' | 'banana-paper' | 'pine-green' | 'slate-modern';

export type PptxSlideLayout =
  | 'title'
  | 'agenda'
  | 'bullets'
  | 'two_column'
  | 'table'
  | 'kpi'
  | 'chart'
  | 'timeline'
  | 'matrix'
  | 'summary';

export interface PptxColumnContent {
  heading?: string;
  bullets: string[];
}

export interface PptxTableData {
  headers: string[];
  rows: Array<Array<string | number>>;
}

export interface PptxKpiItem {
  label: string;
  value: string;
  delta?: string;
  note?: string;
}

export interface PptxChartItem {
  label: string;
  value: number;
  highlight?: boolean;
}

export interface PptxChartData {
  kind?: 'bar' | 'horizontal_bar';
  unit?: string;
  items: PptxChartItem[];
}

export interface PptxTimelineItem {
  step: string;
  title: string;
  detail?: string;
}

export interface PptxMatrixCard {
  heading: string;
  bullets: string[];
  badge?: string;
}

export interface PptxSlideInput {
  layout?: PptxSlideLayout;
  title: string;
  subtitle?: string;
  sectionTag?: string;
  bullets?: string[];
  leftColumn?: PptxColumnContent;
  rightColumn?: PptxColumnContent;
  table?: PptxTableData;
  kpis?: PptxKpiItem[];
  chart?: PptxChartData;
  timeline?: PptxTimelineItem[];
  matrix?: PptxMatrixCard[];
  notes?: string;
}

export interface PptxDeckInput {
  title: string;
  theme?: PptxThemeKey;
  slides: PptxSlideInput[];
}

export interface PptxThemePaletteDTO {
  key: PptxThemeKey;
  label: string;
  bgHex: string;
  surfaceHex: string;
  primaryHex: string;
  accentHex: string;
  textHex: string;
  mutedHex: string;
  borderHex: string;
  titleBgHex: string;
  titleTextHex: string;
  titleSubHex: string;
}

export interface PptxSlidePreviewDTO {
  index: number;
  layout: PptxSlideLayout;
  title: string;
  subtitle?: string;
  sectionTag?: string;
  bullets: string[];
  leftColumn?: PptxColumnContent;
  rightColumn?: PptxColumnContent;
  table?: {
    headers: string[];
    rows: string[][];
  };
  kpis?: PptxKpiItem[];
  chart?: PptxChartData;
  timeline?: PptxTimelineItem[];
  matrix?: PptxMatrixCard[];
  notes: string;
}

export interface PptxDeckPreviewResponse {
  file: ProjectFileDTO;
  title: string;
  theme: PptxThemeKey;
  palette: PptxThemePaletteDTO;
  slideCount: number;
  widthEmu: number;
  heightEmu: number;
  isTeloNative: boolean;
  slides: PptxSlidePreviewDTO[];
  downloadUrl: string;
}

// ============================================================================
// v0.10.0: Multi-Instance Real MCP Connectors Center
// ============================================================================

export type McpConnectorAuthType = 'none' | 'bearer' | 'api_key_header' | 'custom_headers';

export type McpConnectorPresetCategory = '联网与搜索' | '学术与知识' | '办公与协同' | '绘图与工具';

export interface McpConnectorToolDTO {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpConnectorPresetDTO {
  presetId: string;
  name: string;
  summary: string;
  category: McpConnectorPresetCategory;
  defaultEndpointUrl: string;
  authType: McpConnectorAuthType;
  authHeaderName?: string;
  authHint: string;
  docsUrl: string;
  requiresKey: boolean;
}

export interface McpConnectorDTO {
  id: string;
  presetId: string;
  name: string;
  description: string;
  category: string;
  transport: 'http' | 'sse';
  endpointUrl: string;
  authType: McpConnectorAuthType;
  authHeaderName: string;
  hasSecret: boolean;
  secretMasked: string;
  hasCustomHeaders: boolean;
  customHeaderKeys: string[];
  enabled: boolean;
  status: 'idle' | 'connected' | 'error';
  tools: McpConnectorToolDTO[];
  lastError: string;
  lastTestedAt: string | null;
  health?: {
    status: 'unknown' | 'healthy' | 'unhealthy';
    consecutiveFailures: number;
    backoffUntil: string | null;
    authError?: boolean;
    lastError?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CreateMcpConnectorRequest {
  presetId?: string;
  name: string;
  description?: string;
  category?: string;
  transport?: 'http' | 'sse';
  endpointUrl: string;
  authType?: McpConnectorAuthType;
  authHeaderName?: string;
  secret?: string;
  customHeaders?: Record<string, string>;
  enabled?: boolean;
  autoTest?: boolean;
}

export interface UpdateMcpConnectorRequest {
  name?: string;
  description?: string;
  category?: string;
  transport?: 'http' | 'sse';
  endpointUrl?: string;
  authType?: McpConnectorAuthType;
  authHeaderName?: string;
  secret?: string;
  clearSecret?: boolean;
  customHeaders?: Record<string, string>;
  enabled?: boolean;
}

export interface ImportMcpJsonRequest {
  json: string;
  autoTest?: boolean;
}

export interface ImportMcpJsonSkippedItemDTO {
  name: string;
  reason: string;
}

export interface ImportMcpJsonResponse {
  imported: McpConnectorDTO[];
  skipped: ImportMcpJsonSkippedItemDTO[];
  message: string;
}

export interface TestMcpConnectorResponse {
  ok: boolean;
  latencyMs: number;
  serverName?: string;
  serverVersion?: string;
  protocolVersion?: string;
  tools: McpConnectorToolDTO[];
  message: string;
  connector: McpConnectorDTO;
}

// ============================================================================
// v0.11.2: Isolated Chat / Message Attachments (Context-Only, Separate from AI Output Files)
// ============================================================================

export interface ChatAttachmentDTO {
  id: string;
  name: string;
  ext: string;
  mimeType: string;
  sizeBytes: number;
  isImage: boolean;
  rawUrl: string;
  textLength: number;
  syncedProjectId?: string;
  syncedProjectName?: string;
  syncedFileId?: string;
  syncedFileName?: string;
  createdAt: string;
}

export interface ChatAttachmentPreviewResponse {
  attachment: ChatAttachmentDTO;
  kind: PreviewFileKind;
  content: string;
  isText: boolean;
  rawUrl: string;
  table?: { headers: string[]; rows: string[][] };
  spreadsheet?: SpreadsheetPreviewDTO;
  docxPreview?: DocxPreviewDTO;
  pptxDeck?: PptxDeckPreviewResponse;
}

export interface ActiveRunSummaryDTO {
  runId: string;
  scopeType: 'channel' | 'session';
  scopeId: string;
  status: 'queued' | 'running' | 'done' | 'error' | 'aborted';
  queuePosition: number;
  activeBotName?: string;
  latestStep?: string;
  startedAt: number;
}
