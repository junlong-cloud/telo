# Third-Party Notices & Attributions

Telo is licensed under the **Apache License 2.0** (see [`LICENSE`](./LICENSE)).
This project builds upon and bundles selected open-source libraries and skills from the community. Each third-party component remains under its respective license:

## Core Runtime & Frameworks

| Component | License | Attribution / Notes |
| --- | --- | --- |
| `@earendil-works/pi-agent-core` & `@earendil-works/pi-ai` | MIT | Agent execution loop & multi-provider LLM abstraction |
| `Electron` & `Chromium` | MIT / BSD | Desktop shell (`apps/desktop`) |
| `React`, `Vite`, `Express`, `lucide-react` | MIT | Web workbench UI & API server |
| `unpdf`, `word-extractor`, `qrcode` | MIT | Document extraction & QR rendering |
| `docx`, `exceljs` | MIT | Professional `.docx` & `.xlsx` document generation |
| `xlsx` (SheetJS CE) | Apache-2.0 | Spreadsheet parsing & generation |
| `Monkee Core` algorithms (`zxzin/monkee-core`) | MIT | Copyright (c) 2026 zxzin and Monkee Core contributors — Adapted 48-knot eye morphing, gaze inertia & shared rAF clock math for Telo's original M4-A2 ape avatar (character silhouette & branding remain 100% Telo original) |

## Bundled Community Skills (`assets/skills/`)

The original license files are preserved verbatim inside each skill folder under `assets/skills/`:

- **Apache-2.0 Skills (`anthropics/skills`, adapted & localized to pure Chinese)**: `docx`, `frontend-design`, `pdf`, `pptx`, `xlsx`.
- **Apache-2.0 Knowledge-Work Skills (adapted from `anthropics/knowledge-work-plugins` via Mirasim Chinese editions, condensed to `<=1,800` chars with `references/` split for Telo)**: `pm-write-spec`, `pm-prioritize`, `pm-synthesize-feedback`, `review-code`, `review-tests`, `review-security`, `review-acceptance`, `oncall-postmortem`, `pc-and-incident-fix`, `code-engineering`, `data-check`, `data-sql`, `bid-commercial`, `bid-grant`, `legal-triage-nda`, `legal-draft`, `legal-compliance-check`, `legal-risk-assessment`, `fin-budget`, `fin-forecast`, `fin-check-anomalies`, `fin-statements`, `fin-month-close`, `hr-hiring`, `hr-interview`, `hr-offer-onboarding`, `hr-payroll`, `hr-performance`, `hr-policy`, `admin-purchase`.
- **Apache-2.0 Research Skills (adapted from `zai-org/zcode-plugins` & `anthropics/financial-services` via Mirasim editions)**: `research-sector`, `research-morning-note`.
- **Apache-2.0 Original Mirasim Skills (adapted for Telo native runtime & `pptx-studio.ts`)**: `legal-research`, `ppt-outline`, `ppt-data-slide`, `admin-assets`, `admin-notice-event`, `trans-glossary`, `trans-localize`, `trans-review` (plus reference enrichments absorbed from `course-quiz`, `course-grade`, `data-explore`).
- **MIT Scientific Skills (`K-Dense-AI/scientific-agent-skills` — Copyright (c) 2025 K-Dense Inc., adapted & condensed for Telo)**: `sci-literature`, `sci-review`, `sci-writing`, `sci-rebuttal` (and `sci-journal`, original Telo Chinese rewrite under Apache-2.0 referencing K-Dense venue verification practices).
- **MIT Skills (`obra/superpowers`, localized)**: `verification-before-completion` — Copyright (c) 2025 Jesse Vincent.
- **MIT Skills (`mattpocock`, localized)**: `grill-me`, `to-questionnaire` — Copyright (c) 2026 Matt Pocock.
- **MIT Skill (`humanizer-chinese`)**: `humanizer-chinese` — Copyright (c) 2025 Siqi Chen.
- **Telo Original Domain Skills (Apache-2.0)**: `bid-rfp-breakdown`, `bid-proposal-drafting`, `bid-disqualification-audit`, `contract-risk-review`, `finance-bookkeeping-reconcile`, `finance-tax-budget-reminder`, `course-syllabus-handout`, `quiz-grading-review`, plus built-in higher-education role packs under `assets/roles/`.

If you believe any attribution notice is missing or inaccurate, please open an issue or pull request and we will promptly update it.
