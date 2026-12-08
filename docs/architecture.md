# Telo（原 TeachCub-Web）`v0.5.0` 工程接口契约与架构说明

> 本文档与 `packages/shared/src/index.ts` 共同构成前后端并行开发的唯一接口契约。

## 1. 服务端口与代理

- 后端服务 (`apps/server`)：监听 `http://127.0.0.1:3100`
- 前端开发服务 (`apps/web`)：Vite 监听 `http://127.0.0.1:5173`，将 `/api/*` 代理至 `http://127.0.0.1:3100`
- 生产构建后：后端亦可直接托管 `apps/web/dist` 静态产物

## 2. 认证与多租户隔离约定

- 所有业务表均包含 `tenant_id` 与 `user_id` 字段；首版默认租户为 `tenant-default`（默认独立空间），后续对接高校统一身份认证时按学校分配独立 `tenant_id`。
- 认证支持 HTTP-only Cookie (`teachcub_session`) 与 `Authorization: Bearer <token>` 两种方式；前端同源/代理请求使用 Cookie (`credentials: 'include'`) 即可自动携带登录态。
- 首次启动若无用户，后端自动初始化默认管理员账号 `admin` / `admin123`（密码使用 Node `crypto.scryptSync` 加盐哈希存储）。

## 3. 核心接口清单（`v0.1.0`）

### 认证（`/api/auth`）
- `GET /api/health` -> `HealthResponse`
- `GET /api/auth/me` -> `{ user: UserDTO | null; authModes: { local: true; campusSsoEnabled: boolean } }`
- `POST /api/auth/register` (`RegisterRequest`) -> `{ user: UserDTO }`
- `POST /api/auth/login` (`LoginRequest`) -> `{ user: UserDTO }`
- `POST /api/auth/logout` -> `{ ok: true }`

### 设置与模型服务商（`/api/settings` & `/api/providers`）
- `GET /api/settings` -> `{ settings: UserSettingsDTO }`
- `PATCH /api/settings` (`Partial<UserSettingsDTO>`) -> `{ settings: UserSettingsDTO }`
- `GET /api/providers` -> `{ providers: ModelProviderDTO[] }`
- `POST /api/providers` (`CreateProviderRequest`) -> `{ provider: ModelProviderDTO }`
- `PATCH /api/providers/:id` (`UpdateProviderRequest`) -> `{ provider: ModelProviderDTO }`
- `DELETE /api/providers/:id` -> `{ ok: true }`
- `POST /api/providers/:id/test` -> `{ ok: boolean; latencyMs: number; message: string }`

### 项目分组与文件管理器（`/api/projects`）
- `GET /api/projects` -> `{ groups: ProjectGroupDTO[]; projects: ProjectDTO[] }`
- `POST /api/project-groups` (`{ name: string }`) -> `{ group: ProjectGroupDTO }`
- `PATCH /api/project-groups/:id` (`{ name?: string; collapsed?: boolean }`) -> `{ group: ProjectGroupDTO }`
- `DELETE /api/project-groups/:id` -> `{ ok: true }`
- `POST /api/projects` (`{ name: string; groupId?: string | null; description?: string }`) -> `{ project: ProjectDTO }`
- `DELETE /api/projects/:id` -> `{ ok: true }`
- `GET /api/projects/:projectId/files` -> `{ files: ProjectFileDTO[] }`
- `POST /api/projects/:projectId/files`：支持 `application/json` (`{ name: string; content: string }`) 或 `multipart/form-data` (`file` 字段) -> `{ file: ProjectFileDTO }`
- `GET /api/projects/:projectId/files/:fileId/content` -> `{ file: ProjectFileDTO; content: string; isText: boolean }`
- `GET /api/projects/:projectId/files/:fileId/download` -> 原文件下载流
- `DELETE /api/projects/:projectId/files/:fileId` -> `{ ok: true }`

### 会话、Pi 流式对话、增强提示词与权限确认（`/api/sessions`）
- `GET /api/sessions` -> `{ sessions: SessionDTO[] }`
- `POST /api/sessions` (`CreateSessionRequest`) -> `{ session: SessionDTO }`
- `GET /api/sessions/:id` -> `{ session: SessionDTO; messages: MessageDTO[]; pendingApprovals: ToolApprovalDTO[] }`
- `PATCH /api/sessions/:id` (`UpdateSessionRequest`) -> `{ session: SessionDTO }`
- `DELETE /api/sessions/:id` -> `{ ok: true }`
- `POST /api/sessions/:id/messages` (`{ content: string }`) -> **SSE 流** (`text/event-stream`)：
  - `event: user_message` -> `MessageDTO`
  - `event: delta` -> `{ text: string }`
  - `event: thinking_delta` -> `{ text: string }`
  - `event: tool_start` -> `{ toolCallId: string; toolName: string; summary: string }`
  - `event: approval_required` -> `ToolApprovalDTO`
  - `event: approval_resolved` -> `{ approvalId: string; decision: 'approved' | 'rejected' }`
  - `event: tool_end` -> `{ toolCallId: string; toolName: string; status: 'done' | 'rejected' | 'error'; resultPreview: string }`
  - `event: project_files_changed` -> `{ projectId: string }`
  - `event: done` -> `{ message: MessageDTO; session: SessionDTO }`
  - `event: error` -> `{ message: string }`
- `POST /api/sessions/:id/abort` -> `{ ok: true }`
- `POST /api/approvals/:approvalId/resolve` (`{ decision: 'approved' | 'rejected' }`) -> `{ approval: ToolApprovalDTO }`
- `POST /api/prompt/enhance` (`{ text: string; selectedKbNames?: string[] }`) -> `{ enhanced: string; usedModel: string }`

### 高校专家·助手与技能·插件（`v0.2.0`）
- `GET /api/experts` -> `{ experts: ExpertDTO[] }`（真实加载 `assets/roles/` 12 个高校角色包）
- `GET /api/experts/:id` -> `ExpertDetailResponse`（含真实 `SKILL.md` 全文与参考资料文件名列表）
- `GET /api/skills` -> `{ skills: SkillDTO[] }`（真实加载 `assets/skills/` 21 项通用技能 + 内置插件/MCP 条目，附用户级启用状态）
- `GET /api/skills/:id` -> `SkillDetailResponse`
- `PATCH /api/skills/:id` (`{ enabled: boolean }`) -> `{ skill: SkillDTO }`

### 知识库与本机文档检索治理层（`v0.2.0`）
- **硬隔离红线**：仅列举与操作 TeachCub 自身 `knowledge_bases` 映射表新建的知识库，严禁暴露、修改或删除宿主原有 4 个私人库；前端所有文案严禁出现第三方引擎产品名，统一称「知识库」或「文档解析检索服务」。
- `GET /api/knowledge-bases` -> `{ knowledgeBases: KnowledgeBaseDTO[]; engine: KbEngineStatusDTO }`
- `POST /api/knowledge-bases` (`CreateKbRequest`) -> `{ knowledgeBase: KnowledgeBaseDTO }`
- `PATCH /api/knowledge-bases/:id` (`UpdateKbRequest`) -> `{ knowledgeBase: KnowledgeBaseDTO }`
- `DELETE /api/knowledge-bases/:id` -> `{ ok: true }`
- `GET /api/knowledge-bases/:id/files` -> `{ knowledgeBase: KnowledgeBaseDTO; files: KbFileDTO[] }`
- `POST /api/knowledge-bases/:id/files`：支持 `multipart/form-data` (`file` 字段) 或 `application/json` (`{ name: string; content: string }`) -> `{ file: KbFileDTO }`
- `POST /api/knowledge-bases/:id/deposit-project-file` (`{ projectId: string; fileId: string }`) -> `{ file: KbFileDTO }`
- `DELETE /api/knowledge-bases/:id/files/:fileId` -> `{ ok: true }`
- `POST /api/knowledge-bases/search` (`{ kbIds: string[]; query: string; topK?: number }`) -> `{ hits: KbSearchHitDTO[] }`
- `GET /api/knowledge-bases/engine` -> `{ engine: KbEngineStatusDTO }`
- `PATCH /api/knowledge-bases/engine` (`UpdateKbEngineRequest`) -> `{ engine: KbEngineStatusDTO }`
- `POST /api/knowledge-bases/engine/test` -> `{ ok: boolean; latencyMs: number; message: string; engine: KbEngineStatusDTO }`

### 全局指令与个人记忆（`v0.2.0`）
- `POST /api/settings/reset-instructions` -> `{ settings: UserSettingsDTO }`（恢复预置 `assets/presets/AGENT.md`）
- `GET /api/memories` -> `MemoriesResponse`（`enabled`、`explicitMemories`、`implicitCount`）
- `POST /api/memories` (`{ content: string }`) -> `{ memory: MemoryItemDTO }`
- `DELETE /api/memories/:id` -> `{ ok: true }`

### 新增 SSE 事件与受控工具（`v0.2.0`）
- 新增受控工具：`search_knowledge_base`（`检索知识库`，仅检索当前会话勾选且有权限的知识库）、`run_role_validator`（`运行高校校验脚本`，白名单执行 `check_plan.py` / `deck_check.py` / `lesson_check.py` / `review_check.py`）
- 记忆写入通知（可选）：`event: memory_saved` -> `{ memory: MemoryItemDTO }`

### 右侧多模态预览、批注评论与快照审阅回退（`v0.3.0`）
- `GET /api/projects/:projectId/files/:fileId/preview` -> `ProjectFilePreviewResponse`（按扩展名返回 `markdown` / `text` / `docx` / `table`（CSV/XLSX 行列）/ `image` / `pdf` / `binary`，并附当前文件全部批注与快照计数）
- `GET /api/projects/:projectId/files/:fileId/raw` -> 原文件内联流（支持图片、PDF 内嵌预览）
- `GET /api/projects/:projectId/annotations` -> `{ annotations: FileAnnotationDTO[] }`（支持可选 `?fileId=` 过滤）
- `POST /api/projects/:projectId/files/:fileId/annotations` (`CreateFileAnnotationRequest`) -> `{ annotation: FileAnnotationDTO }`（支持文本划词 `text`、表格单元格 `table`、图片框选/画笔 `image_box` / `image_brush`）
- `PATCH /api/projects/:projectId/annotations/:annotationId` (`UpdateFileAnnotationRequest`) -> `{ annotation: FileAnnotationDTO }`
- `DELETE /api/projects/:projectId/annotations/:annotationId` -> `{ ok: true }`
- `GET /api/projects/:projectId/snapshots` -> `{ snapshots: FileSnapshotDTO[] }`（每次覆盖或 AI 改稿前自动落盘旧版快照，便于红绿 Diff 与一键回退）
- `POST /api/projects/:projectId/snapshots/:snapshotId/rollback` -> `{ file: ProjectFileDTO; snapshot: FileSnapshotDTO }`

### 独立管理后台与租户治理（`v0.3.0`，仅 `role === 'admin'` 可访问，非管理员返回 `403`）
- `GET /api/admin/overview` -> `AdminOverviewResponse`（用户列表、租户治理策略、共享知识库授权表、全量专家/技能目录与运行统计）
- `POST /api/admin/users` (`AdminCreateUserRequest`) -> `{ user: AdminUserDTO }`
- `PATCH /api/admin/users/:id` (`AdminUpdateUserRequest`) -> `{ user: AdminUserDTO }`（角色切换、停用并吊销登录态、按人限制可用专家目录）
- `PATCH /api/admin/governance` (`UpdateTenantGovernanceRequest`) -> `{ governance: TenantGovernanceDTO }`（全局上下架专家/技能、默认每日消息配额、高校统一身份认证配置）
- `PUT /api/admin/shared-kbs/:kbId/access` (`UpdateSharedKbAccessRequest`) -> `{ sharedKb: AdminSharedKbDTO }`

### 定时任务与后台周期调度（`v0.3.0`）
- `GET /api/scheduled-tasks` -> `{ tasks: ScheduledTaskDTO[] }`
- `POST /api/scheduled-tasks` (`CreateScheduledTaskRequest`) -> `{ task: ScheduledTaskDTO }`
- `PATCH /api/scheduled-tasks/:id` (`UpdateScheduledTaskRequest`) -> `{ task: ScheduledTaskDTO }`
- `DELETE /api/scheduled-tasks/:id` -> `{ ok: true }`
- `POST /api/scheduled-tasks/:id/run` -> `{ task: ScheduledTaskDTO; run: ScheduledTaskRunDTO }`（手动试跑一次并自动写入关联会话与运行记录）
- `GET /api/scheduled-tasks/:id/runs` -> `{ runs: ScheduledTaskRunDTO[] }`

### 存储、电源与 AI 服务目录扩展（`v0.4.0`）
- `GET /api/storage/info` -> `{ dataDir: string; customDataDir: string | null; cacheBytes: number; cacheFiles: number; requiresRestart: boolean }`
- `PATCH /api/storage/path` (`{ dataDir: string }`) -> 更新本地数据保存路径配置（下次重启生效）
- `POST /api/storage/clear-cache` -> 清理临时与导出缓存目录并返回释放统计
- `/api/providers` 扩展支持 `authType`（`'api_key' | 'subscription' | 'classifier'`）、`protocol`（`'openai' | 'anthropic'`，直连 `@earendil-works/pi-ai/api/anthropic-messages` 原生协议）与 `subscriptionAccount`；分类器（如 `Jev`）自动与主对话模型菜单隔离。

### 知识库智能检索与物理隔离租户（`v0.4.0`）
- **默认未选库模式**：发消息前对当前用户有权限的 TeachCub 空间知识库执行 `<5ms` 本地高置信度预检，命中时附带出处自动注入并同时向 Agent 开放 `search_knowledge_base` 按需查库能力。
- **手动勾选模式**：严格锁定仅查所选知识库，优先调用本机隔离租户的 `hybrid-search` 混合检索并以本地切块检索兜底，全程与宿主原有 4 个私人库物理隔离。

### 多平台 IM 一键接入与回调网关（`v0.4.0`）
- `GET /api/im/bots` -> `{ bots: ImBotDTO[]; platforms: ImPlatformMeta[] }`（支持微信、钉钉、飞书、企业微信、QQ 5 大渠道）
- `POST /api/im/bots` / `PATCH /api/im/bots/:id` / `DELETE /api/im/bots/:id`
- `POST /api/im/bots/:id/qr-start` / `POST /api/im/bots/:id/qr-confirm`（微信/QQ 扫码绑定流程）
- `POST /api/im/bots/:id/test`（触发真实 Webhook/HMAC-SHA256 签名测试推送或自检回环）
- `GET /api/im/bots/:id/logs`（查询收发与推送日志）
- `POST /api/im/webhook/:botId/:token`（公开令牌校验入站网关：支持飞书 `url_verification` 握手、允许发送者白名单校验、直连真实 `Pi` 对话生成回复并写日志；定时任务开启「推送至 IM」后自动同步产出摘要）。

### Pi 网页端插件市场与动态受控工具（`v0.4.0`）
- `GET /api/plugins` -> `{ plugins: WebPluginDTO[] }`（内置 6 款网页端适配插件 + 1 款自定义 HTTP MCP 连接器）
- `POST /api/plugins/:id/install` / `PATCH /api/plugins/:id` / `DELETE /api/plugins/:id` / `POST /api/plugins/:id/test`
- 所有已安装并启用的插件动态挂载至 `PiRuntime` 受控工具集（如 `project_grep`、`fetch_web_page`、`format_academic_citation`、`export_course_schedule_ics`、`generate_quiz_paper`、`convert_table_format`、`call_custom_http_mcp`），其中写文件类插件工具自动纳入 `beforeToolCall` 权限审批链路，网页抓取内置私有网段防护。

### 对话上下文压缩与 Markdown 导出（`v0.4.0`）
- `POST /api/sessions/:id/compact` -> `{ summary: string; compactedCount: number; message: MessageDTO }`（将长对话前序轮次压缩为结构化摘要以节省上下文窗口）
- `GET /api/sessions/:id/export` -> 返回含元信息与完整对话内容的 `.md` 下载流

### Telo 多 Bot 成员、专家团与运行账本（`v0.5.0`）
- 数据库新增 `bots`、`chat_channels`、`channel_messages`、`agent_runs` 4 张多租户隔离表；默认自动初始化总协调者 **`Telo Bot`** + **13 位短名可复用专职助手**（默认启用 5 位：`Telo Bot` / `人培专员` / `教案专员` / `审核员` / `数据分析`）及 **4 个专家团**（固定链路：`教研建设团`、`科研攻坚团`；部门岗位：`院办教务部`、`学工成长部`），跨团复用同一助手不重复搭建。
- `GET /api/bots` -> `{ bots: BotDTO[]; teams: BotTeamDTO[] }`
- `POST /api/bots` / `PATCH /api/bots/:id` / `DELETE /api/bots/:id`（支持配置岗位职责、背景笔记、执行流程、独立模型、推理强度、额度来源、可见范围、默认工作区、自动质检脚本与步数上限、可委派助手名单、挂载技能、工具精准勾选与绑定知识库）
- `POST /api/bots/quick-create` (`{ prompt: string }`) -> `{ bot: BotDTO }`（一句话自动生成助手配置并加入空间）
- `POST /api/bots/teams/:slug/install` -> `{ team: BotTeamDTO; installedNow: BotDTO[]; reused: BotDTO[] }`（一键安装专家团，自动复用空间已有助手）
- `GET /api/bots/runs` -> `{ runs: AgentRunDTO[] }`（供「成员 → 现在」展示实时与近期任务耗时、步数、Token 及自动质检/Harness 事件）
- `GET /api/bots/tools-catalog` -> `{ tools: ToolCatalogItemDTO[] }`（返回 19 项分组受控工具目录）
- `GET /api/bots/space-members` -> `{ members: SpaceMemberDTO[] }`

### 消息私信、多 Bot 工作群、话题追问与流中插话（`v0.5.0`）
- `GET /api/channels` -> `{ channels: ChatChannelDTO[] }`（自动置顶初始化 `Telo Bot` 私信）
- `POST /api/channels/dm/:botId` -> `{ channel: ChatChannelDTO }`（快速打开/复用任意单个 Bot 私信）
- `POST /api/channels` / `PATCH /api/channels/:id` / `DELETE /api/channels/:id`（新建与管理多 Bot 工作群，支持绑定项目工作区与知识库）
- `GET /api/channels/:id/messages`（支持 `?parentMessageId=` 拉取话题追问子流）
- `POST /api/channels/:id/messages` -> **SSE 流**：支持 `@助手名` 精准路由（仅被 `@` 助手回复；未 `@` 时由 `Telo Bot` 或群协调者统筹并按需调用 `delegate_to_bot` 委派专职助手）、话题续接（`parentMessageId`）及每轮后自动更新 `groupSummary` 群共享工作摘要；新增 `bot_start`、`delegate_start`、`delegate_end`、`bot_done` 事件。
- `POST /api/channels/:id/steer` / `POST /api/sessions/:id/steer`（流式执行中实时插话并入当前轮次，基于 `Pi` 原生 `agent.steer()`）
- `POST /api/channels/:id/abort` -> `{ ok: true }`

### 生产级 Agent Harness、Pi 原生 6 文件沙箱工具与一源双端（`v0.5.0`）
- **生产级 Harness**（`apps/server/src/harness.ts` + `pi-runtime.ts`）：内置 `HarnessGuard`（单次最大步数上限、超时熔断、Token 预算守卫、同工具连续报错 3 次自动防循环熔断、超大输出截断）、`applyHarnessContextTransform`（通过 `Pi` 原生 `transformContext` 在超长对话时自动保留 system 指令并压缩早期轮次）、`afterToolCall` 自动质检闭环（写入项目文件后自动按 Bot 配置运行高校 Python 校验脚本）及 `npm run eval`（6 项核心 Harness 自动化回归评测）。
- **Pi 原生 6 文件安全沙箱工具 + 高校安全交付工具**：完整开放并去重挂载 `list_project_files`（`ls`）、`find_project_files`（`find`）、`read_project_file`（分页行号读取 `read`）、`search_project_files`（`grep`）、`write_project_file`（`write`）、`edit_project_file`（精准局部改稿 `edit`）、`rename_project_file`（`rename`）、`export_office_document`（纯 Node 无外部依赖生成标准 `.docx` / `.xlsx` 成品）、`manage_task_checklist`、`load_skill_guide` 及 `delegate_to_bot`（最大嵌套深度 1，防止无限套娃）。
- **一源双端同步架构**：新增 `apps/desktop` 极薄 Electron 桌面壳（设置 `TELO_RUNTIME_TARGET=desktop`，与网页端共用 95%+ 的 `packages/shared` + `apps/server` + `apps/web` 代码）；`GET /api/health` 返回 `brand: "Telo"`、`version: "0.5.0"` 与 `capabilities` 能力协商清单，实现网页端与桌面端同版本同步发版。
