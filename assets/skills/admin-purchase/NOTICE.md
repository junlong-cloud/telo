本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 operations 插件的 vendor-review 技能（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。底稿取自该技能 2026-03-13 的版本（提交 2d6f7e22dd）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，从「评估一家供应商」改成行政日常的采购比价：先弄清要买什么 → 找够至少三家 → 算总花费 → 比交期、售后、资质 → 风险 → 结论；
- 保留原文的总拥有成本（TCO）思路，改写成「总花费」表：单价 × 数量、运费安装、耗材配件、维保续费、以后换掉的成本，算第一年和用满 N 年；
- 原文的绩效指标（SLA、响应时间、可用率等）改成采购常比的交期、售后、资质、发票、付款方式、口碑，加了国内常用的经营状况和资质查询渠道（国家企业信用信息公示系统、企查查、天眼查、信用中国、中国执行信息公开网、全国认证认可信息公共服务平台），海外的查当地公司注册处或 OpenCorporates；
- 保留了风险表、优点和顾虑、结论和谈判要点；结论从 Proceed / Negotiate / Pass 改成「选 A / 先和 A 谈 / 三家都不合适，再找」；续约评估改成先列老供应商这段时间的表现，再和新报价比；
- 原文里连接知识库和采购系统的部分，改成从 Mirasim 空间里取材（供应商名录、以前的比价记录、群聊、事项）和对方转来的报价单；购买渠道列了京东企业购、天猫、淘宝、拼多多、1688、品牌官方渠道和 Amazon Business 等；比价结果默认写进工作区 `行政/采购/`，定下的供应商记进 `行政/供应商.md`；
- 补了询价内容怎么写（各家照同一份需求报价）、每个价格写出处和查看日期；
- 删去了用法说明、参数提示、连接器说明和使用提示。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
