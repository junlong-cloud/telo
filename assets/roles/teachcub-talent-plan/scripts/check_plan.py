#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
人才培养方案 学时/学分/结构 一致性校验

只读、离线、零第三方依赖（.xlsx 需 openpyxl）。
用规则算数，不做专业判断；算不平的地方一律报出来，交给人决定。

用法：
    python check_plan.py 课程数据.csv
    python check_plan.py 课程数据.xlsx --sheet 课程 --credits 145 --hours 2800
    python check_plan.py 课程数据.csv --json      # 机器可读输出

退出码：0 全部通过或仅预警；1 存在不通过项；2 输入错误。
"""
import argparse
import csv
import json
import os
import sys

# 高职常用换算口径，可按学校规定覆盖
DEFAULT_HOURS_PER_CREDIT = 16.0
PRACTICE_RATIO_MIN = 0.50          # 实践性教学学时占总学时比例下限
PUBLIC_BASE_RATIO_MIN = 0.25       # 公共基础课学时占比参考下限
ELECTIVE_CREDIT_RATIO_MIN = 0.10   # 选修课学分占比参考下限
TERM_CREDIT_WARN = 30.0            # 单学期学分预警线

CATEGORY_ALIASES = {
    "公共基础课": "公共基础", "公共基础": "公共基础", "公共课": "公共基础",
    "专业基础课": "专业基础", "专业基础": "专业基础",
    "专业核心课": "专业核心", "专业核心": "专业核心", "核心课": "专业核心",
    "专业拓展课": "专业拓展", "专业拓展": "专业拓展", "拓展课": "专业拓展",
    "集中实践": "集中实践", "实践环节": "集中实践", "实训": "集中实践",
    "素质拓展": "素质拓展", "公共选修": "素质拓展",
}
REQUIRED_COLS = ["课程名称", "课程类别", "课程性质", "学分", "总学时", "理论学时", "实践学时", "开课学期"]


def norm(s):
    """单元格可能是数字（xlsx 常见），统一转成去空白字符串。"""
    if s is None:
        return ""
    if not isinstance(s, str):
        return str(s).strip()
    return s.strip().replace("　", "")


def to_float(v, default=None):
    try:
        return float(str(v).strip())
    except (TypeError, ValueError):
        return default


def read_rows(path, sheet=None):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        try:
            from openpyxl import load_workbook
        except ImportError:
            raise SystemExit("读取 .xlsx 需要 openpyxl：pip install openpyxl")
        wb = load_workbook(path, data_only=True, read_only=True)
        ws = wb[sheet] if sheet else wb[wb.sheetnames[0]]
        raw = [list(r) for r in ws.iter_rows(values_only=True)]
        wb.close()
    else:
        with open(path, "r", encoding="utf-8-sig", newline="") as f:
            raw = [r for r in csv.reader(f)]

    # 找表头行：前 10 行里含"课程名称"的那一行
    hdr_idx = None
    for i, r in enumerate(raw[:10]):
        if any(norm(c) == "课程名称" for c in r):
            hdr_idx = i
            break
    if hdr_idx is None:
        raise SystemExit("未找到表头行（需含『课程名称』列）。请检查文件或加 --sheet 指定工作表。")

    header = [norm(c) for c in raw[hdr_idx]]
    missing = [c for c in REQUIRED_COLS if c not in header]
    if missing:
        raise SystemExit(f"缺少必需列：{'、'.join(missing)}")

    rows, skipped = [], 0
    for r in raw[hdr_idx + 1:]:
        if not any(norm(c) for c in r):
            continue
        rec = {header[i]: (r[i] if i < len(r) else "") for i in range(len(header))}
        name = norm(rec.get("课程名称", ""))
        if not name or name in ("合计", "小计", "总计") or name.startswith("注"):
            skipped += 1
            continue
        rows.append(rec)
    return rows, skipped


def analyze(rows, args):
    items, errors = [], []
    for idx, r in enumerate(rows, start=2):
        name = norm(r["课程名称"])
        cat_raw = norm(r["课程类别"])
        cat = CATEGORY_ALIASES.get(cat_raw, cat_raw or "未分类")
        nature = norm(r["课程性质"]) or "必修"
        credit = to_float(r["学分"])
        total = to_float(r["总学时"])
        theory = to_float(r["理论学时"], 0.0)
        practice = to_float(r["实践学时"], 0.0)
        term_raw = norm(r["开课学期"])
        support = norm(r.get("支撑毕业要求", ""))

        if credit is None:
            errors.append(f"第 {idx} 行《{name}》：学分不是数字（{r['学分']!r}）")
            continue
        if total is None:
            errors.append(f"第 {idx} 行《{name}》：总学时不是数字（{r['总学时']!r}）")
            continue

        terms = [int(t) for t in term_raw.replace("，", ",").replace("、", ",").replace("；", ",").replace(";", ",").split(",") if t.strip().isdigit()]
        items.append({
            "name": name, "category": cat, "category_raw": cat_raw, "nature": nature,
            "credit": credit, "total": total, "theory": theory, "practice": practice,
            "terms": terms, "support": [s for s in support.replace("，", ";").replace(",", ";").split(";") if s.strip()],
            "row": idx,
        })

    checks = []

    def add(level, title, detail):
        checks.append({"level": level, "title": title, "detail": detail})

    # ---- 1 基础一致性 ----
    bad_sum = [it for it in items if abs(it["theory"] + it["practice"] - it["total"]) > 0.5]
    if bad_sum:
        add("不通过", "理论+实践 ≠ 总学时",
            "；".join(f"{it['name']}（{it['theory']:g}+{it['practice']:g}≠{it['total']:g}）" for it in bad_sum))
    else:
        add("通过", "理论+实践 = 总学时", f"{len(items)} 门课程全部吻合")

    hpc = args.hours_per_credit or DEFAULT_HOURS_PER_CREDIT
    bad_credit = []
    for it in items:
        if it["category"] == "集中实践":
            continue
        if it["total"] <= 0:
            continue
        expect = it["total"] / hpc
        if abs(expect - it["credit"]) > max(0.6, it["credit"] * 0.15):
            bad_credit.append(f"{it['name']}（{it['total']:g} 学时/{it['credit']:g} 学分，按 {hpc:g} 学时/学分应为 {expect:.1f}）")
    if bad_credit:
        add("预警", f"学分与学时不成比例（{hpc:g} 学时/学分）", "；".join(bad_credit))
    else:
        add("通过", f"学分与学时比例符合（{hpc:g} 学时/学分）", "集中实践课不参与此换算")

    # ---- 2 总量 ----
    sum_credit = sum(it["credit"] for it in items)
    sum_hours = sum(it["total"] for it in items)
    detail = f"学分合计 {sum_credit:g}，学时合计 {sum_hours:g}"
    if args.credits is not None:
        ok = abs(sum_credit - args.credits) < 0.05
        detail += f"；方案声明 {args.credits:g} 学分，差 {sum_credit - args.credits:+g}"
        add("通过" if ok else "不通过", "学分总量与声明一致" if ok else "学分总量与声明不一致", detail)
    else:
        add("预警", "未提供声明学分，仅报合计", detail + "（加 --credits 可自动核对）")

    if args.hours is not None:
        ok = abs(sum_hours - args.hours) < 1
        d = f"学时合计 {sum_hours:g}；方案声明 {args.hours:g}，差 {sum_hours - args.hours:+g}"
        add("通过" if ok else "不通过", "学时总量与声明一致" if ok else "学时总量与声明不一致", d)
    else:
        add("预警", "未提供声明学时，仅报合计", f"学时合计 {sum_hours:g}（加 --hours 可自动核对）")

    # ---- 3 结构比例 ----
    by_cat = {}
    for it in items:
        c = by_cat.setdefault(it["category"], {"courses": 0, "credit": 0.0, "total": 0.0, "practice": 0.0})
        c["courses"] += 1
        c["credit"] += it["credit"]
        c["total"] += it["total"]
        c["practice"] += it["practice"]

    struct = "；".join(
        f"{k} {v['courses']} 门/{v['credit']:g} 学分/{v['total']:g} 学时"
        for k, v in sorted(by_cat.items(), key=lambda kv: -kv[1]["credit"]))
    add("通过" if abs(sum(v["total"] for v in by_cat.values()) - sum_hours) < 1 else "不通过",
        "分类学时合计与总学时一致", struct)

    practice_hours = sum(v["practice"] for v in by_cat.values())
    ratio = practice_hours / sum_hours if sum_hours else 0
    lvl = "通过" if ratio >= PRACTICE_RATIO_MIN else "预警"
    add(lvl, f"实践性教学学时占比（参考下限 {PRACTICE_RATIO_MIN:.0%}）",
        f"实践 {practice_hours:g} 学时 / 总 {sum_hours:g} 学时 = {ratio:.1%}（含集中实践全部学时）")

    pub = by_cat.get("公共基础", {"total": 0.0, "credit": 0.0})
    # 口径：公共基础课占比按"不含集中实践的教学学时"计算，集中实践不参与分配
    classroom_hours = sum(v["total"] for k, v in by_cat.items() if k != "集中实践")
    pub_ratio = pub["total"] / classroom_hours if classroom_hours else 0
    scope = f"分母取不含集中实践的教学学时 {classroom_hours:g}"
    if args.public_base_min:
        lvl = "通过" if pub["total"] >= args.public_base_min else "不通过"
        add(lvl, f"公共基础课学时不低于 {args.public_base_min:g}",
            f"实际 {pub['total']:g} 学时（占 {pub_ratio:.1%}；{scope}）")
    else:
        add("预警" if pub_ratio < PUBLIC_BASE_RATIO_MIN else "通过",
            f"公共基础课占比（参考下限 {PUBLIC_BASE_RATIO_MIN:.0%}）",
            f"{pub['total']:g} 学时，占 {pub_ratio:.1%}（{scope}；用 --public-base-min 可核对学校硬底线）")

    ele = sum(it["credit"] for it in items if it["nature"] == "选修")
    ele_ratio = ele / sum_credit if sum_credit else 0
    add("预警" if ele_ratio < ELECTIVE_CREDIT_RATIO_MIN else "通过",
        f"选修课学分占比（参考下限 {ELECTIVE_CREDIT_RATIO_MIN:.0%}）",
        f"选修 {ele:g} 学分 / 总 {sum_credit:g} = {ele_ratio:.1%}")

    # ---- 4 学期分布 ----
    term_credit = {}
    for it in items:
        if not it["terms"]:
            continue
        share = it["credit"] / len(it["terms"])
        for t in it["terms"]:
            term_credit[t] = term_credit.get(t, 0.0) + share
    if term_credit:
        over = {t: c for t, c in term_credit.items() if c > TERM_CREDIT_WARN}
        dist = "、".join(f"第{t}学期 {c:g}" for t, c in sorted(term_credit.items()))
        add("预警" if over else "通过",
            "学期学分分布（单学期预警线 %g）" % TERM_CREDIT_WARN,
            dist + ("；偏重：" + "、".join(f"第{t}学期{c:g}" for t, c in sorted(over.items())) if over else ""))

    no_term = [it["name"] for it in items if not it["terms"]]
    if no_term:
        add("预警", "课程未标开课学期", "、".join(no_term[:8]) + ("…" if len(no_term) > 8 else ""))

    # ---- 5 毕业要求支撑 ----
    supported = {}
    for it in items:
        for s in it["support"]:
            supported.setdefault(s, []).append(it["name"])
    if args.graduation:
        want = [g.strip() for g in args.graduation.replace("，", ",").split(",") if g.strip()]
        uncovered = [g for g in want if g not in supported]
        if uncovered:
            add("不通过", "毕业要求支撑矩阵存在空白", "未被任何课程支撑：" + "、".join(uncovered))
        else:
            add("通过", "毕业要求支撑矩阵全覆盖", f"{len(want)} 条毕业要求均有课程支撑")
        single = [g for g in want if len(supported.get(g, [])) == 1]
        if single:
            add("预警", "仅 1 门课支撑的毕业要求", "、".join(f"{g}（{supported[g][0]}）" for g in single))
    elif supported:
        add("预警", "未提供毕业要求清单，仅报已标注支撑", f"涉及 {len(supported)} 条：{'、'.join(sorted(supported))}")
    else:
        add("预警", "未标注毕业要求支撑", "建议补『支撑毕业要求』列后复核（加 --graduation 可自动查空白）")

    # ---- 6 重复与命名 ----
    seen, dup = set(), []
    for it in items:
        if it["name"] in seen:
            dup.append(it["name"])
        seen.add(it["name"])
    if dup:
        add("不通过", "课程名称重复", "、".join(sorted(set(dup))))
    else:
        add("通过", "课程名称无重复", f"{len(items)} 门课程")

    # ---- 7 类别缺失 ----
    unknown = [it["name"] for it in items if it["category"] == "未分类"]
    if unknown:
        add("预警", "课程类别未填写或无法识别", "、".join(unknown[:8]))

    return {
        "checks": checks,
        "summary": {
            "courses": len(items),
            "credit": round(sum_credit, 2),
            "hours": round(sum_hours, 2),
            "practice_ratio": round(ratio * 100, 1),
            "skipped_rows": None,
            "errors": errors,
        },
        "structure": {k: {"courses": v["courses"], "credit": round(v["credit"], 2), "hours": round(v["total"], 2)}
                      for k, v in by_cat.items()},
        "terms": {str(k): round(v, 2) for k, v in sorted(term_credit.items())},
    }


def render_md(res, path):
    s = res["summary"]
    lines = [
        "# 人才培养方案 学时学分一致性检查表",
        "",
        f"- 数据源：`{os.path.basename(path)}`",
        f"- 课程门数：{s['courses']}　学分合计：{s['credit']:g}　学时合计：{s['hours']:g}　实践占比：{s['practice_ratio']}%",
        "",
        "## 一、逐项检查",
        "",
        "| 结论 | 检查项 | 说明 |",
        "| --- | --- | --- |",
    ]
    for c in res["checks"]:
        lines.append(f"| {c['level']} | {c['title']} | {c['detail']} |")
    lines += ["", "## 二、课程结构", "", "| 课程类别 | 门数 | 学分 | 学时 |", "| --- | --- | --- | --- |"]
    for k, v in sorted(res["structure"].items(), key=lambda kv: -kv[1]["credit"]):
        lines.append(f"| {k} | {v['courses']} | {v['credit']:g} | {v['hours']:g} |")
    if res["terms"]:
        lines += ["", "## 三、学期学分分布", "", "| 学期 | 学分 |", "| --- | --- |"]
        for k, v in res["terms"].items():
            lines.append(f"| 第 {k} 学期 | {v:g} |")
    if s["errors"]:
        lines += ["", "## 四、无法计算的行（需人工修数据）", ""] + [f"- {e}" for e in s["errors"]]
    lines += [
        "",
        "---",
        "",
        "本表由规则计算生成，只报不平的地方，不对课程设置合理性作判断。",
        "标「预警」的项若学校另有规定，按学校规定执行并在方案说明中注明依据。",
    ]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="人才培养方案学时/学分/结构一致性校验")
    ap.add_argument("path", help="课程数据 .csv 或 .xlsx")
    ap.add_argument("--sheet", default=None, help="xlsx 工作表名（默认第一个）")
    ap.add_argument("--credits", type=float, default=None, help="方案声明的总学分")
    ap.add_argument("--hours", type=float, default=None, help="方案声明的总学时")
    ap.add_argument("--hours-per-credit", type=float, default=None, help=f"每学分对应学时（默认 {DEFAULT_HOURS_PER_CREDIT:g}）")
    ap.add_argument("--public-base-min", type=float, default=None, help="公共基础课最低学时（学校硬底线）")
    ap.add_argument("--graduation", default=None, help="毕业要求编号，逗号分隔，如 GR1,GR2,GR3")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--out", default=None, help="另存 Markdown 报告路径")
    args = ap.parse_args()

    if not os.path.isfile(args.path):
        print(f"文件不存在：{args.path}", file=sys.stderr)
        return 2

    rows, skipped = read_rows(args.path, args.sheet)
    if not rows:
        print("没有读到有效课程行。", file=sys.stderr)
        return 2

    res = analyze(rows, args)
    res["summary"]["skipped_rows"] = skipped
    md = render_md(res, args.path)

    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print(md)

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(md)
        print(f"\n已保存：{args.out}", file=sys.stderr)

    return 1 if any(c["level"] == "不通过" for c in res["checks"]) else 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
