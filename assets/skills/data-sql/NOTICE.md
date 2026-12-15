本技能改编自 Anthropic 开源的 knowledge-work-plugins 仓库里 data 插件的 write-query 和 sql-queries 两个技能
（https://github.com/anthropics/knowledge-work-plugins ，Apache License 2.0，许可全文见同目录 LICENSE）。

2026-11 Mirasim 做了这些修改：
- 翻成中文，按中文团队的说话习惯重写，两个技能合成一个；原文按数据库分开的长篇方言手册，压成一张日期写法对照表，加了国内常用的 ClickHouse、Hive / Spark；
- 原文里「连接数据仓库后自动查表结构、直接执行」的部分，改为：有连接时只自己跑只读查询，增删改、建表、按量收费的大查询先给人看、等确认；没有连接就把 SQL 交给对方去跑；数据在文件里时可以用 DuckDB 或 sqlite3 直接写 SQL；
- 加了几个常见的错（整数相除、NOT IN 遇到 NULL、BETWEEN 漏掉最后一天、MySQL 的 ||），以及「账号密码不写进笔记、文件和聊天」这条做事原则。

---
Adapted for Telo (Apache-2.0): condensed SKILL.md to <=1,800 chars with references/ split and Telo native tool mappings (pptx-studio.ts / run_project_script).
