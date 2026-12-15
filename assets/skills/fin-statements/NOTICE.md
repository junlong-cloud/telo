本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 finance 插件的 financial-statements 技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文小团队的情况重写；
- 原文里「连接 ERP、数据仓库、BI 取总账数据」的部分，改成从对方给的 Excel/CSV、银行流水、发票文件和工作区里的账本取数；
- 删去美国准则和美国上市公司的内容（US GAAP、ASC 条目），不预设会计准则：先问是简单收支账还是按会计准则记，按准则的出草稿交会计确认；
- 加了小团队用的月度收支表（各账户期初期末、现金还能撑几个月），按准则的三张表改成中国准则的报表项目，格式以会计以前出的表或准则模板为准；
- 删去了美国上市公司报表列报要求、非 GAAP 指标、合并报表抵销等内容；
- 加了几条做事原则（每个数字能追到来源、对不上的列出来不硬凑、不改原始账目文件、写清口径、报税付款只出草稿和提醒）。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
