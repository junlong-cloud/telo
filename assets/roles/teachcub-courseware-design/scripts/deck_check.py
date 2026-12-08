#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""课件逐页文案自检：页数 / 每页要点数 / 正文字数 / 连续讲述 / 互动 / 时长合计。

用法：python deck_check.py 逐页文案.md [--minutes 90]
退出码：0 全过；1 有 FAIL；2 用法错。
"""
import re
import sys

MAX_POINTS = 3
MAX_CHARS = 40
MAX_TALK_RUN = 3


def read(p):
    """读草稿；路径错、编码错都以退出码 2 报出来，不抛栈。"""
    try:
        with open(p, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        print("找不到文件：%s（请检查路径是否传对）" % p, file=sys.stderr)
        return None
    except UnicodeDecodeError as e:
        print("文件不是 UTF-8：%s（%s）；另存为 UTF-8 再跑" % (p, e), file=sys.stderr)
        return None
    except OSError as e:
        print("读取失败：%s（%s）" % (p, e), file=sys.stderr)
        return None


def pages(text):
    """按常见页标题格式切页（如 ### P1｜标题、## 第 1 页：标题、## Slide 1: 标题），返回 [(页号, 标题, 正文)]。"""
    out, cur = [], None
    page_re = re.compile(
        r"^#{2,4}\s*(?:P|p|Slide\s*|SLIDE\s*|第\s*)(\d+)(?:\s*页)?\s*[｜|:：\-—·\s]\s*(.+)$"
    )
    for ln in text.split("\n"):
        m = page_re.match(ln.strip())
        if m:
            if cur:
                out.append(cur)
            cur = [int(m.group(1)), m.group(2).strip(), []]
        elif cur is not None:
            cur[2].append(ln)
    if cur:
        out.append(cur)
    return [(n, t, "\n".join(b)) for n, t, b in out]


def bullets(body):
    """取要点区的条目（- 或 ·  开头），遇到下一个 **字段** 停。"""
    i = body.find("**要点**")
    if i < 0:
        i = body.find("要点")
    if i < 0:
        return []
    seg = body[i:]
    j = seg.find("**视觉")
    if j < 0:
        j = seg.find("**讲解")
    if j > 0:
        seg = seg[:j]
    out = []
    for ln in seg.split("\n"):
        s = ln.strip()
        if s.startswith("- ") or s.startswith("· ") or s.startswith("* "):
            out.append(s[2:].strip())
    return out


def has_interaction(body):
    keys = ["互动", "提问", "投票", "找错", "动手", "举手", "讨论"]
    i = body.find("**互动")
    if i >= 0 and body[i:i + 40].strip(" *互动：:") != "":
        return True
    return any(("**%s**" % k) in body or ("%s：" % k) in body for k in keys)


def minutes_of(body):
    m = re.search(r"讲解备注\**\s*[（(]\s*(\d+(?:\.\d+)?)\s*分", body)
    return float(m.group(1)) if m else None


def main():
    if len(sys.argv) < 2:
        print("用法：python deck_check.py 逐页文案.md [--minutes 90]")
        return 2
    text = read(sys.argv[1])
    if text is None:
        return 2
    limit = None
    if "--minutes" in sys.argv:
        limit = float(sys.argv[sys.argv.index("--minutes") + 1])

    ps = pages(text)
    res = []

    def add(ok, item, detail=""):
        res.append(("通过" if ok else "不通过", item, detail))

    add(bool(ps), "能识别出逐页结构", "共 %d 页" % len(ps))

    over_pts = [(n, len(bullets(b))) for n, _, b in ps if len(bullets(b)) > MAX_POINTS]
    add(not over_pts, "每页要点 ≤ %d 条" % MAX_POINTS,
        "超：%s" % "、".join("P%d(%d 条)" % x for x in over_pts) if over_pts else "齐")

    long_b = []
    for n, _, b in ps:
        for it in bullets(b):
            if len(re.sub(r"\s", "", it)) > MAX_CHARS:
                long_b.append("P%d" % n)
                break
    add(not long_b, "单条要点 ≤ %d 字" % MAX_CHARS,
        "超：%s" % "、".join(long_b) if long_b else "齐")

    # 连续讲述页
    run, worst, worst_at = 0, 0, ""
    for n, _, b in ps:
        if has_interaction(b):
            run = 0
        else:
            run += 1
            if run > worst:
                worst, worst_at = run, "P%d" % n
    add(worst <= MAX_TALK_RUN, "连续讲述页 ≤ %d 页" % MAX_TALK_RUN,
        "最长 %d 页（到 %s）" % (worst, worst_at) if worst else "无")

    # 时长合计
    tot, missing = 0.0, []
    for n, _, b in ps:
        m = minutes_of(b)
        if m is None:
            missing.append("P%d" % n)
        else:
            tot += m
    if limit:
        add(abs(tot - limit) <= 1, "逐页时长合计 = 课时",
            "合计 %g / 声明 %g" % (tot, limit) + ("；缺时长：%s" % "、".join(missing) if missing else ""))
    else:
        add(not missing, "每页标了时长", "缺：%s" % "、".join(missing) if missing else "齐")

    # 交付路径声明
    add(("A 路" in text or "B 路" in text), "写清了走 A 路还是 B 路", "")

    # 结论句
    no_concl = [n for n, _, b in ps if "**结论句**" not in b and "结论句" not in b]
    add(not no_concl, "每页有一句话结论", "缺：%s" % "、".join("P%d" % x for x in no_concl) if no_concl else "齐")

    print("课件自检：%s" % sys.argv[1])
    print("-" * 64)
    for st, item, detail in res:
        print("%-6s %-24s %s" % (st, item, detail))
    fails = sum(1 for r in res if r[0] == "不通过")
    print("-" * 64)
    print("不通过 %d 项 / 共 %d 项" % (fails, len(res)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
