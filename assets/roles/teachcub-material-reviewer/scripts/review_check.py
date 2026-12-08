#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""评审意见自检：条目覆盖 / 页码定位 / 四档判定 / 无规则不给分 / 缺项分级。

用法：python review_check.py 评审意见.md [--items 12] [--allow-score]
退出码：0 全过；1 有 FAIL。
"""
import re
import sys

LEVELS = ["达标", "部分达标", "未达标", "无法判定"]
SEVERITY = ["致命", "重要", "建议"]


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def main():
    if len(sys.argv) < 2:
        print("用法：python review_check.py 评审意见.md [--items 12] [--allow-score]")
        return 2
    text = read(sys.argv[1])
    want = None
    if "--items" in sys.argv:
        want = int(sys.argv[sys.argv.index("--items") + 1])
    allow_score = "--allow-score" in sys.argv

    res = []

    def add(ok, item, detail=""):
        res.append(("通过" if ok else "不通过", item, detail))

    # 分项编号
    # 条目可以是表格行（| 1.1 | … |）或小标题（### 1.1）
    head_nums = re.findall(r"^###\s*(\d+(?:\.\d+)?)", text, re.M)
    row_nums = []
    for ln in text.split("\n"):
        t = ln.strip()
        if t.startswith("|"):
            c = [x.strip() for x in t.strip("|").split("|")]
            if c and re.match(r"^\d+(?:\.\d+)+$", c[0]):
                row_nums.append(c[0])
    nums = head_nums or row_nums
    add(bool(nums), "分项逐条列出", "共 %d 条（%s）" % (
        len(nums), "表格" if row_nums and not head_nums else "小标题"))
    if want:
        add(len(nums) >= want, "条目覆盖评分表全部指标",
            "%d / %d" % (len(nums), want))

    # 每条有判定
    blocks = re.split(r"^###\s*\d", text, flags=re.M)[1:] or [
        ln for ln in text.split("\n")
        if ln.strip().startswith("|") and re.match(
            r"^\d+(?:\.\d+)+$", ln.strip().strip("|").split("|")[0].strip())]
    no_level = []
    for i, b in enumerate(blocks, start=1):
        if not any(k in b for k in LEVELS):
            no_level.append(str(i))
    add(not no_level, "每条给出四档判定之一",
        "缺：第 %s 条" % "、".join(no_level) if no_level else "齐（%d 条）" % len(blocks))

    # 页码或段落定位
    no_loc = []
    for i, b in enumerate(blocks, start=1):
        if not re.search(r"[Pp]\s*\d+|第\s*\d+\s*页|§|第[一二三四五六七八九十\d]+[章节条]", b):
            no_loc.append(str(i))
    add(not no_loc, "每条有页码或章节定位",
        "缺：第 %s 条" % "、".join(no_loc) if no_loc else "齐")

    # 无规则不给分
    score_pat = re.compile(r"(得分|评分|打分)\s*[:：]?\s*\d+(?:\.\d+)?|共\s*\d+\s*分|总分\s*\d+")
    if not allow_score:
        hit = score_pat.search(text)
        add(hit is None, "未提供评分规则时不给分",
            ("出现分数表述：%s" % hit.group(0)) if hit else "未出现")
    else:
        add(True, "已声明按规则给分", "")

    # 缺项分级
    miss = re.findall(r"致命|重要|建议", text)
    add(len(miss) >= 1, "缺项按阻断程度分级", "分级标记 %d 处" % len(miss))

    # 勾稽检查
    add("勾稽" in text or "一致" in text, "做了三处数字勾稽检查", "")

    # 无法判定要说明
    if "无法判定" in text:
        i = text.find("无法判定")
        tail = text[i:i + 400]
        add(("缺" in tail or "未提供" in tail or "没有" in tail), "「无法判定」写清了缺什么", "")
    else:
        add(True, "「无法判定」写清了缺什么", "本条未使用该档")

    print("评审意见自检：%s" % sys.argv[1])
    print("-" * 66)
    for st, item, detail in res:
        print("%-6s %-30s %s" % (st, item, detail))
    fails = sum(1 for r in res if r[0] == "不通过")
    print("-" * 66)
    print("不通过 %d 项 / 共 %d 项" % (fails, len(res)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
