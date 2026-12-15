本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里的 legal 插件
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 合并改写自 legal-risk-assessment（风险评估）和 brief（法务简报）两个技能：保留影响乘可能性的分级和找外部律师的判断，取 brief 里的「专题研究」和「突发事件简报」两种用法；删去了依赖邮件、日历、CLM、CRM 的每日简报，以及风险登记表和挑选律所时的多样性等细项；
- 翻成中文，按中文团队的说话习惯重写，删去了与本岗位无关的段落；
- 原文按美国法写（默认特拉华、纽约、加州等法域），改成不预设法域：先确认适用哪国或地区的法律，补充了中国大陆的常见做法和法条出处，并要求引用前到官方来源核对现行版本，拿不准就明说；
- 原文里「连接合同管理系统（CLM）、CRM、云盘、邮件、日历」的部分，改成从 Mirasim 空间里取材（群聊记录、事项、会话、工作区文件）或由提问的人提供材料；
- 加了几条做事原则：给的是初步意见、不是正式法律意见，重大事项建议找执业律师；按我方立场审；法条写出处、不编；合同和文书只出草稿，不替人签、不替人发。

2026-11-09：按「员工不预置规矩」把限制性的句子（原「不做的」一节等）改写成默认做法。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
