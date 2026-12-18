# Telo 品牌与视觉设计规范（DESIGN.md）

> 生效日期：2026-12-05 · 适用版本：Telo v0.7+（`TeachCub-Web`）
> 已拍板方向：**`M4-A2` 纯平胖圆三角饭团小猩猩主标** + **主题 3 · 奶油香蕉 × 温润纸白（日/夜间双模式）** + **14 位小猩猩家族可拼装体系**。

---

## 1. 官方主标与 IP 基因（`M4-A2`）

- **主形象**：微倾 `6.5°`、圆润三角饭团体型、对称饱满圆耳（`r=15`）、纯白饱满软 T 韵味大脸、极简无嘴、两颗竖胶囊眼。
- **官方品牌配色**：
  - 主标底色渐变：`#FCE068` → `#EEBC2F`（奶油香蕉黄）
  - 猩猩毛色与眼睛：`#181513`（暖炭黑）
  - 面部留白：`#FFFFFF`（纯白）
- **圆角与缩放**：统一采用 `viewBox="0 0 160 160"` 配合 `rx="38"`（约 `24%` 圆角矩形）裁切；在 `16px–24px`（浏览器页签 / 侧栏 / `@提及`）与 `48px–64px`（登录页 / 空态）下均保持 3 色纯平清晰度，禁止叠加拟物阴影、多余嘴部或细碎描边。
- **矢量归档**：`docs/brand/assets/telo-logo-m4a2-banana.svg`（主标）、`telo-logo-m4a2-mono.svg`（单色版）、`apps/web/public/telo-logo.svg`（站点图标）。

---

## 2. 主题色板：奶油香蕉 × 温润纸白（Light / Dark）

### 日间模式（默认，`:root`）
| 角色 | CSS 变量 | 色值 | 用途 |
|---|---|---|---|
| 主画布 | `--ds-bg-primary` | `#FCFBF8` | 对话主区、内容画布（微暖纸白，久看不刺眼） |
| 导航轨 / 侧栏 | `--ds-bg-rail` / `--ds-bg-sidebar` | `#EFEBE1` / `#F4F1E8` | 最左功能轨与二级列表底色 |
| 抬升卡片 / 输入框 | `--ds-raised` / `--ds-bg-composer` | `#FFFFFF` | 悬浮卡片、弹窗、聊天输入盒 |
| 主文字 | `--ds-text-primary` | `#1C1917` | 标题、正文、重点数字 |
| 次文字 / 弱文字 | `--ds-text-muted` / `--ds-text-faint` | `#655D54` / `#988F84` | 摘要、时间戳、占位提示 |
| 主交互按钮 | `--brand` / `--brand-ink` | `#1C1917` / `#FCFBF8` | 发送、保存、主 CTA（高对比稳重，避免黄底白字） |
| 品牌高亮与选中底 | `--telo-banana` / `--brand-soft` | `#F2C238` / `#FEF4D1` | 导航选中态、频道激活态、轻徽章底色 |
| 品牌强调文字 | `--brand-text` | `#8C6106` | 链接、激活态文字、轻标签文字（WCAG AA 合规） |

### 夜间模式（`html[data-theme="dark"]`）
| 角色 | CSS 变量 | 色值 | 用途 |
|---|---|---|---|
| 主画布 | `--ds-bg-primary` | `#141210` | 深暖炭主画布 |
| 导航轨 / 侧栏 | `--ds-bg-rail` / `--ds-bg-sidebar` | `#191613` / `#1D1A16` | 左侧功能轨与列表底色 |
| 抬升卡片 / 输入框 | `--ds-raised` / `--ds-bg-composer` | `#23201C` | 卡片、弹窗、输入盒 |
| 主文字 / 次文字 | `--ds-text-primary` / `--ds-text-muted` | `#F6F2EB` / `#B0A69B` | 柔暖米白文字，避免纯白眩光 |
| 主交互按钮 | `--brand` / `--brand-ink` | `#F5C742` / `#171411` | 夜间奶油香蕉亮色主按钮 + 暖炭黑字 |
| 选中态底 / 强调字 | `--brand-soft` / `--brand-text` | `rgba(245,199,66,0.16)` / `#FAD566` | 活跃菜单、标签与高亮边框 |

---

## 3. 字体、字号与微动效

- **字体栈**：
  - 无衬线正文：`Outfit`, `Plus Jakarta Sans`, `PingFang SC`, `Noto Sans SC`, `Microsoft YaHei UI`, system-ui, sans-serif
  - 等宽信息：`JetBrains Mono`, `Cascadia Code`, ui-monospace, Consolas, monospace
- **字号阶梯**：页面标题 `20–22px (700)` · 卡片/模块标题 `15–16px (650)` · 正文对话 `14px (1.6)`（支持设置 `13 / 14 / 15px`）· 侧栏与按钮 `13px (550)` · 元信息 `11.5–12px`。
- **微动效与动态小猩猩规范（灵动伙伴档）**：
  - 通用过渡：`140ms–200ms cubic-bezier(0.22, 1, 0.36, 1)`，克制不拖沓。
  - **三级动态分级**：
    - `static`（默认，0 帧开销）：历史消息气泡、未运行频道行、群聊拼图、`@提及` 菜单、微信头像预览与助手市场小卡片。
    - `alive`（实时状态驱动、不抢点击）：活跃对话顶栏、流式回复气泡、委派子助手、导航轨主标与启动页；采用 48 节点闭环眼形平滑插值、12ms 交错自然眨眼与 8 种 AI 工作态（`idle` / `listening` / `thinking` / `working` / `speaking` / `success` / `error` / `sleeping`）。
    - `interactive`（大号互动舞台）：登录页（密码聚焦礼貌闭眼）、新建会话空态、成员新建/换装预览（换帽/换色/保存即时反馈）与「应用与更新」页；支持眼神→头→双耳→头饰多层次跟随惯性、轻点、摸头笑+淡腮红、戳耳单眨、三连击晕眩与空格起跳。
  - 性能与无障碍：全站共享单一 `requestAnimationFrame` 时钟，离屏与后台标签自动停帧，小尺寸（`<100px`）节流至 30fps；严格尊重 `prefers-reduced-motion: reduce`，自动锁死稳定代表帧。

---

## 4. 14 位内置小猩猩家族与可拼装规则

所有内置与自定义 Bot 均以 `M4-A2` 为母版，由 5 个维度组合为 `BotAvatarConfig`（`shape / palette / expr / acc / prop`）：
- **5 种体型**：`classic`（经典微斜）、`upright`（端庄正坐）、`chubby`（左歪团子）、`tall`（锐气修长）、`bigear`（大耳机灵）
- **14 组高对比套色**：均采用深饱和毛色 + 纯白大脸 + 柔和浅底，确保缩至 `20–28px` 依旧清晰。
- **6 种眼神**：`pills`、`wink`、`happy`、`focused`、`dots`、`look`（统一无嘴，守住极简基因）。
- **10 种头饰/领结**：`none`、`glasses`、`specs`、`gradcap`、`crown`、`headphones`、`beret`、`goggles`、`hairtuft`、`tie`（全部避让 `r=15` 圆耳零碰撞）。
- **14 种右下角前景小道具**：`none`、`shield`、`book`、`slides`、`star`、`chart`、`magnifier`、`flask`、`pen`、`doc`、`mic`、`note`、`spark`、`briefcase`（居中在安全区 `(124,128)`，圆角零裁切）。

| 内置角色 | `avatarStyle` | 配方（体型 / 套色 / 表情 / 头饰 / 道具） |
|---|---|---|
| Telo Bot | `bot-blue` | `classic` / `brand`（奶油香蕉官方本尊） / `pills` / `none` / `none` |
| 人培专员 | `shield-indigo` | `upright` / `indigo` / `focused` / `tie` / `shield` |
| 教案专员 | `book-teal` | `chubby` / `teal` / `happy` / `hairtuft` / `book` |
| 课件专员 | `slide-violet` | `classic` / `violet` / `wink` / `beret` / `slides` |
| 审核员 | `star-amber` | `upright` / `caramel` / `focused` / `crown` / `star` |
| 数据分析 | `chart-orange` | `tall` / `slateorange` / `pills` / `specs` / `chart` |
| 文献检索 | `search-lime` | `tall` / `moss` / `wink` / `none` / `magnifier` |
| 课题申报 | `flask-cyan` | `tall` / `cyan` / `look` / `goggles` / `flask` |
| 写作润色 | `pen-coral` | `classic` / `crimson` / `pills` / `glasses` / `pen` |
| 公文秘书 | `doc-emerald` | `upright` / `forest` / `focused` / `none` / `doc` |
| 发言撰稿 | `mic-rose` | `bigear` / `plum` / `happy` / `headphones` / `mic` |
| 会议纪要 | `note-slate` | `bigear` / `slate` / `dots` / `none` / `note` |
| 学习导师 | `grad-sky` | `chubby` / `sky` / `dots` / `gradcap` / `spark` |
| 就业顾问 | `brief-pink` | `upright` / `berry` / `pills` / `tie` / `briefcase` |

### 新建自定义 Bot 自动匹配
用户输入一句话描述职责时，前后端共用 `@teachcub/shared` 的 `synthesizeBotAvatarFromText()`：先按高频高校/办公关键词精准匹配对应小猩猩配方，未命中关键词时按文本稳定哈希分配不重复的组合，且随时可在助手详情页手动自由换装。
