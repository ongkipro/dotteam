#!/usr/bin/env python3
"""Fail when a relative Markdown link in the repository points to a missing file."""
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parent.parent
link = re.compile(r"\]\(([^)\s]+)\)")
checked = broken = 0
for doc in sorted(root.rglob("*.md")):
    if any(part in {".git", "node_modules", ".pi"} for part in doc.relative_to(root).parts):
        continue
    for match in link.finditer(doc.read_text(encoding="utf-8")):
        target = match.group(1).split("#", 1)[0]
        if not target or target.startswith(("http://", "https://", "mailto:")):
            continue
        checked += 1
        if not (doc.parent / target).resolve().exists():
            broken += 1
            print(f"BROKEN {doc.relative_to(root)} -> {target}")
print(f"md-links: {checked} relative links, {broken} broken")
sys.exit(1 if broken else 0)
