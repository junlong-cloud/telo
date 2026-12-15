本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 finance 插件的 variance-analysis 技能，以及 journal-entry-prep 技能里的常见错误清单
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文小团队的情况重写，把差异分析和逐笔查可疑交易合成一个技能；
- 原文里「连接 ERP、数据仓库、BI 取总账数据」的部分，改成从对方给的 Excel/CSV、银行流水、发票文件和工作区里的账本取数；
- 删去了预测准确度、汇率影响、按收入规模分档的门槛这类大公司内容，门槛改成先问管账的人、没定过用一个写明的默认值；
- 加了小团队常见的可疑情况（重复付款、新收款方、拆单、忘了停的订阅、发票抬头不对、该回的钱没回）；
- 加了几条做事原则（每个数字能追到来源、对不上的列出来不硬凑、不改原始账目文件、写清口径、报税付款只出草稿和提醒）。

2026-11-09：按「员工不预置规矩」把限制性的句子（原「不做的」一节等）改写成默认做法。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
