本技能改编自 K-Dense 开源的 scientific-agent-skills 仓库（https://github.com/K-Dense-AI/scientific-agent-skills ，原名 claude-scientific-skills；MIT License，Copyright (c) 2025 K-Dense Inc.，许可全文见同目录 LICENSE）里三个技能中关于回复审稿意见的部分，底稿取自 2026-11-09 的 main 分支（a25cf9ec00）：venue-templates 的 references/reviewer_expectations.md（先查回复规则、按性质区分意见、回应模板、不同意时给证据）、scientific-writing 的「Revision and peer review」一节（逐条记录、分类、写明改了什么和在哪）、peer-review 的意见结构（位置、内容、依据、为什么要紧、要做什么）。

2026-11 Mirasim 做了这些修改：
- 底稿没有单独的回审稿技能，以上三处合并改写成作者回审稿的完整流程，翻成中文；
- 加了意见编号和分类表、工作底稿表格（意见 / 回应 / 修改位置 / 状态）、英文回复信和中文期刊「修改说明」模板、礼貌用语、不同意时的写法，以及会议 rebuttal 有字数限制时的压缩做法；
- 删去了 peer-review 里审稿人一侧的授权、利益冲突、保密校验和本地脚本；原文的限制性条款改写成做法或删去；
- 资料改成从 Mirasim 空间里取（群聊、事项、会话、工作区文件），公开资料用网页搜索；删去了原技能末尾「请在论文中引用 Scientific Agent Skills」一节。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
