本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 finance 插件的 close-management 技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文小团队的情况重写：原文按 T+1 到 T+5 排的五天结账日历和多人分工，改成一个人也能走完的七步顺序；
- 原文里「连接 ERP、数据仓库、BI 取总账数据」的部分，改成从对方给的 Excel/CSV、银行流水、发票文件和工作区里的账本取数；
- 删去了锁定总账期间、合并抵销、税务计提、股权变动、每日结账站会等大公司内容；
- 加了月底前的催材料清单、收尾清单（没对上的、缺的、要拍板的、下个月要付的款和要报的税）、存档和结过的月份不再悄悄改的做法；报税日期改成上网查当地税务机关公布的申报日历；
- 加了几条做事原则（每个数字能追到来源、对不上的列出来不硬凑、不改原始账目文件、写清口径、报税付款只出草稿和提醒）。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
