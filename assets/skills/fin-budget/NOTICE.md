本技能「差异拆解和差异说明」部分改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 finance 插件的 variance-analysis 技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文小团队的情况重写，删去面向大公司财务分析团队的内容（瀑布图方法、预测准确率统计、按上市公司报表科目的拆法）；
- 保留并改写了几种拆差异的方法（量和价、人头、费用类别）、写说明的阈值和先后、差异说明的写法；把「好的说明」的检查清单改成正面写的做法；
- 新写了编预算一节（假设页、月度页、汇总页，人工按单位社保公积金比例算，比例现查），和收支表、月结技能用同一套口径；
- 加了调预算另存一版、对方定阈值、敏感明细只放文件这几条做法。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
