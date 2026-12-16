#!/usr/bin/env python3
"""Validate relative Markdown links, #heading anchors, and basic text hygiene."""
from __future__ import annotations

import pathlib
import re
import sys
import tempfile
from urllib.parse import unquote

SKIP_PARTS = {".git", "node_modules", ".pi"}
LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\n]+)\)")
HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$")
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
EXTERNAL_RE = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//)", re.I)
INVISIBLE_RE = re.compile(
    "[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\U000e0000-\U000e007f]"
)
CONFLICT_START_RE = re.compile(r"^<{7}(?:\s|$)")
CONFLICT_END_RE = re.compile(r"^>{7}(?:\s|$)")
CONFLICT_MID_RE = re.compile(r"^={7}$")
CONFLICT_DIFF3_RE = re.compile(r"^\|{7}\s")


def visible_lines(text: str) -> list[tuple[int, str]]:
    """Return (lineno, line) outside CommonMark fenced code blocks."""
    out: list[tuple[int, str]] = []
    fence_char: str | None = None
    fence_len = 0
    for idx, line in enumerate(text.splitlines(), 1):
        match = FENCE_RE.match(line)
        if match:
            marker = match.group(1)
            rest = line[match.end():]
            if fence_char is None:
                if marker[0] == "`" and "`" in rest:
                    out.append((idx, line))
                    continue
                fence_char, fence_len = marker[0], len(marker)
                continue
            if marker[0] == fence_char and len(marker) >= fence_len and not rest.strip():
                fence_char, fence_len = None, 0
                continue
        if fence_char is None:
            out.append((idx, line))
    return out


def strip_inline_code(line: str) -> str:
    """Remove CommonMark single- and multi-backtick inline code spans."""
    out: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        if line[i] != "`":
            out.append(line[i])
            i += 1
            continue
        run_end = i
        while run_end < n and line[run_end] == "`":
            run_end += 1
        tick_len = run_end - i
        j = run_end
        closed_at: int | None = None
        while j < n:
            if line[j] == "`":
                close_end = j
                while close_end < n and line[close_end] == "`":
                    close_end += 1
                if close_end - j == tick_len:
                    closed_at = close_end
                    break
                j = close_end
            else:
                j += 1
        if closed_at is not None:
            i = closed_at
        else:
            out.append(line[i:run_end])
            i = run_end
    return "".join(out)


def github_slug(heading: str) -> str:
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", heading)
    text = text.replace("`", "").strip().lower()
    text = re.sub(r"[^\w\s-]", "", text)
    return re.sub(r"\s", "-", text)


def collect_anchors(text: str) -> set[str]:
    anchors: set[str] = set()
    counts: dict[str, int] = {}
    for _, line in visible_lines(text):
        match = HEADING_RE.match(line)
        if not match:
            continue
        base = github_slug(match.group(1))
        if not base:
            continue
        seen = counts.get(base, 0)
        anchors.add(base if seen == 0 else f"{base}-{seen}")
        counts[base] = seen + 1
    return anchors


def parse_target(raw: str) -> str:
    value = raw.strip()
    if value.startswith("<") and ">" in value:
        value = value[1 : value.index(">")]
    else:
        value = re.split(r'\s+["\']', value, maxsplit=1)[0]
    return unquote(value.strip())


def scan_tree(root: pathlib.Path) -> tuple[int, list[str]]:
    root_resolved = root.resolve()
    docs = [
        p
        for p in sorted(root_resolved.rglob("*.md"))
        if not any(part in SKIP_PARTS for part in p.relative_to(root_resolved).parts)
    ]
    anchor_cache: dict[pathlib.Path, set[str]] = {}
    checked = 0
    issues: list[str] = []

    def get_anchors(path: pathlib.Path) -> set[str]:
        resolved = path.resolve()
        if resolved not in anchor_cache:
            anchor_cache[resolved] = collect_anchors(resolved.read_text(encoding="utf-8"))
        return anchor_cache[resolved]

    for doc in docs:
        rel = doc.relative_to(root_resolved).as_posix()
        text = doc.read_text(encoding="utf-8")
        inv_hits = sorted({f"U+{ord(c):04X}" for c in INVISIBLE_RE.findall(text)})
        if inv_hits:
            issues.append(f"HYGIENE {rel}: invisible/bidi character(s) {', '.join(inv_hits[:5])}")

        in_conflict = False
        for lineno, line in visible_lines(text):
            if CONFLICT_START_RE.match(line):
                in_conflict = True
                issues.append(f"CONFLICT {rel}:{lineno}: leftover merge conflict marker")
            elif CONFLICT_END_RE.match(line):
                in_conflict = False
                issues.append(f"CONFLICT {rel}:{lineno}: leftover merge conflict marker")
            elif in_conflict and (CONFLICT_MID_RE.match(line) or CONFLICT_DIFF3_RE.match(line)):
                issues.append(f"CONFLICT {rel}:{lineno}: leftover merge conflict marker")

            stripped = strip_inline_code(line)
            for match in LINK_RE.finditer(stripped):
                target = parse_target(match.group(1))
                if not target or EXTERNAL_RE.match(target):
                    continue
                has_hash = "#" in target
                path_part, _, frag = target.partition("#")
                path_part = path_part.split("?", 1)[0]
                checked += 1

                if path_part.startswith("/"):
                    issues.append(f"BROKEN {rel}:{lineno} -> {target} (absolute path)")
                    continue

                resolved = (doc.parent / path_part).resolve() if path_part else doc.resolve()
                if not resolved.is_relative_to(root_resolved):
                    issues.append(f"BROKEN {rel}:{lineno} -> {target} (escapes repository root)")
                    continue
                if not resolved.exists():
                    issues.append(f"BROKEN {rel}:{lineno} -> {target}")
                    continue
                if has_hash:
                    if not frag:
                        issues.append(f"BROKEN_ANCHOR {rel}:{lineno} -> {target} (empty anchor)")
                    elif resolved.is_file() and resolved.suffix.lower() == ".md":
                        if frag.lower() not in get_anchors(resolved):
                            issues.append(f"BROKEN_ANCHOR {rel}:{lineno} -> {target}")
    return checked, issues


def self_test() -> int:
    failures: list[str] = []

    def expect(cond: bool, msg: str) -> None:
        if not cond:
            failures.append(msg)

    with tempfile.TemporaryDirectory(prefix="md-links-test.") as tmp:
        root = pathlib.Path(tmp)
        (root / "target.md").write_text("# Intro\n\n## Section\n\n## Section\n", encoding="utf-8")
        (root / "good.md").write_text(
            "Setext Title\n"
            "=======\n"
            "[ok](target.md#section)\n"
            "[dup](target.md#section-1)\n"
            "[self](#local)\n"
            "`[inline-ignored](missing.md)`\n"
            "``[double-backtick-ignored](missing.md)``\n"
            "```md\n"
            "[fenced-ignored](missing.md#nope)\n"
            "<<<<<<< fenced\n"
            "```\n"
            "## Local\n",
            encoding="utf-8",
        )
        checked, issues = scan_tree(root)
        expect(checked == 3 and not issues, f"valid fixture failed: checked={checked} issues={issues}")

        cases = [
            ("bad_file.md", "[broken](nope.md)\n", "BROKEN bad_file.md:1"),
            ("bad_anchor.md", "[bad](target.md#missing)\n", "BROKEN_ANCHOR bad_anchor.md:1"),
            ("empty_anchor.md", "[empty](#)\n", "BROKEN_ANCHOR empty_anchor.md:1"),
            ("empty_file_anchor.md", "[empty](target.md#)\n", "BROKEN_ANCHOR empty_file_anchor.md:1"),
            ("abs_escape.md", "[escape](/etc/hosts)\n", "BROKEN abs_escape.md:1"),
            ("rel_escape.md", "[escape](../../../../../../etc/hosts)\n", "BROKEN rel_escape.md:1"),
            ("triple_inline.md", "```foo``` text [broken](missing.md)\n", "BROKEN triple_inline.md:1"),
            ("double_inner.md", "Use ``a ` b`` and [broken](missing.md) plus `c`.\n", "BROKEN double_inner.md:1"),
            ("bad_bidi.md", "hidden\u200btext\n", "HYGIENE bad_bidi.md"),
            ("bad_conflict.md", "<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> main\n", "CONFLICT bad_conflict.md:1"),
        ]
        for filename, body, needle in cases:
            case_path = root / filename
            case_path.write_text(body, encoding="utf-8")
            _, case_issues = scan_tree(root)
            expect(any(needle in item for item in case_issues), f"{filename}: expected '{needle}', got {case_issues}")
            case_path.unlink()

    if failures:
        for item in failures:
            print(f"SELF-TEST FAIL: {item}", file=sys.stderr)
        return 1
    print("md-links --self-test: PASS (10 negative + Setext/fence/backtick cases verified)")
    return 0


def main() -> int:
    if sys.argv[1:] == ["--self-test"]:
        return self_test()
    if len(sys.argv) > 1:
        print("Usage: check-md-links.py [--self-test]", file=sys.stderr)
        return 2
    root = pathlib.Path(__file__).resolve().parent.parent
    checked, issues = scan_tree(root)
    for issue in issues:
        print(issue)
    print(f"md-links: {checked} relative links, {len(issues)} broken")
    return 1 if issues else 0


if __name__ == "__main__":
    raise SystemExit(main())
