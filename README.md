<p align="center">
  <img src="apps/desktop/build/icon.png" alt="Telo Logo" width="84" height="84" />
</p>

<h1 align="center">Telo</h1>

<p align="center">
  <strong>认准目标，把事办成。</strong><br/>
  开源多智能体 AI 工作伙伴平台 — 一源双端（Web 多用户工作台 + Windows 桌面端）
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" alt="License: Apache-2.0" /></a>
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg" alt="Node.js >= 22" />
  <img src="https://img.shields.io/badge/Electron-40-47848F.svg" alt="Electron 40" />
  <a href="https://github.com/junlong-cloud/telo/releases/latest"><img src="https://img.shields.io/badge/Release-v0.18.0-f5c842.svg" alt="Release v0.18.0" /></a>
</p>

---

**Telo**（源自希腊语 *Telos*，「目标与终局」）是一款面向**高校师生、教研团队与知识工作者**的多助手协同 AI 工作台。它基于 MIT 协议的 `Pi` 执行循环（`@earendil-works/pi-agent-core` / `pi-ai`）从零自研，一套代码同时支撑 **浏览器多用户部署（Docker / 校内服务器）** 与 **开箱即用的 Electron 桌面客户端**。

不同于传统单窗口聊天框，Telo 采用 **「消息 · 会话 · 成员 · 文件 · 知识库 · 定时」** 工作流：一位总管助手 **`Telo Bot`** 统筹拆解任务，自动拉起专职助手或专家团接力完成文档、表格、演示文稿、招投标、合同法务、财务对账、课程设计与代码研发，并把每一步产出沉淀为可溯源的本地文件与长期记忆。

---

## 界面预览

| 消息协同与实时工作状态条 | 成员市场与 9 大专家团 | 独立任务会话与步骤折叠 |
| :---: | :---: | :---: |
| ![消息协同](docs/screenshots/01-messages.png) | ![成员市场](docs/screenshots/02-members-market.png) | ![任务会话](docs/screenshots/03-sessions.png) |

---

## 核心特性

### 1. 17 位内置专职助手 + 9 套专家团（支持自定义与一句话新建）
- **总管调度与并行协作**：`Telo Bot` 轻装专注编排，统一接活、动态启用所需专家、支持无依赖任务并行扇出与有依赖任务按序接力，并内置单轮同专家熔断、既有成品复用短路、二进制校验分流与 `doneMeans` 真验收门；全项目共享口径卡（`project-context.md`）与对话附件自动透传，专家遇阻时澄清卡与权限确认卡自动回传主窗口。
- **开箱即用主力助手**：文档助手、表格助手、演示助手（支持 16:9 逐页预览与导出 `.pptx`）、网页助手、调研助手、审核助手、教研专家（课程大纲/讲义/组卷/批改）、科研专家、成长顾问、**产品研发**。
- **助手市场双口径扩展**（按需一键添加，不挤占左栏）：**标书助手**（拆招标/对位写标/废标终检）、**法务**（高/中/低风险合同审查与替换条款）、**财务**（脚本精准记账对账 + 联动定时任务设报税/经费关账提醒）、**人事行政**（招聘/薪酬绩效/制度/采购资产行政）、**情报员**（零预设技能轻量追踪增量变化）、**翻译**（术语表/本地化/审校），以及 **9 套专家团**（含「商务合规与招投标团」「教研课程建设团」「产品研发与数字工具团」「后台运转专家团」等）。
- **轻量模型极致提效脚手架与真能力治理**：**73 项**纯中文三层渐进技能按岗位精准收敛与自动预注入（支持 `read_skill_reference` 按需精读配套模板与范例）；全新双栏「成员详情页」内置 `它的会话` 近期卡片条、单一轻量化 `职责` 框、**7 组内置工具 + 「未选技能」三态治理开关**（默认开启/按需加载/禁用）、MCP 范围控制、统一三栏 `笔记`（`做过的 | 学到的 | 背景`）与「重置默认（保留笔记与自选模型）」。
- **动态小猩猩形象引擎**：零依赖 48 节点矢量眼形插值与全站分级动效（`static / alive / interactive`），登录页眼神追随与密码礼貌闭眼、执行期 8 状态反馈、完工笑眼庆祝与换装互动反馈（完整遵循 `prefers-reduced-motion`）。

### 2. 静默脚本沙箱 + 专业级 Office 三件套引擎与「站内看清、点哪改哪」
- 内置 `run_project_script` 静默计算沙箱：直接复用内嵌 Node.js 与离线 **`xlsx` / `exceljs` / `docx`** 三套办公库（零外装开箱即可跑统计、清洗、核对与批量生成专业文档表格），并自动探测本机 Python，严格剥离环境变量密钥与危险系统调用。
- 原生专业导出：**Word（`.docx` 封面/目录/页眉页码/自适应真表格/本地插图与真实红头母版套版）**、**Excel（`.xlsx` 多 Sheet/真实公式与缓存预计算/异常标红）**、**PPT（`.pptx` 10 套视觉版式含指标卡/条形图/时间线/四象限矩阵与版式密度自检）** 与离线单文件 HTML；回答正文可点击文件名直达右侧预览，结尾自动附带「本轮产出文件」独立卡片（预览 / 下载 / 打开文件夹）。
- **全格式站内预览与零等待微调**：Excel 支持多表切换、公式栏与双击单元格无损直改（自动重算同表公式合计并留存改前快照）；PDF 支持原生站内视图与纯文本切换；PPT 支持一键换主题配色、调页序、删页与双击快速改字；Word 支持语义目录阅读与悬停「改这一段」触发专职助手无损 XML 局部改写。

### 3. 零阻力交互、后台不断流与平价模型提速
- **拖文件即懂 & 少打断**：消息与会话均支持整区拖拽上传并自动同步至项目工作区，按文件类型浮出 3 枚「快捷开工」意图胶囊；默认自动写入文件并支持「本会话记住并放行」减少连环确认弹窗。
- **后台不断流 & 中途可插话**：服务端 `BackgroundRunManager` 脱离页面连接托管执行（单用户 3 路并发 + 自动排队），切页/切频道返回无缝续播；中途「引导」可递归穿透至正在干活的专职助手，总管独立委派默认自动并行与温上下文返工显著提速。

### 4. 卡片网格混合向量知识库、极简记忆与精准溯源
- 全宽卡片网格知识库总览 + 文档详情页，基于 Node.js 原生 `node:sqlite` + FTS5 内建混合检索（关键词 + Embedding 语义向量 + 可选 Rerank + 扫描件 PDF 视觉模型识别），支持公网 API 与校内免密钥本地算力盒子；极简「设置 → 个人记忆」支持按当前话题相关度召回与 1 跳扩展。
- 完整支持 `.pdf`（含中文文字与扫描件）、`.docx`/`.doc`、`.xlsx`/`.xls`、`.pptx`、`.csv`/`.txt`/`.md`/`.html` 全格式解析；支持连续章节无重叠精读（`read_knowledge_base_file`），回答底部附可点击「参考来源」芯片，点击直达右侧原文高亮段落，并自动过滤低相关噪声文档。

### 5. MCP 连接器中心、高速联网与 IM 通道
- **多实例 MCP 连接器中心**：兼容 JSON-RPC 2.0（HTTP / SSE），内置精选预置与 `mcpServers` JSON 一键导入，全员助手默认继承。
- **免浏览器高速联网**：接入博查 / Tavily 连接器时自动优先直连，未接入时无缝回退免费多引擎路由与 GBK/GB18030 防乱码提取。
- **无 Cron 可视化定时任务**：支持单次/每天/仅工作日/每周/每月/每年与有效期日历，任务结果自动推送到「消息」窗口。
- **微信等 IM 扫码接入**：手机端发消息派活、查知识库并接收执行汇报。

### 6. 一源双端：Windows 桌面端专属能力
- **本机免登直进、托盘后台与系统通知**：本机桌面端打开免登录直进工作台（主动退出后提供一键重进），默认关闭窗口最小化到系统托盘，任务完工、澄清拍板或权限确认自动弹出系统通知并点击直达对应对话。
- **本机目录直连与双向同步**：把电脑里的任意项目文件夹直接挂载为 Telo 项目（删项目绝不删原文件），一键调用本机 WPS / Office 打开。
- **三级安全本机终端（仅桌面端）**：只读系统/网络/Git 诊断与项目内构建测试静默执行；装包、杀进程、改配置弹出确认卡批准后执行；高危破坏与窃密命令永久拦截。
- **应用内静默原地自动更新**：默认连接本仓库 GitHub Releases，也可在「设置 → 应用与更新」切换校内镜像或局域网共享目录，一键下载校验并静默升级重启，保留全部本地数据。

---

## 快速开始

### 方式一：直接安装 Windows 桌面端（推荐）

前往 [**Releases 页面**](https://github.com/junlong-cloud/telo/releases/latest) 下载最新的 `Telo-Setup-x.y.z.exe` 双击安装即可（内嵌 Node.js 24、SQLite 与离线 `xlsx / exceljs / docx`，无需安装任何运行环境）。

首次打开支持本机个人模式开箱使用，内置默认管理员账号：`admin` / `admin123`（可在设置中修改或注册新账号）。在 **「设置 → 模型」** 中填入任意 OpenAI 兼容 / Anthropic / DeepSeek / 通义千问 / 硅基流动等模型密钥即可开始使用。

### 方式二：源码启动 Web 工作台

环境要求：`Node.js >= 22`、`npm >= 10`（可选 `Python >= 3.10`）。

```bash
git clone https://github.com/junlong-cloud/telo.git
cd telo
npm install

# 开发模式（前端 Vite :5173 + 后端 API :3100）
npm run dev

# 或生产单端口模式（构建后统一访问 http://127.0.0.1:3100）
npm run build
npm start
```

### 方式三：Docker 一键部署（适合团队 / 校内服务器）

```bash
docker compose up -d --build
# 默认监听 http://localhost:3100，数据持久化在挂载卷中
```

### 打包 Windows 桌面安装包

```bash
npm run build
npm --workspace=@telo/desktop run dist:win
```

---

## 仓库目录结构

```text
telo/
├── packages/shared/       # 前后端共享类型定义、小猩猩头像体系与 SSE 协议
├── apps/server/           # Node.js 服务端（SQLite、Pi Agent Harness、混合向量 KB、MCP、沙箱、定时任务）
├── apps/web/              # React + Vite 前端工作台（浅/深色双主题、消息/会话/成员/文件/知识库/定时）
├── apps/desktop/          # Electron 桌面壳（本机目录挂载、原生浏览器、应用内自动更新）
├── assets/
│   ├── skills/            # 73 项内置纯中文三层渐进技能包（含规范参考与完整开源归属）
│   ├── roles/             # 11 套高校核心领域作业规程与校验脚本
│   └── prompts/           # 预置全局与编排指令模板
├── docs/                  # 架构说明、部署手册与界面截图
├── CHANGELOG.md           # 版本更新日志
├── THIRD_PARTY_NOTICES.md # 第三方开源组件与技能许可归属
└── LICENSE                # Apache License 2.0
```

---

## 外部服务与密钥流向说明

Telo 是本地优先、支持自带密钥（BYOK）与内网部署的工作台，所有密钥均在本地 SQLite 中通过 AES-256-GCM 加密存储（`secretBox`），**不会上传至任何未配置的第三方服务器**：

- **大模型推理密钥**（`DEEPSEEK_API_KEY` 或用户在「设置 → 模型与服务商」填入的各服务商 API Key）：仅在对话、知识库检索模型或提示词增强请求时，直接发往用户显式配置的对应服务商 `baseUrl`（支持云端 HTTPS、本机 `http://127.0.0.1` 或校内局域网算力盒）；服务端沙箱脚本与本机终端执行环境会主动剥离此类密钥变量，避免被命令输出带出。
- **可选外部知识库文档解析密钥**（`WEKNORA_API_KEY` 或管理员在「设置 → 知识库引擎」填写的密钥）：默认不启用（使用内建 SQLite FTS5 + 向量混合检索）；仅在管理员显式启用并填写外部引擎地址后，通过 `X-API-Key` 发往该指定引擎地址。修改外部引擎地址与连通性测试仅限管理员操作，切换目标主机时若未重新填入密钥会自动清空旧密钥，防止凭证串发。
- **IM 通道与 MCP 连接器凭证**：仅发往对应 IM 平台或用户手动添加的 MCP Server 端点；不会出现在错误响应或运行日志中。

---

## 测试与质量评测

```bash
npm run typecheck   # 全仓 TypeScript 严格检查
npm test            # 39 套服务端与桌面端集成测试（含能力治理、活动笔记、安全权限与性能回归）
npm run eval        # 14 项 Agent Harness 离线确定性评测（防死循环、防假交付、73 技能、并行委派与 Office 三件套）
npm run test:e2e    # 14 项 Playwright 双主题多视口端到端回归门禁
```

---

## 开源协议与致谢

本项目基于 **[Apache License 2.0](./LICENSE)** 协议开源。

核心执行循环基于 MIT 协议的 [`pi-agent-core` / `pi-ai`](https://github.com/badlogic/pi-mono)，内置社区技能的完整许可与原作者归属详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。欢迎通过 Issue 与 Pull Request 一起完善 Telo！
