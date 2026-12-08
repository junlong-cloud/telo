#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""教案结构自检：目标可测 / 时间合计 / 学生活动 / 安全四件套。

用法：python lesson_check.py 教案.md [--minutes 90]
退出码：0 全过；1 有 FAIL。
"""
import re
import sys

BAD_VERBS = ["了解", "掌握", "熟悉", "培养", "认识", "理解"]


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def rows_after(text, title):
    """取某个 ## 段落里第一张表的数据行（跳过表头与分隔行）。"""
    i = text.find(title)
    if i < 0:
        return []
    rest = text[i:]
    j = rest.find("\n## ", 1)
    seg = rest[:j] if j > 0 else rest
    out, seen_sep = [], False
    for ln in seg.split("\n"):
        t = ln.strip()
        if not t.startswith("|"):
            if seen_sep:
                break          # 表格结束
            continue
        if re.match(r"^\|[\s\-:|]+\|$", t):
            seen_sep = True    # 分隔行，之前是表头
            continue
        if not seen_sep:
            continue           # 表头，丢掉
        cells = [c.strip() for c in t.strip("|").split("|")]
        if cells and "合计" not in cells[0]:
            out.append(cells)
    return out


def main():
    if len(sys.argv) < 2:
        print("用法：python lesson_check.py 教案.md [--minutes 90]")
        return 2
    text = read(sys.argv[1])
    minutes = None
    if "--minutes" in sys.argv:
        minutes = float(sys.argv[sys.argv.index("--minutes") + 1])

    res = []

    def add(ok, item, detail=""):
        res.append(("通过" if ok else "不通过", item, detail))

    # 1 目标可测
    goals = rows_after(text, "教学目标")
    bad = []
    for g in goals:
        if len(g) < 2:
            continue
        txt = g[1]
        if any(txt.strip().startswith(v) for v in BAD_VERBS) and not re.search(r"能[^，。]{2,}", txt):
            bad.append(txt[:26])
    add(len(goals) >= 2 and not bad, "教学目标可观测且带评估证据",
        "共 %d 条" % len(goals) + ("；不可测：%s" % "、".join(bad) if bad else ""))

    # 2 每条目标有证据列
    no_ev = [g[1][:18] for g in goals if len(g) >= 4 and not g[3].strip()]
    add(not no_ev, "每条目标有评估证据", "缺：%s" % "、".join(no_ev) if no_ev else "齐备")

    # 3 时间合计
    proc = rows_after(text, "教学过程")
    total = 0.0
    for c in proc:
        if len(c) >= 2:
            m = re.search(r"(\d+(?:\.\d+)?)", c[1])
            if m and "合计" not in c[0]:
                total += float(m.group(1))
    if minutes is None:
        m = re.search(r"(\d+)\s*学时[（(]\s*(\d+)\s*分钟", text)
        if m:
            minutes = float(m.group(2))
    if minutes:
        diff = abs(total - minutes)
        add(diff <= 1, "环节时间合计等于课时",
            "合计 %g 分钟 / 声明 %g 分钟，差 %g" % (total, minutes, diff))
    else:
        add(False, "环节时间合计等于课时", "没找到学时声明，用 --minutes 指定")

    # 4 学生活动
    empty = [c[0] for c in proc if len(c) >= 5 and not c[3].strip()]
    add(not empty, "每个环节有学生活动",
        "空：%s" % "、".join(empty) if empty else "齐备")

    # 5 安全四件套（仅实训/实验）
    if re.search(r"实训课|实验课|理实一体", text):
        keys = ["安全操作规程", "个人防护", "场地与设备检查", "应急处置"]
        miss = [k for k in keys if k not in text]
        add(not miss, "安全四件套齐备", "缺：%s" % "、".join(miss) if miss else "齐备")

    # 6 不可观测动词
    add(not bad, "主目标未用不可观测动词", "" if not bad else "见第 1 项")

    print("教案自检：%s" % sys.argv[1])
    print("-" * 62)
    for st, item, detail in res:
        print("%-6s %-28s %s" % (st, item, detail))
    fails = sum(1 for r in res if r[0] == "不通过")
    print("-" * 62)
    print("不通过 %d 项 / 共 %d 项" % (fails, len(res)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
