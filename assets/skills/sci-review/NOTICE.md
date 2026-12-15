本技能改编自 K-Dense 开源的 scientific-agent-skills 仓库（https://github.com/K-Dense-AI/scientific-agent-skills ，原名 claude-scientific-skills；MIT License，Copyright (c) 2025 K-Dense Inc.，许可全文见同目录 LICENSE）里的 literature-review（文献综述）技能，底稿取自 2026-11-09 的 main 分支（a25cf9ec00）。

2026-11 Mirasim 做了这些修改：
- 把原技能的七个阶段（定范围、检索、筛选、摘录与质量评估、归纳、核对引用、出文档）精简成中文的定范围 → 检索式 → 筛选摘录 → 分主题归纳 → 写空白 → 结构 → 交付；
- 加了知网专业检索、Web of Science、PubMed 的检索式示例，以及学位论文和开题报告常用的「国外研究现状 → 国内研究现状 → 研究述评」结构；
- 原技能偏医学系统综述（PRISMA、RoB 2、GRADE 等偏倚和证据分级工具），改成默认叙述性综述，对方要系统综述再按 PRISMA 2020 记筛选流程；删去了偏倚评估工具细节、parallel-cli 检索、AI 示意图生成和 PDF 生成脚本；
- 单篇文献的检索和核对交给同一员工的 sci-literature 技能；资料改成从 Mirasim 空间里取（群聊、事项、会话、工作区文件），公开资料用网页搜索；
- 原文里的限制性条款改写成做法；删去了原技能末尾「请在论文中引用 Scientific Agent Skills」一节。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
