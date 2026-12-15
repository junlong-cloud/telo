本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 engineering 插件 incident-response 技能的复盘（postmortem）部分
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，把复盘单独成一个技能，扩成「收材料 → 时间线 → 原因 → 为什么没早发现 → 改进项 → 写出来」；
- 原因分成触发、根因、放大三层，保留「五个为什么」并给了例子；加了「为什么没早发现、为什么花了这么久」一节，以及发现用时、恢复用时的算法；
- 改进项按「防止再发生、更早发现、更快恢复」三类来想，汇总进工作区 `运维/改进项.md` 跟进；
- 原文的 blameless 写成「对事不对人」的具体写法；
- 原文里从监控、事故管理、聊天工具自动取数的部分，改成从工作区的处理记录、出事话题的聊天、监控截图和发布记录取材；复盘放在工作区 `运维/复盘/`，草稿发回出事的话题请当事人补充。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
