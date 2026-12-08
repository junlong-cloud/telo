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
| `xlsx` (SheetJS CE) | Apache-2.0 | Spreadsheet parsing & generation |

## Bundled Community Skills (`assets/skills/`)

The original license files are preserved verbatim inside each skill folder under `assets/skills/`:

- **Apache-2.0 Skills (`anthropics/skills`)**: `canvas-design`, `discernment-nudge`, `doc-coauthoring`, `docx`, `frontend-design`, `internal-comms`, `pdf`, `pptx`, `skill-creator`, `theme-factory`, `web-artifacts-builder`, `webapp-testing`, `xlsx`.
- **Apache-2.0 Adapted Engineering Skills (inspired by & adapted from Mira open-source skills)**: `pm-write-spec`, `review-code`, `review-security`, `review-acceptance`, `pc-and-incident-fix`, `code-engineering`.
- **MIT Skills (`obra/superpowers`)**: `brainstorming`, `systematic-debugging`, `verification-before-completion`, `writing-plans` — Copyright (c) 2025 Jesse Vincent.
- **MIT Skills (`mattpocock`)**: `grill-me`, `teach`, `to-questionnaire` — Copyright (c) 2026 Matt Pocock.
- **MIT Skill (`humanizer-chinese`)**: `humanizer-chinese` — Copyright (c) 2025 Siqi Chen.
- **Telo Original Domain Skills (Apache-2.0)**: `bid-rfp-breakdown`, `bid-proposal-drafting`, `bid-disqualification-audit`, `contract-risk-review`, `finance-bookkeeping-reconcile`, `finance-tax-budget-reminder`, `course-syllabus-handout`, `quiz-grading-review`, plus built-in higher-education role packs under `assets/roles/`.

If you believe any attribution notice is missing or inaccurate, please open an issue or pull request and we will promptly update it.
