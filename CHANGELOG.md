# Telo（原 TeachCub 2.0 网页端）版本更新日志（CHANGELOG）

本文件面向产品负责人与使用者，按版本号记录每次交付的**新增功能、调整优化、修复问题与已核验范围**。每个正式版本均对应一个 Git 标签（Tag），可随时精确回退。

---

## [v0.18.2] — 2026-12-23（安全加固 + Word/PPT/Excel 插图识图入库 + 长对话提问大纲导航 + 排队持久化 + Chrome/Edge 浏览器扩展）

### 安全加固（权限校验、路径白名单与防静默重种）
- **存储管理与系统接口权限收口（`settings.ts`、`db.ts`、`apps/desktop/main.mjs`、`SettingsModal.tsx`）**：为 `/api/system/storage`、`/api/system/storage/clear-cache` 与 `PATCH /api/system/storage/path` 全面补齐管理员权限校验；`PATCH /api/system/storage/path` 仅允许桌面端本机模式调用（服务端/网页模式直接返回 `403`），写入前强制执行允许目录白名单与符号链接穿越校验，并对失败响应脱敏不回传原始文件系统错误信息；桌面端同步打通 `userDataDir/storage-path.json` 存储路径配置。
- **已有安装切换空目录禁止静默重置管理员（`db.ts`）**：新增 `.telo-initialized` 与既有安装重定向标记；当已有安装指向空数据目录时拒绝启动并提示迁移原库，不再静默重建默认管理员账号（Docker 首次空卷启动行为保持不变）。
- **同批越权排查收口（`library.ts`、`kb.ts`）**：限制仅管理员触发租户级外部知识库解析引擎的模型同步下发；禁止非管理员对官方知识库执行 `force` 强制覆写已有向量索引。

### 知识库图文混排增强：Word / PPT / Excel 内嵌插图自动识图入库
- **Office 内嵌图片提取与 VLM 联合索引（`doc-extract.ts`、`kb.ts`）**：新增 `extractEmbeddedImagesFromOfficeZip`，自动从 `.docx`（`word/media/*`）、`.pptx`（`ppt/media/*`）与 `.xlsx`（`xl/media/*`）中提取去重插图；配置视觉模型（VLM）后在上传或重建索引时自动有界并发识图，将架构图、流程图、截图表格的文字完整并入全文与向量索引（未配置 VLM 零影响）。

### 长对话导航与排队持久化
- **长对话左侧「提问大纲导航」（`ChatOutlineNav.tsx`、`ChatWorkspace.tsx`、`MessagesView.tsx`、`global.css`）**：双端对话达 2 轮及以上时，在左侧边缘浮现极简圆点导轨，悬停展开带序号、省略摘要、附件标记与时间戳的提问目录，点击平滑跳转定位并高亮目标消息；适配日/夜双主题，窄屏自动隐藏不遮挡正文。
- **执行中待发送排队本地持久化（`promptQueueStorage.ts`、`App.tsx`、`MessagesView.tsx`）**：待发队列按账号隔离持久保存至本地（48 小时过期自动清理），刷新页面不丢失待发指令、切换账号互不串台。

### Chrome / Edge 轻量浏览器扩展桥接
- **接管用户已登录的真实浏览器标签页（`browser-ext-bridge.ts`、`browser-engine.ts`、`assets/browser-extension/`、`SettingsConnectorsPanel.tsx`）**：内置免编译可直接加载的 Manifest V3 扩展包与仅限本机回环的桌面桥接服务（6 位一次性配对码 → SHA-256 长期 Bearer 令牌 → SSE 指令流）；用户在「设置 → 外部连接」一键打开扩展目录并生成配对码，在 Chrome / Edge 中点击「将当前标签页交给 Telo」后，助手可直接读写、点击、输入、滚动和截屏该已登录网页（绝不碰触未授权标签页），收回控制权后无缝退回内置浏览器。

### 已核验范围（Verified）
- 全仓 `shared / server / web` `typecheck` & 生产构建 0 错、桌面端 4 脚本与扩展 3 脚本语法全过、服务端测试 **57/57 PASS**（含新增 `Suite 57.1–57.3` 安全加固/防重种、Office 插图识图与浏览器扩展桥接回归）、前端单测 **16/16 PASS**（含 `v18-2-outline-queue.test.ts`）、离线 Harness **17/17 PASS（100%）**、Playwright E2E **18/18 PASS（0 错）**、独立视觉 QA（日/夜双主题）终审 **PASS（0 P0 / 0 P1 / 0 P2）**，以及 Windows 安装包 `Telo-Setup-0.18.2.exe` 打包与实机冒烟测试全过。

---

## [v0.18.1] — 2026-12-18（设置页全量减噪 + 个人记忆真实摘要与展开查看 + 强制思考模型自动命名适配）

### 设置页全量减噪（视觉清爽度升级）
- **精简 7 个设置子页冗余说明文案（`SettingsSkillsPanel.tsx`、`SettingsConnectorsPanel.tsx`、`SettingsImPanel.tsx`、`SettingsModal.tsx`）**：移除「技能」「模型与服务商」「外部连接」「消息渠道（IM）」「知识库检索模型（保留顶部填写说明，移除三槽说明与底部免费推荐小字）」「应用与更新（移除常规空态版本提示、自动检查与更新源小字）」以及「个人记忆」顶部导语的冗余解释文案，首屏直达操作控件。

### 个人记忆真实摘要、防污染治理与点开查看详情
- **摘要生成修复与旧脏数据自愈（`library.ts`）**：修复 `makeSummary()` 误把模板标题「核心事实与口径」或附件标记 `<!--TELO_ATT:...-->` 截进摘要的问题，读取与召回时自动修复已有旧脏摘要；提炼前统一剥离附件标记、过滤一次性脚本/技能执行指令，并收紧跨专业合并与模型瞬态失败时的兜底策略，避免低价值指令或原始提问污染长期记忆。
- **记忆卡片点开展开只读详情（`SettingsModal.tsx`、`global.css`）**：每张记忆卡片展示干净的 2–3 行真实摘要，点击卡片（含键盘回车/空格）即可就地展开查看已记住的完整要点、适用范围与来源记录（自动过滤空小节标题），并支持直接删除。

### 自动命名与后台小任务强制思考模型适配
- **自适应放宽强制思考模型额度并缓存（`pi-runtime.ts`）**：针对部分中转/免费接口忽略关闭思考参数、强制输出 250–450 思考 token 导致原 `64/160` token 上限截断为空正文的问题，在检测到 HTTP 200 空正文且因思考耗尽长度时自动以 `>=768` token 重试并按模型缓存策略，后续请求单次直出真实标题。
- **拦截模型自我介绍幻觉与技能前缀兜底清洗（`pi-runtime.ts`）**：拒绝模型偶发输出的自我介绍套话（如「我是混元…」或超长句）；自动命名传入附件文件名辅助提炼，并在兜底截断前剥离 `@助手`、`/skill:`、`请使用 xxx-skill 技能` 与 `基于我上传的…` 等套话前缀，彻底避免生成「`使用 xxx-plan-…`」类无效标题（同时保留普通工具名如「使用 Excel 统计…」）。

### 已核验范围（Verified）
- 全仓 `shared / server / web` `typecheck` & 生产构建 0 错、桌面端 4 脚本语法检查通过、服务端测试 **54/54 PASS**（含新增 `Suite 56.3` 个人记忆真实摘要/自愈/防污染回归与 `Suite 56.4` 强制思考模型自适应重试缓存及兜底清洗回归）、前端单测 **14/14 PASS**、离线 Harness **17/17 PASS（100%）**、Playwright E2E **17/17 PASS（0 错）**、独立视觉 QA（日/夜双主题）终审 **PASS（0 P0 / 0 P1）**，以及 Windows 安装包 `Telo-Setup-0.18.1.exe` 打包与实机冒烟测试全过。

---

## [v0.18.0] — 2026-12-18（持久化技能中心、技能上传与本机扫描发现 + 后台轻任务固定关闭思考 + 会话重命名/菜单/项目自动命名修复）

### 持久化技能中心：升级不丢失、上传导入与本机技能扫描（Scheme A）
- **独立持久化用户技能目录（`catalog.ts`、`db.ts`、`packages/shared`）**：桌面端将用户安装/导入的技能独立保存在用户数据目录（`%APPDATA%\Telo\data\skills\`；网页端按租户与用户隔离），彻底与安装包只读目录解耦，以后升级 Telo 不再丢失自定义技能；解析优先级为「用户持久化 > 官方内置 > 可选外部实时联动」，支持同名覆盖内置并一键「恢复内置」，配套的 `references/` 参考资料读取、助手技能绑定与 `/skill:` 触发全部统一生效。
- **上传与导入技能（`SettingsSkillsPanel.tsx`、`catalog.ts`、`client.ts`）**：在「设置 → 技能」新增「导入技能」弹窗，支持拖拽或点击上传 `.zip` 技能包（自动解包并校验防路径穿越与体积上限，自动保留 `references/` 与 `scripts/`）及单个 `.md` 技能文件；桌面端额外支持「选择本机文件夹导入」与一键「打开持久化技能目录」；同名冲突明确提示并支持一键覆盖，新增「我的技能」分类筛选与安全删除确认。
- **扫描本机已安装技能与可选单目录实时联动（`catalog.ts`、`SettingsSkillsPanel.tsx`）**：桌面端新增「扫描本机技能」，自动发现 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.telo/skills` 及手动添加的本机目录；默认采用「扫描发现 → 勾选导入」避免外部工具技能污染平价办公模型，支持识别「未导入 / 已导入 / 外部有更新 / 与内置同名 / 已实时联动」状态；每个目录可按需单独开启「实时联动」（只读挂载且绝不误覆盖 Telo 官方内置技能）；网页端多用户部署默认关闭宿主机磁盘扫描（`403` 防越权）。

### 后台小任务固定关闭思考与项目会话体验修复
- **自动命名与预测下一句固定关闭思考（`pi-runtime.ts`、`SettingsModal.tsx`）**：后台小任务模型按服务商统一严格下发关闭思考参数（Anthropic / DeepSeek / GLM / 豆包 `thinking: { type: 'disabled' }`、OpenRouter `reasoning: { effort: 'none' }`、Qwen / Dashscope / SiliconFlow / Hunyuan `enable_thinking: false`、通用 OpenAI 兼容 `reasoning_effort: 'none'`），并在 HTTP 400/422 或空正文 200 时自动放宽重试与剥离 `<think>` 标签。
- **项目内对话自动命名与实时刷新（`sessions.ts`、`pi-runtime.ts`、`client.ts`、`App.tsx`）**：全面覆盖「`<项目名> 对话`」「`<项目名> 新对话`」「`新对话`」及带附件/纯附件首条消息的自动命名（手工改名与关闭开关仍严格保护）；自动命名与主回复并发执行并即时推送 `session_updated` SSE 事件实时更新侧边栏与顶栏标题。
- **项目子会话重命名修复与右键子菜单交互优化（`Sidebar.tsx`、`ChatWorkspace.tsx`）**：按侧栏区域（`recent / archived / project`）精确隔离行内重命名输入态，根治项目内会话点击「重命名」双输入框抢焦秒退并误弹提示的问题，并补齐中文输入法组合态回车保护；为右键菜单「移动到项目」子菜单补齐移出防抖与移至同级项立即关闭逻辑；同步完善暗色模式下 `.role-sheet` 弹窗与技能图标砖的视觉一致性。

### 已核验范围（Verified）
- 全仓 `shared / server / web` `typecheck` & 生产构建 0 错、桌面端 4 脚本语法检查通过、服务端测试 **52/52 PASS**（含新增 `v0.17.1` 项目自动命名回归及 `Suite 56.1–56.2` 固定关闭思考/持久化技能上传/升级留存/Scheme A 本机扫描回归）、前端单测 **14/14 PASS**、离线 Harness **17/17 PASS（100%）**、Playwright E2E **17/17 PASS（0 错）**、独立视觉 QA（日/夜双主题）终审 **PASS（0 P0 / 0 P1）**，以及 Windows 安装包 `Telo-Setup-0.18.0.exe` 打包与实机冒烟测试全过。

---

## [v0.17.0] — 2026-12-17（零阻力进门与丢文件即懂 + 后台不断流与插话透传 + 全格式站内直改预览 + 产出文件卡片 + Harness 稳态提速）

### 零阻力进门、少打断授权与「丢文件即懂」（Module A）
- **桌面端本机免登与一键重进（`auth.ts`、`AuthPage.tsx`、`App.tsx`）**：桌面端通过本机回环地址访问时默认免登直进「消息」工作台；主动退出登录后通过 `telo_manual_logout` Cookie 保持登出态，登录页提供「一键进入本机工作台」按钮（远端/网页端继续强制账号登录）。
- **默认「自动写入文件」与本会话记住放行（`db.ts`、`harness.ts`、`pi-runtime.ts`、`ChatWorkspace.tsx`、`MessagesView.tsx`）**：新老用户一次性幂等迁移为 `defaultPermission = 'accept-edits'`（保留用户后续手动切回 `'ask'` 的选择）；权限确认卡新增「本会话记住并放行」，按频道/会话根作用域记忆后自动放行同类工具调用。
- **整区拖拽上传、自动同步工作区与 3 枚意图胶囊（`AttachmentIntentPills.tsx`、`files.ts`、`Composer.tsx`、`MessagesView.tsx`）**：消息页与会话页均支持直接拖入文档/表格/PPT/PDF/图片，上传后自动同步落盘到绑定项目或助手默认工作区，并在输入框上方按文件后缀浮出 3 枚「快捷开工」意图胶囊，一点即开工。

### 后台不断流、插话直达专职助手与平价模型提速（Module B）
- **服务端后台任务托管与 3 路并发排队（`run-manager.ts`、`channels.ts`、`sessions.ts`、`client.ts`）**：新增 `BackgroundRunManager`，任务执行彻底脱离 HTTP 断连；切页、切频道或刷新页面后通过 `GET /api/{channels|sessions}/active-runs` 与 `.../stream` 自动重连回放不断流；单用户支持 3 路并发，超限自动排队并展示排队提示。
- **桌面端关窗缩进托盘与系统通知直达（`apps/desktop/main.mjs`、`preload.cjs`、`utils/desktop.ts`、`SettingsModal.tsx`）**：桌面端默认关闭窗口最小化到系统托盘（可在「设置 → 应用与更新 → 电源与托盘」自由开关），任务完工、需要澄清拍板或等待权限确认时发送原生系统通知，点击直达对应频道或会话。
- **中途「引导」递归穿透至正在执行的子专家（`harness.ts`、`pi-runtime.ts`）**：通过 `activeChildSessions` 建立总管到子专家会话映射，执行中途发出的「引导」指令直接送达当前干活的专职助手。
- **低成本模型提速四连击（`pi-runtime.ts`、`bot-intelligence.ts`、`channels.ts`、`sessions.ts`）**：真实 LLM 自动 Wiki 提炼改为完工后异步执行；总管独立多专家委派默认自动并行；自动返工直接复用同 `Agent` 温上下文并补强 `.xlsx` 缺失返工门禁；总管默认思考档位在路由阶段自动降档并去除子专家冗余记忆/自动 KB 重复查询。

### 交付物「站内看清、点哪改哪」与独立产出卡片（Module C & Deliverables）
- **全格式共享预览组件（`UnifiedFilePreview.tsx`、`FilesPage.tsx`、`FileManagerPanel.tsx`、`doc-extract.ts`、`office-engine.ts`）**：
  - **多工作表 Excel**：支持工作表切换、分页、公式栏与双击任意单元格零大模型直写（`POST /api/projects/:id/files/:fileId/xlsx-patch`），使用 `ExcelJS` 无损保留多表样式与公式，改数后自动重算 `SUM / AVERAGE / COUNT / MIN / MAX` 及算术公式缓存值并实时刷新合计。
  - **原生 PDF**：`/raw` 返回 `inline` PDF，站内直出原生视图并支持切换「提取纯文本」（无内置 PDF 插件环境自动优雅降级）。
  - **PPTX 零等待微调（`PptxPreviewPane.tsx`、`files.ts`）**：新增 4 套配色主题一键换色、前移 / 后移 / 删页与双击或点击「快速改字」内联编辑器，零等待直写 `/pptx-edit` 并自动留存改前快照。
  - **Word 语义阅读与段落评论改写**：解析章节目录、加粗/斜体、列表与表格，悬停任意段落点「改这一段」填写要求后一键发给专职助手调用 `patch_docx_section` 无损 XML 写回；后端为 `.pptx / .docx / .xlsx` 统一留存改前二进制快照，并仅对专职助手挂载 `patch_docx_section` 与 `patch_xlsx_cells`。
- **正文可点文件链接 + 双端「本轮产出文件」独立卡片 + `MD` 图标统一（`DeliverableFilesCard.tsx`、`deliverables.ts`、`RichMarkdown.tsx`、`FileTypeIcon.tsx`）**：补齐 `chat_messages.attachments_json` 持久化与 `syncChangedProjectDirFiles` 终端产物同步；正文文件名与结尾卡片均支持一键预览（右侧边栏直达）、下载与定位本机文件夹；Markdown 文件图标统一为居中 `MD`。

### Harness 稳态与可观测升级（ECC-Inspired Reliability）
- **真实 Token 占用感知与阶段边界压缩（`harness.ts`、`pi-runtime.ts`）**：基于真实 `usage` 计算窗口占用率，仅在里程碑工具完成后触发阶段边界压缩并在 `>=85%` 高水位注入一次性收敛指令，补齐总委派墙钟预算与单轮同专家熔断。
- **隐私安全技能健康统计、基线评测门禁与 MCP 健康退避（`harness.ts`、`connectors.ts`、`biz-eval.ts`）**：新增 `skill_run_telemetry` 零 PII 统计与 `GET /api/admin/skills/health`；`biz-eval.ts` 支持 `--baseline` 胜率门禁与 `--trials` 稳态统计；MCP 连接器新增 4 秒预检与指数退避短路。

### 已核验范围（Verified）
- 全仓 `shared / server / web` `typecheck` & 生产构建 0 错、桌面端语法检查通过、服务端集成测试 **49/49 PASS**（含 `Suite 54.1–54.6`、`Suite 55` 产出卡片及 `Suite 55.1–55.3` 三模块全覆盖）、前端单测 **14/14 PASS**、离线 Harness **17/17 PASS（100%）**、Playwright E2E **15/15 PASS（0 错）**、模块 A/B/C 专项 Playwright 实机验证与两轮独立视觉 QA **PASS（0 P0 / 0 P1）**、真模型（`workbuddy/deepseek-v4.1-flash`）`S12` 实测 `360.7s`（较 `v0.15.0` 提速 `25.5%`，9 表 15 公式 `.xlsx` + `.docx` 全落盘），以及 Windows 安装包 `Telo-Setup-0.17.0.exe` 打包与实机冒烟测试全过。

---

## [v0.16.0] — 2026-12-14（Mira 级助手体系、73 项合规技能、真运行时能力治理、双栏成员配置页与动态小猩猩形象引擎）

### 成员详情页全面改版与统一助手活动/笔记（Mira-Inspired Member Config & Unified Notes）
- **全新双栏「成员详情页」（`MembersView.tsx`、`global.css`、`App.tsx`）**：引入顶部固定操作条（`重置默认` / `取消` / `保存` / `发消息`）、顶部 **`它的会话`** 近期执行卡片条（点击直达对应频道或任务会话）、极简身份与单一 `职责` 框（折叠高级执行参数），以及左右双栏配置区（左侧：模型推理、协作委派与可搜索 73 项技能、知识库、MCP 范围与统一三栏 `笔记`；右侧：工作区、7 组内置工具与「未选技能」三态治理、启停管理）。全面适配浅色/深色双主题与 1920/1440/1024/390 四档响应式断点。
- **统一三栏 `笔记` 与旧数据无损迁移（`bots.ts`、`bot-intelligence.ts`、`db.ts`、`harness.ts`）**：新增 `GET /api/bots/:id/activity`、`DELETE /api/bots/:id/activity/:runId`、`PATCH /api/bots/:id/notes/:noteId` 与 `POST /api/bots/:id/reset`（恢复出厂职责/技能/能力策略，完整保留用户笔记、自选模型与工作区）；任务完工自动抽取 1 行纯文本摘要写入「做过的」（支持死链校验跳转与软隐藏），并自动将历史 `wiki_pages.bot_id` 幂等迁入统一助手笔记。

### 真运行时能力治理与三大防超时护栏（Runtime Capability Governance & Guardrails）
- **7 组工具 + 「未选技能」+ MCP 真实运行时过滤（`packages/shared`、`harness.ts`、`bot-intelligence.ts`、`connectors.ts`、`pi-runtime.ts`）**：落盘 `bots.capability_policy_json` 与 `mcp_policy_json`，支持 `enabled / on_demand / disabled` 三态策略真正作用于工具列表过滤、未选技能拦截与 MCP 连接器按助手收窄。
- **三大运行时防线 + `BUILTIN_PROMPT_VERSION = 16`（`pi-runtime.ts`、`bots.ts`）**：新增单轮同专家委派硬熔断（上限 2 次）、既有成品复用短路（已落盘目标后缀 0ms 收口，缺目标格式仍放行补做）与二进制文件校验分流（`.docx/.pptx/.xlsx/.pdf` 不再误送纯文本 Python 脚本报 `UnicodeDecodeError`）；全部 14 位原有内置助手升级正向轻量化提示词。

### 73 项开源合规三层技能 + 3 位新市场助手 + 第 9 专家团（Skills & Market Expansion）
- **合规移植 39 项高价值专业技能与 3 份参考资料（`assets/skills/`、`catalog.ts`、`THIRD_PARTY_NOTICES.md`）**：覆盖科研（文献/评审/写作/返修/选刊）、法务（NDA/起草/合规/风控/检索）、财务（预算/预测/异常核查/三表/月结）、研发（优先级/反馈综合/补测试/故障复盘）、数据（体检/SQL）、标书（商业标/专项申报）、PPT 方法论（原生 TypeScript 引擎零 Python/LibreOffice 依赖）、研报（赛道/晨报）、人事（招聘/面试/入职/薪酬/绩效/制度）、行政（采购/资产/通知活动）与翻译（术语表/本地化/审校），全部控制在 `<= 1,800` 字并保留上游原文 `LICENSE` 与改写声明 `NOTICE.md`。
- **新增 3 位市场按需安装助手与第 9 专家团（`bots.ts`）**：新增 `人事行政`（`hr-admin`）、`情报员`（`scout`，0 预设技能极简追踪）与 `翻译`（`translator`）（默认仅在助手市场按需添加，不挤占左栏），并新增 **`后台运转专家团`**（`back-office-team`）。

### 动态小猩猩形象引擎与全站分级动效（Dynamic M4-A2 Ape Engine）
- **零依赖纯前端 48 节点眼形插值与物理视线引擎（`apps/web/src/avatar/`、`BotAvatar.tsx`、`TeloLogo.tsx`）**：统一品牌标与 17 位助手小猩猩矢量骨架，落地 `static / alive / interactive` 三级动效（登录页追视与密码聚焦礼貌闭眼、执行态 8 状态反馈与 2.2s 完工笑眼庆祝、换装互动点头/帽饰弹跳、共享单 rAF 时钟与离屏停帧、完整遵循 `prefers-reduced-motion`）。

### 已核验范围（Verified）
- 全仓 `typecheck`（0 错）、三包生产构建（0 错）、服务端集成测试 **39/39 PASS**（含新增 `v16-mira-architecture.test.ts` 13 项全覆盖）、Web 动效单测 **11/11 PASS**、第一层离线 Harness **14/14 PASS（100%）**、Playwright 端到端回归 **14/14 PASS**、独立视觉 QA 3 轮闭环 **PASS（0 P0 / 0 P1，覆盖浅/深色与 1920/1440/1024/390 四档视口）**、第二层 16 场景真模型复测（`workbuddy/deepseek-v4.1-flash` 首轮总耗时提速 36.7%、原 11 高校场景升至 9/11、S1/S5 逆转 4/4、S3 压至 73.5s、零二进制崩溃；补强短路后 S2/S6/S12 复测均逆转 4/4，累计 15/16 实证满分）及 Windows 桌面端 `Telo-Setup-0.16.0.exe` 打包与实机冒烟测试全过。

---

## [v0.15.0] — 2026-12-14（一线办公能力底座与 Office 三件套专业引擎大跃升：纯中文三层渐进技能 + 轻量化 SOUL 与总管解耦 + 并行多助手协作与共享口径卡 + 专业 Word/Excel/PPT 引擎）

### 纯中文三层渐进技能体系（3-Layer Progressive Skills）
- **清理冗余英文上游技能并纯中文化重整（`assets/skills/`、`assets/roles/`、`catalog.ts`、`THIRD_PARTY_NOTICES.md`）**：移除 12 项重复或偏工程化的上游英文技能，保留并精炼重整为 34 项纯中文可用技能（单篇 `SKILL.md` 全部控制在 1,850 字以内，清零全部不可执行的外部 `python scripts/` 假命令）。
- **盘活配套规范与范例（`read_skill_reference`、`bot-intelligence.ts`、`pi-runtime.ts`、`ChatWorkspace.tsx`）**：新增 `read_skill_reference` 工具（严格防路径穿越并遵循租户禁用治理），让助手按需精读各技能 `references/` 目录中的体例、范例与校验清单；L1 摘要按助手岗位技能精准收敛，移除 1,550 字破坏性截断，并将内置助手统一归口至三层渐进技能体系（退役失效的 `roleAssetSlug` 双轨加载）。

### 轻量化 SOUL、风险分级主动权与总管解耦（Bot Architecture Upgrade）
- **14 位内置助手 SOUL 瘦身与风险分级主动权（`bots.ts`、`bot-intelligence.ts`）**：升级 `BUILTIN_PROMPT_VERSION = 15`，重写全部 14 位内置助手指令为 200–300 字高密度 `SOUL`（职责 + 品味与底线），并将原高摩擦硬门禁升级为「风险分级主动权」（简单可逆任务先直接交付，仅遇方向分岔或高风险修改才发问）。
- **`Telo Bot` 编排解耦与 Office 能力全员下沉（`bots.ts`、`pi-runtime.ts`、`telo-chief-tools.ts`）**：为 `Telo Bot` 剥离 14 项重执行/写文件/Office/浏览器工具（收敛至 17 项轻量化只读与调度管理工具），专注拆活、并行派活、验收与汇总；将 Word/Excel/PPT 与脚本计算能力开放给全部业务专职助手，并平滑迁移存量库（完整保留用户自定义名称、模型与岗位备忘）。

### 多助手并行协作、共享口径卡与真验收闭环（Multi-Bot Collaboration）
- **项目共享口径卡（`project-context.md`、`project-context.ts`、`pi-runtime.ts`）**：新增 `update_project_context` 工具与四段式共享口径卡（已确认口径 / 核心数字与红线 / 基线文件索引 / 关键拍板记录），所有进入该项目的助手自动注入共享口径，且用户确认的澄清卡自动回写同步，避免跨助手重复发问或口径打架。
- **并行扇出 + 对话附件透传 + 结构化交接 + 真 `doneMeans` 验收门（`pi-runtime.ts`、`bot-intelligence.ts`）**：`delegate_to_bot` 支持 `parallel: true` 受控并发扇出（上限 3 路，未指定则保持严格串行）；用户随消息上传的 `chat_attachments` 自动携带元数据与正文预览透传给被委派专家；群聊前序上下文升级为结构化交接包；`assessDelegationQuality` 升级为按 `doneMeans` 真实核验交付文件后缀、脚本实算与出处链接，未达标自动静默打回补修 1 轮。

### Office 三件套专业引擎与桌面离线打包（Pro Office 3-Suite）
- **专业 Word `.docx` 引擎与真母版套版（`office-engine.ts`、`pi-runtime.ts`）**：接入 `docx`，支持独立封面、自动目录提纲、页眉与「第 X 页 / 共 Y 页」页脚、固定比例列宽与防跨页断行真 Word 表格、引用/代码块、项目内本地插图，以及**真实 `.docx` 红头母版注入**（`templateFileName` 原样保留模板红头、页眉页脚与样式，自动替换 `{{TITLE}}`/`{{ORG}}`/`{{CONTENT}}` 等占位符，兼容 Word 拆分 runs）。
- **专业 Excel `.xlsx` 引擎（`office-engine.ts`）**：接入 `exceljs`，支持多 Sheet 工作簿、真实 Excel 公式（`=` 开头自动写入公式并预计算缓存结果）、冻结首行与自动筛选、中文自适应列宽、百分比与数值格式、汇总行加粗与异常值自动标红/标黄。
- **富视觉 PPT `.pptx` 引擎、密度自检与 16:9 预览同步升级（`pptx-studio.ts`、`packages/shared`、`PptxPreviewPane.tsx`、`global.css`）**：在原有 6 套版式基础上新增 **`kpi`（指标卡）、`chart`（原生条形/柱状图）、`timeline`（阶段时间线）、`matrix`（2×2 四象限矩阵）** 4 大视觉版式（支持完整解析/局部改页/大纲输出与 Web 日/夜间 16:9 预览），并新增 `auditPptxDeckLayout` 自动识别标题过长、要点溢出与连续 4 页纯文字并提醒优化。
- **桌面端离线内置三套办公脚本库（`apps/desktop/scripts/prepare-build.mjs`、`project-sandbox.ts`）**：单文件离线打包 `xlsx`（`1.19 MB`）、`exceljs`（`1.13 MB`）、`docx`（`0.28 MB`）进桌面运行包 `sandbox-libs`，用户电脑零外装即可由助手静默运行专业表格与文档脚本。

### 已核验范围（Verified）
- 全仓 `typecheck`、生产构建、**26/26 服务端与桌面端集成测试（含新增 Suite 53A–53D 覆盖三层技能、`telo-bot` 解耦与迁移、共享口径卡/并行扇出/附件透传/真验收门、Word 套版/Excel 公式/PPT 四新版式与密度自检）**、**6/6 Harness 评测**、`npm run test:e2e` **10/10 自动化回归门禁**、新增 PPT 四大视觉版式 Playwright 实机检验与双轮独立视觉复核（**5/5 张日/夜间截图 0 P0 / 0 P1 / 0 P2**）、Windows 桌面端 `Telo-Setup-0.15.0.exe`（86.40 MB，`7za t` 418 文件校验通过、打包态离线三库实测通过、解包 `Telo.exe --smoke-test` `EXIT=0` / 服务 `983ms` 就绪 / `rendererErrors: []`）全部通过。

---

## [v0.14.0] — 2026-12-13（界面减法与大屏跃升：卡片网格知识库 + 极简个人记忆与相关度召回 + 全站宽屏治理 + 桌面端暗色零白闪秒开 + 自动化 E2E 门禁）

### 知识库卡片网格重做（Card-Grid Knowledge Base）
- **去掉二级侧栏与知识图谱，升级为全宽卡片网格总览（`LibraryPage.tsx`、`App.tsx`、`global.css`）**：点击左侧「知识库」后直接呈现全宽响应式卡片网格（1440px/1920px 自动排布 3–4 列），每张卡片直观展示范围标签（`官方内置 / 团队共享 / 个人库`）、文档数、更新时间、向量检索状态与 `···` 快捷菜单（支持「对话中选用 / 编辑名称与简介 / 重建语义向量 / 删除」）；点任意卡片平滑进入全宽文档详情页，顶部带「← 返回知识库」面包屑与独立文档搜索；完整保留引用原文芯片直达与「免费领取检索模型指南」跳转。

### 个人记忆极简化与相关度召回（Minimalist Memory & Relevance Recall）
- **个人记忆归位「设置 → 个人记忆」（`SettingsModal.tsx`、`App.tsx`、`SearchModal.tsx`）**：将原混在知识库二级栏的个人记忆/知识图谱入口彻底移除，统一收口为设置内的极简「开关 + 待确认口径冲突卡片 + 搜索 + 添加 + 单删 + 清空全部」面板，并清理全局搜索中的「Wiki」技术词。
- **按当前对话主题相关度精准召回 + 1 跳关联扩展 + 防污染（`memories.ts`、`library.ts`、`pi-runtime.ts`、`telo-chief-tools.ts`）**：
  - `loadMemoryPromptBlock` 与 `loadRecentWikiMemorySummaryBlock` 升级为结合当前问题与近 2 轮对话关键词计算主题相关度排序，强命中自动扩展 1 跳关联记忆页，解决旧记忆被近期闲聊挤掉的问题。
  - 新增测试/角色扮演/演练类提示词防污染守卫，避免临时测试句污染长期记忆。
  - 新增 `DELETE /api/memories` 一键清空全局个人记忆（严格保留专职助手内部备忘），并新增对话内口头删除工具 `delete_personal_memory`。

### 全站宽屏留白治理与桌面端冷启动提速（Widescreen & Zero-Flash Fast Start）
- **放宽全站过窄内容上限（`global.css`）**：在保持阅读行宽舒适的前提下，系统放宽对话主栏（`--chat-max-width: 920px`）、成员/文件容器（`1360px` 且卡片网格自适应 3–4 列）、助手配置页（`1080px`）、在线文档阅读/编辑页（`1060px`）、PPT 预览舞台（`1160px`）及定时任务/管理后台（`1360px`），消灭 1440px/1920px 宽屏大块死留白。
- **桌面端暗色零白闪 + 并行冷启动提速（`apps/desktop/main.mjs`、`preload.cjs`、`utils/desktop.ts`、`apps/web/index.html`、`App.tsx`）**：
  - `index.html` 注入首帧前预绘主题脚本，桌面端通过 `telo:set-theme` 持久化上次主题并在创建 `BrowserWindow` 时立即匹配 `#181613`（夜间暖炭）或 `#f8f6f2`（日间纸白）背景色。
  - 桌面端改为先并行拉起内置服务与预建带主题启动页的主窗口，并将健康检查轮询由 `200ms` 缩至 `50ms`，大幅缩短冷启动体感等待并杜绝暗色启动白闪。

### 自动化发版门禁（Automated Regression Gate）
- **固化 Playwright 端到端回归脚本（`scripts/e2e-regression.mjs`、`package.json`）**：新增 `npm run test:e2e`，在隔离临时库上自动走完登录冷启动、无密钥提示、卡片网格知识库全链路、极简个人记忆增搜清空、`Ctrl+K` 全局搜索、1920/1440 宽屏利用率、暗色模式切换、1024/390 零横向溢出与退出清草稿全流程。

### 已核验范围（Verified）
- 全仓 `typecheck`、生产构建、**22/22 服务端与桌面端集成测试（含新增 Suite 52 记忆相关度召回/1 跳扩展/防污染/清空与口头删除回归）**、**6/6 Harness 评测**、`npm run test:e2e` 自动化回归门禁、多视口双主题独立视觉评审（`0 P0 / 0 P1`）及 Windows 桌面端 `Telo-Setup-0.14.0.exe` 打包与实机冒烟测试全绿通过。

---

## [v0.13.0] — 2026-12-13（安全与权限全面加固 + SQLite/FTS5 检索百倍提速 + 静态压缩 + 全局搜索升级 + 双主题与窄屏响应式清零）

### 安全与权限加固（Security & Governance）
- **修复共享/官方知识库越权上传与删除漏洞（`kb.ts`）**：为 `POST /knowledge-bases/:id/files`、`POST /knowledge-bases/:id/deposit-project-file`、`DELETE /knowledge-bases/:id/files/:fileId` 统一补齐写删权限校验，普通非管理员成员操作官方使用说明库或他人共享库一律返回 `403`。
- **知识库外部引擎配置仅限管理员 & 换主机自动清密钥（`kb.ts`、`README.md`）**：`PATCH /knowledge-bases/engine` 与 `POST /knowledge-bases/engine/test` 锁死为仅系统管理员可调（非管理员返回 `403`）；严格校验服务地址仅允许 `http://`/`https://` 且禁止内嵌账号密码（保留本机与校园内网可用）；切换目标主机而未重新提交密钥时自动清空旧密钥，且环境变量 `WEKNORA_API_KEY` 仅在同源时生效；同步在 `README.md` 补全「外部服务与密钥流向说明」。
- **依赖安全升级**：上传组件 `multer` 从已弃用的 `1.4.5-lts.2` 升级至 `2.5.0`（`@types/multer` 同步升至 `2.1.0`），并修复 `@stablelib/ed25519`、`standardwebhooks` 安全告警。
- **默认「消息」通道补齐每日配额与默认「每次询问」权限（`channels.ts`、`admin.ts`）**：统一统计「会话 + 消息」每日对话次数（自动去重关联任务会话）并同步在 `POST /channels/:id/messages` 拦截超额请求（`429`）；未显式传 `permission` 时遵循用户 `settings.defaultPermission`（不再硬编码绕过 `'ask'`）；并发运行键改为按频道 `Set` 隔离。

### 性能与架构瘦身（Performance）
- **SQLite 引擎调优 + 13 个热表复合索引 + 消除频道 N+1 查询（`db.ts`、`channels.ts`）**：补齐 `busy_timeout=5000`、`synchronous=NORMAL`、`cache_size=-16000`、`temp_store=MEMORY` 与高频表复合索引；`GET /channels` 改为单次预载助手与项目名称，`GET /channels/:id/messages` 用单次 `GROUP BY` 聚合回复数替代逐条子查询。
- **知识库检索接入 SQLite FTS5 Trigram 索引 + 事务批量入库 + 向量解码缓存（`db.ts`、`kb.ts`）**：自动通过触发器维护 `kb_chunks_fts`，万级片段关键词检索与自动轻检由 `43–62ms` 降至毫秒级，并消除全表加载到 JS 内存的堆抖动；切片与向量写入包裹事务。
- **静态资源 Brotli/Gzip 压缩与不可变长缓存 + 清理僵尸代码（`app.ts`）**：为构建产物提供带 mtime 缓存的 `br`/`gzip` 实时压缩与 `/assets/*` 不可变长缓存头（`max-age=31536000, immutable`）；清理 4 个零引用旧页面组件（`KnowledgeBasePage.tsx`、`ExpertsPage.tsx`、`SkillsPage.tsx`、`UpcomingPage.tsx`）。

### 交互稳定性、全局搜索与视觉响应（UX & Visual Polish）
- **修复三大核心状态竞态（`App.tsx`、`MessagesView.tsx`）**：退出登录全量清空草稿、附件、频道、浏览器、引用与流式状态并复位至默认「消息」页；「消息」页流式回调与切频道拉取加 `activeChannelIdRef` 过期守卫杜绝跨频道串台；「会话」页按 `sessionId` 隔离流式状态，切到闲置会话不再被误锁为「停止生成」。
- **冷启动引导与断链修复（`pi-runtime.ts`、`sessions.ts`、`channels.ts`、`MessagesView.tsx`、`ChatWorkspace.tsx`、`App.tsx`）**：定时任务页点击「打开完整会话」正确设置并加载目标会话；0 密钥冷启动时顶部展示可关闭配置引导条，未配密钥发消息返回结构化 `missing_api_key` 错误横幅并附一键「配置服务商」按钮，不再污染助手聊天历史。
- **升级 `Ctrl+K` 全局搜索与双端体验对齐（`SearchModal.tsx`、`MessagesView.tsx`、`App.tsx`）**：全局搜索新增覆盖「消息频道 / 专职助手 / 个人记忆（Wiki）/ 定时任务」；补全消息输入框 `@Wiki:` / `@记忆:` 冒号与书名号联想正则；在「消息」页发送右侧文件批注时就地填入当前频道输入框而非强跳无关会话。
- **暗色模式与窄屏/手机响应式彻底修复（`SettingsImPanel.tsx`、`SettingsConnectorsPanel.tsx`、`FileTypeIcon.tsx`、`LibraryPage.tsx`、`global.css`）**：修复暗色「IM 通信」底部白条、暗色会话用户气泡边框与底色、空输入禁用发送按钮误亮黄、连接器图标块与文档纸张图标暗色适配、统一「官方内置」暖金徽章与暗色选中知识库高亮、收敛连接器与知识库亮黄按钮数量；`<1180px` 窄屏与手机端右侧面板改为悬浮抽屉并默认折叠，确保主对话区与关闭按钮永不被裁切锁死。

### 已核验范围（Verified）
- 全仓 `typecheck`、生产构建、**21/21 服务端与桌面端集成测试（含新增 Suite 51 安全/权限/Multer 2.x/FTS5/压缩回归）**、**6/6 Harness 评测**、Playwright 多视口双主题实机验证与独立视觉评审、以及 Windows 桌面端 `Telo-Setup-0.13.0.exe` 打包与实机冒烟测试全绿通过。

---

## [v0.12.6] — 2026-12-08（输入框半屏自动扩展 + 项目下子会话与状态灯 + 防假交付幻觉硬拦截 + 微信接入 Telo Bot 派活 + 知识库与委派全面加固）

### 新增与优化（Added & Improved）
- **「消息」与「会话」双端输入框自动向上扩展（上限半屏 `48vh`）（`Composer.tsx`、`MessagesView.tsx`、`global.css`）**：输入长提示词时输入框随内容自动向上伸展，上限严格控制在视口高度 `48vh`（不超过半屏），超出后平滑出现内部滚动条。
- **项目文件夹下同步展示所属对话 + 实时状态灯（`Sidebar.tsx`、`App.tsx`、`global.css`）**：隶属于项目的对话在保留于「最近会话」的同时，也会展开显示在对应项目文件夹下方（支持点击折叠/展开）；会话条同步配齐实时状态灯（绿点呼吸 = 正在执行中，蓝点 = 待你处理澄清/权限确认），折叠项目时状态灯自动汇总到项目行。
- **服务端防假委派/假交付幻觉确定性拦截（`pi-runtime.ts`）**：新增 `detectPhantomDeliveryClaim` 校验，若总管或助手在正文中口头声称已派活或已生成 `.pptx/.docx/.xlsx` 成品但本轮工具记录中对应调用数为 0，系统自动触发 1 轮强制纠偏重跑，杜绝轻模型长对话偷懒空口演戏。
- **微信助手接入 `Telo Bot` 空间总管派活能力（`wechat-ilink.ts`）**：微信 iLink 入口默认挂载 `Telo Bot`（若绑定了指定助手则优先用该助手），使微信端同步具备调动 14 位专职助手分工干活的能力，并附微信友好提示引导用户回电脑端「文件」页打开完整 Office 成品。
- **知识库解析状态、新建选中与委派体验加固（`kb.ts`、`App.tsx`、`pi-runtime.ts`、`bot-intelligence.ts`）**：
  - 知识库文件解析分块为 `0` 时禁止标为 `ready`（改为 `error` 状态，彻底消灭 CID 无 CMap 中文 PDF 假绿标）。
  - 修复新建知识库自动选中竞态：改为先刷新知识库列表再切换焦点至新建库。
  - 自动过滤脚本沙箱生成的下划线/探测临时文件（如 `_calc.json`、`zz-*`），不再混入最终交付附件。
  - 收紧 `assessDelegationQuality` 返工触发条件，仅在明确要求导出文件却 0 附件或离线校验失败时才打回返工，显著缩短长链路等待时间。

### 已核验范围（Verified）
- 全仓 `typecheck`、生产构建、**20/20 集成测试（含新增 Suite 50-D）**、**6/6 Harness 评测**全绿通过；实机浏览器端到端验收「消息/会话」双端 28 行长提示词自动增高至 `384px`（`48vh` 上限）、项目文件夹下展开 21 条嵌套子会话与状态灯、以及新建知识库自动聚焦切换全部通过；常驻 Web 服务已升至 `v0.12.6`（`http://127.0.0.1:3100`）。

---

## [v0.12.5] — 2026-12-08（真模型思考强度五档透传 + Codex 式单题聚焦澄清卡片重构 + 全模块实机体检 7 项 P1 & 6 项 P2 清零）

### 新增与优化（Added & Improved）
- **模型思考强度五档真切换（`pi-runtime.ts`）**：移除老旧模型名正则死锁，改为根据接口与模型自动识别协议（`deepseek` / `zai` / `qwen` / `openrouter` / `openai`），选 `low / medium / high` 真实透传思考强度参数，选 `off` 通过 `onPayload` 显式写入对应关闭思考参数（`thinking: { type: 'disabled' }` / `enable_thinking: false` / `reasoning_effort: 'none'`），选 `default` 完全交由服务商默认，全面覆盖 `workbuddy/deepseek-v4.1-flash`、`zcode/GLM-5.4` 等新模型。
- **Codex 式单题聚焦澄清卡片重构（`ClarityCard.tsx`、`global.css`、`pi-runtime.ts`）**：
  - 多题澄清改为一次仅聚焦展示 1 题，右上角带 `1 / N` 进度与可点击进度点，支持「上一题 / 下一题」与任意题跳过，避免多题文字撑满半屏。
  - 选项改为横向紧凑行排布；单选题再点已选项可直接取消选中，在「自定义补充」输入框输入文字时自动清除预设单选选中态。
  - 确认后的行内摘要与已确认卡片均映射展示中文选项标签（不再打印内部英文 `value`）。
- **全模块实机体检 P1/P2 修复**：
  - **桌面端本机终端三级硬拦截加固（`local-shell.ts`）**：补齐 `rm -rf` / `rd /s` / `Remove-Item -Recurse` 指向 Windows/Unix 系统关键目录（如 `C:\Windows\System32\...`、`Program Files`、`/etc`）及其任意子路径的永久硬拦截，并细化二级复合表达式确认提示文案。
  - **定时任务绑定助手同步新版 14 助手（`ScheduledTasksPage.tsx`、`App.tsx`、`catalog.ts`）**：动态拉取空间已启用助手列表，彻底清除旧版写死列表与残留旧品牌词 `TeachCub 管家`。
  - **知识库体验修复（`App.tsx`、`LibraryPage.tsx`）**：新建知识库后自动切换选中新库（杜绝立刻上传错传官方库），切换知识库自动清空旧搜索词防止空态误显。
  - **课件质检与记忆门控收紧（`deck_check.py`、`bots.ts`、`library.ts`、`pi-runtime.ts`）**：`deck_check.py` 兼容 `### P1｜` / `## 第 1 页：` / `## Slide 1:` 主流页标题并禁建临时探测文件；记忆门控排除一次性生成任务与 `[测试]` 演练；系统提示词统一注入当前系统日期防日期幻觉；`Telo Bot` 对外汇报禁露内部字段名；「文件」总库正确归类消息委派产物并去重副标题前缀；网页端「应用与更新」隐藏桌面专属存储路径与唤醒项。

### 已核验范围（Verified）
- **编译、全部 19 组测试与基准评测**：全仓 `typecheck`、生产构建、**19/19 服务端集成测试全绿（含新增 Suite 50 覆盖思考强度五档载荷、本机终端系统子路径硬拦截与 `deck_check.py` 多格式标题）**、**6/6 Harness 基准评测**全过。
- **实机浏览器验收**：在真实免费模型 `workbuddy/deepseek-v4.1-flash` 上实测验证 Codex 式单题澄清卡（`1 / 3` 单题展示、再点取消选中 `0`、自定义输入自动清预设单选 `0`、上一题/下一题与纯中文摘要）、定时任务 15 项动态助手下拉（0 残留旧品牌词）、网页端「应用与更新」隐藏桌面专属项与「文件」页去重全部通过。
- **桌面端封箱、离线 `xlsx` 实测、冷启动与 GitHub Release 双端同步**：产出 `Telo-Setup-0.12.5.exe`（85.67 MB / 89,834,560 字节，`sha256=37160868f6bf…`，中完整性干净权限，`7za t` 582 文件校验通过），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.12.5` 元数据；离线 `PACKAGED_XLSX_OK:0.18.5` 与打包版 `Telo.exe --smoke-test`（`SMOKE_EXIT=0`，`rendererErrors: []`）全部通过；已同步脱敏源码（610 文件，0 敏感命中）、标签 `v0.12.5` 与 GitHub Release（含 `Telo-Setup-0.12.5.exe` + `latest.json`）至 `https://github.com/junlong-cloud/telo/releases/tag/v0.12.5`，并实测模拟 `v0.12.4` 客户端直连 GitHub 自动更新源识别 `v0.12.5` 成功（`error: null`）；本机 `Downloads\Telo-Updates\`、`Downloads\Telo-Setup-0.12.5.exe` 与常驻 Web 服务（`http://127.0.0.1:3100`）已同步升至 `v0.12.5`，本机 WeKnora 4 个私人库核验未动。

---

## [v0.12.4] — 2026-12-08（新增双口径「标书助手 / 法务 / 财务」+「商务合规与招投标团」、强化「教研专家」课程设计与批改，配套 8 项原创技能）

### 新增与优化（Added & Improved）
- **新增 3 位双口径内置专职助手与第 8 套专家团（`bots.ts`、`avatar.ts`、`MessagesView.tsx`）**：
  - 全部默认置入「成员 → 助手市场」按需一键添加或由 `Telo Bot` 自动拉起，不挤占默认消息左栏，并升级 `BUILTIN_PROMPT_VERSION = 14` 平滑迁移存量库且保留全部用户自定义助手：
    - **标书助手**（`bid-specialist`，绯红陶 + 方案盾牌小猩猩）：双口径兼容企业商业招投标与高校采购/实训室/产教融合项目，覆盖拆招标文件、按评分细则对位写标书（缺证照业绩一律标【待补充】）与交标前七大废标红线终检（脚本核平报价合计与大小写）。
    - **法务**（`legal-counsel`，梅子玫红 + 红章公文小猩猩）：双口径兼容客户商业合同与高校横向科研/校企合作协议，开工先确认我方立场与口径，按高/中/低风险分级输出原文定位、大白话后果、可直接替换修订条款、谈判底线与缺漏补全，并附 AI 初审合规声明。
    - **财务**（`finance-specialist`，森林墨绿 + 眼镜图表小猩猩）：双口径兼容一人公司/企业财务与高校科研/院系经费，强制脚本实算零心算完成记账建账、流水与发票三方对账并导出带公式 Excel；直接配备 `manage_scheduled_task` 联动无 Cron 定时任务设置报税征期或科研经费关账提醒。
  - 新增第 8 套内置专家团 **「商务合规与招投标团」**（`commerce-compliance-team`：`标书助手 + 法务 + 财务 + 调研助手`），并同步补齐 3 位新助手与「教研专家」首次私信的快捷开场提问卡。
- **强化现有「教研专家」与「教研课程建设团」覆盖课程设计全流程（`bots.ts`、`catalog.ts`）**：
  - 不另建重叠助手，将「教研专家」副标题升级为「教研 · 课程设计」，新增「课程大纲与讲义成套编写」「题库组卷与作业批改讲评」2 项原创技能，补全大纲、逐讲授课讲义、双向细目表组卷（学生/教师卷分离）、批量批改具体评语与全班错题统计讲评闭环。
- **新增 8 项双口径原创技能并全量接入自动意图预注入（`assets/skills/*/SKILL.md`、`catalog.ts`、`bot-intelligence.ts`）**：
  - 落盘 `bid-rfp-breakdown`、`bid-proposal-drafting`、`bid-disqualification-audit`、`contract-risk-review`、`finance-bookkeeping-reconcile`、`finance-tax-budget-reminder`、`course-syllabus-handout`、`quiz-grading-review` 共 8 套中文作业规范，全部接入 `SKILL_TRIGGER_RULES` 按中文提问自动预注入与「一句话新建助手」技能匹配。

### 已核验范围（Verified）
- **编译、全部 16 组测试、基准评测与桌面运行包**：全仓 `typecheck`、生产构建、**16/16 服务端集成测试全绿**（含扩展 `Suite 39` 验证 14 位助手/8 套专家团/市场默认未安装/一键添加复用/8 项 `SKILL.md` 载入与 4 领域自动意图预注入）、**6/6 Harness 基准评测**与桌面单文件运行包 `prepare:build` 全过。
- **实机 Playwright 与双轮独立视觉审校**：验证助手市场「专家团 8」「单个助手 13」、日/夜间模式下全部 13 张单卡与「商务合规与招投标团」、一键添加及「标书助手」私信快捷开场引导（0 报错、0 溢出）；按首轮视觉反馈将「财务」调整为森林墨绿消除相邻色调接近后，第二轮复核确认全部卡片与私信页 **0 P0 / 0 P1**。
- **桌面端封箱、离线 `xlsx` 实测、冷启动与双端同步**：产出 `Telo-Setup-0.12.4.exe`（85.67 MB / 89,833,152 字节，`sha256=58a76686ff95…`，中完整性干净权限，`7za t` 582 文件校验通过，35 项技能目录全量内置），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.12.4` 产品元数据；离线 `PACKAGED_XLSX_OK:0.18.5` 与打包版 `Telo.exe --smoke-test`（`SMOKE_EXIT=0`，`rendererErrors: []`）全部通过；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.12.4.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.12.4`（`http://127.0.0.1:3100`）。

---

## [v0.12.3] — 2026-12-08（WorkBuddy 风格实时工作状态条、双端底部「复制」与原地「重新生成」、执行步骤默认仅展最后 3 条、低相关知识库文档过滤与独立会话 24 步上限）

### 新增与优化（Added & Improved）
- **WorkBuddy 风格实时工作状态条（`WorkingStatusBar.tsx`、`ChatWorkspace.tsx`、`MessagesView.tsx`、`global.css`）**：
  - AI 正在输出或执行多步工具期间，回复气泡最底部固定展示实时工作状态条：琥珀金旋转指示器 + 活泼口语轮换文案（每 3.2 秒平滑切换，如「脑筋高速运转中，马上给你端上来…」「别急，正在把细节和数字掰扯清楚…」）+ 当前正在跑的具体步骤/委派摘要 + 等宽实时计时器（`mm:ss`）。
  - 遇到澄清卡片或权限确认卡片等待用户操作时，自动切为暖黄暂停态（「等你点一下下方确认卡片，定完我就继续」）并冻结计时，确认放行后原地继续计时。
- **「消息」与「会话」双端补齐底部「复制」与真正原地「重新生成」（`sessions.ts`、`channels.ts`、`client.ts`、`App.tsx`、`MessagesView.tsx`、`ChatWorkspace.tsx`）**：
  - 「消息」页每条 AI 回复底部常驻「复制」（自动剥离内部附件标记，2 秒内切为绿勾「已复制」并内置剪贴板降级兜底）、「引用回复」；最新一条 AI 回复额外提供「重新生成」。
  - 后端会话与消息流式接口新增 `regenerate: true` 与 `messages_replaced` SSE 事件：原地删除该轮旧 AI 回复后直接重跑，**绝不重复发出一条用户气泡**，群聊重新生成自动锁定原目标助手并保留原引用上下文。
- **执行步骤超 3 条默认折叠前面步骤（`WorkingStatusBar.tsx`、`ChatWorkspace.tsx`、`MessagesView.tsx`）**：
  - 无论实时执行中还是历史消息，常规工具步骤超过 3 条时默认只展示最后 3 条，前面的 `N - 3` 条自动折叠为一行紧凑切换条（`已折叠前面 X 个执行步骤 · 全部完成 / 含 Y 项异常 · 展开全部（共 N 步）`），避免长任务十几条工具卡片挤占整屏阅读空间；同步补齐 `read_skill` / `list_bot_notes` 中文化标签。
- **过滤低相关知识库文档进入「参考来源」+ 独立会话默认步数提至 24 步（`kb.ts`、`harness.ts`、`pi-runtime.ts`）**：
  - 新增 `isTeloProductUsageQuery` 意图识别与原始分阈值过滤：移除「无命中时从官方使用说明硬塞 3 段假分 `score=0.5` 片段」的旧兜底，业务任务不再把《个人记忆与冲突管理使用说明.md》《IM助手扫码绑定说明.md》等无关内置指南塞进底部「参考来源」芯片，询问 Telo 使用帮助时仍可正常命中官方指南。
  - 将独立「会话」（无指定专职 Bot 场景）默认 `maxTurns` 上限从 `12` 步提升至 `24` 步，减少复杂文档/表格多步任务中途被 12 步上限截停。

### 已核验范围（Verified）
- **编译、回归测试与基准评测**：全仓 `typecheck`、生产构建、**16/16 服务端集成测试全绿**（含新增 `Suite 49` `v123-ux-kb.test.ts`，覆盖 `maxTurns=24`、低相关/无关官方库过滤 vs Telo 帮助查询正常命中、「会话」与「消息」双端原地重新生成无重复用户气泡）、**6/6 Harness 基准评测**全部通过。
- **Playwright 实机交互与双轮独立视觉复核**：实机验证消息页与会话页的实时状态条（文案轮换 + 秒级计时）、7 步默认折叠为 3 步并展开/收起、底部「复制」切「已复制」、双端原地「重新生成」零重复气泡及深/浅色模式（0 报错、0 横向溢出）；修复首轮视觉评审指出的 2 处 P1（状态条转圈对比度、`read_skill` 英文标签）与 4 处 P2 后，第二轮复检确认 **0 P0 / 0 P1**。
- **桌面端封箱、离线 `xlsx` 实测、冷启动与双端同步**：产出 `Telo-Setup-0.12.3.exe`（85.67 MB / 89,832,286 字节，`sha256=c4739179b99f…`，中完整性干净权限，`7za t` 582 文件校验通过），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.12.3` 元数据；离线 `PACKAGED_XLSX_OK:0.18.5` 与打包版 `Telo.exe --smoke-test`（`SMOKE_EXIT=0`，`rendererErrors: []`）全部通过；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.12.3.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.12.3`（`http://127.0.0.1:3100`）。

---

## [v0.12.2] — 2026-12-08（彻底修复 Windows 桌面端「立即重启并升级」静默更新脚本未启动导致不升级也不重启的底层根因，并通过真机端到端静默升级重启实测）

### 修复与增强（Fixed & Improved）
- **根治 Windows 桌面端「立即重启并升级」无响应（`apps/desktop/main.mjs`、`apps/server/src/desktop-local-mount.test.ts`）**：
  - **真机实测定位根因**：核对本机 `%LOCALAPPDATA%\Temp\Telo-Updater` 发现 `v0.11.8` 已下载并校验安装包且写出了 `apply-telo-update.ps1`，但 `update.log` 从未生成。复现证实：在 Windows + Electron 40 / Node 24（`libuv`）下，对 `powershell.exe` 同时传入 `detached: true` 与 `windowsHide: true` 会触发底层 `CreateProcessW` 标志冲突，导致 `powershell.exe` 未执行第一行即静默终止，随后 `Telo` 在 350ms 后退出造成“只关闭、不安装、不重启”。
  - **三层防丢加固方案**：
    1. **GUI 子系统无黑框静默拉起**：改为写出 UTF-16LE（带 BOM，完整兼容中文用户名路径）`launch-telo-update.vbs`，经 `wscript.exe //B //Nologo`（`detached: true, windowsHide: false`）在后台零黑框拉起 `apply-telo-update.ps1`；
    2. **启动心跳确认握手 + 双重自动回退**：`Telo` 退出前先轮询 `update.log` 确认本次唯一 `runToken` 已写入（实测 ~845ms 确认）；若受企业策略限制禁用 `wscript`，自动回退 `powershell.exe`（`windowsHide: false`）再校验握手；仍未拉起则直接通过 `shell.openPath` 打开可视化安装向导，绝不再无声退出；
    3. **锁定当前安装目录并验证重启**：静默安装显式追加 `/S /currentuser --updated /D=<当前安装目录>`，安装后校验 `Telo.exe` 新版本号再自动拉起新版 `Telo.exe`；并在 `Suite 41` 新增回归断言禁止再次组合 `detached: true` 与 `windowsHide: true`。

### 已核验范围（Verified）
- **全量回归与真机端到端实测**：全仓 `typecheck`、生产构建、**15/15 服务端集成测试**（含 `Suite 41` 更新拉起防复发回归断言）、**6/6 Harness 基准评测**、`7za t` 574 文件校验、离线 `PACKAGED_XLSX_OK:0.18.5` 与打包版 `Telo.exe --smoke-test`（`SMOKE_EXIT=0`，0 渲染器报错）全过。
- **本机真机静默升级实测通过**：使用新版 `wscript` + 心跳握手更新器在本机将已安装的 `%USERPROFILE%\AppData\Local\Programs\Telo\Telo.exe` 从 **`v0.11.8`** 原地静默升级至 **`v0.12.2`**——启动握手耗时 `845ms`、NSIS `/S /currentuser --updated /D=...` 31 秒完成（退出码 `0`）、核验 `ProductVersion=0.12.2` 并**自动重启拉起新版 Telo 桌面端**（`RUNNING_TELO_COUNT=5`，全程无黑框闪现，`update.log` 完整落盘）。
- **双端发布同步**：`Telo-Setup-0.12.2.exe`（85.65 MB / 89,813,637 字节，`sha256=dfd9787089e0…`，中完整性干净权限）与 UTF-8 `latest.json` 已发布至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.12.2.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.12.2`（`http://127.0.0.1:3100`）。

---

## [v0.12.1] — 2026-12-07（内置「产品研发」助手与数字工具专家团、桌面端三级本机终端、Mira Apache-2.0 研发技能改编适配、AI 一句话起草新建助手与首次私信起手引导）

### 新增与增强（Added & Improved）
- **内置第 11 位助手「产品研发（`product-dev`）」与第 7 套专家团「产品研发与数字工具团（`product-dev-team`）」（`bots.ts`、`avatar.ts`、`pi-runtime.ts`）**：
  - 默认已启用（28 步上限，配岩板灰蓝监听耳机+星芒专属小猩猩，与专注单文件 HTML 专题页的「网页助手」清晰分工），覆盖需求梳理与一页纸 PRD、代码与自动化脚本开发自测、对接挂载的本机代码仓调试构建，以及 Windows/本机电脑卡顿、端口占用、网络代理、磁盘空间与软件环境排障全链路；同步支持由 `Telo Bot` 自动委派。
  - 新增第 7 套专家团「产品研发与数字工具团」（`产品研发` + `调研助手` + `网页助手` + `文档助手` + `审核助手`），一键拉群协作。
- **桌面端三级安全本机终端工具（`apps/server/src/local-shell.ts`、`harness.ts`、`pi-runtime.ts`、`ChatWorkspace.tsx`）**：
  - 新增 `run_local_command` 工具（**仅在桌面端开放**，Web 多用户端默认关闭；支持 UTF-8 自动编码与子进程环境变量密钥剥离；默认工作目录指向当前项目/关联的本机代码目录）。
  - **严格三级权限护栏**：
    - **只读诊断（自动静默执行）**：系统/进程/端口/网络/DNS/磁盘/事件日志/环境版本/`git status/diff/log` 等只读命令零弹窗自动跑；
    - **项目内构建测试（自动静默执行）**：仅当工作目录严格位于当前项目目录内时，常规 `npm run build` / `npm test` / `tsc` / `pytest` / 相对路径脚本自动静默跑；
    - **修改系统/装包/杀进程/项目外改动（必须点击批准）**：凡安装依赖或软件（`npm install`/`pip`/`winget`）、结束进程（`taskkill`/`Stop-Process`）、刷新 DNS/改系统配置、`git commit/push`、重定向写文件或项目外执行，一律在输入框上方弹出结构化确认卡展示白话说明、目录与完整命令，用户点「批准」才执行（非交互通道自动安全拦截）；
    - **高危破坏与窃密命令（永久硬拦截）**：磁盘格式化、分区修改、删系统/根目录、关闭防病毒/防火墙、读 `teachcub.db`/`.ssh` 私钥、`-EncodedCommand` 混淆或远程管道执行脚本永久拒绝。
- **直接改编 Mira Apache-2.0 研发技能并补齐代码自测闭环（`assets/skills/*`、`catalog.ts`、`bot-intelligence.ts`）**：
  - 保留 Mira 开源 Apache-2.0 中文大白话精髓，剔除 Mira 专属命令并适配 Telo 工作区与工具，新增 6 项精简硬技能（均接入意图自动预注入）：`pm-write-spec`（写需求文档 PRD）、`review-code`（审代码改动）、`review-security`（安全检查）、`review-acceptance`（交付验收）、`pc-and-incident-fix`（改编自 `oncall-incident` 并强化 Windows 本机电脑排障）与 `code-engineering`（代码开发与脚本自测闭环）。
- **升级「一句话新建助手」与首次私信起手引导（`bot-intelligence.ts`、`bots.ts`、`MessagesView.tsx`、`MembersView.tsx`、`global.css`）**：
  - 借鉴 Mira `chatStaffDraft`：`POST /api/bots/quick-create` 已配模型时优先调轻模型按用户一句话起草 6 项结构化配置并精准匹配内置技能与工具（无模型或超时平滑回退增强后的规则引擎）。
  - 新助手或尚未发过消息的私信窗口展示 Mira 式「试试这样交给我」起手卡片，点击即填入输入框供修改再发，发出首条消息后自动收起。

### 已核验范围（Verified）
- **编译、回归测试与基准评测**：全仓 `typecheck`、生产构建、**15/15 服务端集成测试全绿**（含新增 `Suite 48` `v12-product-dev.test.ts` 完整覆盖三级终端分类矩阵、环境变量密钥剥离、只读静默/审批暂停放行/高危硬拦截 E2E、6 项新技能自动预注入、11 位内置助手与 7 套专家团及一句话新建）、**6/6 Harness 基准评测**全部通过。
- **实机前端交互与视觉验收**：Playwright 实机核验「产品研发」详情页（含本机终端与 6 项改编技能）、「助手市场 → 产品研发与数字工具团」与「产品研发」首次私信 3 条起手卡片点击回填（0 报错、0 横向溢出），经独立视觉质检员双轮复核全部通过（**0 P0 / 0 P1**）。
- **桌面端封箱、离线 `xlsx` 实测、冷启动与双端同步**：产出 `Telo-Setup-0.12.1.exe`（85.65 MB / 89,815,038 字节，`sha256=f0a43a322b98…`，中完整性干净权限，`7za t` 575 文件完整性校验通过），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.12.1` 产品元数据；离线 `PACKAGED_XLSX_OK:0.18.5` 与打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`，`localBashTool: true`，0 渲染器报错）；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.12.1.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.12.1`（`http://127.0.0.1:3100`）。

---

## [v0.12.0] — 2026-12-07（路线 B 落地：面向轻量模型极致提效——静默项目脚本沙箱、开工必查前提与验收标准、技能自动预注入、总管质检返工与助手独立岗位备忘）

### 新增与增强（Added & Improved）
- **P1 静默项目脚本沙箱（`apps/server/src/project-sandbox.ts`、`harness.ts`、`pi-runtime.ts`、`apps/desktop/scripts/prepare-build.mjs`）**：
  - 新增 `run_project_script` 工具（归属 `campus-safe` 组、`isWrite: false`，**默认自动静默执行、免弹窗确认**；仅在 `plan` 只读模式拦截），让助手在项目工作区内具备真正的统计计算、交叉核对、数据清洗与批量生成 Excel/CSV/报告能力。
  - **零外装开箱可用**：默认复现本机自带 Node.js（Electron 打包态自动注入 `ELECTRON_RUN_AS_NODE=1`），并在桌面构建脚本中通过 `esbuild` 打包离线单文件 `xlsx` 库至 `resources/telo-runtime/sandbox-libs/node_modules/xlsx/`（仅增 2 文件），无需老师安装 Node 或 Python 即可 `require('xlsx')` 读写真实 Excel；同时自动探测本机 `python` 按需可用。
  - **强安全边界与自动交付同步**：静态扫描拦截 `child_process` / `subprocess` / `os.system` / 访问 `teachcub.db`、`.ssh` 与路径穿越；子进程环境变量剥离所有 API Key 与私钥；支持超时与中止级联强杀；执行后自动将新产出文档/表格同步到右侧项目文件，并拦截删除 `.exe`/`.bat`/`.ps1` 等危险可执行文件。
- **P0 轻量模型提效脚手架：精简高信噪比指令、开工必查前提、技能自动预注入与总管自动返工（`bot-intelligence.ts`、`bots.ts`、`pi-runtime.ts`、`telo-chief-tools.ts`）**：
  - **全员 10 位内置助手指令重写（`BUILTIN_PROMPT_VERSION = 12`）**：吸收 Mira 职责分工与 Orca 脚手架模式，重构 `duty / requiredPremises / doneMeans / backgroundNotes / workflowHint`，并提高步数上限（`Telo Bot` 28 步、`调研助手` 24 步、`教研专家` 22 步、`表格助手` 20 步、其余专岗 16–18 步），全员补齐 `run_project_script`、`save_bot_note` 与 `ask_clarification` 权限；存量库幂等升级且严格保留用户自定义名称、模型与头像。
  - **开工必查前提门禁（`requiredPremises`）+ 完工验收标准（`doneMeans`）**：在系统提示词最高注意力位置前置「开工必查前提」与「完工验收标准」块，例如 `调研助手` 在查地方教育细则缺省份/年份时必须先 `ask_clarification` 问清再检索；`web_search` 进度文案截断上限同步由 32 扩至 56 字避免中文查询截断误判。
  - **确定性技能自动预注入（`selectAutoInjectedSkills`）**：按用户消息与业务意图自动匹配并预装精简版领域技能规程（≤ 2700 字符，与显式 `/skill:` 及角色模板去重），无需依赖轻量模型主动调用 `load_skill` 或记忆全部目录。
  - **总管委派自动质检与 1 轮返工（`assessDelegationQuality`）**：`delegate_to_bot` 支持传入本轮 `doneMeans`、扩展群聊前序上下文至 2400 字并注入实时项目文件清单；专家交稿后自动执行客观质检（校验脚本报错、承诺落盘文件未产出、空壳回复 `< 12` 字且无附件、未恢复工具报错循环），不达标时由系统静默发起最多 1 轮针对性返工补全并在轨迹标注 `reworkCount`。
- **P2 助手独立持久化岗位备忘与用户纠正自动沉淀（`db.ts`、`bot-intelligence.ts`、`bots.ts`、`MembersView.tsx`、`client.ts`）**：
  - 新增 `bot_notes` 数据表与 `GET/POST/DELETE /api/bots/:id/notes` 接口及 `save_bot_note` 工具，按 **`rule`（规矩）/ `lesson`（教训）/ `background`（背景）** 三类隔离存储每名助手的专属岗位备忘，每轮自动分块注入提示词。
  - **确定性纠错自动补录兜底（`extractUserCorrectionNote`）**：当用户在对话中给出「下次… / 以后… / 记住… / 别再…」类明确纠正时，即便轻量模型嘴上答应却忘记调用 `save_bot_note`，后端也会在轮次结束自动落库为该助手的 `rule` 备忘，下轮对话立即生效。
  - **「成员」详情页可视化管理**：补齐 `开工必查前提`、`完工验收标准`、`岗位铁律与禁区` 多行编辑框与完整的「岗位备忘（规矩 / 教训 / 背景）」增删列表。

### 已核验范围（Verified）
- **编译、回归测试与基准评测**：全仓 `typecheck`、生产构建、**14/14 服务端集成测试全绿**（含新增 `Suite 42` `v12-bot-intelligence.test.ts` 覆盖沙箱执行/拦截/回写、备忘 CRUD、纠错自动捕获、前提门禁、技能预注入与质检返工）、**6/6 Harness 基准评测**全部通过。
- **实机前端交互与视觉验收**：Playwright 实机核验「成员」页 7 项核心能力（`开工必查前提`、`完工验收标准`、`岗位铁律与禁区`、`岗位备忘` 实时新增与回显、`run_project_script` 工具项、0 报错、0 横向溢出）及独立视觉复审 **0 P0 / 0 P1**（并完成多行编辑框与对齐微调）。
- **桌面端封箱、离线 `xlsx` 实测、冷启动与双端同步**：产出 `Telo-Setup-0.12.0.exe`（85.64 MB / 89,798,806 字节，`sha256=e6b258b1b997…`，中完整性干净权限，`7za t` 569 文件完整性校验通过），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.12.0` 产品元数据；打包态 `ELECTRON_RUN_AS_NODE=1 require('xlsx')` 实测零外装离线写出 15,950 字节真实 Excel 工作簿（`PACKAGED_XLSX_OK:0.18.5`）；打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`，0 渲染器报错）；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.12.0.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.12.0`（`http://127.0.0.1:3100`）。

---

## [v0.11.8] — 2026-12-07（设置页重排为「外观」与「应用与更新」、移除冗余运行状态与连接模式卡、修复桌面端「立即重启并升级」静默升级不生效与未自动重启）

### 修复与增强（Fixed & Improved）
- **设置页信息架构精简重排（`SettingsModal.tsx`、`App.tsx`）**：
  - **「外观」回归纯视觉与阅读体验**：仅保留「主题与配色」「侧边栏显隐」「对话阅读体验」，不再混入存储、电源、更新与连接设置。
  - **「关于」更名为「应用与更新」**：收纳「版本与更新」「存储」「电源」与「快捷键参考」，并彻底移除无用的「服务运行状态」（后端工作台服务）与「桌面端与连接模式」卡片；左侧导航栏「应用与更新」在发现新版本时自动亮起圆点提醒，主界面新版本弹窗与设置徽标点击后直达「应用与更新」页签。
- **修复桌面端「立即重启并升级」只关闭未完成静默升级与重启（`apps/desktop/main.mjs`）**：
  - 根因定位：并非未发布公网（实机核对本机更新目录已成功下载并校验 `Telo-Setup` 安装包），而是旧版 `v0.11.5` 退出时仅对内嵌服务端发了 `SIGTERM` 并调用 `app.quit()`（易被 `<webview>` 或子进程拖住长达 25 秒），且更新脚本仅等待单一主 PID、未清理残余 `Telo.exe` 子进程文件锁、未显式传 `/currentuser --updated`，导致 NSIS 静默卸载阶段因文件占用静默中止退出。
  - 修复方案：`stopEmbeddedServer` 在 Windows 上改为 `taskkill /F /T /PID` 立即回收内嵌服务进程树，触发升级时直接销毁托盘与窗口并 `app.exit(0)` 秒级释放占用；`apply-telo-update.ps1` 等待全部 `Telo` 进程退出（超时 10 秒自动强杀残余进程清锁），显式以 `/S /currentuser --updated` 执行静默覆盖安装，写完整诊断日志至 `%LOCALAPPDATA%\Temp\Telo-Updater\update.log`，并在安装后核对 `Telo.exe` 版本号——成功即自动重启新版 Telo，若因环境原因未完成则自动拉起可视化安装向导兜底，不再无声退出。

### 已核验范围（Verified）
- **编译、回归测试与实机页面核验**：全仓 `typecheck`、生产构建、**13/13 服务端集成测试**、**6/6 Harness 基准评测**、`apply-telo-update.ps1` PowerShell AST 语法校验（0 报错）及 Playwright 双态（Web + 桌面态）设置页实机核验（「外观」仅保留 3 张视觉卡、「应用与更新」完整呈现「版本与更新」「存储」「电源」「快捷键参考」且无已移除卡片、0 报错、0 横向溢出）全部通过。
- **桌面端封箱、图标回读、冷启动与双端同步**：产出 `Telo-Setup-0.11.8.exe`（85.56 MB，`sha256=09730fbf9779…`，中完整性干净权限），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.11.8` 产品元数据，打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`，0 渲染器报错）；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.11.8.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务运行在 `v0.11.8`（`http://127.0.0.1:3100`）。

---

## [v0.11.7] — 2026-12-07（知识库出处溯源体验封口：修复「在知识库中打开」跳转覆盖、右侧整行对齐高亮块与全链路打包升级）

### 修复与增强（Fixed & Improved）
- **修复右侧「在知识库中打开」跳转被默认知识库覆盖的竞态（`LibraryPage.tsx`）**：
  - 点击知识库出处面板右上角「在知识库中打开」后，初始化即锁定目标 `initialKbId` 并待目标库文件列表加载完成后再消费 `initialReadDocName`，彻底解决此前总是被首个知识库（官方使用说明）覆盖、无法自动打开目标全文阅读器的问题。
- **右侧边栏「原文」块级高亮边界与可读性打磨（`KbCitationPane.tsx`、`global.css`）**：
  - 长段落/多行命中文段自动将高亮区间对齐到完整行首尾并以左金边柔和底块呈现（`.telo-cite-mark.is-block`），彻底消除跨行断句、细横缝与多片段切换时顶部贴边问题；同步统一正文中加粗上下文内联引用芯片（`.telo-tok-cite`）字重与行高，日/夜间双模式均清晰可读。

### 已核验范围（Verified）
- **全量回归与实机验收**：全仓 `typecheck`、生产构建、**13/13 服务端集成测试全绿**（含 `Suite 47` 知识库连续精读与出处溯源测试）、**6/6 Harness 基准评测**、Playwright 9 项全链路交互验收（加粗出处点击、固定「参考来源」芯片含历史旧消息兼容、右侧多片段切换、「在知识库中打开」自动展开全文、0 报错、0 溢出）及双轮独立视觉复核（日/夜间 **0 P0 / 0 P1**）。
- **桌面端封箱、图标回读、真机冷启动与双端同步**：已产出 `v0.11.7` 单文件服务端运行包 `server-bundle.mjs`（5.34 MB）与完整 Windows NSIS 安装包 `Telo-Setup-0.11.7.exe`（85.56 MB，`sha256=64c267f08f3b…`，中完整性干净权限），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.11.7` 产品元数据，打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`，0 渲染器报错）；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.11.7.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务同步升至 `v0.11.7`（`http://127.0.0.1:3100`）。

---

## [v0.11.6] — 2026-12-07（连接器优先+免费多引擎高速联网检索、专家团编排超时与重问根治、Word 原生真表格导出、自动校验与异常断连回收、知识库连续阅读与结构化出处）

### 修复与增强（Fixed & Improved）
- **联网检索全面升级：连接器优先 + 免费内置多引擎 + 中文官网 GBK 防乱码（`browser-engine.ts`、`connectors.ts`、`pi-runtime.ts`）**：
  - 替换退化的 `cn.bing.com` 裸 HTML（原会截断中文长查询并误返百科/旅游噪音），升级为「`site:` 走搜狗 → DuckDuckGo → 百度；中文走百度 → 搜狗 → DuckDuckGo；英文走 DuckDuckGo → 搜狗 → 百度」的零配置免费多引擎路由，内置百度 `mu` 真实直链解析、搜狗 JSON 卡片解析与相关性校验护栏。
  - 按用户要求不新增独立「联网搜索」设置页签：自动复用「设置 → 连接器」中已启用的博查（Bocha）或 Tavily 搜索连接器凭证直连官方高速接口，未接入或接口异常时无缝回退免费多引擎。
  - `fetch_webpage` 新增 `Content-Type` / `<meta charset>` / 乱码启发式 GB18030(GBK) 自动解码与导航/页脚降噪清洗，实测查《山东省教育厅职业院校人才培养方案指导意见》仅需 ~1 秒且 `fetch_webpage` 104ms 抽回 4,064 字干净中文正文，无需动辄启动侧边栏浏览器，显著提速并省 Token。
- **彻底解决多专家团编排超时、重复弹窗与群聊口径分裂（`harness.ts`、`pi-runtime.ts`、`telo-chief-tools.ts`、`bots.ts`）**：
  - **`HarnessGuard` 等待期暂停计时**：新增 `pauseClock / resumeClock / runPaused`，在 `ask_clarification` 等待用户确认、`waitForToolApproval` 等待权限确认以及 `delegate_to_bot` 专家子任务执行期间暂停 `Telo Bot` 的 180 秒墙钟计时，彻底杜绝总管在等待用户和前序专家后误触 `timeout_guard_triggered` 中断后续排程；同步将内置 `Telo Bot` / `调研助手` / `教研专家` 的 `maxTurns` 上限提升至 `24 / 20 / 18` 步并幂等升级存量库。
  - **多专家委派强制串行 + 共享已确认口径**：`delegate_to_bot` 新增轮内串行队列与 `turnConfirmedClarities` 共享上下文；即使模型同轮同时发出两位专家派活（如 `教研专家` 与 `表格助手`），也会严格按顺序执行，后序专家自动读取前序专家刚写入群聊的产出与本轮用户已确认口径，杜绝两位专家重复弹窗询问同一问题。
  - **专家协作群自动拉入 `Telo Bot`**：`create_team_group` 建群与 `delegate_to_bot` 向存量群派活时自动纳入 `Telo Bot`（总协调者），确保用户在专家群里不 `@` 直接回复时统一路由给 `Telo Bot`，不再误落给随机专家导致私信与群聊口径打架。
- **Word 原生真表格导出与全链路可靠性兜底（`harness.ts`、`pi-runtime.ts`、`channels.ts`、`sessions.ts`、`app.ts`）**：
  - **`buildDocxBuffer` 升级原生 Word `<w:tbl>` 表格**：Markdown 管道表格自动转为带边框、表头灰底（`#F2EFE9` + `<w:tblHeader/>`）、列宽网格与斑马纹的真 Word 表格，并原生支持行内 `**加粗**`、`` `代码` ``、引用块、无序/有序列表与标题防孤行，避免专家再建 `_临时-*` 格式测试文件。
  - **精准限定 `check_plan` 自动质检触发范围**：`shouldAutoRunValidator` 仅对 `.csv` 课程数据表自动运行 `check_plan.py`，不再对 `.md` 文字框架稿误报「退出码 1：未找到表头行」。
  - **系统级收尾与去噪**：新增服务启动 `cleanupInterruptedRuns` 自动回收上次意外遗留的僵尸 `running` 任务与 `pending` 卡片；「消息」「会话」SSE 监听 `res.on('close')` 断连级联中止子任务；`attachments` 按 `fileId/name` 原地去重不再因多次 `edit_project_file` 重复展示 3 份；`stripLeadingBotPrefix` 同时清理 `[助手名]` 与中文 `【助手名】` 重复前缀；优化 `Telo Bot` 与专家提示词，优先复用知识库已有同校往年方案模板并守好岗位分工边界。
- **知识库连续原文阅读、无重叠拼接与全链路可点击出处（`kb.ts`、`pi-runtime.ts`、`harness.ts`、`KbSourcesBar.tsx`、`KbCitationPane.tsx`、`RichMarkdown.tsx`、`LibraryPage.tsx`、`ChatWorkspace.tsx`、`MessagesView.tsx`、`App.tsx`）**：
  - **补齐知识库连续精读与相邻段自动拼接**：新增 `read_knowledge_base_file` 工具（按文档名/ID、关键词章节或段落号连续读取最多 20 段无重叠原文，空查询自动返回可用文档清单），全员默认随 `search_knowledge_base` 继承；搜索命中短分块自动衔接 ±1 邻段且分段改为自然句末/换行切分（760 字、上限放宽至 900 字），并约束 AI 不再让用户将已在知识库里的文件重复上传到项目。
  - **引用标识与固定「参考来源」芯片双保险**：前端 `RichMarkdown` 兼容加粗/斜体拆分写法（如 `出处：**《...》**`、`来源：《...》`）及含中文括号的完整文件名点击（自动区分项目文件与知识库文档），并在点击时联带提取紧邻引用块文本；「会话」「消息」双端每条用到知识库的回复下方自动展示固定可点击「参考来源」芯片条（兼容存量历史旧消息），后端支持 `fileId / chunkIndex` 精准定位及全角/半角标点与 `｜章节` 后缀归一化。
  - **右侧边栏无重复原文高亮、多位置切换与直达知识库修复**：右侧「原文」面板改为按无重叠拼接全文 + 行首尾对齐的左竖线高亮块（日/夜间双模式清晰无跨行断句），同一文档命中多处时支持「命中位置」片段一键切换；修复「在知识库中打开」跳转被默认知识库覆盖导致未自动打开全文阅读器的竞态问题。

### 已核验范围（Verified）
- **编译、全部 13 组测试与基准评测**：全仓 `typecheck`、生产构建、**13/13 集成测试全绿**（含新增 `Suite 45` 连接器优先联网与 GBK 解码、`Suite 46` 超时暂停/并行委派串行化与共享口径/群自动拉总管/Word `<w:tbl>` 往返/校验过滤/附件去重/中文前缀清理/僵尸回收，及知识库连续阅读回归）、**6/6 Harness 基准评测**全部通过；真实联网实测百度（1371ms）/ 搜狗 `site:edu.shandong.gov.cn`（871ms）/ `fetch_webpage` 抓取省教育厅全文（104ms、4,064 字、零浏览器启动）。
- **桌面端封箱、图标回读、真机冷启动与本地常驻同步**：产出 `Telo-Setup-0.11.6.exe`（85.56 MB，`sha256=ae87f261ea52…`，中完整性干净权限），`Telo.exe` 嵌入 6 档 Telo 图标与 `Telo / 0.11.6` 产品元数据，打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`，0 渲染器报错）；已同步发布安装包与 UTF-8 `latest.json` 至 `%USERPROFILE%\Downloads\Telo-Updates\` 及 `%USERPROFILE%\Downloads\Telo-Setup-0.11.6.exe`，本机 WeKnora 4 个私人库核验未动，常驻 Web 服务升至 `v0.11.6`（`http://127.0.0.1:3100`）。

---

## [v0.11.5] — 2026-12-07（全格式文档解析与中文 PDF 0 分段根治、Mira 式排队/引导/撤回、无 Cron 定时任务选择器、桌面与任务栏全面切换 Telo 图标并自动建桌面快捷方式）

### 修复与新增（Fixed & Added）
- **桌面端图标与自动桌面快捷方式全面补齐（`after-pack.cjs`、`installer.nsh`、`main.mjs`、`package.json`、`prepare-build.mjs`）**：
  - 新增纯离线 `afterPack` 资源写入钩子（基于 `resedit`），打包时直接将多尺寸 Telo `.ico`（16~256px 共 6 档清晰度）与 `Telo` 产品信息写入 `Telo.exe` 本体，彻底替换资源管理器、任务管理器、快捷方式与任务栏中的默认原子图标。
  - Windows 主窗口改用多尺寸 `icon.ico` 并调用 `setIcon` 与 `setAppDetails`（绑定 `cn.teachcub.telo` 与 `resources/icon.ico`），确保运行中及固定到任务栏后始终显示 Telo 图标。
  - NSIS 配置切换 `createDesktopShortcut: "always"`、统一安装器/卸载器为 Telo 图标，并新增 `scripts/installer.nsh` 在首次安装与应用内静默 `/S` 原地升级后均自动创建/刷新桌面 `Telo` 快捷方式且立即通知 Windows 刷新图标缓存。
- **补齐全部常见办公格式解析并根治中文 PDF `0/0 段` 缺陷（`doc-extract.ts`、`kb.ts`、`files.ts`、`pi-runtime.ts`、`LibraryPage.tsx`）**：
  - **统一纯 JS 零外部依赖文档提取引擎（`doc-extract.ts`）**：同步覆盖知识库入库/阅读、对话附件、项目文件预览及 AI `read_project_file` 工具四大入口：
    - **PDF**：改用 `unpdf` 完整解码 Word/WPS 导出的中文 `CIDFont / Identity-H / ToUnicode` 文字版 PDF（实测 2.68 MB《2025 级大数据与会计专业人才培养方案.pdf》提取 16,096 字 / 44 段）；多页纯图片扫描件 PDF 升级为自动抽取最多 8 页去重页面图逐页送视觉模型识别；
    - **Excel（`.xlsx` / `.xls`）**：引入 SheetJS 补齐知识库、附件与预览三端支持，支持多工作表完整输出为 Markdown 表格；
    - **Word（`.docx` / `.doc`）**：`.docx` 改用标准 ZIP 中央目录解压（消除 WPS/Word 流式 ZIP 读中断风险）并完整保留 Word 表格为标准 Markdown 表格（跳过冗余页眉页脚保持片段纯净）；同步兼容老版 `.doc` 二进制文档提取；
    - **PPT（`.pptx` / `.ppt`）**：保留 `.pptx` 完整正文/表格/备注解析，新增老版 `.ppt` 二进制正文提取，无法提取的老版 `.ppt` 在列表明确提示另存为 `.pptx` 或 `.pdf`；
    - **CSV / TXT / HTML**：新增 UTF-8 / UTF-16 / GB18030(GBK) 自动编码识别（解决 Windows Excel 导出的中文 GBK CSV 乱码），HTML 自动剥离脚本与样式保留干净正文。
  - **存量自动修复与状态透明化**：打开知识库或点「重建向量」自动重解析磁盘上存量 `0 段` 文档免重传；检索打分与 Rerank 纳入文件名权重；前端去掉 0 段假绿标，改为醒目橙标并在每行展示真实分段数。
- **「消息」与「会话」双端上线 Mira 式排队、引导与撤回（`PromptQueueBar.tsx`、`pi-runtime.ts`、`channels.ts`、`MessagesView.tsx`、`ChatWorkspace.tsx`、`Composer.tsx`、`App.tsx`）**：
  - 生成中直接输入并回车即可在输入框上方呈现「`● 排队中` + 内容预览 + `↳ 引导` + `↶ 撤回`」卡片（按要求不做「插队」）；
  - 点击「撤回」立即将排队提示词（含附件）退回输入框并聚焦以便修改重发；点击「引导」将指令注入当前执行轮次，并在对话流中持久化展示 Mira 式「`↳ 已引导`」行内卡片（支持附件预览与多轮回执记忆）；未手动干预的排队项在当前轮正常完成后自动按序接力执行，点击停止时安全保留在待发区不丢内容。
- **彻底去技术化重构定时任务周期、双列时分与双月有效期选择器（`ScheduleConfigPicker.tsx`、`ScheduledTasksPage.tsx`、`scheduled.ts`、`telo-chief-tools.ts`、`db.ts`、`shared`）**：
  - 彻底隐藏 5 段 Cron 输入框、手填周期说明及任务卡代码标签，改为「重复（`间隔` / `单次` / `每天` / `仅工作日` / `每周` / `每双周` / `每月` / `每年`）+ 双列滚动时分选择器 + 双月并排日历有效期区间（支持一键 `×` 清除恢复长期有效）」三格结构化配置；
  - 后端新增 `schedule_config_json` 增量列与完整调度匹配（小月 29/30/31 日月末自动顺延、双周奇偶周判定、单次执行后自动停用、超有效期自动暂停与跨月/跨年精准下次执行时间），平滑兼容存量 Cron 老任务及 `Telo Bot` 对话建定时任务。

### 已核验范围（Verified）
- **编译、44 组集成测试与基准评测**：全仓 `typecheck`、生产构建、单文件桌面服务打包与真文件实测（`server-bundle.mjs` 5.30 MB，直接上传实测工作区真实 `.xlsx`/`.docx`含表格/`.pptx`/2.68 MB `.pdf` 全部零报错解析出准确分段与 Markdown 表格）、**10/10 测试文件全部 44 组集成测试**（新增 `Suite 43` + `Suite 44` 全格式回归）及 **6/6 Harness 基准评测**全部通过。
- **实机 Playwright 交互闭环与两轮独立视觉审校**：使用用户真实 2.68 MB《2025 级大数据与会计专业（三二连读）人才培养方案.pdf》完成上传解析（44 段、16,207 字、检索命中「培养目标」）、定时任务三格选择器/双列时分/双月日历（日间与暗色双模式零溢出）、「消息」与「会话」双端排队/撤回/引导/自动出队实机验收（0 控制台报错、0 页面异常），全部截图经两轮独立视觉审校确认 **0 P0 / 0 P1**；本机 WeKnora 4 个私人库未触碰。
- **桌面端正式封箱、图标回读与真机冷启动冒烟**：已成功产出 `Telo-Setup-0.11.5.exe`（85.55 MB，`sha256=70d709c6f1c6…`，中完整性干净权限）并推送至 `%USERPROFILE%\Downloads\Telo-Updates\`（含 UTF-8 `latest.json` 清单，支持应用内一键原地升级）与 `%USERPROFILE%\Downloads\Telo-Setup-0.11.5.exe`；`Telo.exe` PE 资源回读确认嵌入 6 档 Telo 图标与 `Telo / 0.11.5` 版本信息，打包版 `Telo.exe --smoke-test` 冷启动冒烟通过（`SMOKE_EXIT=0`）。

---

## [v0.11.4] — 2026-12-07（修复 Telo Bot 总管同轮启用专职助手派活失败、补齐单助手/专家团真实频道执行与双向确认闭环）

### 修复与增强（Fixed & Improved）
- **修复 `Telo Bot` 同轮启用或新建专职助手后无法派活的根因缺陷（`pi-runtime.ts`、`telo-chief-tools.ts`、`bots.ts`）**：
  - 根因定位：`delegate_to_bot` 工具在轮次开始时把「可委派名单」静态冻结在了闭包里；当 `Telo Bot` 在本轮先调用 `create_or_update_bot` 启用了内置未安装的「教研专家」（或新建自定义助手），再紧接着派活时，旧闭包仍不含该助手，导致报「未找到获授权的助手」并退回总管单干，同时在左侧留下空白的「已开始与 教研专家 对话」占位会话。
  - 修复方案：`delegate_to_bot` 改为每次执行时动态从数据库读取最新助手名单，总管权限（`*`）在派活或建群遇到未安装的内置专家（如教研专家、科研专家、成长导师）时自动启用，无需重复绕路；同步升级 `Telo Bot` 总管编排提示与名册（展示全部内置专家与 6 个内置专家团模板），并在存量库启动时平滑升级旧版默认 `Telo Bot` 描述。
- **单助手与多专家团派活全过程真实写入对应频道并共享前序上下文（`pi-runtime.ts`、`telo-chief-tools.ts`、`channels.ts`）**：
  - `create_team_group` 新增 `teamSlug`（6 套内置专家团一键拉群）、自动启用未安装内置成员并默认继承当前任务项目工作区；`delegate_to_bot` 新增可选 `channelId`，派活前先往目标专职助手私聊或专家团群聊写入 `Telo Bot` 的任务派发消息，执行中若为专家团群聊自动注入前序专家的群内产出（后一位专家如审核助手能直接看到教研专家刚发的初稿），执行完成后写入该专家的完整回复、工具轨迹与交付附件并实时刷新左侧预览。
  - 修复专职助手私聊被 `Telo Bot` 派活后，用户后续直接进私聊追问时的消息角色交替兼容。
- **专家执行期双向确认闭环与进度/直达体验（`pi-runtime.ts`、`client.ts`、`ClarityCard.tsx`、`ChatWorkspace.tsx`、`MessagesView.tsx`）**：
  - 放开被委派专职助手（`delegateDepth <= 1`）在交互通道中发起 `ask_clarification` 结构化澄清卡片与 `ask` 模式操作权限确认，并自动透传回 `Telo Bot` 对话输入框正上方停靠（卡片带「来自 教研专家」来源标签）；用户点确认后立即唤醒专家继续执行，同时在 `Telo Bot` 对话与专家频道双向留存确认回执，并在非交互的微信/定时通道中自动禁用阻塞式澄清卡片防挂起；支持点击「停止」级联中止正在执行的专家子任务。
  - 「消息」页补齐 `delegate_progress` 实时委派步骤展示、`approval_required` 权限确认卡渲染，以及委派轨迹卡片右侧的「查看执行记录 / 进入专家群」一键跳转按钮。

### 已核验范围（Verified）
- **编译、42 组集成测试与基准评测**：全仓 `typecheck`、生产构建、单文件桌面打包准备、**8/8 测试文件全部 42 组集成测试**（新增 `Suite 42` 真实流式 OpenAI 协议端到端回归：同轮启用+派活、专家发起澄清回传 `Telo Bot` 确认续跑、未安装内置专家直接派活自动启用、专家团建群+双专家上下文接力、`ask` 权限确认透传、微信非交互通道防挂起）及 **6/6 Harness 基准评测**全部通过。
- **实机 Playwright 交互闭环、独立视觉审校与真机安装包冒烟**：真实浏览器完整跑通「`Telo Bot` 启用并派活 → `教研专家` 澄清卡片回传 `Telo Bot` 顶部停靠 → 点击确认续跑落盘 → 左侧预览实时更新 → 点『查看执行记录』直达教研专家私聊核对派活、确认回执与交付物」（0 报错），3 张实景截图经独立视觉审校全过（0 P0 / 0 P1）；打包版 `Telo.exe --smoke-test` 冷启动通过，`Telo-Setup-0.11.4.exe` 与 `latest.json` 已发布至 `%USERPROFILE%\Downloads\Telo-Updates\`；本机 WeKnora 原有 4 个私人库一条未动。

---

## [v0.11.3] — 2026-12-07（修复微信绑定后发消息无回复、IM 通信新增「下载 Telo 图标」、个人版精简团队字段、官方使用说明自动补建语义向量）

### 修复与新增（Fixed & Added）
- **修复微信官方扫码绑定后发消息无回复的严重缺陷（`wechat-ilink.ts`、`im.ts`、`scheduled.ts`、`channels.ts`）**：
  - 根因定位：模型未输出思考链（`thinking` 为空字符串）时，`wechat-ilink.ts` 与 `im.ts` 写入 `chat_messages.thinking` 传了 `null`，触发 SQLite `NOT NULL` 约束异常导致回复在发送前中断。
  - 修复方案：全仓 `INSERT INTO chat_messages` 统一兜底为空字符串 `''`，补齐微信 `sendmessage` 接口返回码（`ret`/`errcode`）校验；若模型调用或网络出现异常，主动向微信回传简明中文提示，不再静默无反应。
- **「设置 → IM 通信」新增「下载 Telo 图标」按钮（`SettingsImPanel.tsx`）**：
  - 在微信助手下方增加官方头像预览行，点击「下载 Telo 图标」一键导出 **512×512 全幅方图 PNG**（`Telo-微信头像.png`，已去透明圆角适配微信头像裁切），方便用户直接在微信内把默认助手头像更换为 Telo。
- **个人版界面精简（`MembersView.tsx`）**：
  - 本机个人版下隐藏原团队空间概念的「额度来源（空间额度）」「给谁用」配置格与左栏人类「成员」列表（助手配置收整为清爽 2×2 四格）；仅在桌面端连接「学校 / 团队远程服务器」模式时才展示多人空间选项。
- **「官方使用说明」知识库语义向量自动补齐与可重建（`kb.ts`、`library.ts`、`LibraryPage.tsx`）**：
  - 允许所有已配置向量模型的登录用户为内置「官方使用说明」构建语义向量（其他用户的常规共享库仍严格保持 `403` 隔离）；保存启用 Embedding 模型后自动在后台静默补齐官方说明向量，进入「官方使用说明」页也会自动补建并展示「重建向量」按钮。

### 已核验范围（Verified）
- **编译、全套集成测试与基准评测**：全仓 `typecheck`、生产构建、单文件桌面打包准备、**7/7 测试文件全部 41 组集成测试**（新增微信 `getupdates → AI 空思考回复 → sendmessage` 真实闭环回归测试，以及非管理员对官方说明重建向量 `200` + 常规他人共享库 `403` 隔离测试）及 **6/6 Harness 基准评测**全部通过。
- **打包版 `Telo.exe` 真机冷启动 + 更新源发布 + Playwright 与视觉复核**：`Telo-Setup-0.11.3.exe` 与 `latest.json` 已发布至 `%USERPROFILE%\Downloads\Telo-Updates\`（支持从 `v0.11.2` 直接在软件内测试原地一键升级）；Playwright 实测验证个人版成员页 4 格配置无多余团队项、IM 页真实下载 512×512 PNG 头像（约 137 KB）及截图视觉复核通过（0 报错、0 P0/P1）；本机 WeKnora 原有 4 个私人库一条未动。

---

## [v0.11.2] — 2026-12-07（桌面端应用内自动更新系统、输入框上方固定澄清/权限卡、三栏侧边栏自由拖拽调宽、对话附件零污染独立存储、登录页精简与默认密码改用 `admin123`）

### 新增功能（Added）
- **桌面端应用内一键自动更新系统（`apps/desktop/updater.mjs`）**：
  - 支持双通道更新源：**本机 / 局域网共享目录**（默认预置 `%USERPROFILE%\Downloads\Telo-Updates`，开发迭代只需放入新版安装包与 `latest.json` 即可原地升级）与 **远程 / 校内 HTTP(S) 发布地址**（如学校内网文件站或官网下载域）；内置语义化版本比对、实时下载进度条、**SHA-256 完整性防篡改校验**、启动静默检查、系统托盘「检查更新」与设置角标提醒。
  - 「设置 → 常规设置」新增 **「版本更新」** 卡片：展示当前版本、新版本更新日志、下载进度、更新源配置（含原生目录选择器）及 **「立即重启并升级」**（自动关闭内嵌服务、执行静默覆盖安装 `/S` 并在升级完成后自动重启新版 `Telo.exe`，聊天记录/知识库/配置全部保留，同时保留「手动安装」备选）；新增 `apps/desktop/scripts/write-update-manifest.mjs` 自动生成带精确 SHA-256 的 `latest.json`。
- **三处侧边栏全面支持自由拖拽调宽并持久化记忆**：
  - 「会话」左栏（`.sidebar`，`200–460px`）、「消息」左栏（`.telo-sub-rail`，`210–460px`）与右侧工作面板（`.work-panel`，`300–860px`）均上线可拖拽分隔手柄（悬停亮显指示条、双击恢复默认宽度、自动保存至 `localStorage`），并修复旧版 `.work-panel-resizer` 样式缺失及拖拽经过内嵌浏览器 `iframe`/`webview` 易断触问题。

### 调整与修复（Improved & Fixed）
- **澄清卡片与 AI 权限确认固定到输入框正上方（「会话」与「消息」双端同步）**：
  - 所有处于「待确认 / 待填写」状态的权限确认卡片与结构化澄清卡片统一停靠在底部输入框正上方（`.composer-dock-alerts`，支持内部滚动不遮挡正文），避免长回复滚动时漏看等待提示；用户点选确认/跳过/同意/拒绝后自动移出输入框上方，并在对话流内保留紧凑回执与段落分隔。
- **对话附件改为独立暂存与上下文直读，不再污染右侧「文件」产出栏**：
  - 后端新增隔离的 `chat_attachments` 表与 `/api/attachments/upload`、`/api/attachments/:id/raw`、`/api/attachments/:id/preview` 接口及内置工具 `read_chat_attachment`（按 `tenant_id + user_id` 严格隔离，支持 MD/TXT/DOCX/XLSX/PPTX/PDF 文本抽取注入模型上下文）。
  - 前端回形针选文件与剪贴板粘贴改为**发送前纯本地暂存**（未发送直接点 `×` 删除不产生任何落盘文件），发送时写入独立附件库，不再写入 `project_files` 也不再自动创建「对话附件」项目；点击图片仍弹出大图预览，点击文档胶囊在右侧打开临时「对话附件」预览标签，右侧「文件」列表纯净留给项目文件与 AI 产出成品。
- **登录页精简 & 默认管理员账号改用 `admin / admin123`**：
  - 删除登录页底部的「本机试用默认管理员账号 / 一键填入」卡片与「支持后续对接高校统一身份认证…」说明文字。
  - 默认管理员初始密码由旧值改为 **`admin` / `admin123`**，并在启动时自动将存量库中未修改过的旧默认密码平滑迁移为 `admin123`（已自定义修改过密码的不受影响）。

### 已核验范围（Verified）
- **编译、全套集成测试与 Harness 评测**：全仓 `typecheck`、生产构建、单文件桌面打包准备、**7 组测试套件全部 41 组集成测试**（Suite 40 补齐独立附件隔离/防污染/跨用户 404 测试；新增 Suite 41 桌面更新引擎语义化比对、本地目录与 HTTP 流式下载、SHA-256 防篡改拦截与升级触发测试）及 **6/6 Harness 基准评测**全部通过。
- **打包版 `Telo.exe` 真机冷启动 + 实机 Playwright 验收 + 视觉复核**：`Telo-Setup-0.11.2.exe`（约 87 MB，同步写入 `Downloads/Telo-Updates/latest.json`）与打包版 `Telo.exe --smoke-test` 启动通过（退出码 `0`、0 报错）；在 `http://127.0.0.1:3100` 实测精简登录页、`admin / admin123` 登录、三处侧栏真实拖拽调宽、未发送附件零污染与右侧临时预览、截图独立视觉复核全部通过（0 报错、0 禁用品牌词、0 P0/P1）；本机 WeKnora 原有 4 个私人库再次核验一条未动。

---

## [v0.11.1] — 2026-12-07（实测体验全面修复 + 极速桌面安装包：澄清卡片位置与分段、可视附件卡片与预览、侧栏会话/项目完整右键菜单、服务端单文件打包提速）

### 修复与优化（Fixed & Improved）
- **澄清卡片定位与确认后自动分段（「会话」与「消息」双端同步）**：
  - 后端在触发 `ask_clarification` 时精确记录当前已输出正文的 `anchorOffset` 并在提交/跳过澄清后保持该锚点；流式续写与历史落库前自动插入换行及一行 `> **已确认口径（...）**：...` 分隔摘录，彻底解决旧版澄清卡片错位显示在提问文字上方、以及确认后新旧两段正文首尾黏连的问题。
- **输入框与聊天气泡可视化附件体验（「会话」与「消息」双端同步）**：
  - 彻底移除旧版点击回形针/粘贴文件后往输入框灌入一整句「请结合刚上传的项目文件…」的粗糙做法，改为展示精致的附件预览条（`AttachmentTray`）：**图片展示圆角缩略图卡片**（点击弹出全屏大图预览 `ImageLightboxModal`，支持下载、看原图与 `Esc` 关闭），**文档/表格/课件等文件展示带彩色格式图标的胶囊卡片**（点击直接在右侧边栏打开并定位该文件），发送后用户气泡保留同样样式与交互；在「独立对话」里直接传附件会自动复用/创建「对话附件」目录，确保文件可存、AI 可读、点击可预览。
- **侧栏「会话」与「项目」完整操作菜单**：
  - **最近会话**：悬停 `···` 与右键菜单补齐 **置顶/取消置顶**、**重命名**、**移动到项目 ▸**（二级悬浮子菜单，支持任意项目间迁移、移回独立对话或当场新建项目）、**打开文件夹**（桌面端直开系统资源管理器，网页端展开右侧文件栏）、**归档/取消归档**（侧栏底部自动折叠呈现 `已归档 (N)`）与 **删除任务**。
  - **项目文件夹**：悬停新增一键 **新建对话** 快捷图标，`···` 与右键菜单补齐 **新建对话**、**置顶/取消置顶**、**打开文件夹**、**编辑项目**（新增弹窗支持修改名称、说明与桌面端重绑本机目录）与 **删除项目**。
- **暗色模式右侧文件预览修复**：
  - 修复暗色模式下右侧文件栏 `.fm-preview-paper` 与 `.fm-file-icon` 仍为纯白底导致 Markdown 预览文字近白不可读的问题，同步更新左轨版本号提示至 `v0.11.1`。
- **Windows 安装包安装耗时大幅瘦身提速**：
  - 将桌面端内置服务端与全部 192 个运行依赖通过 `esbuild` 打包为单个 **`server-bundle.mjs`（约 2.40 MB）**，使内置运行目录 `telo-runtime` 从 `v0.11.0` 的 **13,165 个零散小文件（92.9 MB）** 骤降至 **489 个文件（13.9 MB）**，安装包整体由约 113 MB 瘦身至 **约 87 MB**（`Telo-Setup-0.11.1.exe`），大幅缓解 Windows 安全中心逐文件扫描导致的数分钟安装卡顿。

### 已核验范围（Verified）
- **编译、全套集成测试与 Harness 评测**：全仓 `typecheck`、全量生产构建、`prepare-build.mjs` 单文件打包、**6/6 测试文件全部 40 组后端集成测试**（Suite 40 新增会话置顶/归档/移项目、项目置顶与 `/api/projects/:id/local-path` 校验）及 **6/6 Harness 基准评测**全部通过。
- **打包版 `Telo.exe` 真机冒烟 + 权限校验**：真实打包的 `Telo-Setup-0.11.1.exe`（已输出干净中完整性副本至 `%USERPROFILE%\Downloads\Telo-Setup-0.11.1.exe` 避免 `NSIS Error`）与解包版 `Telo.exe --smoke-test` 运行单文件 `server-bundle.mjs` 启动成功（退出码 `0`、`version: 0.11.1`、0 报错）。
- **实机 Playwright 验收、视觉复审与隐私隔离**：在 `http://127.0.0.1:3100` 跑通会话 6 项右键菜单（置顶/归档/恢复/移动到项目二级菜单）、项目 5 项菜单与编辑弹窗、图片缩略图弹窗预览、文件胶囊直开右侧边栏预览及日/夜间模式视觉复核（0 报错、0 禁用品牌词、0 P0/P1）；本机 WeKnora 原有 4 个私人库再次核验一条未动。

---

## [v0.11.0] — 2026-12-06（Electron Windows 桌面客户端正式版：本机文件夹直连、WPS/Office 一键打开、原生丝滑侧边栏浏览器与免安装依赖安装包）

### 新增功能（Added）
- **正式打包 Windows 桌面端（`apps/desktop` · Electron 40.10.2 + 内嵌 Node 24.15.0 原生 SQLite）**：
  - 全仓一源双端同步升至 `v0.11.0`，直接内嵌 `apps/server` 引擎、`apps/web` 界面、全部 32 项内置技能与内建混合向量知识库，老师双击安装后无需额外安装 Node.js、Docker 或外部知识库即可离线独立启动（数据独立存放在 `%APPDATA%\Telo\data`，启动后自动拉起本机空闲端口服务）；同步内置官方 `M4-A2` 奶油香蕉小猩猩多尺寸图标（`icon.ico` / `icon.png`）、系统托盘菜单、单实例防重复打开与 `--smoke-test` 无头自动化冒烟验收模式。
  - 产出真实 Windows 可运行产物：`apps/desktop/release/Telo-Setup-0.11.0.exe`（NSIS 安装包，支持自定义安装目录、桌面与开始菜单快捷方式）与绿色目录版 `apps/desktop/release/win-unpacked/Telo.exe`。
- **桌面端本机文件夹直连与双向同步（Web 端严格隔离）**：
  - 后端新增桌面态 `localPath` 目录校验（阻断相对路径、不存在目录与整盘根目录）、`POST/PATCH /api/projects` 本机目录挂载/解绑、`GET /api/projects/:projectId/files/:fileId/local-path` 本机路径查询与 `/api/library/artifacts/:fileId/reveal` 实路径解析；挂载后自动双向同步目录顶层文件（自动忽略隐藏文件与 Office 临时锁文件 `~$*`），AI 工具读写改稿直达本机原文件且继续保留改前快照；删除项目仅移除 Telo 数据库索引，绝不删除本机原文件夹。
  - 前端在桌面模式下自动点亮「新建项目 → 关联本机文件夹」原生系统目录选择器、项目文件区「本机直连」路径条，以及右侧文件栏与「文件」页的一键 **「本机打开」**（直接调用本地 Word / WPS / PowerPoint / Excel 打开）与 **「在资源管理器中显示」**。
- **桌面端原生丝滑侧边栏浏览器 + 双连接模式设置**：
  - 右侧边栏「浏览器」在桌面模式下保留项目 `.html` 同源实时预览与标注改稿（模式 A）不变，外部网页浏览（模式 B）自动升级为原生 Electron `<webview partition="persist:telo-browser">` 多标签顺滑交互与持久登录态（AI 调用浏览器工具时自动无缝切换协同视图）。
  - 「设置 → 常规设置」在桌面端新增 **「桌面端与连接模式」** 卡片：支持一键打开本机数据目录，以及在本机私密模式与学校团队服务器地址（`https://...`）之间随时切换并自动重启生效。

### 已核验范围（Verified）
- **编译、全套测试与 Harness 评测**：全仓 `typecheck`、全量构建（`shared` + `server` + `web`）、**6 份测试文件全部 40 组后端集成测试**（新增 Suite 40 桌面本机目录挂载、双向同步、AI 直写快照、删项目不删原目录与 Web 端 `400` 隔离拦截）及 **6/6** Harness 基准评测全部通过。
- **打包版 `Telo.exe` 真机冷启动冒烟验收**：运行真实打包产出的 `Telo.exe --smoke-test` 退出码 `0`，实测验证 Electron 40.10.2 + Node 24.15.0 内嵌服务成功监听空闲端口、`/api/health` 返回 `version: 0.11.0` / `runtimeTarget: desktop` / `localFolderMount: true` / `nativeOfficeOpen: true`、安全预加载桥 `window.teloDesktop` 注入成功、前端首屏渲染正常且 **0 控制台报错**。
- **Web 端零回归与数据隔离**：本机常驻 Web 服务已同步升级至 `v0.11.0`（`http://127.0.0.1:3100`），Playwright 回归跑通 **29/29 项**（0 报错、0 禁用品牌词）；本机 WeKnora 原有 4 个私人库再次核验一条未动。

---

## [v0.10.0] — 2026-12-06（1 总管 + 9 核心助手与 6 大专家团重构、设置拆为「技能」与多实例真实「连接器」、4 项 Mira 式助手机制、内建 SQLite 混合向量/重排/视觉知识库）

### 新增功能（Added）
- **全新「1 总管 + 9 位核心助手 + 6 大专家团」协作体系（高校 + 全办公通用）**：
  - 结合 WorkBuddy 462 条专家结构盘点，将原有按单任务切碎的 14 位内置角色收敛重构为 **1 位空间总管（`Telo Bot`）+ 4 位办公产出入口（`文档助手 Word` / `表格助手 Excel` / `演示助手 PPT` / `网页助手 HTML`）+ 5 位独立职能与高校专岗（`调研助手` / `审核助手` / `教研专家` / `科研专家` / `成长导师`）**；老数据库幂等升级自动隐退旧碎片内置角色，完整保留全部用户手动新建的自定义助手及已改过的模型/名称/头像。
  - 原 11 套高校核心 SOP 角色包（公文写作、演讲致辞、会议纪要、数据体检、课堂课件、材料评审、人培方案、教学设计、课题申报、期末备考、简历求职）全部升格为可复用的标准领域技能包（`SKILL.md` + 原有校验脚本与人工停点），合计 **32 项纯净内置技能**（21 项通用横切 + 11 项领域 SOP）。
  - 专家团扩充为 **6 大跨工种闭环团**（高校 4 个：教研课程建设团、科研课题与论文团、院办行政与办会团、学工与成长辅导团；全办公 2 个：深度研究与领导汇报团、品牌宣发与专题策划团）。
- **设置页彻底删掉旧写死「插件」，拆为独立「技能」与真实多实例「连接器（MCP）」中心**：
  - 移除原有「技能与插件」合称及 6 张写死演示插件卡（原 6 组实用工具全部升为平台默认基础工具）。
  - **「技能」页签**：纯内置 32 项技能展示、搜索、分类筛选、启停与 `SKILL.md` 完整规程预览，通用技能全员默认继承。
  - **「连接器」页签**：全新多实例真实 MCP JSON-RPC 2.0（Streamable HTTP / SSE）连接器引擎（`apps/server/src/connectors.ts`），预置 **10 个**高频精选连接器目录（博查联网搜索、Tavily、Exa、高德地图、ArXiv、Semantic Scholar、Mermaid、飞书、Notion、GitHub），支持一键连接、真实测通拉取工具列表、粘贴标准 `mcpServers` JSON 批量导入与严格 SSRF 防护；已启用连接器工具自动继承至全部助手与会话。
- **4 项 Mira 式助手机制全面补齐**：
  - **助手默认专属工作区**：每位助手自动拥有按用户隔离的专属工作区，在「消息」中未绑定手动项目时生成的文档/表格/PPT/网页自动落盘可预览，且不污染左侧手动项目列表；助手详情页支持一键打开「专属工作区」。
  - **消息派活联动独立任务会话与并发执行**：消息频道每轮任务拥有独立执行键（支持同助手并行派活互不阻塞），凡含工具调用、委派或文件产出的消息自动关联独立任务会话，气泡底部提供 **「查看任务会话」** 直达按钮。
  - **定时任务主动回传 `Telo Bot` 私信汇报**：定时任务无论成功或异常，自动向 `Telo Bot` 私信发送结构化汇报（附带直达任务会话入口）并点亮未读蓝点。
  - **助手专属岗位经验记忆 + 全员记忆检索**：所有核心助手均可查阅个人记忆并沉淀仅属于本岗位的跨会话经验笔记（支持在「成员 → 助手详情」与「知识库 → 记忆」查看管理），开工时自动带入全局记忆 + 本助手岗位经验。
- **内建 SQLite 混合向量知识库（Embedding / Rerank / 视觉模型原生接线）**：
  - 新增 `kb_chunk_embeddings` 紧凑 `Float32Array` BLOB 存储表，原生按 OpenAI 兼容协议接通「设置 → 知识库与检索模型」中的 **Embedding、Rerank、VLM** 三槽位，同时兼容**公网 API Key 与校内免鉴权算力盒子**（`apiKey` 可留空、自动补齐 `/v1`）。
  - 支持上传文档/编辑保存自动向量化、关键词 + 余弦向量混合融合检索（零关键词重合亦可语义命中）、Top 候选 Rerank 二次精排、`.png/.jpg/.webp` 图片与扫描 PDF 自动 VLM 提取正文建索，以及知识库详情页 **「重建向量」** 增量补齐；离线或未配置时自动无感退回本地关键词检索（零 500 报错、无冗余体量上限提醒）。

### 修复与打磨（Fixed & Polished）
- 修复暗色模式根级 `--ds-success` / `--ds-error` 语义色过暗问题，同步修复暗色模式下 `.btn.danger`（「移除」按钮）、设置页搜索框（`.wb-search-input`）、助手名称输入栏（`.telo-bot-name-input`）、知识库侧栏「官方」徽标及连接器分类标签的可读性与层次。

### 已核验范围（Verified）
- **三账号并行开发并已清理回收**：轨道 A（副号 3 会话 `antigravity:ea078531-e73d-40ec-81f8-462d3a0eee1a`）负责内建混合向量知识库，轨道 B（主号 会话 `antigravity:d84c5c2b-5630-43f6-a39a-5ed4c1553f5b`）负责多实例连接器中心与技能页重构，轨道 C（副号 2 本会话）负责 10 位核心助手/6 专家团/11 领域技能与 4 项助手机制及合入验收，临时工作树与分支已全部清理，Mirasim 默认账号保持主号。
- **编译、测试与评测**：全仓 `typecheck`、全量生产构建、**5 份测试文件全部 39 组后端集成测试**（新增 Suite 37 混合向量/重排/VLM 知识库 + Suite 38 真 MCP HTTP/SSE 连接器 + Suite 39 10-Bot/工作区/任务会话/定时回报/岗位经验记忆）及 **6/6** Harness 基准评测全部通过。
- **实机浏览器 E2E 与双轮独立视觉终检**：Playwright 跑通 **29/29 项**核心断言（`v0.10.0` 专项 17/17 + 深度回归 12/12，0 报错、0 禁用词），12 张日/夜间核心界面截图经独立视觉评审复核确认 **0 P0、0 P1**；本机 WeKnora 原有 4 个私人库再次核验一条未动。

---

## [v0.9.0] — 2026-12-06（可编辑 PPTX 制作修改导出与 16:9 逐页预览、两用合一侧边栏浏览器与网页元素标注改稿、知识库出处原文高亮定位、真实 DeepSeek 实测体验优化）

### 新增功能（Added）
- **原生可编辑 PPTX 制作、读取、局部修改、导出与 16:9 逐页预览**：
  - 新增零外部依赖纯 Node OOXML PPTX 引擎（`apps/server/src/pptx-studio.ts`）：支持 4 套高校主题色板（奶油暖纸 / 高校深蓝 / 松青学术 / 极简石板灰）与 6 种 16:9 原生可编辑版式（封面、目录、要点、双栏、表格、总结），自带字号防溢出控制、中文字体、页码装饰条与真实演讲者备注写入；`editPptxBuffer` 支持改页、插页、删页、重排与换主题，并逐字节无损保留未改动页 XML 与外部上传 `.pptx` 的媒体资源；存入知识库时支持自动提取 `.pptx` 全文建索。
  - 新增 3 项 AI 课件工具（`create_pptx_deck`、`read_pptx_deck`、`edit_pptx_deck`），挂载至「课件专员（`slide-designer`）」与「空间总管（`telo-bot`，合计 **28 项工具**）」，升级老数据库时幂等补齐且不覆盖用户自定义的模型、名称或头像；每次修改自动留存改前快照并支持一键回退。
  - 「文件」页与右侧边栏同步上线 16:9 **`PptxPreviewPane`** 逐页预览工作区，支持键盘 `←/→` 翻页、底部缩略图条、演讲者备注展开、一键下载标准 `.pptx` 以及点击 **「针对此页提修改意见」** 自动将页码与标题带入对话输入框让 AI 精准局部改页。
- **右侧边栏「两用合一」浏览器与网页元素点选/框选标注改稿**：
  - **模式 A（项目 HTML 原生实时预览 + 可视化标注改稿）**：新增鉴权同源预览接口（严格项目归属隔离、跨用户 404、`X-Frame-Options: SAMEORIGIN`），在项目目录点击 `.html` 文件即以原生 iframe 实时渲染（并保留查看源码入口）；顶栏支持一键开启 **「标注评论」**，悬浮暖金高亮元素与尺寸胶囊，单击元素或拖拽框选区域即可原地写评论、在网页上生成编号圆点 ①②③ 并攒齐多条意见，点击 **「打包发给 AI 修改」** 自动填入「会话」或「消息」输入框，AI 改完保存后自动热刷新并提示「网页已更新」。
  - **模式 B（外部网页多标签持久态浏览器升级）**：交互元素扫描扩至 `e1–e40` 并优先按 `ref` 精准操控，同时向 AI 输出超精简清单节省 Token；支持按用户隔离持久化 Chromium 登录态（锁冲突自动安全降级）与带确认条的「清除登录态」；支持最多 **5 个**外部网页标签页与项目 HTML 预览标签共存切换；被动检测登录密码框与人机校验并给出 **人工接管提醒**（绝无绕过逻辑）；外部网页画布支持 **「框选提问」** 一键带回输入框；全程保留严格 SSRF 安全防护。
- **知识库出处点击溯源直达原文**：
  - 对话正文中的 `[出处：...]` 与 `出处：《...》` 均自动渲染为可点击的暖金芯片；点击后经多租户隔离接口定位具体知识库文档与匹配分块，直接在右侧边栏打开 **「原文」** 页签并自动滚动高亮命中片段，顶栏提供 **「在知识库中打开」** 一键直达「知识库」对应文档工作区。

### 修复与打磨（Fixed & Polished）
- **真实 `deepseek-flash` 全流程实测修复与省 Token 升级**：
  - 新增单行紧凑「历史工具执行回执」注入对话历史，消除严格模型在多轮对话中怀疑自己上一轮是否真实执行过创建/修改工具的现象。
  - 为「预测下一条输入」补齐请求序号防竞态、频道/会话一致性校验与输入框非空拦截，根治切换对话后旧预测文字串台。
  - 收紧默认知识库轻检策略（补全通用提问停用词、要求至少命中 2 个有效内容词且得分阈值升至 `5.6`），大幅减少日常闲聊、改稿或管理指令误命中《Telo快速上手指南》造成的额外 Token 消耗。
- **界面文案与暗色模式细节修复**：
  - 成员配置页工具分组标题去除技术词（改为 `原生文件工具（安全沙箱）`）；修复暗色模式下工具执行轨迹卡、审批卡、快照对比卡、知识库引导盒的白底可读性问题，移除知识库原文头部的冗余关闭按钮，并修复右侧边栏「交接」页签标题栏排布与编辑区拉满高度。

### 已核验范围（Verified）
- **三账号并行研发与合入**：主号（会话 `antigravity:64532177-de11-4fbd-be10-bb07fa0b9817`）负责可编辑 PPTX 引擎与逐页预览，副号 3（会话 `antigravity:3db524a7-343d-4c19-bf68-6a1e0a01ce5a`）负责两用合一浏览器与 HTML 标注改稿，副号 2（本会话）负责真实 DeepSeek 实测问题修复、知识库原文溯源及全仓合入验收，均采用 `Gemini 4 Neon (XHigh)` 独立工作树开发并已清理回收，Mirasim 默认账号保持主号。
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**36 组**后端集成测试（2/2 测试文件全过，新增第 34 组知识库出处解析/轻检收紧/历史工具回执测试、第 35 组 PPTX 生成解析局部编辑与跨用户隔离测试、第 36 组 HTML 预览桥接与多标签持久态/ref 操控测试）及 **6/6** Harness 基准评测全部通过。
- **实机浏览器 E2E 与独立视觉终检**：Playwright 对实机 `http://127.0.0.1:3100` 跑通 **27/27 项**核心流程（`v0.9.0` 专项 15/15 + 深度回归 12/12，**0 控制台报错、0 页面报错、0 失败请求**）；6 张日/夜间核心界面截图（知识库原文高亮、16:9 PPTX 逐页预览、项目 HTML 原生标注改稿）经独立视觉审校复核确认 **0 P0、0 P1、0 禁用品牌词**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.8.0] — 2026-12-06（Telo Bot 空间总管全面配齐、60 轮长上下文与自动记忆联动、联网检索与右侧边栏内嵌实时浏览器、全站暗色与交互深度修复）

### 新增功能（Added）
- **Telo Bot 正式升级为全能「空间总管」（对标 Mira Bot / AionUI 总管）**：
  - 新增 6 项空间总管核心工具（`list_workspace_resources`、`create_or_update_bot`、`create_team_group`、`manage_scheduled_task`、`search_personal_memory`、`save_personal_memory`），同步配齐写稿/改稿/导出 Word&Excel/澄清卡片与 6 项联网及浏览器工具，合计 **25 项工具**、步数上限提升至 **18 步**；升级老数据库时幂等补齐新能力与「空间总管」头衔（含历史 `Telo Bot` 私信副标题自动同步），不覆盖用户自定义的模型、名称或头像。
  - 对话中可直接要求 `Telo Bot` 盘点全空间资源、一句话新建带自动小猩猩形象与私信入口的专职助手、拉群组建多助手专家团、创建/启停/删除定时任务、读写个人长期记忆；执行后通过 SSE `workspace_updated` 事件实时刷新「成员 / 消息 / 定时 / 记忆」页面，无需手动刷新。
- **长上下文与长期记忆无缝联动**：
  - 「消息」历史窗口由旧版 `14` 条大幅扩展至 **`60` 条**，并自动清理单聊历史中冗余的 `[Telo Bot]` 前缀；长上下文压缩升级为按模型上下文窗口动态设阈（`28k–90k` 字符），结构化保留「已确认目标与关键决策」「已完成任务与工具产出」并完整保留最近 **16 条原话**。
  - 开启个人记忆时，对话系统提示自动注入最近 **8 条个人记忆页**摘要（标题 + 核心摘要），需要细节时由助手按需调用 `search_personal_memory` 深查；关闭「启用记忆」开关后零注入、零读写。
- **联网检索 + 右侧边栏内嵌实时浏览器工作区（「会话」与「消息」双端打通）**：
  - 新增本地 Playwright Chromium 浏览器引擎（`BrowserEngineManager`，按用户隔离会话、10 分钟空闲自动释放、进程退出干净回收）与严格 **SSRF 网络安全拦截**（阻断 `file://`、`javascript:`、`data:`、内网 RFC1918 与云元数据 `169.254.169.254` 等高危地址）。
  - 新增 6 项 AI 联网与浏览器工具（`web_search`、`fetch_webpage` [SPA 动态页自动切浏览器完整渲染]、`browser_navigate`、`browser_click`、`browser_type`、`browser_read_page`），AI 打开或操作网页时实时推送 SSE `browser_updated` 同步至右侧边栏。
  - 右侧边栏新增 **`[ 文件 | 浏览器 ]`** 切换与顶栏快捷入口，支持地址栏直达、后退/前进/刷新/关闭、直接点击画面按钮与滚轮滚动、底部快捷填字输入、「让 AI 总结此页」、高校常用网站快捷入口以及**一键实时预览当前项目的 `.html` 网页产物**。

### 修复与打磨（Fixed & Polished）
- **全站暗色模式（夜间暖炭）地毯式清零**：修复设置页扫描/小模型卡片、会话底部输入区渐变白块（`.composer-dock`）、消息页思考折叠条（`.telo-trace-toggle`）、关于页快捷键胶囊（`.kbd-pill`）、结构化表格、知识库文件表、管理后台标签、文件页药丸按钮、指令记忆卡片及成员配置中段参数框边框等全部暗色可读性问题。
- **功能与文案细节修复**：修复删除当前激活知识库后偶发 `404 GET /api/knowledge-bases/:id/files` 请求的问题；默认工作指令 `AGENT.md` 与存量设置品牌统一为 `Telo`；知识地图、历史记忆提醒条（同步改为奶油香蕉暖色调）及消息预览冗余 `[Telo Bot]` 前缀全部收口清理；知识库「官方使用说明」4 个操作按钮在 `1280px` 宽屏保持单行整齐展示，空态引导与成员页 `+ 自己建一个` 按钮视觉层次升级。

### 已核验范围（Verified）
- **三账号并行研发与合入**：主号负责全站 QA 修复与合入验收，副号 2 负责 `Telo Bot` 总管与长上下文记忆，副号 3 负责联网检索与右侧边栏浏览器，均采用 `Gemini 4 Neon (XHigh)` 独立工作树开发并已清理回收，默认账号保持主号。
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**33 组**后端集成测试（新增第 32 组 `Telo Bot` 6 项总管工具 + 旧库幂等升级 + 60 轮长历史 + 个人记忆自动注入实测，以及第 33 组 Playwright 真浏览器渲染/点击/读页/SPA 回退/SSRF 拦截实测）及 **6/6** Harness 基准评测全部通过。
- **实机浏览器 E2E 与多轮独立视觉终检**：Playwright 对实机 `http://127.0.0.1:3100` 跑通 **29/29 项**核心流程（`17/17` v0.8.0 新能力专项 + `12/12` 定时/知识库/管理后台深测，**0 控制台报错、0 页面报错、0 失败请求**）；经独立视觉审校多轮覆盖日/夜间全部关键页面确认无严重缺陷；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.7.5] — 2026-12-06（10 大模型预设扫描与提供方默认参数、后台小任务低思考与预测输入重写、微信官方 iLink 真扫码长轮询与 Teamily 式消息删除）

### 新增与重构（Added & Improved）
- **「设置 → 模型与服务商」精简为 10 大快捷扫描预设 + 跟随提供方默认参数**：
  - 去掉 `OpenAI 直连`、`Anthropic 直连` 及右上角冗余的 `+ 订阅与分类器目录` 弹窗，统一收口为 10 个快捷芯片：`DeepSeek`、`月之暗面 Kimi`、`智谱 GLM`、`通义千问 Qwen`、`MiniMax`、`火山方舟`、`阿里百炼`、`OpenRouter`、`SiliconFlow`、`自定义`（点「自定义」清空并聚焦接口地址）。
  - 填地址和 API key 一键扫描出可用模型并自动记录提供方返回的上下文长度与输出上限；主对话默认推理深度升级为 **`跟随提供方默认`**（不强行传思考参数或人为截断上下文，仅在用户主动切换档位时才覆盖）。
- **「后台小任务模型」默认跟随主模型、只列已配 API key 模型、自动低思考提速省额度**：
  - `自动命名会话`、`增强提示词模型`、`新会话默认模型` 及对话模型下拉菜单统一仅列出**实际已配置 API key（或用户自建本地）的服务商模型**，过滤掉未配密钥的默认占位项；后台小任务默认均为 **`跟随默认模型`**（自动命名保留独立 `关闭` 项）。
  - 后端统一由低思考轻任务通道调用（自动按服务商传递 `enable_thinking: false` / `thinking: { type: 'disabled' }` / `reasoning_effort: 'low'`，遇到不支持的兼容接口自动无感回退重试）。
- **重写「预测下一条输入」与优化「增强提示词」（双端同步）**：
  - **预测下一条输入**：空对话、新建/切换/清空会话、简单寒暄、过短或报错回复严格不触发并及时清空残留；仅截用户前 120 字 + **AI 回复末尾** 220 字（抓真实收尾追问），限 32 token 输出 8–18 字自然短句；未配模型时静默留空，不再硬塞固定套话。
  - **增强提示词**：克制润色用户输入框草稿，按需求轻重补齐要点不再强套长模板，并同步补齐到 **「消息」** 输入框工具栏（含「撤销增强」）。
- **「设置 → IM 通信」上线微信官方 iLink 真实扫码绑定与长轮询收发（其他 4 平台暂隐）**：
  - 撤掉原有的假二维码与「我已在手机完成扫码」按钮；新增 `WeChatILinkManager` 直连腾讯官方 iLink Bot 接口（`get_bot_qrcode` 生成真实 ISO 标准可扫二维码 + `get_qrcode_status` 自动识别扫码/确认/过期 + 绑定后自动启动 `getupdates` / `sendmessage` 免公网地址实时长轮询，并在服务重启后自动恢复监听）。
  - 按当前节奏先聚焦跑通微信通道，飞书、钉钉、企业微信与 QQ 在设置页暂行隐藏，待微信通道实测稳定后陆续开放。
- **「消息」左栏补齐 Teamily AI 式对话菜单、标记未读与删除确认弹窗**：
  - 对话行支持右键菜单与悬停 `···` 入口，提供「置顶对话 / 取消置顶」「标记为未读 / 标为已读（未读蓝点，打开自动已读）」与红色「删除对话」（`Telo Bot` 主对话受保护防误删）。
  - 点击「删除对话」弹出居中确认卡（标题「删除对话」、提示「这将永久删除此对话和所有消息。」、灰底「取消」+ 红底胶囊「删除」），确认后永久删除并自动切回可用对话。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**31 组**后端集成测试（含模拟腾讯 iLink 完整 HTTP 扫码→自动确认→长轮询收信→回传 `context_token` 全链路、扫描上下文元数据持久化、低思考与回复末尾预测断言、频道标记未读与删除保护）及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 对实机 `http://127.0.0.1:3100` 跑通 **40/40 项**端到端断言（含直连腾讯官方实时拉取真实微信二维码、`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校复核全部 5 张关键界面截图确认 **0 P0、0 P1**（3 项微小 P2 细节已顺手修完复编）；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.7.4] — 2026-12-06（个人记忆升级为「轻量 LLM 门控 + 结构化提炼」、杜绝能力咨询误记与执行轨迹文案优化）

### 修复与升级（Fixed & Improved）
- **个人记忆提炼由旧正则升级为「防误记门控 + 轻量模型结构化提炼」**：
  - **杜绝把能力咨询和泛泛问答误记进记忆**：新增前置过滤与模型门控判断，遇到「你能提供哪些支持事项 / 功能清单 / 怎么绑定微信 / 概念科普 / 一次性排版要求」等不含用户真实个人事实或拍板决定的对话，直接跳过沉淀，不再误建无关主题页。
  - **真提炼、不照抄原话、不带脏 Markdown**：配置了可用模型（默认优先复用后台轻模型如 `deepseek-flash`）时，调用模型提炼精准标题、客观事实要点、纯文本摘要与精确冲突判断；离线/仿真兜底模式同步收紧为仅匹配明确个人事实、偏好、拍板或硬指标，并彻底清洗 `---`、`##` 等原始 Markdown 碎片。
  - **严格遵循设置内「启用记忆」总开关**：关闭记忆后后台不再自动生成或更新任何记忆页。
  - **统一「记忆」提示口径**：消息与会话底部的提醒条与按钮文案统一由「Wiki 页面 / 查看 Wiki」更新为「记忆 / 查看记忆」。
- **执行轨迹与知识库检索提示文案人话化**（并入本版）：
  - 去掉「默认检索可用知识库（毫秒级轻检）」「运行高校校验脚本（`.py`）」「精准局部改稿」「按需读取技能规范（`SKILL.md`）」等技术口吻，改为「`查阅知识库` · 已参考 N 份知识库资料（具体文件名…）」「`启用技能`」「`自动核验`」「`修改文件`」「`补充确认`」等清晰中文表述，同时兼容历史会话记录的展示。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**30 组**后端集成测试（新增第 30 组回归测试：用真实能力咨询长提示与操作引导提问验证零误记、用个人偏好陈述验证干净提炼与统一「记忆」文案、以及 `memoryEnabled=false` 静默保护）及 **6/6** Harness 基准评测全部通过。
- 本机原有 4 个私人知识库再次核验完整未动。

---

## [v0.7.3] — 2026-12-05（Pi 原生 `/skill:` 技能命令双端全链路打通）

### 新增功能（Added）
- **「消息」与「会话」双端原生 `/skill:<技能名>` 技能命令**：
  - **后端真实规程注入**：对话中显式输入 `/skill:<slug>`（支持英文代号、技能 ID 或中文名，单轮最多组合调用 3 项，严格遵循「设置 → 技能与插件」启停状态——停用技能不会被误触发），自动读取对应 `SKILL.md` 完整执行规程并注入系统提示，同时在执行轨迹中清晰记录「按 `/skill:...` 加载技能「...」规程」。
  - **双端隐藏 `/` 自动联想**：在「消息」与「会话」输入框键入 `/` 或 `/skill:`（亦支持在群聊 `@助手` 后串联输入 `@助手 /skill:`），自动弹出当前已启用的技能列表（含代号、中文名与简介，支持键盘上下选择、`Tab`/`Enter` 填入与 `Esc` 取消），不向工具栏增加任何多余按钮。
  - **富文本技能徽标渲染**：回复正文中出现的 `/skill:...` 与 `/btw` 指令自动渲染为可辨识的语义徽标。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**29 组**后端集成测试（新增双端 `/skill:` 完整规程加载轨迹验证与停用技能屏蔽断言）及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 跑通 **23/23 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校复核全部 3 张截图确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.7.2] — 2026-12-05（精简消息输入框、微信式群聊 `@` 成员名单与 Teamily 式「知识库 | 记忆」隐私切换）

### 调整与优化（Changed）
- **消息输入框全面极简化与微信式群聊 `@` 体验**：
  - 移除「消息」输入框底部多余的 `@ 助手` 与 `/btw 顺便一问` 显性按钮（`/btw` 继续作为隐藏命令行指令静默可用，输入框左侧只保留回形针附件入口）。
  - 对齐微信群聊 `@` 规则：在**多人工作群**中键入 `@` 自动且仅弹出**当前群内已有的助手成员**；在**单人私聊**中键入 `@` 不再弹出全量助手名单；个人隐私记忆页仅在用户显式输入 `@wiki` 或 `@记忆` 时才联想展示，杜绝群聊误露隐私标题。
- **「知识库」左栏升级为 Teamily 式「知识库 | 记忆」顶部隐私切换**：
  - 顶部新增分段胶囊切换 **`[ 知识库 | 记忆 ]`** 与全宽主操作按钮（`+ 新建知识库` / `+ 新建记忆页`）。
  - 默认停留在 **「知识库」** 页签，仅展示知识库文件夹与文档列表，**不暴露任何个人记忆页标题或隐私入口**；需要查看或维护私有记忆与知识地图时，一键切到 **「记忆」** 页签独立浏览。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**28 组**后端集成测试及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 跑通 **27/27 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**，严检私聊 `@` 零弹窗、群聊 `@` 仅出群成员且零泄露记忆标题、默认知识库页签零露出记忆项），经独立视觉审校确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.7.1] — 2026-12-05（微信/Teamily 极简消息列表、单头像/拼格群头像、对话置顶、引用回复与双端 `/btw` 顺便一问）

### 新增功能（Added）
- **「消息」左侧对话列表升级为微信 / Teamily 极简视觉与置顶体系**：
  - 移除原有的「全部 / 私信 / 群聊 / 话题」四项筛选标签，只保留清爽的搜索框与 `+` 建群入口。
  - **头像一眼区分私聊与群聊**：单人私聊采用圆形单头像配右下角小助手徽标；多人工作群采用圆形 **多头像拼格**（2 人并排、3 人三角、4 人及以上 2×2 拼格，直接渲染真实助手形象），群列表副标题无新消息时展示成员名单；聊天顶栏同步统一。
  - **支持任意对话置顶与取消置顶**：悬停对话行右侧可一键点图钉置顶/取消置顶，也支持右键菜单操作；置顶对话（默认置顶 `Telo Bot`，可随时取消）按置顶顺序固定排在顶部，带浅底色、图钉标记与底部分隔线，持久化生效。
- **以 `/btw`（顺便一问）+ 微信式「引用回复」替代原「话题追问」抽屉**：
  - 移除左栏「话题」页签与厚重的右侧话题追问抽屉；任意消息悬停新增轻量 **「引用回复」** 按钮，点击后在输入框上方展示可取消的引用条，发出后在气泡内显示被引用原话并带入 AI 上下文。
  - 在 **「消息」与「会话」** 双端输入框同步上线 **`/btw` 顺便一问**（支持输入 `/` 快捷命令提示或点击快捷按钮）：借当前对话近期上下文快速作答，在输入框上方弹出可复制、可按 `Esc` 或 `×` 关闭的轻量临时答复卡片，**不写入主对话记录、不打断主线任务、不触发文件改动**。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**28 组**后端集成测试（新增置顶排序持久化、取消置顶、引用回复快照留存与 `/api/btw` 双端零污染断言）及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 跑通 **35/35 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校复核全部 4 张关键截图确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.7.0] — 2026-12-05（模型一键扫描发现、后台小任务三项配置与三端共享内联 Markdown 编辑器）

### 新增功能（Added）
- **「设置 → 模型与服务商」升级为一键扫描发现模式**：
  - 顶部新增简洁模型供应商扫描白卡：输入 `接口地址` 与 `API key` 后点击「扫描」，实时探测可用模型列表（支持 OpenAI 兼容与 Anthropic 协议，并自动过滤向量/语音模型），提供常用服务商一键填充标签（DeepSeek、月之暗面 Kimi、智谱 GLM、通义千问 Qwen、OpenRouter、OpenAI 直连、Anthropic 直连、MiniMax 等），勾选所需模型即可一键保存启用。
- **新增「后台小任务模型」三项轻任务配置与交互闭环**：
  - **自动命名会话**：可独立指定轻模型（默认 `deepseek-flash`），新会话发送首条消息后自动提炼短标题，且绝不覆盖用户手动修改过的标题。
  - **预测下一条输入**：独立开关控制；开启后每轮 AI 回复结束自动推测下一条追问，在「消息」与「会话」输入框内以灰字提示并显示 `Tab 填入` 徽标，按 `Tab` 键直接填入。
  - **增强提示词模型**：可独立指定优化提问时使用的轻模型（默认跟随全局默认模型），「增强提示词」按钮自动走该配置。
- **全站文档阅读与 Markdown 编辑全面去弹窗，升级为三端共享的内联编辑工作区（`InlineDocumentWorkspace`）**：
  - **「知识库」**：点击任意文档不再弹出遮罩弹窗，而是右侧直接进入内联文档工作区，顶部带 `← 返回「知识库名」` 面包屑；非只读的 Markdown/文本资料支持「阅读 / 编辑 / 分屏」三态切换与完整 Markdown 格式工具栏（撤销/重做、加粗、斜体、删除线、行内代码、H1/H2/H3、列表/任务列表、引用、代码块、分隔线、表格插入、`Ctrl+S` 保存），保存后自动实时重建知识库检索分块；官方使用说明继续保持安全只读。
  - **「文件」**：点击任意文件直接进入内联阅读与编辑视图，顶部带 `← 返回文件列表`；支持直接修改 Markdown/文本/HTML/JSON/CSV 产物并自动留存历史快照。
  - **右侧边栏文件管理器**：与知识库、文件页复用同一套内联 Markdown 编辑器组件，预览态保留划词评论与 AI 改稿，点击编辑图标即切入紧凑内联工具栏编辑并保存。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**27 组**后端集成测试（新增服务商模型扫描、后台小任务三项持久化、下一条输入预测、自动短标题命名与知识库 Markdown 在线编辑实时重建分块）及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 跑通 **30/30 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校复核全部 6 张关键界面截图确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.6.1] — 2026-12-05（独立「文件」页 6 大交付类、「知识库 + 记忆」双模块回归与官方使用说明内置知识库）

### 新增功能（Added）
- **产物交付独立为「文件」页（对标主流 AI 工作空间与协同云盘分类范式）**：
  - 左侧主导航轨升级为 `消息` · `会话` · `成员` · **`文件`** · **`知识库`** · `定时`（纯图标 + 悬停文字提示）。
  - 「文件」页采用「左侧视角/来源/项目 + 顶部 6 大交付类」双维筛选：左侧支持 `最近` / `全部文件`、`消息产出` / `会话产出` / `我上传的` 及按项目钻取；顶部收拢为 **6 大业务交付类**（**`文档`** [Word/PDF/Markdown/TXT] · **`表格`** [Excel/CSV] · **`演示`** [PPT] · **`网页与代码`** [HTML/JSON/代码] · **`图片`** · **`其他`**）并实时显示数量；行内保留专属彩色文件图标、图片真缩略图、5 列清单与预览/打开下载/定位/带入对话/存入知识库全部操作。
- **「知识库」恢复命名并聚焦「知识库 + 记忆」双模块**：
  - 左侧次级栏只保留 **知识库**（官方指南库、个人库、团队共享库）与 **记忆**（概览知识地图、全部记忆页、冲突待确认、快捷页列表），职责边界聚焦「输入给 AI 的长期依据与沉淀」。
- **内置「官方使用说明」知识库文件夹与文档全文阅读器**：
  - 租户开箱自动预置系统共享知识库 **「官方使用说明」**（纯本地安全存放、带「官方」标识且防误删），首批包含 **4 篇可读可检索的使用说明文档**：《免费领取知识库检索与视觉模型额度指南.md》（含免费推荐模型、官网申请直达链接与 4 步配置说明）、《Telo快速上手指南（消息·会话·成员·文件）.md》、《个人记忆与冲突管理使用说明.md》及《IM助手扫码绑定说明（微信·钉钉·飞书·企微·QQ）.md》。
  - 知识库新增文档全文阅读弹窗（支持点击文件名或「阅读」按钮查看富文本排版、外链直达与表格/代码复制），并在阅读领取指南与「设置 → 知识库检索模型」间支持一键互跳。

### 已核验范围（Verified）
- **编译、集成测试与 Harness 评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、**25 组**后端集成测试（新增 6 大交付类归类、官方使用说明自动初始化、全文读取接口与防删保护）及 **6/6** Harness 基准评测全部通过。
- **浏览器全链路与视觉终检**：Playwright 跑通 **27/27 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.6.0] — 2026-12-05（统一「资料库」与个人 Wiki 知识图谱、Clarity 澄清卡片、彩色文件图标、富文本排版与扫码 IM 重构）

### 新增功能（Added）
- **「知识库」全面升级为统一「资料库」（产物交付 / 知识库 / 个人 Wiki 与记忆图谱）**：
  - **产物交付总库**：自动汇聚「消息」与「会话」中生成及上传的全部文件，支持按「全部产物 / 最近产物 / 消息产物 / 会话产物」与 8 类文件格式筛选，5 列规范清单（名称 / 类型 / 更新人 / 更新时间 / 大小），内置预览、打开/下载、定位所在项目或来源对话、一键带入对话、一键存入指定知识库。
  - **参考知识库 + 免费模型引导**：完整保留原有个人/共享知识库、本地隔离检索与 5 列文件表，顶部新增免费语义检索与视觉解析模型配置引导入口。
  - **个人私有 Wiki 与交互式知识地图（参考 Teamily Wiki 设计）**：
    - 仅本人可见，与每个项目独立的 `handoff` 交接页（右侧面板新增「交接」页签）互补分工。
    - 对话结束后 AI 在后台自动抽取重要决策、口径与背景沉淀为 Wiki 页面，每条事实保留**永久来源对话原话快照**；即使原会话被归档或删除，Wiki 页面依然保留原话与结论并清晰标注「原对话已删除（保留原话快照）」，支持手动移除单条快照。
    - **显性冲突双处确认**：检测到新对话事实与既有 Wiki 条目矛盾时绝不静默覆盖，自动在回复气泡底部展示非阻断单行轻提醒条（点「查看处理」直达），并汇总至「资料库 → 冲突待确认」及目标 Wiki 页顶部，提供 4 项决策按钮（`保留旧版` / `替换为新版` / `合并两者` / `标旧版过时`）。
    - 提供交互式 SVG **概览知识地图**、手动 `+ 新建页面`、标签筛选、版本历史与一键恢复、Markdown 导出、删除，以及在「消息」和「会话」输入框中通过 **`@Wiki:页面标题`** 直接引用注入上下文。
- **对话内交互式 Clarity 澄清卡片**：
  - 后端新增 `ask_clarification` 工具，遇关键前提缺失时暂停执行并在对话流弹出交互卡片（支持单选圆框 / 多选方框、推荐徽标、自定义补充输入框、`跳过，按推荐继续` 与 `确认并继续`），用户提交后无缝恢复当前轮次继续生成。
- **专属彩色文件图标、图片真缩略图与 AI 富文本排版**：
  - 全站（消息附件、资料库产物、右侧文件管理器）启用一眼可辨的专属彩色文件图标：Word（蓝 `W`）、Excel/CSV（绿 `X`/`CSV`）、PPT（橙 `P`）、PDF（红 `PDF`）、Markdown（靛蓝 `M↓`）、HTML（青 `</>`）、图片直接渲染实景缩略图、其他非常用格式统一采用石板灰折角纸标并清晰印出大写后缀（如 `JSON`/`TXT`/`ICS`）。
  - AI 回复正文升级语义化富文本排版（`RichMarkdown`）：自动区分 `/指令`、 `@助手`、`@Wiki:标题`（点击跳转）、`技能「...」`、`[出处：...]`、可点击行内文件标签、外链 `↗` 标识、带「复制表格」按钮的横向可滚动表格及带语言标签与「复制」按钮的代码块。
- **设置中心三项精简与重构**：
  - **「资料库与检索模型」**：新增 `Embedding`（向量）/ `Rerank`（重排）/ `VLM`（视觉解析）三槽位配置，支持填自有 API Key 或一键填入免费云端推荐，内置《免费申请 API Key 步骤指南》与外部申请直达链接及连通性测试。
  - **移除冗余「项目管理」页签**：项目文件与产物交付已由「会话」与「资料库」完整承接，设置侧栏由 8 项精简为 7 项。
  - **重做「IM 通信」为扫码优先的纵向助手列表**：参考极简纵向样式展示 5 大平台（`微信助手` / `钉钉助手` / `飞书助手` / `企业微信助手` / `QQ 助手`），显示名称、`?` 提示、`已绑定`/`未绑定` 状态与右侧「绑定 / 解绑」按钮（已绑定项附紧凑齿轮配置与日志入口）；点击「绑定」弹出居中纯白扫码弹窗，完成扫码即绑定，同时保留手动凭证备用入口。

### 调整优化与修复（Changed & Fixed）
- 左侧主导航栏收窄为极简纯图标样式（悬停显示名称），设置中「技能与插件」启停与安装状态同步实时注入 `Telo Bot` 与所有成员运行时（源自 `v0.5.1` 修复并并入本版）。
- 修复路由挂载顺序确保 `/api/knowledge-bases/models` 不被参数路由拦截；修正大写无点后缀在产物分类器中的归类逻辑。
- 修复首轮视觉审校发现的 8 项细节（操作列右对齐、图片缩略图铺满裁剪、知识地图斜线标签白底描边、扫码弹窗去技术词、澄清卡片宽度与自动滚底、Wiki 标题去重词与省略号截断、4 项冲突按钮统一样式）。

### 已核验范围（Verified）
- **自动化编译、测试与评测**：`npm run typecheck`、全量构建（`shared` + `server` + `web`）、`npm run test`（**24 组**集成测试，新增产物总库与项目交接、个人 Wiki 冲突与删会话原话快照存活、三模型配置、Clarity 暂停/恢复、5 平台扫码 IM 绑定全套用例）与 `npm run eval`（**6/6** Harness 基准评测）全部通过。
- **真实浏览器全链路与双轮视觉终检**：Playwright 跑通 **40/40 项**端到端断言（`1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**），经独立视觉审校复验全部截图确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.5.0] — 2026-12-05（Telo 品牌升级、多 Bot 成员与消息群聊、生产级 Harness 与一源双端架构）

### 新增功能（Added）
- **品牌升级为 `Telo` 与全新双层导航工作台**：
  - 全站更名为 **`Telo`**，启用原创深蓝几何矢量 Logo（`TeloLogo`）与 14 套差异化助手头像，总协调助手定名为 **`Telo Bot`**；底层 SQLite 文件（`data/teachcub.db`）与已有租户/知识库配置完全向后兼容，历史数据零丢失无缝继承。
  - 左侧升级为极简功能导航轨（`消息` / `会话` / `成员` / `知识库` / `定时` / 底部 `后台` + `设置` + 账号），默认首页进入「消息」，与微信/群聊派活习惯一致，同时保留「会话」作为传统项目工作区。
- **「成员」中心：4 个专家团 + 13 位短名可复用助手 + 一句话建助手 + 全量单 Bot 配置页**：
  - 移除旧版「专家·助手」平铺页，升级为包含「现在（实时与近期执行账本）」「助手市场」「新建助手」及「助手列表」的完整成员管理体系。
  - 首批内置 **4 个专家团**——固定链路组（`教研建设团`、`科研攻坚团`）与业务部门岗位组（`院办教务部`、`学工成长部`），覆盖 **13 位短名专职助手**（默认预装 `Telo Bot`、`人培专员`、`教案专员`、`审核员`、`数据分析` 5 位）；跨专家团自动复用同一助手并标注绿标「已有」，绝不重复搭建。
  - 每个专家团配备详情弹窗（「团队帮你做」可点击范例提示词 + 完整「团队成员」名单 + 一键添加并拉群）；每个单个助手均可单独配置头像、名称、岗位标签、职责、背景笔记、执行流程、独立模型、推理强度、额度来源、可见范围、默认工作区、自动质检与步数上限、可委派助手名单、挂载技能、分组工具精准勾选与绑定知识库，并支持「一句话新建助手」。
- **「消息」IM 私信与多 Bot 工作群协作引擎**：
  - 置顶 **`Telo Bot`** 总协调私信：直接交代需求后自动委派最合适的专职助手处理，气泡顶部以可折叠轨迹条展示耗时与委派详情，交付文件以卡片形式直出。
  - 支持单 Bot 私信与多 Bot 工作群：群内输入 `@` 精准路由指定一位或多位助手回复；每条助手回复下方支持「开话题追问」独立续接上下文；每轮协作后自动滚动沉淀「群共享工作摘要」（新拉入助手自动同步上下文）；流式回复中支持直接发送补充指令实时并入当前轮次（基于 `Pi` 原生 `steer`）；经典「会话」页同步支持 `@Bot` 召唤与流中插话。
- **生产级 Agent Harness、Pi 原生 6 文件沙箱工具与高校安全成品导出**：
  - 全面落地生产级 Harness（`apps/server/src/harness.ts`）：包含 `HarnessGuard`（最大步数上限、单轮超时、Token 预算守卫、同工具连续报错 3 次自动防循环熔断、超大工具输出截断）、`transformContext` 超长上下文自动压缩（保留系统提示与近期轮次）、`afterToolCall` 自动质检闭环（写项目文件后按 Bot 配置自动调用高校 Python 校验脚本）、运行账本 `agent_runs` 及独立回归评测脚本 `npm run eval`。
  - 完整去重挂载 **Pi 原生 6 大安全沙箱文件工具**（`ls` / `find` / 分页带行号 `read` / `grep` / `write` / 精准 `edit`）与 `rename`，并新增纯 Node 无外部依赖的 OpenXML 成品导出工具 `export_office_document`（直接生成标准 `.docx` Word 与 `.xlsx` Excel 文件落入项目目录）。
- **一源双端同步发版架构（Web + Desktop `apps/desktop`）**：
  - 新增极薄 Electron 桌面壳 [`apps/desktop/`](apps/desktop/README.md)，与网页端共享 95%+ 前后端与共享契约代码；后端 `GET /api/health` 暴露运行时目标（`web` / `desktop`）与 `capabilities` 能力协商清单，实现网页端与桌面端同版本同步迭代升级。

### 调整优化与修复（Changed & Fixed）
- 修复 `@earendil-works/pi-agent-core` 工具名重复注册引发的尾部 system 声明循环，在工具装配层按工具名去重并优先保留原生工具实现。
- 优化模型服务商解析优先级，避免未填密钥的默认占位配置覆盖已就绪的自定义或本机服务商。
- 统一「消息 / 成员 / 会话」三端浅色侧栏与浮起白卡画布视觉体系，全局提示条调整至左下安全区且切页自动清空、不遮挡标题或弹窗；清零界面中开发术语（原始英文 slug / 原始 `**` 标记）与旧品牌词残留。

### 已核验范围（Verified）
- **自动化编译、后端测试与 Harness 基准评测**：`npm run typecheck`、全量构建、`npm run test`（19 组集成测试，含多 Bot/专家团复用/一句话创建/消息私信委派/群聊 `@Bot` + `.docx` 导出 + 滚动摘要 + 话题追问 + 流中 `steer`）与 `npm run eval`（**6/6 项 Harness 评测全通**：3 次报错防循环熔断、超长上下文自动压缩、总协调自动委派与账本沉淀、写文件后 Python 自动质检闭环、`.docx`/`.xlsx` 二进制导出完整性、一源双端能力协商）全部通过。
- **真实浏览器全链路与三轮视觉终检**：Playwright 跑通 **29/29 项**端到端用例，`1440×900` 与 `1280×800` 双分辨率 **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**；三轮逐图视觉复查确认 **0 P0、0 P1**；再次核验本机知识库原有 4 个私人库完整未动。

---

## [v0.4.0] — 2026-12-04（完整版正式封板）

### 新增功能（Added）
- **多平台 IM 一键接入控制台与入站回调网关**（参考 MIT 协议 `dsh-im` 设计）：
  - 在「设置 → IM 通信」提供 **微信、钉钉、飞书、企业微信、QQ** 5 大渠道卡片，支持一键创建机器人、多机器人并存与启停管理。
  - 支持微信 / QQ 交互式扫码绑定向导、钉钉/飞书/企微应用凭证与出站 Webhook HMAC-SHA256 签名真实推送测试、实时收发与推送日志面板，以及公开入站回调网关 `/api/im/webhook/:botId/:token`（内建飞书 `url_verification` 握手、允许发送者白名单与直连真实 `Pi` 对话回传）。
  - 定时任务新增「推送至 IM」联动，任务执行完成后自动将产出摘要发往已绑定的微信/钉钉/飞书通道。
- **Pi 网页端插件市场与动态受控工具挂载**：
  - 「设置 → 技能与插件」升级为「技能 / 插件市场 / 连接器」三栏视图，首批上架 **6 款已适配纯网页端运行的 Pi 插件**（项目全文搜索、网页正文抓取器、国标 GB/T 7714 学术引文助手、课表与教研日程导出 `.ics`、智能组卷与题库出题器、CSV/Markdown 表格互转器）与 **1 款自定义 HTTP MCP 连接器**，并清晰标注本机键鼠/本地终端类扩展将在桌面封装版开放。
  - 支持一键安装、卸载、开关与自定义参数配置；已安装启用的插件实时动态挂载进 `PiRuntime` 对话工具箱（写文件类插件自动纳入 `beforeToolCall` 权限确认保护，网页抓取内置私有网段拦截防护）。
- **对标成熟 Pi Web 产品的核心 Agent 能力补齐**：
  - 模型协议层补齐原生 Anthropic Messages 流式对接（`@earendil-works/pi-ai/api/anthropic-messages`），支持 OpenAI 兼容与 Anthropic 原生双协议无缝切换。
  - 对话输入框新增回形针一键上传附件（`.md` / `.txt` / `.csv` / `.json` / `.docx` / `.pdf` / 图片自动解析注入）与剪贴板粘贴文件/图片。
  - 新增最新回复「重新生成」、顶栏与 `/export` 一键导出完整 Markdown 纪要、`/compact` 长对话上下文压缩，以及模型异常时的「重试 / 前往配置服务商」快捷恢复条。
- **生产级一键部署套件**：
  - 新增 [`docs/deployment.md`](docs/deployment.md)（涵盖本机启动、Docker Compose 部署、Nginx 反代 SSE 调优、高校统一身份认证与 IM 回调配置）、多阶段 [`Dockerfile`](Dockerfile) 与 [`docker-compose.yml`](docker-compose.yml)，并升级根目录 [`启动TeachCub网页端.bat`](启动TeachCub网页端.bat)。

### 调整优化与修复（Changed & Fixed）
- 统一「设置 → 外观」中「存储」与「电源」的白卡标题层级；精简「添加 AI 服务」卡片文案与 OpenRouter 标识；修正插件市场各分页已安装计数为按当前分页准确统计；补齐 IM 面板「日志」按钮展开态蓝色高亮样式。
- 将全局轻提示（Toast）移至顶栏下方居中安全区并在发送消息时自动清空，彻底避免与顶部标题栏及对话区重叠。

### 已核验范围（Verified）
- **自动化编译与后端集成测试**：`npm run typecheck`、全量构建与 `npm run test` 全部通过（16 组集成测试全覆盖认证、多租户、项目审批、角色校验、知识库隔离、多模态批注回退、管理后台 RBAC、定时任务、存储/缓存、订阅/Jev 分类器、插件热装-实战调用-卸载、多平台 IM 扫码/飞书握手/入站对话/测试推送、对话导出与上下文压缩）。
- **真实浏览器全链路与视觉终检**：Playwright 跑通 **14/14 项**端到端用例（含插件安装后对话实测调用、默认毫秒级知识库自动预检带出处、5 平台 IM 建档/扫码/推送、附件载入、重新生成与导出），`1440×900` 与 `1280×800` **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**；多轮截图视觉复查确认 **0 P0、0 P1**；再次核查本机 WeKnora 原有 4 个私人库完整未动。

---

## [v0.3.0] — 2026-12-04（已验收正式封板）

### 新增功能（Added）
- **设置新增「存储」与「电源」管理**：支持查看和修改本地数据保存路径（重启生效）、真实统计与一键清理临时缓存，以及「保持电脑唤醒」「阻止屏幕休眠」开关（联动浏览器 Screen Wake Lock API）。
- **「添加 AI 服务」三段式目录弹窗**：在「设置 → 模型与服务商」升级为支持关键词筛选的完整服务目录——① **用订阅登录**（OpenAI ChatGPT Plus/Pro、Anthropic Claude Pro/Max、GitHub Copilot、Kimi Code 4 大主流订阅）；② **用 API KEY 连接**（自定义端点 + DeepSeek / 通义千问 / 月之暗面 / 智谱 AI / 火山方舟 / 硅基流动 / MiniMax / OpenAI / Anthropic / Google Gemini / OpenRouter / 校内算力盒子）；③ **分类器**（Jev 结构化分类器，独立标识且不混入对话模型菜单）。
- **知识库「默认毫秒级轻检 + 指定库深查」双模式与本机 WeKnora 物理隔离接通**：未手动勾选知识库时自动对有权限空间库做 `<5ms` 高置信度轻检并开放 Agent 按需查库；手动勾选时严格锁范围走本机 WeKnora 独立隔离租户 `hybrid-search` + 本地切块兜底；已完成本机 WeKnora 独立隔离租户注册与加密配置（与宿主原有 4 个私人库完全物理隔离）。
- **右侧多标签多模态预览、批注评论与「审阅」回退**：
  - 点击项目文件可在右侧面板以多标签同时打开多个文件（自动滚动高亮当前标签，含未处理评论计数与快捷关闭）。
  - 支持 **Markdown / 文本 / DOCX** 划词评论、**图片（PNG/JPG/WebP）** 框选与涂抹标注（带红色编号定位框与轨迹）、以及 **CSV / XLSX 表格**点击单元格评论。
  - 支持跨文件一键 **「打包发给 TeachCub 改稿」**，按文件汇总所有待处理评论直接交给 AI 执行修订（结合写文件权限确认卡），并自动将已发评论标为已处理。
  - 每次覆盖或 AI 改稿前自动落盘改前快照，可在右侧 **「审阅」** 标签中直观查看红绿逐行改动对比，并支持 **「回退到此版本」** 一键恢复。
- **独立管理后台（仅管理员账号可见）**：
  - 左侧底部为 `role === 'admin'` 开放「管理后台」入口，普通教师/学生端自动隐藏入口且后端所有管理接口强校验 `403` 拦截。
  - 提供 5 大治理页签：**用户与角色**（建档、切角色、即时停用并吊销会话、按人授权可用专家范围）、**专家与技能上下架**（全局对普通成员上下架任意专家或技能）、**共享知识库授权**（切换「全体成员可见 / 指定成员可见」白名单）、**模型与配额策略**（默认模型、每日对话条数上限与自定义服务商开关）、以及 **高校统一身份认证（CAS / OAuth2 / OIDC / 钉钉）** 开关与自定义按钮名称配置（开启后登录页立即展示对应校名统一认证入口）。
- **定时任务调度与运行记录**：
  - 正式上线左侧「定时任务」页面（移除 `v0.3` 预告标），支持快捷周期预设（工作日/每周一/每周五/每天/每 30 分钟）与 5 段 Cron 表达式、绑定高校专家/项目目录/知识库、随时启用或暂停。
  - 后端内建周期调度循环，并支持界面一键 **「立即试跑」**，自动留存每次运行的耗时、状态与产出摘要，点击 **「打开完整会话」** 可直接回看完整对话结果。

### 调整优化（Changed）
- 切换到「管理后台」「定时任务」「专家·助手」「知识库」等全局页面时自动收起右侧项目栏，释放完整屏幕宽度。
- 模型路由在匹配当前模型时，优先选择已配置密钥或本机可用的服务商，避免新增服务商后仍误命为空密钥默认项。
- 全局轻提示（Toast）移至顶栏居中安全区，彻底消除对聊天内容、后台统计卡与操作按钮的遮挡；左侧会话列表不再重复显示与标题相同的项目名。

### 已核验范围（Verified）
- **自动化编译与后端集成测试**：`npm run typecheck`、`npm run build`、`npm run test` 全部通过（覆盖多模态预览/批注/快照回退、管理后台 RBAC `403` 防护/账号停用/共享知识库白名单/单点配置、定时任务 CRUD/手动试跑/运行记录）。
- **真实浏览器端到端与两轮视觉复核**：Playwright 跑通 **13/13 项**完整用户链路（Markdown + CSV + PNG 多标签并发打开与三类评论 → 一键打包发给 TeachCub 改稿并审批写盘 → 「审阅」红绿对比与一键回退恢复原文 → 管理后台建账号、切专家开关、开校园单点并验证普通教师 `403` 拦截与登录页校名按钮 → 定时任务新建、立即试跑与运行记录回跳），`1440×900` 与 `1280×800` 双分辨率 **0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词**；经两轮 6 图视觉复查确认 **0 P0 缺陷**；经再次核对本机 WeKnora，原有 4 个私人库一条未动。

---

## [v0.2.0] — 2026-12-04（已验收正式封板）

### 新增功能（Added）
- **12 个高校专家·助手画廊与真实角色规范**：将 12 个高校岗位角色包完整解包迁入 `assets/roles/`，为全部 12 位专家/助手定制专属独立矢量 Logo，采用卡片画廊呈现（名称、简介、3 枚场景标签）；悬停卡片弹出「召唤」按钮，点击直接跳转到新建任务页并自动选中专家徽章、填好开场提示词；点击卡片可查看详情弹窗（含人工停点、核心红线、参考资料与规范全文）。
- **4 个高校离线 Python 校验脚本接入**：打通 `check_plan.py`（人培学时学分校验）、`deck_check.py`（课件逐页校验）、`lesson_check.py`（教案结构校验）、`review_check.py`（评审意见校验）的受控白名单工具 `run_role_validator`，仅限核验当前项目目录内的文件。
- **「设置 → 技能与插件」卡片化管理**：将通用技能（21 项）、工作台插件与连接器统一收纳进设置页，顶部按「技能 / 插件 / 连接器」切换，次行按场景分类筛选，卡片展示独立标识、名称、简介、「规范」查看与实时启用开关。
- **五列知识库与严格隔离的检索治理层**：上线个人/共享知识库列表与标准五列文件表（名称 / 类型 / 更新时间 / 上传者 / 大小），支持上传文件（含 `.docx`/`.md`/`.txt`/`.csv` 解析切块）、快速新建文本条目、对话底栏「知识库 ▾」多选引用带出处回答、以及右侧文件管理器「存入知识库 ▾」（支持新建知识库并一键存入）；服务端前置映射层**硬性隔离宿主原有 4 个私人库（`个人信息`/`工作`/`学习收藏`/`待整理`），绝不暴露、修改或删除**，并在「设置 → 知识库检索」提供外部文档解析服务地址/密钥加密配置与连通性检测。
- **默认 `AGENT.md` 全局指令与双白卡个人记忆**：支持一键恢复预置 `AGENT.md` 全局指令；「设置 → 全局指令与记忆」上线双白卡记忆模块（总开关 + 你主动要求记忆的内容增删），对话中支持识别「请记住：…」并自动在后台提取个人背景偏好，新开会话自动召回生效。

### 调整优化（Changed）
- 精简主侧边栏，将「技能·插件」移入设置内集中管理，主导航聚焦「新建任务 / 定时任务 / 专家·助手 / 知识库」。
- 优化「设置 → 知识库检索」状态提示口径，清晰区分「外部解析服务已启用」与「端口在线但未填密钥，当前使用内建检索」。
- 收紧 Markdown 引用块内标题字号与底边样式，阅读知识库摘录更清爽；提供根目录一键双击启动脚本 `启动TeachCub网页端.bat`。

### 修复问题（Fixed）
- 修复打开技能「规范」弹窗后因详情状态未清空导致窗口卡住无法关闭的 Bug，现支持点击 `×`、点「完成」、按 `Esc` 与点击空白遮罩顺畅关闭。
- 修复全局提示条（Toast）在对话页和列表页遮挡操作按钮的问题，调整为顶栏下方居中安全区展示。
- 修复知识库带出处摘录仅截取首行标题的问题，改为准确提取命中的正文条款内容。

### 已核验范围（Verified）
- **自动化编译与后端测试**：`npm run typecheck`、`npm run build`、`npm run test` 全部通过（涵盖 12 角色加载、21 技能开关、4 个宿主私人库 UUID 硬拦截、知识库上传/存入/检索、专家+知识库带出处对话、真实 Python `check_plan.py` 执行、以及跨会话记忆召回与指令重置）。
- **真实浏览器全流程验收**：Playwright 跑通 17/17 端到端测试（0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词、0 私人库露出），并完成 8 张新页面截图的视觉验收与 P1 瑕疵闭环修复；经再次核对本机 WeKnora，原有 4 个私人库数量与内容一条未动。

---

## [v0.1.0] — 2026-12-04（已验收正式封板）

### 新增功能（Added）
- **独立工程与多租户底座**：在 `Telo` 建立干净的 `MIT` 协议 TypeScript 全栈工程（`packages/shared` + `apps/server` + `apps/web`），使用零配置 SQLite 存储并全表预埋 `tenant_id` / `user_id` 多租户隔离。
- **独立账号认证与校园单点预留**：支持独立账号注册、登录、退出、会话刷新保持及跨用户数据隔离；首次启动自动初始化默认管理员账号（`admin` / `TeachCub2026!`），底层抽象 `AuthProvider` 接口预留高校 CAS / OAuth2 / OIDC 接入能力。
- **浅色三栏高校工作台**：对齐新版 TeachCub 2.0 浅色视觉规范与官方标识，支持左侧可折叠导航、最近会话、全局搜索（`Ctrl+K`）、快捷键折叠（`Ctrl+B` / `Ctrl+\`）、及多页签设置弹窗（常规、模型与服务商、全局指令等）。
- **真实 `Pi` 流式对话与提示词增强**：直接集成 `@earendil-works/pi-agent-core` 与 `@earendil-works/pi-ai`（兼容 DeepSeek 与本机算力盒子 OpenAI 接口），支持 SSE 逐字流式输出、思考过程折叠、随时中止生成、以及发送键旁的「增强提示词 + 撤销增强」。
- **可折叠项目分组与文件预览**：左侧支持新建/重命名/折叠自定义项目分组与项目目录；右侧文件管理器支持新建文本/Markdown 文件、上传本地文件、行内渲染预览、复制、下载与删除，并严格拦截路径越权访问。
- **真实工具执行权限控制**：打通 `Pi` 的 `beforeToolCall` 钩子——「规划」模式自动禁止写文件；「每次询问」模式下触发写文件时流式暂停并在聊天流内弹出中文权限确认卡（展示目标文件与内容预览），点击「同意执行」后真实落盘并自动刷新右侧文件列表，点击「拒绝」则安全拦截。

### 调整优化（Changed）
- 对模型服务商增加本地免密钥识别（`127.0.0.1` / `localhost` 展示「本机免密钥」，不再误报未配置 API Key）。
- 工具调用记录与权限确认卡全量中文化（如 `写入项目文件`），默认隐藏原始技术参数并收纳至「查看原始参数」折叠区。
- 针对未选项目的新对话，首页快捷提示卡自动切换为通用高校教学与科研任务模板。

### 修复问题（Fixed）
- 修复审批通过后已确认卡片倒置在助手最终回复下方的问题，审批结束后自动归入回复上方的工具执行记录条。
- 修复等待用户确认写文件期间，上方工具条同时显示「执行中」的矛盾状态，统一改为「待确认」。
- 修复设置弹窗「模型与服务商」底部卡片在常规高度下边缘裁切的问题，补足底部留白与稳定滚动条。
- 修复全局提示条（Toast）可能遮挡顶栏面包屑或右侧文件工具栏的问题，调整至页面右下角安全区展示。

### 已核验范围（Verified）
- **自动化编译与后端测试**：`npm run typecheck`、`npm run build`、`npm run test` 全部通过（涵盖登录认证、跨用户 404 隔离、项目文件 CRUD、真实 `Pi` 流式与 `beforeToolCall` 同意/拒绝/规划拦截、提示词增强）。
- **真实浏览器全流程验收**：Playwright 跑通 15/15 端到端测试（登录 → 建分组/项目 → 建 Markdown 文件并预览 → 配服务商 → 增强与撤销 → 流式对话触发写文件确认卡 → 同意执行并同步刷新右侧文件列表），`1440×900` 与 `1280×800` 双分辨率 0 控制台报错、0 页面报错、0 失败请求、0 横向溢出、0 禁用品牌词残留，并通过两轮逐图视觉复查。
