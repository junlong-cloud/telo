本技能改编自智谱（Z.ai）开源的 zcode-plugins 仓库里的 write-research 插件（https://github.com/zai-org/zcode-plugins ，Apache License 2.0）；该插件的技能底稿来自 Anthropic 开源的 financial-services 仓库（https://github.com/anthropics/financial-services ，Apache License 2.0）。许可全文见同目录 LICENSE。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按 A 股覆盖名单的晨报重写，取数改成巨潮公告 + 东方财富估值 + 网页搜索（见 research-data）；
- 删去原文的交易建议（Trade Ideas，做多 / 做空）和评级、目标价的重申；
- 加了覆盖名单记在笔记里、非交易日的处理和做成员工定时任务的说明。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
