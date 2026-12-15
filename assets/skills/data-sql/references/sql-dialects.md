# 主流数据库 SQL 方言对照与常用模板

## 各数据库日期函数速查（`d` 为日期列）
| 数据库 | 截断至当月 1 号 | 加 7 天 | 两日期差（天） |
| :--- | :--- | :--- | :--- |
| PostgreSQL | `DATE_TRUNC('month', d)` | `d + INTERVAL '7 days'` | `end_d - start_d` |
| MySQL | `DATE_FORMAT(d, '%Y-%m-01')` | `DATE_ADD(d, INTERVAL 7 DAY)` | `DATEDIFF(end_d, start_d)` |
| SQLite | `strftime('%Y-%m-01', d)` | `date(d, '+7 days')` | `julianday(end_d) - julianday(start_d)` |
| ClickHouse | `toStartOfMonth(d)` | `d + INTERVAL 7 DAY` | `dateDiff('day', start_d, end_d)` |
| SQL Server | `DATEFROMPARTS(YEAR(d), MONTH(d), 1)` | `DATEADD(day, 7, d)` | `DATEDIFF(day, start_d, end_d)` |
| DuckDB | `DATE_TRUNC('month', d)` | `d + INTERVAL 7 DAY` | `DATE_DIFF('day', start_d, end_d)` |
| BigQuery | `DATE_TRUNC(d, MONTH)` | `DATE_ADD(d, INTERVAL 7 DAY)` | `DATE_DIFF(end_d, start_d, DAY)` |
| Hive / Spark | `TRUNC(d, 'MM')` | `DATE_ADD(d, 7)` | `DATEDIFF(end_d, start_d)` |

## 常用窗口分析模板
```sql
-- 1. 取每个对象最新一条记录
WITH ranked AS (
  SELECT user_id, status, updated_at,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY updated_at DESC) AS rn
  FROM user_status
)
SELECT user_id, status, updated_at FROM ranked WHERE rn = 1;

-- 2. 月度环比 + 防除零与整数截断
SELECT month, revenue,
       LAG(revenue) OVER (ORDER BY month) AS prev_revenue,
       revenue * 1.0 / NULLIF(LAG(revenue) OVER (ORDER BY month), 0) - 1 AS mom_rate
FROM monthly_revenue;

-- 3. 结构占比
SELECT channel, revenue, revenue * 1.0 / NULLIF(SUM(revenue) OVER (), 0) AS share
FROM channel_revenue;
```

## 常见报错速排
- `ILIKE` 仅 Postgres/DuckDB/Snowflake 支持，MySQL 请用 `LOWER(col) LIKE ...`；
- 慢查询先跑 `EXPLAIN`，检查全表扫描、JOIN 行膨胀与过滤列套函数。
