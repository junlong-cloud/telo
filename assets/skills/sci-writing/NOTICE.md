本技能改编自 K-Dense 开源的 scientific-agent-skills 仓库（https://github.com/K-Dense-AI/scientific-agent-skills ，原名 claude-scientific-skills；MIT License，Copyright (c) 2025 K-Dense Inc.，许可全文见同目录 LICENSE）里的 scientific-writing（科学写作）技能，主要取自它的 references/imrad_structure.md、writing_principles.md 和 citation_styles.md，底稿取自 2026-11-09 的 main 分支（a25cf9ec00）。

2026-11 Mirasim 做了这些修改：
- 把 IMRaD 各部分写什么、写作原则（结论强度跟着设计走、数字带单位和样本量、术语前后一致）翻成中文并大幅精简；
- 原技能围绕本地脚本和证据清单（source manifest、claim registry、哈希绑定）组织，改成直接面向写段落和润色；删去了这些脚本和清单、报告规范（CONSORT 等）选择器、作者署名校验；
- 加了中英文润色的常见问题、改动程度三档（默认中改，对方要轻改或重写就照着来）、改动清单模板，以及 GB/T 7714、APA、IEEE 的正文标注方式；
- 原文的保密、「不得编造」等限制条款改写成做法：数字照作者材料写、缺的留占位、拿不准的标出来请作者确认；AI 使用声明改成交稿前提醒一句；
- 资料改成从 Mirasim 空间里取（群聊、事项、会话、工作区文件），公开资料用网页搜索；删去了原技能末尾「请在论文中引用 Scientific Agent Skills」一节。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
