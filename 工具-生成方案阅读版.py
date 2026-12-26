#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""由 docs/*.md 生成单文件 HTML 阅读版（个人工作台-方案阅读版-v1.html）。

用法：  python 工具-生成方案阅读版.py
规则：  docs/ 下的 Markdown 是唯一权威源；改完 Markdown 重跑本脚本即可，不手工改 HTML。
零依赖：只用 Python 标准库；生成的 HTML 不引任何外链资源，可离线双击打开。
"""
from __future__ import annotations

import html
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DOCS = ROOT / "docs"
OUT = ROOT / "个人工作台-方案阅读版-v1.html"
UPDATED = "2026-12-26"

NAV_LABELS = {
    "00": "00 索引",
    "01": "01 定位与模块",
    "02": "02 信息架构",
    "03": "03 权限矩阵",
    "04": "04 数据模型",
    "05": "05 交互规范",
    "06": "06 视觉规范",
    "07": "07 步骤手册",
    "08": "08 验收用例",
    "09": "09 技术架构",
}

MODULES = [
    ("M01", "驾驶舱", "dashboard", "待办、日程、核心指标、快捷入口，组件可开关", "否", "P1"),
    ("M02", "客户与商机", "crm", "客户、联系人、线索阶段、跟进记录、渠道来源、留资入线索", "否", "P1"),
    ("M03", "课程产品库", "courses", "课程卡片、层级打标（一线 / 中层 / 高层）、大纲版本、交付物、报价区间", "是", "P1"),
    ("M04", "资产库", "assets", "课件 / 文档 / 图片 / 视频 / 链接，标签、版本、关联课程与场次", "部分", "P2"),
    ("M05", "交付与排期", "delivery", "场次日历、交付清单、讲师与助教、交付状态、复盘", "否", "P2"),
    ("M06", "反馈与效果", "feedback", "问卷导入、自动计分、按场次沉淀、公开评价摘选、大屏页", "是（脱敏）", "P2"),
    ("M07", "内容营销", "marketing", "内容日历（选题 → 草稿 → 发布）、案例卡管理、门户文案草稿", "间接", "P3"),
    ("M08", "经营财务", "finance", "合同、回款、发票号、成本、渠道费、利润", "仅主理人", "P4"),
    ("M09", "知识库", "knowledge", "方法论、模板、复盘、问答；全文检索，作为 AI 检索源", "否", "P4"),
    ("M10", "对外门户", "portal", "公开主页、课程目录、案例、评价墙、关于、留资表单、分享页", "是", "P2"),
    ("M11", "系统管理", "system", "用户、角色、权限矩阵、模块三态、分享管理、审计、备份", "否", "P1 起"),
]

ROLES = [
    ("owner 主理人", "全部数据", "全模块全权，唯一可改权限、模块开关、财务"),
    ("ops 运营协作者", "仅被指派客户 / 场次", "客户、交付、反馈、资产可读写；看不到财务"),
    ("editor 内容协作者", "仅被指派或本人创建", "课程、资产、内容营销、知识库；看不到客户与财务"),
    ("client 客户方对接人", "仅所属项目", "项目场次进度与已发布的反馈摘要，只读"),
    ("student 学员", "仅本人参加的场次", "场次信息、公开资料、本人评价入口"),
    ("guest 访客", "仅对外公开内容", "门户只读；唯一可写动作是提交留资"),
]

BATCHES = [
    ("B0", "先看整体：可运行骨架 + 演示数据", "S1.1 → S1.2 → S1.5 → S1.3 → S1.4 → S1.8", "本机打开服务，点遍 11 个模块的列表与抽屉、主题切换、模块三态、门户只读页", "b0-preview"),
    ("B1", "核心数据真读写", "S1.6 → S1.7", "演示数据变成可编辑的真实数据；owner 与 ops 的菜单、数据范围不同", "v0.1-p1"),
    ("B2", "交付与反馈", "S2.1 → S2.2 → S2.3", "场次、交付清单、状态流转、问卷出分、资产上传", "b2"),
    ("B3", "门户与获客闭环", "S2.4 → S2.5 → S2.6", "看门户 → 留资 → 铃铛 → CRM 线索 → 转客户", "v0.2-p2"),
    ("B4", "权限与协作", "S3.1 → S3.5", "6 个角色各自登录看差异；审计与越权用例全过", "v0.3-p3"),
    ("B5", "经营与智能", "S4.1 → S4.4", "合同毛利、经营报表、知识库检索、AI 课纲草稿", "v0.4-p4"),
    ("B6", "上线与运营", "S5.1 → S5.3", "线上地址、每日备份、埋点看板、季度演练", "v1.0"),
]


def batch_of(sid: str) -> str:
    major, minor = sid[1:].split(".")
    if major == "1":
        return "B0" if minor in ("1", "2", "3", "4", "5", "8") else "B1"
    if major == "2":
        return "B2" if minor in ("1", "2", "3") else "B3"
    return {"3": "B4", "4": "B5", "5": "B6"}.get(major, "—")

ENTRANCES = [
    ("/", "对外门户", "匿名只读", "课程、案例、评价、预约留资"),
    ("/app", "工作台", "登录按角色", "经营中枢：客户、课程、交付、反馈、财务"),
    ("/s/:token", "受控分享页", "令牌（可加密码）", "单对象只读，带有效期与水印"),
    ("/admin", "系统管理", "仅主理人", "用户、角色、权限、模块开关、审计、备份"),
]


# ---------------------------------------------------------------- markdown
CODE_RE = re.compile(r"`([^`]+)`")
LIST_RE = re.compile(r"^(\s*)([-*]|\d+\.)\s+(.*)$")
TABLE_SEP_RE = re.compile(r"^\s*\|[\s:\-|]+\|\s*$")
STEP_RE = re.compile(r"^###\s+(S\d+\.\d+)\s+(.+?)\s*$", re.M)


def esc(s: str) -> str:
    return html.escape(s, quote=False)


def inline(text: str) -> str:
    tokens: list[str] = []

    def keep(m: re.Match) -> str:
        tokens.append("<code>" + esc(m.group(1)) + "</code>")
        return "\x00%d\x00" % (len(tokens) - 1)

    def link(m: re.Match) -> str:
        label, href = m.group(1), m.group(2)
        if href.endswith(".md") and not re.match(r"^[a-z]+://", href) and not href.startswith("docs/"):
            href = "docs/" + href
        return f'<a href="{href}">{label}</a>'

    text = CODE_RE.sub(keep, text)
    text = esc(text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, text)
    for i, tok in enumerate(tokens):
        text = text.replace("\x00%d\x00" % i, tok)
    return text


def split_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    cells, buf, in_code = [], [], False
    for ch in s:
        if ch == "`":
            in_code = not in_code
        if ch == "|" and not in_code:
            cells.append("".join(buf).strip())
            buf = []
        else:
            buf.append(ch)
    cells.append("".join(buf).strip())
    return cells


def render_list(lines: list[str], i: int) -> tuple[str, int]:
    root: list[dict] = []
    stack: list[tuple[int, list]] = [(-1, root)]
    n = len(lines)
    while i < n:
        m = LIST_RE.match(lines[i])
        if not m:
            break
        indent = len(m.group(1).expandtabs(2))
        node = {
            "indent": indent,
            "ordered": m.group(2)[0].isdigit(),
            "text": m.group(3).strip(),
            "children": [],
        }
        while len(stack) > 1 and indent <= stack[-1][0]:
            stack.pop()
        stack[-1][1].append(node)
        stack.append((indent, node["children"]))
        i += 1

    def render(nodes: list[dict], ordered: bool) -> str:
        tag = "ol" if ordered else "ul"
        parts = [f"<{tag}>"]
        for nd in nodes:
            task = re.match(r"^\[([ xX])\]\s+(.*)$", nd["text"])
            if task:
                done = task.group(1).lower() == "x"
                mark = "☑" if done else "☐"
                cls = "task done" if done else "task"
                body = (
                    f'<li class="{cls}"><span class="chk" aria-hidden="true">{mark}</span>'
                    f'<span class="task-text">{inline(task.group(2))}</span>'
                )
            else:
                body = f"<li>{inline(nd['text'])}"
            if nd["children"]:
                body += render(nd["children"], nd["children"][0]["ordered"])
            body += "</li>"
            parts.append(body)
        parts.append(f"</{tag}>")
        return "".join(parts)

    return render(root, bool(root and root[0]["ordered"])), i


def is_block_start(lines: list[str], i: int) -> bool:
    s = lines[i].strip()
    if s.startswith("```") or s.startswith(">") or s.startswith("|"):
        return True
    if re.match(r"^#{1,6}\s", s):
        return True
    if LIST_RE.match(lines[i]):
        return True
    if re.match(r"^(-{3,}|\*{3,})$", s):
        return True
    return False


def render_markdown(md: str) -> str:
    lines = md.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    i, n = 0, len(lines)
    while i < n:
        raw = lines[i]
        s = raw.strip()
        if not s:
            i += 1
            continue
        if s.startswith("```"):
            lang = s[3:].strip()
            i += 1
            buf: list[str] = []
            while i < n and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            i += 1
            cls = f' class="lang-{html.escape(lang, quote=True)}"' if lang else ""
            out.append(
                f'<div class="code-wrap"><div class="code-lang">{esc(lang or "code")}</div>'
                f"<pre><code{cls}>{esc(chr(10).join(buf))}</code></pre></div>"
            )
            continue
        if s.startswith("# "):
            out.append(f'<h2 class="doc-title">{inline(s[2:].strip())}</h2>')
            i += 1
            continue
        hm = re.match(r"^(#{2,4})\s+(.*)$", s)
        if hm:
            level = len(hm.group(1)) + 1
            txt = hm.group(2).strip()
            cls = ""
            if STEP_RE.match("### " + txt):
                cls = ' class="step"'
            out.append(f"<h{level}{cls}>{inline(txt)}</h{level}>")
            i += 1
            continue
        if re.match(r"^(-{3,}|\*{3,})$", s):
            out.append("<hr>")
            i += 1
            continue
        if s.startswith(">"):
            buf = []
            while i < n and lines[i].strip().startswith(">"):
                buf.append(lines[i].strip()[1:].strip())
                i += 1
            out.append("<blockquote><p>" + inline(" ".join(buf)) + "</p></blockquote>")
            continue
        if s.startswith("|") and i + 1 < n and TABLE_SEP_RE.match(lines[i + 1]):
            header = split_row(s)
            i += 2
            rows: list[list[str]] = []
            while i < n and lines[i].strip().startswith("|"):
                rows.append(split_row(lines[i]))
                i += 1
            t = ['<div class="table-wrap"><table><thead><tr>']
            for h in header:
                t.append(f"<th>{inline(h)}</th>")
            t.append("</tr></thead><tbody>")
            for row in rows:
                if len(row) < len(header):
                    row = row + [""] * (len(header) - len(row))
                t.append("<tr>")
                for c in row[: len(header)]:
                    t.append(f"<td>{inline(c)}</td>")
                t.append("</tr>")
            t.append("</tbody></table></div>")
            out.append("".join(t))
            continue
        if LIST_RE.match(raw):
            rendered, i = render_list(lines, i)
            out.append(rendered)
            continue
        buf = []
        while i < n and lines[i].strip() and not is_block_start(lines, i):
            buf.append(lines[i].strip())
            i += 1
        if buf:
            out.append("<p>" + inline(" ".join(buf)) + "</p>")
    return "\n".join(out)


# ---------------------------------------------------------------- overview
def build_overview(steps: list[tuple[str, str]]) -> str:
    parts: list[str] = []
    parts.append('<section id="overview" class="overview">')
    parts.append(
        '<div class="hero">'
        '<span class="pill">个人工作台 · 产品方案 v1</span>'
        "<h1>个人工作台</h1>"
        '<p class="hero-sub">一套系统，对内是 AI 培训讲师的一人公司经营中枢，对外是按权限裁剪的能力展示与获客窗口。</p>'
        f'<p class="hero-meta">更新 {UPDATED} · 文档 10 册 · 开发步骤 {len(steps)} 步（批次 B0–B6） · 当前状态：B0 待开始（先看整体）· 每批做完停下等审核</p>'
        '<div class="hero-kpis">'
        '<div class="kpi"><b>11</b><span>功能模块</span></div>'
        '<div class="kpi"><b>6</b><span>角色 · 三层权限</span></div>'
        '<div class="kpi"><b>4</b><span>界面入口</span></div>'
        f'<div class="kpi"><b>{len(steps)}</b><span>开发步骤</span></div>'
        "</div></div>"
    )

    parts.append('<h2 class="ov-h">四个入口（同站双态）</h2><div class="entry-grid">')
    for path, name, who, desc in ENTRANCES:
        parts.append(
            f'<div class="entry"><div class="entry-path">{esc(path)}</div>'
            f'<div class="entry-name">{esc(name)}</div>'
            f'<div class="entry-who">{esc(who)}</div>'
            f'<p>{esc(desc)}</p></div>'
        )
    parts.append("</div>")

    parts.append('<h2 class="ov-h">11 个模块 · 可增删隐藏</h2><div class="mod-grid">')
    for code, name, slug, desc, pub, phase in MODULES:
        pub_cls = "pub-yes" if pub.startswith("是") else ("pub-part" if pub in ("部分", "间接") else "pub-no")
        parts.append(
            f'<div class="mod"><div class="mod-top"><span class="mod-code">{code}</span>'
            f'<span class="mod-phase">{esc(phase)}</span></div>'
            f'<div class="mod-name">{esc(name)} <code>{esc(slug)}</code></div>'
            f"<p>{esc(desc)}</p>"
            f'<div class="mod-foot">对外可见：<span class="pub {pub_cls}">{esc(pub)}</span></div></div>'
        )
    parts.append("</div>")

    parts.append('<h2 class="ov-h">六个角色 · 三层权限</h2>')
    parts.append(
        '<p class="ov-note">功能权限（菜单 / 路由 / 按钮）× 数据权限（能看哪些行）× 字段权限（哪些字段打码或隐藏）；'
        "对外再加一道闸：发布态 <code>draft → internal → public</code>。</p>"
        '<div class="table-wrap"><table><thead><tr><th>角色</th><th>数据范围</th><th>能看什么</th></tr></thead><tbody>'
    )
    for role, scope, desc in ROLES:
        parts.append(f"<tr><td><strong>{esc(role)}</strong></td><td>{esc(scope)}</td><td>{esc(desc)}</td></tr>")
    parts.append("</tbody></table></div>")

    parts.append('<h2 class="ov-h">批次路线 · 每批做完停下等审核</h2><div class="flow">')
    for code, name, steps_range, exit_cond, tag in BATCHES:
        parts.append(
            f'<div class="flow-item"><span class="flow-badge">{esc(code)}</span>'
            f'<div class="flow-body"><div class="flow-title">{esc(name)} '
            f'<span class="flow-steps">{esc(steps_range)}</span></div>'
            f"<div class=\"flow-exit\">本轮看什么：{esc(exit_cond)}</div></div>"
            f'<span class="flow-tag">{esc(tag)}</span></div>'
        )
    parts.append("</div>")

    total = len(steps)
    order = {code: i for i, (code, *_rest) in enumerate(BATCHES)}
    ordered = sorted(steps, key=lambda it: (order.get(batch_of(it[0]), 99), it[0]))
    parts.append(f'<h2 class="ov-h">开发进度打卡 <span class="ov-count">已完成 0 / {total}</span></h2>')
    parts.append(
        '<p class="ov-note">按批次执行（B0 先行，每批做完停下等审核）。每完成一步，把 07 手册该步验收清单勾选并在 <code>README.md</code> 打卡表填日期；此处进度随文档同步。</p>'
        '<div class="table-wrap"><table class="progress"><thead><tr><th>批次</th><th>步骤</th><th>名称</th><th>状态</th></tr></thead><tbody>'
    )
    last_batch = None
    for sid, sname in ordered:
        b = batch_of(sid)
        parts.append(
            f"<tr><td>{esc(b) if b != last_batch else ''}</td>"
            f'<td><code>{esc(sid)}</code></td><td>{esc(sname)}</td>'
            '<td><span class="status">未开始</span></td></tr>'
        )
        last_batch = b
    parts.append("</tbody></table></div></section>")
    return "\n".join(parts)


# ---------------------------------------------------------------- css/js
CSS = r"""
*{box-sizing:border-box}
:root{
  --bg:#F5F9FF; --surface:#FFFFFF; --surface-2:#EEF4FF; --border:#D8E2F2;
  --text:#001548; --text-2:#4A5A7A; --primary:#2875FF; --cyan:#10A5E4; --orange:#FF7429;
  --success:#16A36A; --warn:#E5A100; --danger:#E5484D;
  --nav-bg:#2563EB; --nav-text:#E8F0FF; --nav-active-bg:#FFFFFF; --nav-active-text:#1E40AF;
  --code-bg:#0F172A; --code-text:#E2E8F0; --shadow:0 4px 16px rgba(0,21,72,.10);
}
html[data-theme="dark"]{
  --bg:#141A24; --surface:#1E2430; --surface-2:#252B38; --border:#33405A;
  --text:#E6EBF5; --text-2:#9FB0CC; --primary:#4C8DFF; --cyan:#10A5E4; --orange:#FF7429;
  --success:#2FBF7F; --warn:#F0B400; --danger:#F0565B;
  --nav-bg:#1E40AF; --nav-text:#E8F0FF; --nav-active-bg:#FFFFFF; --nav-active-text:#1E40AF;
  --code-bg:#0B1017; --code-text:#E2E8F0; --shadow:0 4px 16px rgba(0,0,0,.35);
}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--text);
  font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",Inter,Arial,sans-serif;
  font-size:15px;line-height:1.75;-webkit-font-smoothing:antialiased}
a{color:var(--primary)}
code{font-family:Consolas,"JetBrains Mono",ui-monospace,monospace}

/* 吸顶导航：主色实底，与正文明显区分 */
.topnav{position:sticky;top:0;z-index:100;background:var(--nav-bg);color:var(--nav-text);
  height:56px;box-shadow:0 2px 8px rgba(0,0,0,.18)}
.nav-inner{max-width:1120px;margin:0 auto;height:56px;display:flex;align-items:center;gap:14px;padding:0 64px 0 20px}
.brand{flex:0 0 auto;color:#fff;font-weight:700;font-size:14px;text-decoration:none;white-space:nowrap;letter-spacing:.3px}
.navlinks{display:flex;gap:2px;overflow-x:auto;scrollbar-width:none;min-width:0;flex:1}
.navlinks::-webkit-scrollbar{display:none}
.navlinks a{flex:0 0 auto;color:var(--nav-text);text-decoration:none;font-size:13px;line-height:1.4;
  padding:6px 8px;border-radius:6px;white-space:nowrap;opacity:.92}
.navlinks a:hover{background:rgba(255,255,255,.14);opacity:1}
.navlinks a.active{background:var(--nav-active-bg);color:var(--nav-active-text);font-weight:700;opacity:1}

/* 主题切换圆钮：固定在右上角，滚动不消失 */
.theme-btn{position:fixed;top:10px;right:16px;z-index:120;width:36px;height:36px;border-radius:50%;
  border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.16);color:#fff;cursor:pointer;
  display:flex;align-items:center;justify-content:center;padding:0}
.theme-btn:hover{background:rgba(255,255,255,.28)}
.theme-btn:focus-visible{outline:2px solid #fff;outline-offset:2px}
.theme-btn svg{width:20px;height:20px}
.theme-btn .icon-sun{display:none}
html[data-theme="dark"] .theme-btn .icon-sun{display:block}
html[data-theme="dark"] .theme-btn .icon-moon{display:none}

main{max-width:1120px;margin:0 auto;padding:24px 20px 80px}
section{scroll-margin-top:76px}

/* 速览 */
.hero{background:linear-gradient(135deg,rgba(40,117,255,.12),rgba(16,165,228,.07));
  border:1px solid var(--border);border-radius:16px;padding:32px 34px;margin-bottom:8px}
.pill{display:inline-block;background:var(--primary);color:#fff;font-size:12.5px;font-weight:700;
  padding:3px 12px;border-radius:999px;letter-spacing:.5px}
.hero h1{font-size:34px;line-height:1.25;margin:14px 0 8px;letter-spacing:1px}
.hero-sub{font-size:17px;margin:0 0 10px;max-width:820px}
.hero-meta{font-size:13px;color:var(--text-2);margin:0}
.hero-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:22px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:12px 14px}
.kpi b{display:block;font-size:26px;line-height:1.2;color:var(--primary);
  font-family:Consolas,"JetBrains Mono",monospace}
.kpi span{font-size:12.5px;color:var(--text-2)}
.ov-h{font-size:20px;margin:34px 0 12px;padding-left:12px;border-left:5px solid var(--primary);line-height:1.4}
.ov-count{font-size:13px;font-weight:400;color:var(--text-2);margin-left:8px}
.ov-note{color:var(--text-2);font-size:14px;margin:0 0 12px}
.ov-note code,.doc code,.flow code{background:var(--surface-2);border:1px solid var(--border);
  border-radius:4px;padding:1px 5px;font-size:.9em}
.entry-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.entry{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;
  box-shadow:var(--shadow)}
.entry-path{font-family:Consolas,monospace;color:var(--primary);font-weight:700;font-size:15px}
.entry-name{font-weight:700;margin-top:2px}
.entry-who{display:inline-block;font-size:12px;color:var(--cyan);border:1px solid var(--cyan);
  border-radius:999px;padding:0 8px;margin:6px 0}
.entry p{margin:4px 0 0;font-size:13px;color:var(--text-2)}
.mod-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
.mod{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:13px 14px;
  display:flex;flex-direction:column;box-shadow:var(--shadow)}
.mod-top{display:flex;justify-content:space-between;align-items:center}
.mod-code{font-family:Consolas,monospace;font-weight:700;color:#fff;background:var(--primary);
  border-radius:6px;padding:0 7px;font-size:12.5px}
.mod-phase{font-size:12px;color:var(--orange);font-weight:700}
.mod-name{font-weight:700;font-size:15.5px;margin:7px 0 4px}
.mod-name code{font-weight:400;font-size:12px;color:var(--text-2);background:transparent;border:0;padding:0}
.mod p{margin:0;font-size:13px;color:var(--text-2);line-height:1.65;flex:1}
.mod-foot{font-size:12px;color:var(--text-2);margin-top:8px;padding-top:8px;border-top:1px dashed var(--border)}
.pub{font-weight:700}
.pub-yes{color:var(--success)} .pub-part{color:var(--warn)} .pub-no{color:var(--text-2)}
.flow{display:flex;flex-direction:column;gap:10px}
.flow-item{display:flex;align-items:center;gap:14px;background:var(--surface);border:1px solid var(--border);
  border-radius:12px;padding:12px 16px;box-shadow:var(--shadow)}
.flow-badge{flex:0 0 auto;width:44px;height:44px;border-radius:10px;background:var(--primary);color:#fff;
  display:flex;align-items:center;justify-content:center;font-weight:700;font-family:Consolas,monospace}
.flow-body{flex:1;min-width:0}
.flow-title{font-weight:700}
.flow-steps{font-weight:400;font-size:12.5px;color:var(--text-2);margin-left:6px;font-family:Consolas,monospace}
.flow-exit{font-size:13px;color:var(--text-2)}
.flow-tag{flex:0 0 auto;font-family:Consolas,monospace;font-size:12px;color:var(--primary);
  border:1px solid var(--primary);border-radius:6px;padding:1px 7px}
.status{font-size:12px;color:var(--text-2);background:var(--surface-2);border:1px solid var(--border);
  border-radius:999px;padding:1px 9px;white-space:nowrap}

/* 文档正文 */
section.doc{margin-top:44px;padding-top:26px;border-top:2px solid var(--border)}
.doc-title{font-size:24px;line-height:1.4;margin:0 0 14px;padding-left:14px;border-left:6px solid var(--primary)}
.doc h3{font-size:19px;margin:30px 0 10px;line-height:1.45}
.doc h4{font-size:16px;margin:24px 0 8px;line-height:1.5}
.doc h5{font-size:15px;margin:18px 0 6px}
.doc h4.step{background:var(--surface-2);border-left:4px solid var(--cyan);border-radius:6px;
  padding:8px 12px;scroll-margin-top:76px}
.doc p{margin:8px 0}
.doc ul,.doc ol{margin:8px 0;padding-left:24px}
.doc li{margin:3px 0}
.doc li.task{list-style:none;margin-left:-22px;display:flex;gap:4px;align-items:flex-start}
.doc li.task .chk{flex:0 0 auto;color:var(--primary);font-weight:700;line-height:1.75}
.doc li.task.done .chk{color:var(--success)}
.doc li.task ul,.doc li.task ol{margin:2px 0 2px 6px}
.doc blockquote{margin:12px 0;padding:10px 14px;background:var(--surface-2);border-left:4px solid var(--primary);
  border-radius:0 8px 8px 0;color:var(--text-2)}
.doc blockquote p{margin:0}
.doc hr{border:0;border-top:1px solid var(--border);margin:26px 0}
.table-wrap{overflow-x:auto;margin:12px 0;border:1px solid var(--border);border-radius:10px;background:var(--surface)}
table{border-collapse:collapse;width:100%;font-size:13.5px;line-height:1.65}
th,td{padding:8px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--border)}
th{background:var(--surface-2);font-weight:700;white-space:nowrap}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--surface-2)}
.table-wrap td code,.table-wrap th code{font-size:12.5px}
.code-wrap{margin:12px 0;border-radius:10px;overflow:hidden;border:1px solid var(--border)}
.code-lang{background:var(--surface-2);color:var(--text-2);font-size:12px;padding:4px 12px;
  font-family:Consolas,monospace;border-bottom:1px solid var(--border)}
.code-wrap pre{margin:0;padding:13px 15px;background:var(--code-bg);color:var(--code-text);
  overflow-x:auto;font-size:13px;line-height:1.6}
footer{max-width:1120px;margin:0 auto;padding:0 20px 50px;color:var(--text-2);font-size:13px}

@media (max-width:760px){
  .nav-inner{padding-right:58px}
  .brand{display:none}
  main{padding:16px 14px 60px}
  .hero{padding:22px 18px}
  .hero h1{font-size:27px}
  .flow-item{flex-wrap:wrap}
  .flow-tag{margin-left:58px}
}
@media print{
  .topnav,.theme-btn{display:none!important}
  body{background:#fff;color:#000;font-size:12pt}
  main{max-width:none;padding:0}
  section{page-break-inside:auto}
  details,table{page-break-inside:auto}
  .code-wrap pre{white-space:pre-wrap;word-break:break-all}
}
"""

EARLY_THEME_JS = r"""
<script>
(function(){try{var t=localStorage.getItem('wb-theme');document.documentElement.setAttribute('data-theme',t==='dark'?'dark':'light');}catch(e){document.documentElement.setAttribute('data-theme','light');}})();
</script>
"""

MAIN_JS = r"""
<script>
(function(){
  var root=document.documentElement;
  var btn=document.getElementById('themeBtn');
  var KEY='wb-theme';
  function label(theme){
    if(!btn) return;
    var dark=theme==='dark';
    btn.setAttribute('title',dark?'切换浅色':'切换深色');
    btn.setAttribute('aria-label',dark?'切换浅色':'切换深色');
  }
  function apply(theme){
    root.setAttribute('data-theme',theme);
    label(theme);
  }
  apply(root.getAttribute('data-theme')==='dark'?'dark':'light');
  if(btn){
    btn.addEventListener('click',function(){
      var next=root.getAttribute('data-theme')==='dark'?'light':'dark';
      apply(next);
      try{localStorage.setItem(KEY,next);}catch(e){}
    });
  }
  var nav=document.querySelector('.navlinks');
  var links=Array.prototype.slice.call(document.querySelectorAll('.navlinks a'));
  var map={};
  links.forEach(function(a){map[a.getAttribute('data-target')]=a;});
  var sections=Array.prototype.slice.call(document.querySelectorAll('main > section[id]'));
  if(!sections.length||!links.length) return;
  function spy(){
    var pos=(window.pageYOffset||document.documentElement.scrollTop||0)+130;
    var current=sections[0];
    for(var i=0;i<sections.length;i++){
      if(sections[i].offsetTop<=pos){current=sections[i];}
    }
    links.forEach(function(a){a.classList.toggle('active',a.getAttribute('data-target')===current.id);});
    var act=map[current.id];
    if(act&&nav){
      var left=act.offsetLeft-nav.offsetLeft;
      if(left<nav.scrollLeft||left+act.offsetWidth>nav.scrollLeft+nav.clientWidth-20){
        nav.scrollLeft=Math.max(0,left-40);
      }
    }
  }
  var ticking=false;
  window.addEventListener('scroll',function(){
    if(ticking) return;
    ticking=true;
    window.requestAnimationFrame(function(){spy();ticking=false;});
  },{passive:true});
  window.addEventListener('resize',spy);
  spy();
})();
</script>
"""

SUN_SVG = (
    '<svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
    'stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/>'
    '<path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M18.7 5.3L17 7M7 17l-1.7 1.7"/></svg>'
)
MOON_SVG = (
    '<svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    '<path d="M20.5 14.2A8.6 8.6 0 0 1 9.8 3.5a8.6 8.6 0 1 0 10.7 10.7z"/></svg>'
)


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    files = sorted(DOCS.glob("*.md"))
    if not files:
        print("[ERROR] docs/ 下没有找到 md 文件")
        return 1

    docs_html: list[str] = []
    nav_items: list[str] = [('<a href="#overview" data-target="overview" class="active">速览</a>')]
    steps: list[tuple[str, str]] = []

    for f in files:
        num = f.name[:2]
        if not num.isdigit():
            continue
        md = f.read_text(encoding="utf-8")
        for m in STEP_RE.finditer(md):
            steps.append((m.group(1), m.group(2).strip()))
        label = NAV_LABELS.get(num, num + " " + f.stem[3:])
        nav_items.append(f'<a href="#doc-{num}" data-target="doc-{num}">{esc(label)}</a>')
        docs_html.append(
            f'<section class="doc" id="doc-{num}">\n{render_markdown(md)}\n</section>'
        )

    overview = build_overview(steps)
    title = "个人工作台 · 产品方案阅读版 v1"
    doc = (
        "<!DOCTYPE html>\n"
        '<html lang="zh-CN" data-theme="light">\n<head>\n'
        '<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{title}</title>\n"
        "<style>" + CSS + "</style>\n"
        + EARLY_THEME_JS
        + "\n</head>\n<body>\n"
        '<header class="topnav"><div class="nav-inner">'
        '<a class="brand" href="#overview">个人工作台 · v1</a>'
        '<nav class="navlinks" aria-label="章节导航">' + "".join(nav_items) + "</nav></div></header>\n"
        '<button id="themeBtn" class="theme-btn" type="button" title="切换深色" aria-label="切换深色">'
        + SUN_SVG + MOON_SVG + "</button>\n"
        "<main>\n" + overview + "\n" + "\n".join(docs_html) + "\n</main>\n"
        f'<footer>本文档为生成物，唯一权威源是 <code>docs/*.md</code>；修改 Markdown 后运行 '
        f"<code>python 工具-生成方案阅读版.py</code> 重新生成本页。生成日期：{UPDATED}。</footer>\n"
        + MAIN_JS
        + "\n</body>\n</html>\n"
    )
    OUT.write_text(doc, encoding="utf-8", newline="\n")
    print("[OK] generated:", OUT.name, "| docs:", len(docs_html), "| steps:", len(steps), "| bytes:", len(doc.encode("utf-8")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
