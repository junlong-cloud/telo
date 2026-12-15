本技能的流程部分改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 small-business 插件的 payroll-prep 技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中国的工资制度重写；删去美国的工时和加班规则、Gusto 和 QuickBooks Payroll 的接口调用；
- 保留了「先定计薪周期和名单」「异常逐条列给对方定、不替人补数」「和上期比变动大的逐个说明」「对方确认后才发」这几个做法；
- 新写了中国的部分：月计薪天数 21.75、《劳动法》第四十四条的加班费、病假工资下限、社保公积金个人部分、个税累计预扣法和预扣率表、工资条只发本人、银行代发清单、给管账的人的汇总；社保基数和比例写成按当地当年标准现查。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
