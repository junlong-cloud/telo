本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里的 legal 插件
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 改写自 legal-response（模板化回复），从「按模板回复常见法律来函」扩成「起草常见文书」：加了合同、催款函、解除通知、授权委托书、用户协议和隐私政策初稿的写法；删去了诉讼保全通知（litigation hold）、传票回复、保险理赔通知这几类美国常见、本岗位少用的模板，以及模板生命周期管理的段落；保留了「哪些情况不该直接出稿、先找律师」的判断；
- 翻成中文，按中文团队的说话习惯重写，删去了与本岗位无关的段落；
- 原文按美国法写（默认特拉华、纽约、加州等法域），改成不预设法域：先确认适用哪国或地区的法律，补充了中国大陆的常见做法和法条出处，并要求引用前到官方来源核对现行版本，拿不准就明说；
- 原文里「连接合同管理系统（CLM）、CRM、云盘、邮件、日历」的部分，改成从 Mirasim 空间里取材（群聊记录、事项、会话、工作区文件）或由提问的人提供材料；
- 加了几条做事原则：给的是初步意见、不是正式法律意见，重大事项建议找执业律师；按我方立场审；法条写出处、不编；合同和文书只出草稿，不替人签、不替人发。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings.
