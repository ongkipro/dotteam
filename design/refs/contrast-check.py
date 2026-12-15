#!/usr/bin/env python3
"""Recompute the explicit A1a contrast matrix from canonical spec 03."""
from pathlib import Path
import re
import sys
import math

SPEC = Path(__file__).resolve().parents[2] / "docs/spec/03-design-system.md"
HEX = re.compile(r"#[0-9A-Fa-f]{6}")

def luminance(value):
    if not HEX.fullmatch(value):
        raise ValueError(f"Invalid sRGB color: {value}")
    channels = [int(value[i:i+2], 16) / 255 for i in (1, 3, 5)]
    linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in channels]
    return sum(c * w for c, w in zip(linear, (0.2126, 0.7152, 0.0722)))

def contrast(a, b):
    x, y = sorted((luminance(a), luminance(b)))
    return (y + 0.05) / (x + 0.05)

def main():
    doc = SPEC.read_text(encoding="utf-8")
    before, matrix = doc.split("### Contrast matrix — A1a", 1)
    matrix = matrix.split("Use [WCAG contrast guidance]", 1)[0]
    colors = {}
    for name, value in re.findall(r"^\| ([^|]+?) \| (#[0-9A-Fa-f]{6}) \|$", before, re.M):
        if name in colors:
            raise ValueError(f"Duplicate color: {name}")
        colors[name] = value
    surfaces = ["canvas", "surface", "muted", "soft indigo", "soft blue", "soft violet",
                "soft green", "soft amber", "soft red", "soft pink", "soft teal", "soft cyan"]
    matching = [("brand", "soft indigo"), ("blue", "soft blue"), ("violet", "soft violet"),
                ("teal text", "soft teal"), ("success text", "soft green"),
                ("warning text", "soft amber"), ("danger text", "soft red"),
                ("info text", "soft blue"), ("pink text", "soft pink"), ("cyan text", "soft cyan")]
    expected = {}
    def require(fg, bg, minimum):
        expected[fg, bg] = max(expected.get((fg, bg), 0), minimum)
    for fg in ("text", "text-secondary", "text-muted"):
        for bg in surfaces:
            require(fg, bg, 4.5)
    for fg, bg in matching:
        require(fg, bg, 4.5)
        require(fg, "canvas", 4.5)
    for bg in ("brand", "brand hover", "brand pressed", "danger text", "danger hover", "danger pressed"):
        require("canvas", bg, 4.5)
    for bg in surfaces:
        require("control boundary", bg, 3.0)
        require("brand", bg, 3.0)
    found = set()
    errors = []
    for line in matrix.splitlines():
        if not line.startswith("|") or line.startswith("|---") or line.startswith("| Foreground"):
            continue
        parts = [v.strip() for v in line.strip("|").split("|")]
        if len(parts) != 4:
            errors.append(f"Malformed contrast row: {line}")
            continue
        fg, bg, threshold, displayed = parts
        key = (fg, bg)
        if key in found:
            errors.append(f"Duplicate pair: {key}")
        found.add(key)
        minimum, claimed = float(threshold), float(displayed)
        if not math.isfinite(minimum) or not math.isfinite(claimed) or minimum < expected.get(key, 4.5):
            errors.append(f"Invalid/weak threshold: {key}")
        actual = contrast(colors[fg], colors[bg])
        if actual < minimum or abs(actual - claimed) > 0.005001:
            errors.append(f"{fg} / {bg}: actual {actual:.4f}, displayed {claimed}, minimum {minimum}")
    if expected.keys() - found:
        errors.append(f"Missing required pairs: {sorted(expected.keys() - found)}")
    if found - expected.keys():
        errors.append(f"Unexpected pairs; update explicit contract: {sorted(found - expected.keys())}")
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"PASS: {len(found)} explicit solid-color contrast pairs; rendered UI remains UNVERIFIED")
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
