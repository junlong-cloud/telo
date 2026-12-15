本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 small-business 插件的 grant-rfp-writer（SKILL.md 及 reference/go_no_go.md、drafting.md、org_profile.md、gotchas.md）
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE），底稿取自 2026-11-09 的 main 分支（e050c2ec85）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，改写成中国的政府项目申报、补贴和资质认定申请：先拿当年通知和配套办法，逐条核条件（满足 / 差一点能补 / 今年不够），再按指南提纲和评审要点写申报书；
- 原文「只用真实的业绩、人员、成果和财务数据，缺了就标出来问」改写成每个数字写数据来源、口头数字标「待核实」、缺的材料用【待补】标记，并要求申报书、可研报告、系统填报和附件里的数字一致；
- 原文「尽早注册投标平台」「中标后的报告义务」改写成国内的申报系统账号、逐级推荐的时间表，以及立项后的任务书、资金台账、中期检查和验收提醒；
- 举例引用了《高新技术企业认定管理办法》（国科发火〔2016〕32 号）和《优质中小企业梯度培育管理暂行办法》，写明条件以当年通知和现行文本为准；
- 原文按美国写的 SAM.gov、Grants.gov、基金会目录等来源压缩成「海外 grant」一节，补了欧盟 Funding & Tenders Portal；
- 原文里连接 Drive、M365、DocuSign、日历、Trello 的部分，改成从 Mirasim 空间和工作区取材，节点建成空间里的事项，材料写在工作区 `申报/<年度>-<项目简称>/`；预算和财务口径的数字交给财务核；
- 删去了原文的受众判断、外来内容处理、租户确认、可视化页面输出等通用规则，原文里的限制性说法改写成做法。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
