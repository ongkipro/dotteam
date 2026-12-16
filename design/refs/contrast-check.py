#!/usr/bin/env python3
"""Recompute the explicit A1a token palette, contrast matrix, module accents, and component states from spec 03.

Canonical token definitions and foreground/background pairings MUST live in the structured A1a
tables (Token | Value, Foreground | Background | Minimum | Calculated, Module | Accent, and
Component); prose notes never authorize unlisted color combinations.
"""
from pathlib import Path
import html
import math
import re
import sys

try:
    from markdown_it import MarkdownIt
except ImportError:
    MarkdownIt = None

SPEC = Path(__file__).resolve().parents[2] / "docs/spec/03-design-system.md"
HEX = re.compile(r"#[0-9A-Fa-f]{6}")
ANY_HEX = re.compile(r"(?<![0-9a-f])#[0-9a-f]{3,8}(?![0-9a-f])")
CSS_COLOR_FUNC = re.compile(
    r"(?<![a-z0-9-])(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\s*\("
)
SEP_CELL = re.compile(r"^:?-+:?$")
HEADING_RE = re.compile(r"^\s*(#{1,6})\s+(.*?)\s*#*\s*$")
ACCENT_RE = re.compile(r"^([^/()]+?)\s*/\s*([^/()]+?)(?:\s*\(([^()]+)\))?$")
BLOCKQUOTE_PREFIX = re.compile(r"^(?:\s*>\s*)+")
HTML_TAG_RE = re.compile(
    r"</?[A-Za-z][A-Za-z0-9-]*(?:\s+(?:\"[^\"]*\"|'[^']*'|[^<>\"'])*)?/?>|<!--[\s\S]*?-->"
)
MD_ESCAPE_RE = re.compile(r"\\([!\"#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~])")
HTML_TABLE_RE = re.compile(r"<\s*table\b", re.I)

BASELINE_HEADING = "A1a design baseline — owner-approved direction"
MATRIX_HEADING = "Contrast matrix — A1a"

TOKEN_HEADERS = ["Token", "Value"]
MATRIX_HEADERS = ["Foreground", "Background", "Minimum", "Calculated"]
MODULE_HEADERS = ["Module", "Accent (icon/tag; not full page)"]

ALLOWED_OUTSIDE_TABLES: dict[tuple[str, ...], int] = {
    ("Width (proposed starting point)", "Layout"): 4,
    ("Surface", "Required adaptation"): 7,
    ("Role", "Size / line height", "Weight"): 7,
    ("Component", "Default / hover / active / disabled / feedback"): 8,
    ("Shell mode", "Layout dimensions / behavior"): 5,
    ("Data state", "Presentation contract"): 8,
}

EXPECTED_AST_TABLE_SHAPES = [
    (2, 33),
    (4, 84),
    (2, 10),
    (2, 4),
    (2, 7),
    (3, 7),
    (2, 8),
    (2, 5),
    (2, 8),
]

EXPECTED_TOKENS = {
    "canvas",
    "surface",
    "muted",
    "border",
    "control boundary",
    "text",
    "text-secondary",
    "text-muted",
    "brand",
    "brand hover",
    "brand pressed",
    "brand decorative",
    "blue",
    "violet",
    "teal",
    "teal text",
    "success text",
    "warning text",
    "danger text",
    "danger hover",
    "danger pressed",
    "info text",
    "pink text",
    "cyan text",
    "soft indigo",
    "soft blue",
    "soft violet",
    "soft green",
    "soft amber",
    "soft red",
    "soft pink",
    "soft teal",
    "soft cyan",
}

EXPECTED_MODULES = {
    "Overview / Reports",
    "My Work",
    "Projects / AI",
    "Communication",
    "Teams",
    "Workflow",
    "Finance",
    "Assets",
    "Knowledge / Settings / Integrations",
    "Clients",
}

ALLOWED_MODULE_NOTES = {
    "category label, not a warning",
    "category label, not a success state",
}

EXPECTED_COMPONENTS = {
    "Primary button",
    "Secondary button",
    "Destructive button",
    "Input/select",
    "Navigation row",
    "Badge",
    "Drawer/dialog",
    "Metric/chart",
}

INTERACTIVE_TEXT_COMPONENTS = {
    "Primary button",
    "Secondary button",
    "Destructive button",
    "Input/select",
    "Navigation row",
}

HISTORICAL_HEX_NORM = (
    "the former #64748b on muted surface was 4.34:1; use text-muted instead."
)
SHADOW_RGBA_NORM = "0 8px 24px rgba(23,32,51,.10)"
HISTORICAL_PROSE_EXCLUSIONS = (
    HISTORICAL_HEX_NORM,
    "decorative border on white is approximately 1.23:1 and is deliberately excluded from control uses.",
)

TOKEN_ALIAS_MAP = {name: name for name in EXPECTED_TOKENS}
TOKEN_ALIAS_MAP["white"] = "canvas"
TOK_PAT = "|".join(sorted((re.escape(k) for k in TOKEN_ALIAS_MAP), key=len, reverse=True))
ON_RE = re.compile(
    rf"(?<![a-z0-9-])({TOK_PAT})(?:\s+(?:on|over|against)\s+|\s*/\s*)({TOK_PAT})(?:\s+surface)?(?![a-z0-9-])"
)
PAIR_PROSE_RE = ON_RE
STATE_BG_RE = re.compile(
    rf"\b(hover|pressed)(?:\s*[:=\-]\s*|\s+)({TOK_PAT})(?![a-z0-9-])"
)
STATE_FG_RE = re.compile(
    rf"\b(placeholder|invalid)(?:\s*[:=\-]\s*|\s+)({TOK_PAT})(?![a-z0-9-])"
)
RAW_STATE_BG_CLAUSE_RE = re.compile(
    r"\b(hover|pressed)(?:\s*[:=\-]\s*|\s+)([a-z0-9-]+(?:\s+[a-z0-9-]+)?)(?=[;,.\)]|$)"
)
RAW_STATE_FG_CLAUSE_RE = re.compile(
    r"\b(placeholder|invalid)(?:\s*[:=\-]\s*|\s+)([a-z0-9-]+(?:\s+[a-z0-9-]+)?)(?=[;,.\)]|$)"
)
RAW_STATE_PAIR_CLAUSE_RE = re.compile(
    r"\b(disabled|selected)(?:\s*[:=\-]\s*|\s+)([^;,.\)]+)"
)
DECORATIVE_IN_COMPONENT_RE = re.compile(
    r"(?<![a-z0-9-])(?:brand decorative|border|(?<!soft )teal(?! text))(?![a-z0-9-])"
)


def luminance(value: str) -> float:
    if not HEX.fullmatch(value):
        raise ValueError(f"Invalid sRGB color: {value}")
    channels = [int(value[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [
        v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
        for v in channels
    ]
    return sum(c * w for c, w in zip(linear, (0.2126, 0.7152, 0.0722)))


def contrast(a: str, b: str) -> float:
    x, y = sorted((luminance(a), luminance(b)))
    return (y + 0.05) / (x + 0.05)


def blockquote_depth(line: str) -> int:
    m = BLOCKQUOTE_PREFIX.match(line)
    return m.group(0).count(">") if m else 0


def unquote_line(line: str) -> str:
    return BLOCKQUOTE_PREFIX.sub("", line)


def normalize_cell(cell: str) -> str:
    cleaned = html.unescape(cell)
    cleaned = MD_ESCAPE_RE.sub(r"\1", cleaned)
    cleaned = HTML_TAG_RE.sub(" ", cleaned)
    cleaned = re.sub(r"[*_`~]", "", cleaned)
    return " ".join(cleaned.split()).lower()


def split_gfm_row(line: str) -> list[str] | None:
    stripped = unquote_line(line).strip()
    if "|" not in stripped:
        return None
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def is_separator_cells(cells: list[str] | None) -> bool:
    return bool(cells) and all(SEP_CELL.fullmatch(cell) for cell in cells)


def verify_markdown_ast_tables(doc: str) -> list[str]:
    """When markdown_it is installed, assert rendered GFM AST tables match the 9 canonical shapes
    and reject raw HTML, code blocks, or blockquotes in the AST."""
    if MarkdownIt is None:
        return []
    md = MarkdownIt("commonmark").enable("table")
    tokens = md.parse(doc)
    ast_errors: list[str] = []
    shapes: list[tuple[int, int]] = []
    in_table = False
    in_thead = False
    in_tbody = False
    cols = 0
    body_rows = 0

    for tok in tokens:
        if tok.type in ("html_block", "html_inline", "fence", "code_block", "blockquote_open"):
            ast_errors.append(f"Forbidden Markdown AST node {tok.type!r}: {tok.content!r}")
        for child in tok.children or []:
            if child.type in ("html_block", "html_inline"):
                ast_errors.append(
                    f"Forbidden inline Markdown AST node {child.type!r}: {child.content!r}"
                )
        if tok.type == "table_open":
            in_table = True
            cols = 0
            body_rows = 0
        elif tok.type == "thead_open" and in_table:
            in_thead = True
        elif tok.type == "thead_close" and in_table:
            in_thead = False
        elif tok.type == "th_open" and in_thead:
            cols += 1
        elif tok.type == "tbody_open" and in_table:
            in_tbody = True
        elif tok.type == "tbody_close" and in_table:
            in_tbody = False
        elif tok.type == "tr_open" and in_tbody:
            body_rows += 1
        elif tok.type == "table_close" and in_table:
            shapes.append((cols, body_rows))
            in_table = False

    if shapes != EXPECTED_AST_TABLE_SHAPES:
        ast_errors.append(
            f"Markdown AST table shapes mismatch: expected {EXPECTED_AST_TABLE_SHAPES}, got {shapes}"
        )
    return ast_errors


def slice_document_sections(
    doc: str,
) -> tuple[list[str], int, int, int, list[str]]:
    """Return (lines, h2_start, matrix_idx, h2_end, errors) with structural safety checks."""
    lines = doc.splitlines()
    errors: list[str] = []

    if HTML_TABLE_RE.search(doc):
        errors.append("HTML <table> tags are forbidden in canonical spec 03")
    if HTML_TAG_RE.search(doc):
        errors.append("Raw HTML tags or comments are forbidden in canonical spec 03")

    errors.extend(verify_markdown_ast_tables(doc))

    for idx, line in enumerate(lines, 1):
        stripped = line.lstrip()
        if stripped.startswith(("```", "~~~")):
            errors.append(f"Unexpected code fence in canonical spec 03 (line {idx}): {line!r}")
        if blockquote_depth(line) > 0 and ("|" in line or HEADING_RE.match(unquote_line(line))):
            errors.append(
                f"Blockquoted table or heading is forbidden in canonical spec 03 (line {idx}): {line!r}"
            )

    h2_start: int | None = None
    h2_end: int | None = None

    for idx, line in enumerate(lines):
        m = HEADING_RE.match(unquote_line(line))
        if not m:
            continue
        level, title = len(m.group(1)), m.group(2).strip()
        if h2_start is None:
            if level == 2 and title == BASELINE_HEADING:
                h2_start = idx
        elif level <= 2:
            h2_end = idx
            break

    if h2_start is None:
        return lines, -1, -1, -1, errors + [f"Missing H2 heading: {BASELINE_HEADING!r}"]
    if h2_end is None:
        return lines, -1, -1, -1, errors + [
            f"Missing terminating H1/H2 heading after {BASELINE_HEADING!r}"
        ]

    norm_baseline = normalize_cell(BASELINE_HEADING)
    norm_matrix = normalize_cell(MATRIX_HEADING)

    for idx, line in enumerate(lines):
        if h2_start <= idx < h2_end:
            continue
        m = HEADING_RE.match(unquote_line(line))
        if m:
            norm_title = normalize_cell(m.group(2))
            if norm_title in (norm_baseline, norm_matrix) or "contrast matrix" in norm_title:
                errors.append(
                    f"Duplicate A1a/contrast heading outside A1a section (line {idx + 1}): {line!r}"
                )

    subheadings: list[tuple[int, int, str]] = []
    for idx in range(h2_start + 1, h2_end):
        m = HEADING_RE.match(unquote_line(lines[idx]))
        if m:
            subheadings.append((idx, len(m.group(1)), m.group(2).strip()))

    matrix_subs = [item for item in subheadings if item[1] == 3 and item[2] == MATRIX_HEADING]
    other_subs = [item for item in subheadings if not (item[1] == 3 and item[2] == MATRIX_HEADING)]
    if len(matrix_subs) != 1:
        return lines, -1, -1, -1, errors + [
            f"Expected exactly 1 H3 heading {MATRIX_HEADING!r}, found {len(matrix_subs)}"
        ]
    if other_subs:
        errors.append(
            "Unexpected extra subheadings inside A1a baseline section: "
            + ", ".join(f"H{lvl} {title!r}" for _, lvl, title in other_subs)
        )

    return lines, h2_start, matrix_subs[0][0], h2_end, errors


def parse_section_tables(
    lines: list[str], start_idx: int, end_idx: int, label: str
) -> tuple[list[tuple[list[str], list[tuple[int, str, list[str] | None]]]], set[int], list[str]]:
    """Parse all GFM tables within lines[start_idx:end_idx] using 0-based global line indices."""
    tables: list[tuple[list[str], list[tuple[int, str, list[str] | None]]]] = []
    consumed: set[int] = set()
    errors: list[str] = []

    i = start_idx
    while i < end_idx:
        depth = blockquote_depth(lines[i])
        headers = split_gfm_row(lines[i])
        if headers is not None and i + 1 < end_idx and blockquote_depth(lines[i + 1]) == depth:
            sep_cells = split_gfm_row(lines[i + 1])
            if (
                sep_cells is not None
                and len(sep_cells) == len(headers)
                and is_separator_cells(sep_cells)
            ):
                if depth > 0:
                    errors.append(
                        f"Blockquoted table forbidden in {label} (line {i + 1}): {lines[i]!r}"
                    )
                rows: list[tuple[int, str, list[str] | None]] = []
                consumed.add(i)
                consumed.add(i + 1)
                j = i + 2
                while (
                    j < end_idx
                    and blockquote_depth(lines[j]) == depth
                    and unquote_line(lines[j]).strip()
                    and not HEADING_RE.match(unquote_line(lines[j]))
                ):
                    consumed.add(j)
                    parts = split_gfm_row(lines[j])
                    rows.append((j + 1, lines[j], parts))
                    j += 1
                tables.append((headers, rows))
                i = j
                continue
        i += 1

    for idx in range(start_idx, end_idx):
        if idx in consumed:
            continue
        if "|" in unquote_line(lines[idx]):
            errors.append(
                f"Stray or malformed table line in {label} (line {idx + 1}): {lines[idx]!r}"
            )

    return tables, consumed, errors


def check_document(doc: str) -> tuple[int, int, int, list[str]]:
    lines, h2_start, matrix_idx, h2_end, errors = slice_document_sections(doc)
    if h2_start < 0:
        return 0, 0, 0, errors

    # Pre-A1a section: zero tables and zero stray pipe lines.
    before_tables, _, before_parse_errors = parse_section_tables(
        lines, 0, h2_start, "pre-A1a section"
    )
    errors.extend(before_parse_errors)
    if before_tables:
        errors.append(
            f"Unexpected table(s) before A1a baseline section: {[t[0] for t in before_tables]}"
        )

    # Token table inside A1a H2 (before H3 Contrast matrix).
    token_tables, token_consumed, token_parse_errors = parse_section_tables(
        lines, h2_start + 1, matrix_idx, "token section"
    )
    errors.extend(token_parse_errors)

    colors: dict[str, str] = {}
    token_data_line_indices: set[int] = set()
    if len(token_tables) != 1 or token_tables[0][0] != TOKEN_HEADERS:
        errors.append(
            f"Expected exactly 1 token table {TOKEN_HEADERS}, found {[t[0] for t in token_tables]}"
        )
    else:
        for lineno, raw, parts in token_tables[0][1]:
            if not parts or len(parts) != 2 or is_separator_cells(parts):
                errors.append(f"Malformed token row (line {lineno}): {raw!r}")
                continue
            name, value = parts
            if name in colors:
                errors.append(f"Duplicate color token: {name}")
                continue
            if not HEX.fullmatch(value):
                errors.append(f"Invalid sRGB hex for token {name!r}: {value!r}")
                continue
            colors[name] = value
            token_data_line_indices.add(lineno - 1)

    missing_tokens = sorted(EXPECTED_TOKENS - colors.keys())
    unexpected_tokens = sorted(colors.keys() - EXPECTED_TOKENS)
    if missing_tokens:
        errors.append(f"Missing required tokens: {missing_tokens}")
    if unexpected_tokens:
        errors.append(f"Unexpected tokens; update explicit contract: {unexpected_tokens}")

    # Whole-document normalized hex & CSS color literal check outside the 33-row token table.
    non_token_text = "\n".join(
        line for idx, line in enumerate(lines) if idx not in token_data_line_indices
    )
    norm_non_token = normalize_cell(non_token_text)
    hex_scan = norm_non_token.replace(HISTORICAL_HEX_NORM, " ", 1)
    for m in ANY_HEX.finditer(hex_scan):
        errors.append(
            f"Unexpected hex color literal outside canonical token table: {m.group(0)!r}"
        )
    css_scan = norm_non_token.replace(SHADOW_RGBA_NORM, " ", 1)
    for m in CSS_COLOR_FUNC.finditer(css_scan):
        errors.append(
            f"Unexpected CSS color function outside approved shadow example: {m.group(0)!r}"
        )

    surfaces = [
        "canvas",
        "surface",
        "muted",
        "soft indigo",
        "soft blue",
        "soft violet",
        "soft green",
        "soft amber",
        "soft red",
        "soft pink",
        "soft teal",
        "soft cyan",
    ]
    matching = [
        ("brand", "soft indigo"),
        ("blue", "soft blue"),
        ("violet", "soft violet"),
        ("teal text", "soft teal"),
        ("success text", "soft green"),
        ("warning text", "soft amber"),
        ("danger text", "soft red"),
        ("info text", "soft blue"),
        ("pink text", "soft pink"),
        ("cyan text", "soft cyan"),
    ]
    expected: dict[tuple[str, str], float] = {}

    def require(fg: str, bg: str, minimum: float) -> None:
        expected[fg, bg] = max(expected.get((fg, bg), 0.0), minimum)

    for fg in ("text", "text-secondary", "text-muted"):
        for bg in surfaces:
            require(fg, bg, 4.5)
    for fg, bg in matching:
        require(fg, bg, 4.5)
        require(fg, "canvas", 4.5)
    for bg in (
        "brand",
        "brand hover",
        "brand pressed",
        "danger text",
        "danger hover",
        "danger pressed",
    ):
        require("canvas", bg, 4.5)
    for bg in surfaces:
        require("control boundary", bg, 3.0)
        require("brand", bg, 3.0)

    # Contrast matrix + module accent table inside H3 Contrast matrix — A1a.
    contrast_tables, contrast_consumed, contrast_parse_errors = parse_section_tables(
        lines, matrix_idx + 1, h2_end, "contrast section"
    )
    errors.extend(contrast_parse_errors)

    found: set[tuple[str, str]] = set()
    seen_modules: set[str] = set()

    if (
        len(contrast_tables) != 2
        or contrast_tables[0][0] != MATRIX_HEADERS
        or contrast_tables[1][0] != MODULE_HEADERS
    ):
        errors.append(
            "Expected exactly 2 tables (contrast matrix and module accents) in contrast section, "
            f"found {[t[0] for t in contrast_tables]}"
        )
    else:
        for lineno, raw, parts in contrast_tables[0][1]:
            if not parts or len(parts) != 4 or is_separator_cells(parts):
                errors.append(f"Malformed contrast row (line {lineno}): {raw!r}")
                continue
            fg, bg, threshold, displayed = parts
            key = (fg, bg)
            if key in found:
                errors.append(f"Duplicate pair: {key}")
            found.add(key)
            try:
                minimum = float(threshold)
                claimed = float(displayed)
            except ValueError:
                errors.append(f"Non-numeric threshold/ratio for {key}: {raw!r}")
                continue
            if (
                not math.isfinite(minimum)
                or not math.isfinite(claimed)
                or minimum < expected.get(key, 4.5)
            ):
                errors.append(f"Invalid/weak threshold: {key}")
            if fg not in colors or bg not in colors:
                errors.append(f"Unknown color token in pair {key}")
                continue
            actual = contrast(colors[fg], colors[bg])
            if actual < minimum or abs(actual - claimed) > 0.005001:
                errors.append(
                    f"{fg} / {bg}: actual {actual:.4f}, displayed {claimed}, minimum {minimum}"
                )

        module_rows = contrast_tables[1][1]
        if not module_rows:
            errors.append("Module accent table has no rows")
        for lineno, raw, parts in module_rows:
            if not parts or len(parts) != 2 or is_separator_cells(parts):
                errors.append(f"Malformed module accent row (line {lineno}): {raw!r}")
                continue
            module_name, accent_spec = parts
            if not module_name:
                errors.append(f"Empty module name (line {lineno}): {raw!r}")
                continue
            if module_name in seen_modules:
                errors.append(f"Duplicate module accent entry: {module_name!r}")
                continue
            seen_modules.add(module_name)
            m = ACCENT_RE.fullmatch(accent_spec)
            if not m:
                errors.append(
                    f"Malformed module accent pair for {module_name!r}: {accent_spec!r}"
                )
                continue
            note = m.group(3)
            if note is not None and note.strip() not in ALLOWED_MODULE_NOTES:
                errors.append(
                    f"Disallowed module accent annotation for {module_name!r}: {note!r}"
                )
                continue
            fg, bg = m.group(1).strip(), m.group(2).strip()
            key = (fg, bg)
            if fg not in colors or bg not in colors:
                errors.append(f"Module {module_name!r} references unknown color token in {key}")
                continue
            actual = contrast(colors[fg], colors[bg])
            if key not in found or expected.get(key, 0.0) < 4.5 or actual < 4.5:
                errors.append(
                    f"Module {module_name!r} accent {key} is not an approved >=4.5:1 contrast matrix pair "
                    f"(actual {actual:.4f}:1)"
                )

        missing_modules = sorted(EXPECTED_MODULES - seen_modules)
        unexpected_modules = sorted(seen_modules - EXPECTED_MODULES)
        if missing_modules:
            errors.append(f"Missing required module accent rows: {missing_modules}")
        if unexpected_modules:
            errors.append(
                f"Unexpected module accent rows; update explicit contract: {unexpected_modules}"
            )

    if expected.keys() - found:
        errors.append(f"Missing required pairs: {sorted(expected.keys() - found)}")
    if found - expected.keys():
        errors.append(
            f"Unexpected pairs; update explicit contract: {sorted(found - expected.keys())}"
        )

    # Whole-document normalized cross-line token-pair check outside A1a tables (catches multi-line
    # `white on\nteal`, bold `**white** on **teal**`, or `teal / canvas` in prose & outside tables).
    a1a_table_indices = token_consumed | contrast_consumed
    prose_and_outside_lines = [
        "" if idx in a1a_table_indices else line for idx, line in enumerate(lines)
    ]
    used_exclusions: set[str] = set()
    for block in re.split(r"\n\s*\n", "\n".join(prose_and_outside_lines)):
        if not block.strip():
            continue
        norm_block = normalize_cell(block)
        for excl in HISTORICAL_PROSE_EXCLUSIONS:
            if excl not in used_exclusions and excl in norm_block:
                norm_block = norm_block.replace(excl, " ", 1)
                used_exclusions.add(excl)
        for m in PAIR_PROSE_RE.finditer(norm_block):
            fg = TOKEN_ALIAS_MAP[m.group(1)]
            bg = TOKEN_ALIAS_MAP[m.group(2)]
            key = (fg, bg)
            if key not in found or expected.get(key, 0.0) < 4.5:
                errors.append(
                    f"Unapproved token pair {key} in {m.group(0)!r}"
                )

    # Post-A1a sections: strictly validate EVERY table's headers, exact row counts, row widths,
    # and Component state pairs.
    after_tables, _, after_parse_errors = parse_section_tables(
        lines, h2_end, len(lines), "post-A1a section"
    )
    errors.extend(after_parse_errors)

    seen_components: set[str] = set()
    found_component_table = False

    for headers, rows in after_tables:
        header_tuple = tuple(headers)
        norm_headers = [normalize_cell(h) for h in headers]
        if header_tuple not in ALLOWED_OUTSIDE_TABLES:
            errors.append(
                f"Unexpected table outside A1a section: {headers!r} (normalized: {norm_headers!r})"
            )
            continue

        expected_rows = ALLOWED_OUTSIDE_TABLES[header_tuple]
        if len(rows) != expected_rows:
            errors.append(
                f"Unexpected row count in {headers[0]!r} table: expected {expected_rows}, got {len(rows)}"
            )

        for lineno, raw, parts in rows:
            if not parts or len(parts) != len(headers) or is_separator_cells(parts):
                errors.append(
                    f"Malformed row in {headers[0]!r} table (line {lineno}): {raw!r}"
                )

        if header_tuple == ("Component", "Default / hover / active / disabled / feedback"):
            found_component_table = True
            for lineno, raw, parts in rows:
                if not parts or len(parts) != 2 or is_separator_cells(parts):
                    continue
                comp_name, spec_text = parts
                if comp_name in seen_components:
                    errors.append(f"Duplicate Component table row: {comp_name!r} (line {lineno})")
                    continue
                seen_components.add(comp_name)
                spec_norm = normalize_cell(spec_text)

                if DECORATIVE_IN_COMPONENT_RE.search(spec_norm):
                    errors.append(
                        f"Component {comp_name!r} references decorative-only token in {spec_text!r} (line {lineno})"
                    )

                on_matches = list(ON_RE.finditer(spec_norm))
                if comp_name in INTERACTIVE_TEXT_COMPONENTS:
                    if not on_matches:
                        errors.append(
                            f"Component {comp_name!r} missing base '<fg> on <bg>' pair (line {lineno})"
                        )
                        continue
                    base_fg = TOKEN_ALIAS_MAP[on_matches[0].group(1)]
                    base_bg = TOKEN_ALIAS_MAP[on_matches[0].group(2)]

                    for state_word, raw_target in RAW_STATE_BG_CLAUSE_RE.findall(spec_norm):
                        target = raw_target.strip()
                        if target == "as above":
                            continue
                        if target not in TOKEN_ALIAS_MAP:
                            errors.append(
                                f"Component {comp_name!r} {state_word} references unknown token {target!r} (line {lineno})"
                            )
                            continue
                        bg_tok = TOKEN_ALIAS_MAP[target]
                        key = (base_fg, bg_tok)
                        if key not in found or expected.get(key, 0.0) < 4.5:
                            errors.append(
                                f"Component {comp_name!r} {state_word} state pair {key} is not an approved >=4.5:1 pair (line {lineno})"
                            )

                    for m in STATE_BG_RE.finditer(spec_norm):
                        bg_tok = TOKEN_ALIAS_MAP[m.group(2)]
                        key = (base_fg, bg_tok)
                        if key not in found or expected.get(key, 0.0) < 4.5:
                            errors.append(
                                f"Component {comp_name!r} {m.group(1)} state pair {key} is not an approved >=4.5:1 pair (line {lineno})"
                            )

                    for state_word, raw_target in RAW_STATE_FG_CLAUSE_RE.findall(spec_norm):
                        target = raw_target.strip()
                        if target not in TOKEN_ALIAS_MAP:
                            # Handle phrasing like "invalid danger text and explanatory message"
                            matched_prefix = next(
                                (k for k in sorted(TOKEN_ALIAS_MAP, key=len, reverse=True) if target.startswith(k + " ")),
                                None,
                            )
                            if matched_prefix is None:
                                errors.append(
                                    f"Component {comp_name!r} {state_word} references unknown token {target!r} (line {lineno})"
                                )
                                continue
                            target = matched_prefix
                        fg_tok = TOKEN_ALIAS_MAP[target]
                        key = (fg_tok, base_bg)
                        if key not in found or expected.get(key, 0.0) < 4.5:
                            errors.append(
                                f"Component {comp_name!r} {state_word} state pair {key} is not an approved >=4.5:1 pair (line {lineno})"
                            )

                    for m in STATE_FG_RE.finditer(spec_norm):
                        fg_tok = TOKEN_ALIAS_MAP[m.group(2)]
                        key = (fg_tok, base_bg)
                        if key not in found or expected.get(key, 0.0) < 4.5:
                            errors.append(
                                f"Component {comp_name!r} {m.group(1)} state pair {key} is not an approved >=4.5:1 pair (line {lineno})"
                            )

                    for state_word, clause in RAW_STATE_PAIR_CLAUSE_RE.findall(spec_norm):
                        clause_clean = clause.strip()
                        if clause_clean in ("as above", "muted surface"):
                            continue
                        if not ON_RE.search(clause_clean):
                            errors.append(
                                f"Component {comp_name!r} {state_word} clause {clause_clean!r} missing verified token pair (line {lineno})"
                            )

    if not found_component_table:
        errors.append("Missing canonical Component contract table in post-A1a section")
    else:
        missing_comps = sorted(EXPECTED_COMPONENTS - seen_components)
        unexpected_comps = sorted(seen_components - EXPECTED_COMPONENTS)
        if missing_comps:
            errors.append(f"Missing required Component rows: {missing_comps}")
        if unexpected_comps:
            errors.append(f"Unexpected Component rows: {unexpected_comps}")

    return len(colors), len(found), len(seen_modules), errors


def run_self_test(doc: str) -> int:
    token_count, pair_count, module_count, base_errors = check_document(doc)
    if base_errors or token_count != 33 or pair_count != 84 or module_count != 10:
        print(
            f"SELF-TEST FAIL: canonical spec unexpected result: "
            f"tokens={token_count}, pairs={pair_count}, modules={module_count}, errors={base_errors}",
            file=sys.stderr,
        )
        return 1

    last_row = "| brand | soft cyan | 3.0 | 6.04 |"
    wcag_line = (
        "Use [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) "
        "and [non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). "
        "New foreground/background combinations or custom client colors must be explicitly checked before adoption. "
        "Recalculate actual rendered states during implementation."
    )
    teams_row = "| Teams | teal text / soft teal |"
    clients_row = "| Clients | pink text / soft pink |"
    components_heading = "## Components and layout"
    mobile_width_row = (
        "| <768px | Dedicated mobile app shell, bottom nav, stacked summaries, full-screen detail |"
    )
    assert last_row in doc, "Expected canonical final matrix row"
    assert wcag_line in doc, "Expected canonical WCAG paragraph"
    assert teams_row in doc, "Expected canonical Teams module accent row"
    assert clients_row in doc, "Expected canonical Clients module accent row"
    assert components_heading in doc, "Expected canonical Components and layout heading"
    assert mobile_width_row in doc, "Expected canonical <768px width row"

    cases = [
        (
            "indented failing row",
            doc.replace(last_row, last_row + "\n  | text-muted | brand | 4.5 | 1.14 |", 1),
        ),
        (
            "leading-pipe-omitted failing row",
            doc.replace(last_row, last_row + "\nteal | canvas | 4.5 | 3.74 |", 1),
        ),
        (
            "detached row after blank line",
            doc.replace(last_row, last_row + "\n\n  | teal | canvas | 4.5 | 3.74 |", 1),
        ),
        (
            "missing decorative token teal",
            doc.replace("| teal | #0D9488 |\n", "", 1),
        ),
        (
            "missing decorative token border",
            doc.replace("| border | #E2E8F0 |\n", "", 1),
        ),
        (
            "missing decorative token brand decorative",
            doc.replace("| brand decorative | #6366F1 |\n", "", 1),
        ),
        (
            "malformed hex on decorative token teal",
            doc.replace("| teal | #0D9488 |", "| teal | #xyz |", 1),
        ),
        (
            "missing required pair",
            doc.replace(last_row + "\n", "", 1),
        ),
        (
            "stale displayed ratio",
            doc.replace(last_row, "| brand | soft cyan | 3.0 | 6.99 |", 1),
        ),
        (
            "detached failing row after WCAG paragraph",
            doc.replace(wcag_line, wcag_line + "\n\n| teal | canvas | 4.5 | 3.74 |", 1),
        ),
        (
            "second contrast table after WCAG paragraph",
            doc.replace(
                wcag_line,
                wcag_line
                + "\n\n| Foreground | Background | Minimum | Calculated |\n|---|---|---:|---:|\n| teal | canvas | 4.5 | 3.74 |",
                1,
            ),
        ),
        (
            "unapproved module accent pair teal / canvas",
            doc.replace(teams_row, "| Teams | teal / canvas |", 1),
        ),
        (
            "lowercase contrast table outside A1a",
            doc.replace(
                components_heading,
                components_heading
                + "\n\n| foreground | background | minimum | calculated |\n|---|---|---:|---:|\n| teal | canvas | 4.5 | 3.74 |",
                1,
            ),
        ),
        (
            "bold-header contrast table outside A1a",
            doc.replace(
                components_heading,
                components_heading
                + "\n\n| **Foreground** | **Background** | **Minimum** | **Calculated** |\n|---|---|---:|---:|\n| teal | canvas | 4.5 | 3.74 |",
                1,
            ),
        ),
        (
            "blockquoted contrast table outside A1a",
            doc.replace(
                components_heading,
                components_heading
                + "\n\n> | foreground | background | minimum | calculated |\n> |---|---|---:|---:|\n> | teal | canvas | 4.5 | 3.74 |",
                1,
            ),
        ),
        (
            "missing Clients module accent row",
            doc.replace(clients_row + "\n", "", 1),
        ),
        (
            "extra module accent row",
            doc.replace(clients_row, clients_row + "\n| Extra | brand / soft indigo |", 1),
        ),
        (
            "renamed Clients -> Projects module accent row",
            doc.replace(clients_row, "| Projects | pink text / soft pink |", 1),
        ),
        (
            "blockquoted contrast table glued after Width table (no blank line)",
            doc.replace(
                mobile_width_row,
                mobile_width_row
                + "\n> | foreground | background | minimum | calculated |\n> |---|---|---:|---:|\n> | teal | canvas | 4.5 | 3.74 |",
                1,
            ),
        ),
        (
            "same-width table glued after Width table (no blank line)",
            doc.replace(
                mobile_width_row,
                mobile_width_row + "\n| Token | Value |\n|---|---|\n| teal | #FFFFFF |",
                1,
            ),
        ),
        (
            "hex literal in prose inside A1a section",
            doc.replace(
                wcag_line,
                wcag_line + "\n\nNormal text: #FFFFFF on #FFFFFF, minimum 4.5:1.",
                1,
            ),
        ),
        (
            "bold markdown unapproved pair in Component table",
            doc.replace("white on brand", "**white** on **teal**", 1),
        ),
        (
            "unapproved hover token in Component table",
            doc.replace("hover brand hover", "hover teal", 1),
        ),
        (
            "italic-wrapped hex literals in prose",
            doc.replace(
                wcag_line,
                wcag_line + "\n\nNormal text: _#FFFFFF_ on _#FFFFFF_.",
                1,
            ),
        ),
        (
            "italic-wrapped rgb() literal in prose",
            doc.replace(
                wcag_line,
                wcag_line + "\n\nNormal text: _rgb(255,255,255)_ on white.",
                1,
            ),
        ),
        (
            "colon-syntax unapproved hover: teal in Component table",
            doc.replace("hover brand hover", "hover: teal", 1),
        ),
        (
            "colon-syntax unapproved placeholder: teal in Component table",
            doc.replace("placeholder text-muted", "placeholder: teal", 1),
        ),
        (
            "multiline white on\\nteal in prose",
            doc.replace(
                wcag_line,
                wcag_line + "\n\nExample: white on\nteal.",
                1,
            ),
        ),
        (
            "short-separator |--|--| table glued after Width table",
            doc.replace(
                mobile_width_row,
                mobile_width_row + "\n| Extra | Pair |\n|--|--|\n| teal | teal / canvas |",
                1,
            ),
        ),
        (
            "html-tag hover: _#FFFFFF_;<br> after <768px",
            doc.replace("hover brand hover;", "hover: _#FFFFFF_;<br>", 1),
        ),
        (
            "html-tag hover: _rgb(255,255,255)_;<br> after <768px",
            doc.replace("hover brand hover;", "hover: _rgb(255,255,255)_;<br>", 1),
        ),
        (
            "spaceless slash pair disabled white/muted in Component table",
            doc.replace("disabled text-muted on muted", "disabled white/muted", 1),
        ),
        (
            "html tag with < inside quoted attribute",
            doc.replace("hover brand hover;", 'hover brand hover;<br title="<768px">', 1),
        ),
        (
            "unapproved pair inside module accent annotation",
            doc.replace(teams_row, "| Teams | teal text / soft teal (selected white/muted) |", 1),
        ),
    ]

    for name, mutated in cases:
        _, _, _, errs = check_document(mutated)
        if not errs:
            print(f"SELF-TEST FAIL: case {name!r} unexpectedly passed", file=sys.stderr)
            return 1

    print(
        f"SELF-TEST PASS: canonical 33/84/10 valid and all {len(cases)} negative regression cases rejected"
    )
    return 0


def main() -> int:
    doc = SPEC.read_text(encoding="utf-8")
    if "--self-test" in sys.argv[1:]:
        return run_self_test(doc)
    token_count, pair_count, module_count, errors = check_document(doc)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(
        f"PASS: {token_count} sRGB tokens, {pair_count} explicit solid-color contrast pairs, "
        f"and {module_count} module accents; rendered UI remains UNVERIFIED"
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)
