---
name: pc-and-incident-fix
label: 电脑与系统故障排查
description: 排查和修复 Windows 本机电脑、软件与开发环境报错及本地服务故障：先只读拿证据定位根因，经确认最小修复并复验恢复。
---

# 电脑与系统故障排查

目标：不靠猜、不瞎折腾，先拿真实证据找到根因，用最小代价修好并亲自复验确认恢复；全程用大白话告诉用户发生了什么、影响什么、准备怎么修。

## 1. 先只读取证（桌面端默认静默执行）
修改任何配置前，先调用 `run_local_command` 跑只读命令拿现场数据：
- **卡顿 / 高占用**：查 CPU/内存前 15 进程（`Get-Process | Sort-Object CPU -Descending | Select-Object -First 15`）。
- **磁盘告急**：查卷空间（`Get-Volume`）及大文件夹占用，绝不直接删文件。
- **端口占用 / 服务起不来**：`Get-NetTCPConnection -LocalPort <端口>` + `Get-Process -Id <PID>`。
- **网络 / 代理异常**：`ipconfig /all`、`nslookup`、`Test-NetConnection`、`netsh winhttp show proxy` 及代理环境变量。
- **软件 / 环境报错**：`where.exe`、`node -v`、`python --version`、`git --version` 与日志末尾报错。
- **闪退 / 系统报错**：`Get-WinEvent -LogName Application -MaxEvents 20` 筛 Error。

## 2. 分清症状与根因
- 严格区分「已查实证据」与「推断」；用命令输出验证假设（例如“打不开网页”是症状，“系统代理指向已退出的 7890 端口”才是根因）。

## 3. 最小修复与安全授权
- **先说人话再动手**：说清「根因 → 拟执行动作 → 影响范围」。
- **修改类命令必须触发确认卡批准**：结束进程、清 DNS、装依赖（`npm`/`pip`/`winget`）、改系统配置或清缓存，一律交由用户点击「批准」后执行。
- **硬禁区**：绝不格式化、删系统目录、关安全防护或改未知注册表；遇到 UAC、账号密码或验证码立刻停手请本人操作。

## 4. 修完必复验
- 执行修复后重跑只读检查确认恢复，最后 3 句话收尾：**根因 → 修复动作 → 复验结果**（长期环境信息顺手记入 `save_bot_note`）。

> 出处：排障方法论改编自 Anthropic `knowledge-work-plugins` / Mirasim `oncall-incident`（Apache-2.0）。
