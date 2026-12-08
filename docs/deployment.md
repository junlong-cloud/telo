# Telo（原 TeachCub）单机、桌面端与高校部署手册（v0.5.0）

本文档面向单机试用、教研室小团队部署以及高校私有化机房上线场景。

---

## 一、单机一键启动（Windows / macOS / Linux）

### Windows 快速启动
1. 安装 Node.js 22+（内置 SQLite 与 Fetch，无需安装额外数据库）。
2. 双击仓库根目录的 `启动TeachCub网页端.bat`（保留原文件名以兼容现有快捷方式；自动校验构建产物、在 `http://127.0.0.1:3100` 启动 Telo 服务并打开浏览器）。
3. 首次启动会自动初始化默认管理员账号：**`admin` / `admin123`**，登录后请及时在「后台 → 用户与角色」新增个人账号或修改密码；已有旧版 `data/teachcub.db` 数据将无缝继承，无需迁移。

### 命令行构建与运行
```bash
npm install
npm run build
HOST=0.0.0.0 PORT=3100 npm run start
```

---

## 二、环境变量与数据存储

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 监听地址；局域网或服务器部署设为 `0.0.0.0` |
| `PORT` | `3100` | 服务端口 |
| `TEACHCUB_DATA_DIR` | `./data` | 数据库（`teachcub.db`）、上传文件、加密主密钥（`.master-key`）与缓存根目录；也可在「设置 → 外观 → 存储」在线更改路径 |
| `DEEPSEEK_API_KEY` | 空 | 可选，预填充新用户的默认 DeepSeek 密钥 |
| `WEKNORA_BASE_URL` | `http://127.0.0.1:8080` | 可选，本机或校内文档解析检索服务地址 |
| `WEKNORA_API_KEY` | 空 | 可选，独立隔离租户的文档解析服务 API Key（优先读加密库配置） |

> **重要备份提示**：迁移或定时备份只需完整保留 `TEACHCUB_DATA_DIR` 目录（包含 `teachcub.db`、`uploads/` 与 `.master-key`），严禁将其提交到 Git 仓库。

---

## 三、Docker 容器化部署

仓库根目录已提供多阶段构建 `Dockerfile` 与 `docker-compose.yml`：

```bash
docker compose up -d --build
```

默认将容器内 `/app/data` 持久化挂载到宿主机 `./data`，并对外映射 `3100` 端口。若需直连宿主机运行的文档解析服务，在 `docker-compose.yml` 中将 `WEKNORA_BASE_URL` 指向 `http://host.docker.internal:8080` 即可。

---

## 四、Nginx + HTTPS 反向代理（含 SSE 流式对话必备配置）

高校正式上线建议在公网或校园网入口前置 Nginx 并启用 HTTPS（注意必须关闭代理缓冲以保障流式逐字输出）：

```nginx
server {
    listen 443 ssl http2;
    server_name teachcub.university.edu.cn;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

    client_max_body_size 30m;

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 保障 Pi 流式 SSE 与长任务工具确认不超时、不缓冲
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 600s;
        chunked_transfer_encoding on;
    }
}
```

---

## 五、高校统一身份认证与多平台 IM 回调接入

1. **高校统一身份认证（CAS / OAuth2 / OIDC / 钉钉免登）**：
   - 使用管理员账号进入左侧 **「管理后台 → 高校统一身份认证」**，开启通道开关，填入学校认证中心地址、Client ID、密钥（服务端加密保存）及登录按钮校名。
   - 开启后登录页自动展示对应校名认证入口，同时保留管理员本机账号兜底通道。
2. **多平台 IM 通信（微信 / 钉钉 / 飞书 / 企业微信 / QQ）**：
   - 进入 **「设置 → IM 通信」**，选择对应平台一键接入（支持扫码绑定或填入 AppID/Secret/Webhook）。
   - 将机器人卡片中生成的 **入站回调地址**（`https://<域名>/api/im/webhook/<botId>/<token>`）填入飞书事件订阅 / 钉钉机器人回调 / 企业微信或微信桥接网关；飞书 `url_verification` 握手挑战已由后端自动应答。
3. **本机文档解析服务物理隔离原则**：
   - 建议在文档解析服务中为 TeachCub 单独注册独立租户空间并生成专属 API Key 填入「设置 → 知识库检索」，实现租户级物理隔离，确保完全不访问个人已有私人库。

---

## 六、一源双端同步发版（网页端 + 桌面端 `apps/desktop`）

Telo 采用与现代 Agent 工作台一致的 **Single-Codebase Dual-End** 架构：网页端与桌面端共享 `packages/shared`、`apps/server` 与 `apps/web` 同一套前后端代码，桌面端由极薄的 `apps/desktop` Electron 壳承载：

1. **同一套业务代码同步升级**：每次在主仓迭代功能并执行 `npm run build` 后，网页端容器镜像与桌面端安装包自动包含完全一致的界面、多 Bot 调度、Harness 护栏与插件能力。
2. **运行时能力协商**：后端在 `GET /api/health` 中通过 `TELO_RUNTIME_TARGET`（`web` 或 `desktop`）返回 `capabilities` 清单；网页端默认运行安全沙箱工具，桌面端额外解锁本地工作目录挂载、系统级原生弹窗与后续本机扩展。
3. **本机试跑与打包桌面端**（详见 [`apps/desktop/README.md`](../apps/desktop/README.md)）：
   ```bash
   # 先构建共享前后端产物
   npm run build
   # 安装桌面壳依赖并启动 Telo Desktop
   cd apps/desktop
   npm install
   npm start
   ```

---

## 七、安全与合规检查清单

- 首次上线后立即修改默认 `admin` 密码或新建专属管理员账号。
- 全库业务表均按 `tenant_id` 与 `user_id` 强隔离；非管理员访问 `/api/admin/*` 均硬拦截返回 `403`。
- 项目文件读写严格限制在当前项目目录内，拦截路径穿越；网页抓取插件内置私网/回环地址 SSRF 防护。
- 所有模型 API Key、订阅凭证、IM 密钥、文档解析密钥与 SSO Secret 均使用 AES-256-GCM 加密落盘，接口响应仅返回脱敏掩码。
