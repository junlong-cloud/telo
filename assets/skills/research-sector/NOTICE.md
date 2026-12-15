本技能改编自智谱（Z.ai）开源的 zcode-plugins 仓库里的 write-research 插件（https://github.com/zai-org/zcode-plugins ，Apache License 2.0）；该插件的技能底稿来自 Anthropic 开源的 financial-services 仓库（https://github.com/anthropics/financial-services ，Apache License 2.0）。许可全文见同目录 LICENSE。

2026-11 Mirasim 做了这些修改：
- 合并了 sector-overview（行业综述）、competitive-analysis（竞争格局）、comps-analysis（可比公司）三个技能的要点，翻成中文，加了行业周报的格式；
- 删去 idea-generation（选股思路）和推荐名单、「建议关注」的内容；估值只摆历史位置，不下高估低估结论；
- 取数改成免费来源（见 research-data），删去同花顺、万得接口的内容。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
