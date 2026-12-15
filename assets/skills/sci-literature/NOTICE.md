本技能改编自 K-Dense 开源的 scientific-agent-skills 仓库（https://github.com/K-Dense-AI/scientific-agent-skills ，原名 claude-scientific-skills；MIT License，Copyright (c) 2025 K-Dense Inc.，许可全文见同目录 LICENSE）里的 citation-management（引用管理）和 paper-lookup（论文检索）两个技能，底稿取自 2026-11-09 的 main 分支（a25cf9ec00）。

2026-11 Mirasim 做了这些修改：
- 合并改写 citation-management 的「检索 → 取元数据 → 核对」流程和 paper-lookup 里各库的公开接口地址，翻成中文，按中文团队的说话习惯重写；
- 原技能靠随附的 Python 脚本（search_openalex.py、validate_citations.py 等）检索和校验 BibTeX，改成直接打开 DOI 页、Crossref、Semantic Scholar、arXiv、知网摘要页核对，本技能没有带脚本；
- 加了中文文献来源（知网、万方、维普）、核对结果三档（已核实 / 部分核实 / 未核实）和常见对不上的情形，以及核一整份参考文献表的步骤；
- 引用格式从 BibTeX 字段规范改成 GB/T 7714—2015、APA 第 7 版、IEEE 三种，默认中文用 GB/T 7714、英文用 APA，对方要别的就换；
- 删去了 API 密钥、环境变量和脚本依赖的说明；资料改成从 Mirasim 空间里取（群聊、事项、会话、工作区文件，如 PDF 和 Zotero 导出的 .bib），公开资料用网页搜索；
- 原文里的限制性条款改写成核对步骤；删去了原技能末尾「请在论文中引用 Scientific Agent Skills」一节。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
