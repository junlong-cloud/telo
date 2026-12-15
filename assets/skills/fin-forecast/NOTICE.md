本技能「现金流预测」部分改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 small-business 插件的 cash-flow-snapshot 技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文小团队的情况重写；原文里连接 QuickBooks、Xero、Stripe 等系统取数的部分，改成从银行流水、账本和对方给的表格取数；
- 保留了按各客户历史回款快慢推迟应收、回款记录少时放宽区间、标出最低点和点名风险这几个做法，30/60/90 天之外加了默认的 13 周按周排法，区间改成保守、中间、乐观三个数；
- 差钱时给的办法（先催哪几笔、和谁商量晚付）改写成给对方挑，催款只出草稿；
- 新写了三年财务模型一节（假设页、三张表、三种情景、打平时间和融资额、敏感性），原文没有这部分。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
