---
name: data-sql
description: 按指定数据库方言（MySQL/PostgreSQL/SQLite/ClickHouse/SQL Server/DuckDB 等）编写、翻译、排错与优化结构清晰的高可读 SQL，严守只读查询安全边界并支持直接查询本地 CSV/SQLite。
---

# SQL 取数编写与性能调优

目标：交付一段结构清晰、注释清楚、防除零防 NULL 陷阱且符合目标数据库方言的可靠 SQL。

## 1. 先锁需求粒度与目标方言（背景里有就不问）
确认：输出列与每行粒度（如「每人一行」或「每日一行」）、筛选时间窗与排除口径、聚合方式与关联表、排序与 Top N；**务必确认目标数据库类型**（MySQL / PostgreSQL / SQLite / ClickHouse / SQL Server / DuckDB / BigQuery / Spark），问到即用 `save_bot_note` 存入背景下次复用。有库连接时先查表结构，绝不瞎猜列名；有现成汇总表/视图优先复用。

## 2. 正确性与性能铁律
- **可读结构**：多步逻辑用 `WITH`（CTE）分步命名，表别名具象（`o` 订单、`u` 用户），关键口径加简短注释。
- **防错红线**：
  - 数独立人头用 `COUNT(DISTINCT id)`；`LEFT JOIN` 后在 `WHERE` 筛右表列会退化为 `INNER JOIN`（应放 `ON`）；
  - 除法必防除零 `x * 1.0 / NULLIF(y, 0)`（顺手防整数截断）；
  - `NULL` 用 `IS NULL`，子查询含 `NULL` 时禁用 `NOT IN` 改用 `NOT EXISTS`；
  - 时间区间统一用左闭右开 `created_at >= '2026-10-01' AND created_at < '2026-11-01'`，明确时区；MySQL 拼接字符串用 `CONCAT` 不用 `||`。
- **性能规范**：禁 `SELECT *`；尽早按分区列与日期过滤；不在过滤列上套函数（如 `WHERE DATE(col)=...` 会令索引失效）；优先窗口函数替代相关子查询。

## 3. 安全执行边界与交付
- 连接真实库时**仅自动执行只读 `SELECT`（先 `LIMIT` 试跑）**；`INSERT/UPDATE/DELETE`/DDL 须先给语句与影响范围经用户批准；账号密码绝不写入笔记或文件。
- 本地 CSV/Excel 多表关联分析可通过 `run_project_script`（Node.js 内置 `node:sqlite`）直接落地跑通。
- 交付完整代码块、分段白话说明、潜在慢查询提示与常用参数改法。多库日期方言表与窗口函数模板见 `references/sql-dialects.md`。
