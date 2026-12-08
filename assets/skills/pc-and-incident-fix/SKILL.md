---
name: pc-and-incident-fix
label: 电脑与系统故障排查
description: 排查和修复 Windows/本机电脑问题、软件与开发环境报错，以及本地/Web 服务故障：先用只读诊断拿到真实证据（进程、端口、网络/DNS/代理、磁盘、系统日志、环境版本），分清症状和根因，给出最小修复方案（改电脑或杀进程经用户批准后执行），修完必须复验确认恢复。有人说「电脑很卡」「打不开软件」「端口被占用」「连不上网/代理有问题」「报错怎么修」「服务挂了」时用。
---

# 电脑与系统故障排查

目标：不靠猜、不瞎折腾，先拿真证据找到根因，用最小代价修好并亲自复验确认恢复；全程用大白话告诉用户发生了什么、影响什么、准备怎么修。

## 1. 先查真证据（全部走只读诊断，静默免弹窗）

动手修改任何东西之前，先用 `run_local_command` 跑只读排查命令拿到真实状态（Windows 桌面端默认静默执行）：
- **电脑卡顿 / CPU 或内存飙高**：查占用最高的进程（`Get-Process | Sort-Object CPU -Descending | Select-Object -First 15` / `Sort-Object WorkingSet64 -Descending`）和开机自启项。
- **C 盘爆满 / 磁盘异常**：查各盘可用空间（`Get-Volume`）及用户目录大文件夹占用（绝不直接删文件，先列清单给用户看）。
- **端口被占用 / 服务起不来**：查监听端口与对应进程（`Get-NetTCPConnection -LocalPort <端口>` + `Get-Process -Id <PID>` 或 `netstat -ano`）。
- **打不开网页 / 网络或代理异常**：查网卡与 IP（`ipconfig /all`）、DNS 解析（`nslookup`）、连通性（`Test-NetConnection`）、系统代理（`netsh winhttp show proxy` 与环境变量 `HTTP_PROXY`/`HTTPS_PROXY`）。
- **软件 / Python / Node / Git 报错**：查可执行文件路径与版本（`where.exe`、`node -v`、`python --version`、`git --version`）、读具体报错日志末尾关键行。
- **闪退 / 系统报错**：查 Windows 应用程序事件日志最近错误（`Get-WinEvent -LogName Application -MaxEvents 20` 过滤 Error）。

## 2. 分清「症状」和「根因」

- 一次聚焦一个最可能的怀疑，用命令输出证明或排除；把「已查实证据」和「推断」严格分开。
- 示例：「网页打不开」是症状，「系统代理指向已退出的本地 7890 端口导致全部请求被拒」才是根因。

## 3. 最小修复 + 安全授权边界

- **改电脑之前先说人话**：告诉用户「查到的根因是什么 → 打算执行哪条修复动作 → 会有什么影响」。
- **以下动作一律通过 `run_local_command` 触发顶部权限确认卡片，等用户点击「批准」才执行**：结束占用进程（`taskkill`/`Stop-Process`）、刷新 DNS（`ipconfig /flushdns`）、安装或重装依赖（`npm`/`pip`/`winget`）、修改系统配置或清理临时文件。
- **硬禁区**：绝不执行格式化、清理系统目录、关闭安全防护、修改未知注册表项；遇到 Windows 管理员 UAC 弹窗、账号密码或安全验证，立刻停手请用户本人操作。

## 4. 修完必须复验

- 修复命令执行完后，再跑一次对应的只读检查（端口已释放、网址可连通、报错已消失、版本正常）才算完成。
- 最后用 3 句话收尾：**根因是什么 → 做了什么修复 → 复验结果如何**（有长期环境信息如常用代理端口、Python 路径，顺手用 `save_bot_note` 记入背景）。

> 出处：排障方法论改编自 Anthropic `knowledge-work-plugins` / Mirasim `oncall-incident`（Apache License 2.0），结合 Windows/本机电脑与开发环境实战重编。
