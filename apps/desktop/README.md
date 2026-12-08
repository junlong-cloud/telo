# Telo Desktop（v0.11.0 一源双端桌面客户端）

`apps/desktop` 基于 **Electron 40.10.2**（内建 **Node 24.15.0 + 原生 `node:sqlite`**），与 Web 端共享同一 Monorepo 代码库并同步版本号升级，打包后老师无需额外安装 Node.js、Docker 或外部知识库，双击安装配置大模型即可开箱使用。

## 核心能力
- **零外部依赖内嵌服务与混合向量知识库**：启动后自动在本地空闲端口拉起内嵌 `apps/server` 与 `apps/web`，数据独立存放于 `%APPDATA%\Telo\data`，内建 SQLite 混合向量/重排/视觉知识库（兼容公网 API 与校内免密钥算力盒子）。
- **本机文件夹直连与原生 Office 打开**：新建项目可直接选择电脑上的课程/科研文件夹挂载，双向同步目录文件、AI 直接读写改稿并自动保留版本快照，支持一键调用本机 WPS / Office 打开或在资源管理器定位；删除项目绝不删除本机原文件夹。
- **原生丝滑侧边栏浏览器**：桌面端保留项目 `.html` 同源实时预览与标注改稿，外部网页升级为原生 Electron `<webview partition="persist:telo-browser">` 多标签浏览与持久登录态。
- **双连接模式随时切换**：默认本机私密运行，也可在「设置 → 常规设置 → 桌面端与连接模式」填写学校团队服务器地址（或通过环境变量 `TELO_REMOTE_SERVER_URL`），重启即可直连团队空间。

## 打包与验收命令
```bash
# 1. 在仓库根目录编译共享层、服务端与前端
npm run build

# 2. 生成品牌多尺寸图标、封装精简运行环境并打包 Windows 安装包
npm --workspace=@telo/desktop run dist:win
# 产出：
# - apps/desktop/release/Telo-Setup-0.11.0.exe（Windows NSIS 安装程序）
# - apps/desktop/release/win-unpacked/Telo.exe（绿色解压版）

# 3. 无头冷启动冒烟验收（校验内置服务、desktop 能力、预加载桥与首屏渲染）
Telo.exe --smoke-test
```
