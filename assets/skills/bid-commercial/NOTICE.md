本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 small-business 插件的 grant-rfp-writer（reference/org_profile.md 里登记信息、证照有效期提醒，reference/drafting.md 里表格和附件逐项对照的部分）和 proposal-builder（报价表逐行列清的部分）
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE），底稿取自 2026-11-09 的 main 分支（e050c2ec85）。

2026-11 Mirasim 做了这些修改：
- 底稿只取了「证照会过期、要提前盯」「每份附件都要对上要求」这几条思路，其余按中国投标的商务标和资格文件重新写：材料清单表、有效期和主体一致性核对、投标函和授权委托书等按招标文件格式填写、承诺函底子、商务偏离表、报价表一致性检查、业绩表和人员表；
- 列了国内常见的资格材料和查询渠道（信用中国、中国政府采购网），引用了《政府采购法》第二十二条和中小企业声明函的格式出处（财库〔2020〕46 号）；
- 海外部分把原文的 SAM.gov、UEI 等登记信息改成 RFP 商务部分常要的材料清单（cover letter、公司简介、references、证书、保险、注册信息）；
- 报价金额交给财务、合同条款的意见交给法务，这里只管表格格式、唯一性和前后一致；
- 原文里连接 Drive、M365、DocuSign 的部分，改成从工作区的公司资料库取材，材料清单和商务文件写在工作区 `投标/<项目>/商务标/`；删去了原文的通用规则，限制性说法改写成做法。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
