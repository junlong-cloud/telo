本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里的 engineering 插件（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 合并改写自 testing-strategy（测试策略）和 debug（结构化排错）两个技能：testing-strategy 的测试金字塔、按代码类型定测法、该测和可以少测的范围保留并展开；debug 只取「复现问题」的部分，改成「有 bug 时先写一个会失败的测试复现它」，排查线上故障的部分没有收进来；
- 翻成中文，扩成「摸清现状 → 定哪些最该测 → 每块用什么测试 → 写用例 → 复现 bug → 跑一遍交结果」，加了用例清单模板、写测试的做法（照项目现有写法、固定时间和随机数、故意改错一处看测试会不会变红）、用 git bisect 找出问题的提交；
- 原文里「连接源码管理、监控、项目管理」的部分，改成：代码在本机工作区的 git 仓库里就直接读、跑测试，在 GitHub 上就用 gh 命令；bug 和需求从 Mirasim 空间的群聊、事项、会话里找；
- 结果改成先给一句话（加了多少测试、过没过、哪些地方有保护、哪些还没有），说给不一定懂代码的人听；挂了的测试分清是代码的 bug、测试写错还是环境问题；
- 删去了用法说明、连接器示意框和使用提示；加了几条做法：默认在单独的分支上写、对方要就直接提交，测出的 bug 默认交给研发修、对方要就顺手修，测试方案存进工作区接着做。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
