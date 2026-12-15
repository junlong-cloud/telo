# 本地化文件保护矩阵与 QA 检查表

## 各类资源文件保护规则
| 文件格式 | 可翻译部分 | 严禁改动部分 |
| :--- | :--- | :--- |
| JSON / YAML / ARB | Value 文本 | Key 键名、层级结构、`@` 描述节点 |
| PO | `msgstr` / `msgstr[n]` | `msgid`、`msgctxt`、注释、`#,` 标记 |
| XLIFF | `<target>` | `<source>`、`id`、内嵌 `<x/>`/`<g>` |
| Android `strings.xml` | 标签文本 | `name`、`translatable="false"`、`\'` `\n` |
| iOS `.strings` / `.xcstrings` | Value 文本 | Key、注释与元数据结构 |
| SRT / VTT / ASS | 字幕对白文本 | 序号、时间轴、VTT 样式与 ASS `{\...}` 特效 |

## 本地化检查报告字段
- 覆盖语言与翻译条数 / 键一致性与语法解析结果 / 超长待裁决条目 / 建议开发改整句占位符的拼句清单 / 缺上下文待确认条目。
