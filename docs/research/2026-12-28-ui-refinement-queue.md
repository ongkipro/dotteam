# UI Refinement Queue — DEC-052 "Quiet structure" (`TASK-240`–`TASK-248`)

Recorded on 2026-12-28. The owner asked for fewer borders (fields included),
complete hover and selected states, tidier sections and components, a benchmark
from several sources, a validated concept and a step-by-step implementation.
The concept below comes from a benchmark, an audit of the code and pictures, and
three competing concepts read by three critics. **No rule here is built yet**;
[`STATUS.md`](../../STATUS.md) says what is. Paths are relative to `apps/web/`
unless they start with `docs/` or `design/`.

## Decisions on the open questions

1. **Outline buttons get the light `border` edge** (1.23:1). Their text identifies
   them (WCAG 1.4.11); fields keep 3.42:1. An outline button that acts as a field
   keeps `border-input`. Icon-only buttons become ghost.
2. **Overview puts work first**, and conversations, projects and counts beside it
   from about 1200 px.
3. **The phone tab bar stays while a room is open.** Hiding it would change the
   navigation contract that the Messages repairs were just proven against; the
   picture target of `U21` drops by 57 px.
4. **Messages gets no phone tab of its own** before the comparison that spec 04 asks for.
5. **The pilot does not stop the work.** After `TASK-242` an independent visual
   verdict decides and the owner gets the pictures; a later wish of the owner
   changes the shared parts, not every screen.

## Task map

`U01`–`U34` below are steps inside these tasks. New screens of Batches 06 to 08
are built on the parts of `TASK-241` from the start.

| Task | Steps | Depends on |
|---|---|---|
| `TASK-240` Tokens and primitives | `U01`–`U07` | none |
| `TASK-241` Shared components | `U08`–`U14` | `TASK-240` |
| `TASK-242` Pilot: tasks and task detail | `U15`, `U16` | `TASK-241`, `TASK-121` |
| `TASK-243` Second panel, shell and page header | `U17`, `U18` | `TASK-242`, `TASK-202` |
| `TASK-244` Start pages, Inbox, Search, Activity | `U19`, `U20` | `TASK-243` |
| `TASK-245` Messages | `U21` | `TASK-243` |
| `TASK-246` Projects, Updates, Timeline, Calendar, Teams | `U22`–`U24` | `TASK-243` |
| `TASK-247` Client editor, sharing, settings, remaining forms | `U25`–`U27` | `TASK-244`–`TASK-246` |
| `TASK-248` Forgotten details | `U28`–`U34` | `TASK-247` |

The contracts of `TASK-242` to `TASK-248` are written when their stage opens,
from the steps below and the code of that day.

## Contracts

### TASK-240: Quiet tokens and primitives
- **Requirement:** AC-17 (constraints: AC-04, AC-16, `DEC-009`, `DEC-029`, `DEC-052`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/app/styles/**`, `apps/web/src/app/index.css`, `apps/web/src/components/ui/**`, `apps/web/public/offline.css`, `apps/web/tests/unit/**`, `apps/web/tests/e2e/**`, `docs/spec/03-design-system.md`, `design/refs/contrast-check.py`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `packages/**`, `design/admin-contract.json`
- **Canonical Contract Owners:** `ui.tokens`, `ui.primitives`
- **Accepted Invariants:** Sections 2.1 to 2.4 below. The 33 tokens keep their values. Fields, checkboxes and radios keep an edge of at least 3:1 in every state except focus, where the brand ring takes its place. No state change moves the layout. Selection never rests on colour alone. Accessible names and `data-*` hooks stay. No new package.
- **Depends On:** none
- **Visual Contract:** 390/1366/1536 px, pointer, keyboard, touch, forced colors and reduced motion.
- **Regression Checks:** `ui-primitives-states-e2e`, `dialog-footer-e2e`, `theme-palette-unit`, `ui-frame-guard-unit`, `contrast-check`, `e2e-shards`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Done when:** Steps `U01` to `U07` meet their "Done when"; an outline button acting as a field is listed and keeps `border-input`; pictures before and after of Overview, Tasks, a dialog and Messages have an independent visual `APPROVE`.
- **Verification:** `e2e:ui-primitives-states`, `e2e:dialog-footer`, `unit:theme-palette`, `unit:ui-frame-guard`, `python3 -B design/refs/contrast-check.py`, `e2e-shards`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Reopen Conditions:** A control without a visible edge, focus mark or selected mark in any state.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Screens under `apps/web/src/app/features/**`, new shared components.
- **Escalation Conditions:** A token value, the geometry contract or a feature screen must change.

### TASK-241: Shared parts for quiet screens
- **Requirement:** AC-17 (constraints: AC-04, AC-16, `DEC-029`, `DEC-052`)
- **Risk Level:** R2
- **Job:** implementation
- **Capability:** `admin-dashboard`, `admin-product-ux`, `shadcn-ui`, `ui-validation`
- **Execution Class:** judgment
- **Model / Provider / Reasoning:** resolved at run start
- **Allowed Paths:** `apps/web/src/components/**`, `apps/web/tests/unit/**`, `apps/web/tests/e2e/**`, `docs/spec/03-design-system.md`, `CODEMAP.md`
- **Protected Paths:** `apps/web/worker/**`, `apps/web/src/lib/**`, `apps/web/src/db/**`, `packages/**`, `design/admin-contract.json`, `apps/web/src/app/features/**`
- **Canonical Contract Owners:** `ui.primitives`, `ui.layout`
- **Accepted Invariants:** Sections 2.2 to 2.7 below. A dirty form never closes without a question; a busy one never closes. Every part has a real caller by `TASK-242` or in a Batch 06 screen, else it is not built. Existing users of a changed part keep their behavior and names.
- **Depends On:** TASK-240
- **Visual Contract:** 390/1366/1536 px, pointer, keyboard, touch and forced colors.
- **Regression Checks:** `ui-shared-parts-e2e`, `ui-frame-guard-unit`, `ui-primitives-dialog-close-unit`, `e2e-shards`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Done when:** Steps `U08` to `U14` meet their "Done when"; each part has its state matrix in a browser test; additions A1 and A2 of section 8 hold; an independent visual `APPROVE` covers the matrix.
- **Verification:** `e2e:ui-shared-parts`, `unit:ui-frame-guard`, `unit:ui-primitives-dialog-close`, `e2e-shards`, `ui-gate-all`, `typecheck`, `lint`, `codemap-check`, `project-check`
- **Reopen Conditions:** Typed text is lost on closing, or a screen needs its own copy of a part.
- **Rollback/Migration State:** Revert the files; no data.
- **Non-Scope:** Moving existing screens to the parts.
- **Escalation Conditions:** A part needs a server or route change.

## Concept

## 1. What a person will notice

1. Lists, tables and sections lose their frames; thin lines remain only between records.
2. Text in a list starts on the same left edge as its heading.
3. Typing fields are the clearest boxes on the page. Buttons become lighter than fields.
4. Fields, selects and checkboxes react to the pointer. Focus is one clean frame, not two.
5. Menus show clearly which option is active, and the thick frame around an open menu is gone.
6. "Selected" is always a small indigo bar, an underline or a check, never only a pale color.
7. A row highlights only if clicking it does something.
8. On wide screens a task opens in a second panel beside the list, with one dividing line.
9. Pages say their name once, so the first record sits higher, most of all on the phone.
10. Closing a form with typed text asks first.

## 2. Rules

**No new hex value.** The 33 A1a tokens stay. Ratios were recalculated from `theme.css`.

### 2.1 Tokens and contrast pairs

- `--color-accent` and `--color-sidebar-accent`: `surface` becomes `muted` (hover on white 1.05 becomes 1.10).
- This does not reach the hard-coded `hover:bg-surface` classes in 22 files. Each is replaced in its own screen task.
- The sidebar is painted `surface`, so hover there is only 1.05. Its hover must also darken the text to `text`.

Add eight pairs to the spec 03 matrix (84 becomes 92):

| Pair | Ratio | Pair | Ratio |
|---|---|---|---|
| success text / muted | 4.58 | text / border | 13.20 |
| warning text / muted | 4.58 | text-secondary / border | 6.15 |
| danger text / muted | 5.91 | brand / border | 5.10 |
| info text / muted | 6.12 | danger text / border | 5.25 |

**Forbidden pairs:**
- success (4.485) or warning (4.491) text on soft indigo
- `text-muted` on `border` (4.47)
- a field or checkbox on `border` (2.78)

### 2.2 Borders

Separate in this order: space, heading and alignment, one hairline, pale fill, frame. Use one separator per edge and **at most one frame between page and control**. An overlay counts as that frame.

| Allowed | Classes |
|---|---|
| Field, checkbox, radio | `border border-input` (3.42:1) |
| Outline button with a text label | `border border-border` (decision 1 above) |
| Between records | 1px `border-border`, none after the last |
| Pane edge | one vertical `border-border` |
| Menu, popover, select list | `border border-border` + shadow |
| Movable or separate object (board card, deliverable, client preview) | `rounded-lg border border-border`, no shadow |
| Pinned header or footer | one line, only while content scrolls beneath |
| Month grid | inner lines, no outer frame |

- **Not allowed around:** section, list, table, notice, badge, choice row, empty state, form group, dialog or sheet with a scrim.
- Borderless overlays, notices and active filters carry `border border-transparent`, which reappears in forced colors.

### 2.3 Fields

An empty field on white is recognised only by its edge, so the edge needs 3:1. A muted fill reaches 1.10 and `border` 1.23. The full `control-boundary` rectangle therefore stays, with no underline-only or borderless fields.

| State | Classes or rule |
|---|---|
| Rest, filled | `rounded-md border border-input bg-background`, **no shadow** |
| Hover | `hover:border-text-secondary` (7.58); select also `hover:bg-muted` |
| Focus | `focus-visible:border-transparent` + the existing global ring (2px gap, 2px brand): one frame, no layout shift |
| Open select | `data-[state=open]:border-ring` |
| Error | `aria-invalid:border-destructive aria-invalid:inset-ring-1 aria-invalid:inset-ring-destructive`; the red edge stays visible on focus; icon and message below |
| Disabled | `bg-muted text-muted-foreground border-border`; reason in text |
| Read-only | label + plain value, "Not set" if empty. If it must stay a control: `bg-surface`, normal edge, no hover, **mandatory** note linked by `aria-describedby` |

- **Size:** 36px, 32px in toolbars, 44px for `max-md` and `pointer-coarse` (tablets too). Text 14px, 16px on phone.
- **Spacing:** label to field 6, field to hint or error 4, field to field 16, group to group 24.
- **Width:** date 11rem, number 8rem with unit. Paired dates share a row.
- **Composer:** the wrapper owns the edge and the textarea has none. The wrapper shows the ring only while the textarea has focus; Send keeps its own.
- **Filters** are ghost buttons, not fields. Active: soft indigo, brand text, value in words. The clear x is a **separate** button beside it, 44px on touch.

### 2.4 State table

| State | Data row | Nav, room | Ghost button | Outline button | Tab | Menu option |
|---|---|---|---|---|---|---|
| Rest | clear | text-secondary | clear | white, light edge | text-secondary | clear |
| Hover | `muted`, only if clickable | `muted` + `text` | `muted`; inside a row `border` | `muted` | `text` | as active |
| Pressed | `muted` | `muted` | `border` | `border` | `muted` | `muted` |
| Focus | inset 2px brand | inset 2px brand | global ring | global ring | global ring | `muted` + 1px brand outline |
| Selected | `muted` + 2px brand bar | soft indigo + bar + brand text | n/a | n/a | 2px brand underline | check |
| Disabled | text-muted, no hover | text-muted | clear, text-muted | `muted`, text-muted | text-muted | text-muted + reason |

- **Bar or check is mandatory:** soft indigo against muted is only 1.02:1.
- **Data rows never use soft indigo,** because they contain amber and green words.
- **Ghost inside a row** needs the darker hover; `muted` on `muted` is invisible. Colored ghost text stays within the pairs in 2.1.
- **Menu options use a real `outline`, not `ring` or `inset-ring`.** The unlayered `:focus-visible` rule rewrites the shared ring variables, and any ring utility would print them.
- **Busy:** `aria-disabled` + `aria-busy`, width and focus kept, spinner + label, no hover. `Button` must itself block click and Enter, because `aria-disabled` does not.
- **Segmented:** muted track, white active piece, 2px brand mark. **Toggle filter:** soft indigo + check.
- **Font weight never changes on selection.**
- **Forced colors:** focus = 2px `Highlight` outline; selected = `Highlight` bar. The shapes stay different.

### 2.5 Sections and pages

- **Steps:** 4 title to meta, 12 title to content, 16 toolbar to list, 24 header to content, 32 between sections. No rule between sections.
- **Type:** page 24/32, section 18/24, panel section 16/24, all 600.
- **Widths:** `full` (max 1280, board unlimited), `reading` (768), `split` (main + 320, gap 32). Project tabs always use `full`.
- **Header:** parent link, title, one meta line, actions at the end, one primary. In a project the project name is visible and the tab name is a visually hidden heading.
- **Phone header:** the 64px bar becomes contextual: back, title, one action, search.
- **Lists:** the container gets `-mx-3` and rows get `px-3`, so text meets the heading edge. 12px fits even the 12px gutter. Hairlines start at the text. Fills are square. Inside dialogs and scroll areas: no outset.
- **Rows:** 44px for one line, about 60px for two, at least 52px on phone.
- **Tables:** the outset sits on the `DataTable` root, never on `<tr>`. Header 40px, 12px `text-secondary`; numbers right-aligned and tabular.
- **Notices:** soft fill, icon, **mandatory title** for warning and danger. The fills are only 1.04 to 1.09, so words carry the meaning.

### 2.6 Second panel ("panel 2")

- 360 to 420px, one left hairline, no card inside, no scrim, no focus trap. Labelled `complementary`; Escape and Back close it; the open row stays selected.
- It docks by **container width**, not viewport: only when the main area is at least 1136px, so the list keeps about 750px.
  - 1536 or 1440 with sidebar: docked.
  - 1366 with sidebar: overlay sheet, as today.
  - 1366 with the 48px rail: docked.
  - Phone: full screen.
- While docked the task table shows Title, Status, Assignee and Due.
- In Messages the thread takes this place. Never a fourth column.

### 2.7 Components

| Add | Replaces |
|---|---|
| `RowList`, `Row`, `RowLink` | 44 framed lists, five hover behaviours |
| `Page`, `PageHeader`, `Section`, `LinkTabs` | six widths, 28 `h1` places, mixed title sizes |
| `Field`, `FieldError`, `FormNotice` | six `FieldError` copies, three conflict looks |
| `ChoiceRow`, `Switch` | ten native inputs, bordered option cards |
| `FilterMenu`, `FilterSheet`, `SearchField`, `ToggleChip`, `Segmented` | four filter copies, several "on" looks |
| `CommandDialog` with `dirty` and `busy` | seven dialog wrappers |
| `PropertyList`, `StatusLabel`, `StaleNotice`, `LoadMore`, `IconButton`, `TimeText` | local copies |

**Remove at the end:** button `secondary`, `CARD_FRAME`, `FRAMED_CARD`, `FAILED_STATE_CLASS`, local height and no-pulse classes.

**No new package:** `ChoiceRow` styles native radios and uses the existing Checkbox.

## 3. Forgotten details, by value

1. Typed text is lost when most dialogs and sheets close.
2. Inbox mentions and Search updates open the page, not the comment or update.
3. Every browser tab is called "DotTeam".
4. Menu options are about 32px high on phones.
5. Loading bars are nearly invisible (1.05:1) and do not match the result's shape.
6. Focus disappears in Windows High Contrast.
7. The project peek and activity drawer are not in the address, so Back leaves the page.
8. Back loses the scroll position; "‹ Projects" loses the filters.
9. Icon-only buttons have no tooltip; cut names cannot be read on touch.
10. A failed load can look like an empty list.
11. Today's times show the full date, year and WIB.
12. A page error removes the whole navigation; the first load is a white screen.
13. No pointer cursor on buttons.
14. No copy link for tasks, projects, updates and handovers.
15. No offline notice outside Messages.
16. No print or reduced-motion rules in the workspace.

## 4. What stays

- A1a palette, white canvas, light only, one indigo, system font, radii, 64/256/48 shell
- 3:1 field edge, labels above fields, 2px brand focus ring with 2px gap
- Status as dot or icon plus word; reasons for At risk and Blocked
- Five phone tabs, until the comparison spec 04 asks for
- The two vertical pane edges in Messages, the "New" marker, reply indent, retained-history notice
- Board cards, month grid, client page and its preview frame
- "Move to" as a visible action with its accessible name; confirmations; conflict texts; permissions; routes; `data-*` hooks
- Filled primary and destructive buttons with their darker hover and pressed colors

## 5. Steps

**Common done-when (every task):** typecheck, lint and touched tests pass; no sideways scroll at 390; test hooks and accessible names unchanged unless the task says so.

**Pictures (P):** 390, 1366 and 1536 before and after, plus a blurred copy. If groups merge, add space first, then a hairline.

**Frame count (F):** closed, visible four-sided borders inside `main` in the first view, including outline buttons. Excluded: fields, checkboxes, board cards, overlays.

### Stage 1: tokens and primitives

| Task | Goal and files | Depends | Done when | Risk |
|---|---|---|---|---|
| **U01** Rules | Border and state rules, eight pairs. `docs/spec/03-design-system.md`, `design/refs/contrast-check.py`, `DECISIONS.md` | decision 1 | Checker and `--self-test` pass with 92 pairs. Checker facts: it pins table shapes, whitelists tables and rejects the word `border` in Component rows, so write rules as prose or extend shapes and self-test together | Medium: contract |
| **U02** Guards | Frame counter and falling static count. New `tests/e2e/helpers/frames.ts`, `tests/unit/ui-frame-guard.test.ts` | none | Baseline recorded; test fails on one added framed string; allow list names each real object | Low |
| **U03** Base styles | `src/app/styles/theme.css`, `index.css`: accent remap; global ring excludes `menu`, `listbox`, `dialog`, `alertdialog`, `menuitem*`, `option`; forced-colors, reduced-motion and cursor rules | U01 | Open menu panel has no brand ring; forced-colors test finds an outline on button, field, tab, row; palette test green | Medium: global. Merge with U06, otherwise options lose their focus mark |
| **U04** Buttons | `src/components/ui/button.tsx`, `public/offline.css`: light outline edge, no shadow, pressed `border`, clear disabled ghost, `busy`, 44px on touch | U03 | State matrix in `ui-primitives-states.spec.ts` covers 5 variants x rest, hover, pressed, focus, disabled, busy; busy sends once on double click and Enter; `offline.css` matches | Medium: 210 uses. First list outline buttons that act as fields and give them `border-input` |
| **U05** Fields | `src/components/ui/input.tsx`, `textarea.tsx`, `select.tsx` (trigger), `checkbox.tsx` | U03 | Matrix: rest, hover, focus, error, error + focus, disabled, read-only; edge at least 3:1; no size change on focus; checkbox box 16px at all widths | Medium: pinned test colors change |
| **U06** Menus and tabs | `dropdown-menu.tsx`, `select.tsx` (options), `tabs.tsx` | U03, U05 | Active option has a visible outline by mouse and keyboard; options 44px at 390; tab width equal before and after selection; `dialog-footer.spec.ts` updated | Medium |
| **U07** Surfaces | `table.tsx`, `skeleton.tsx`, `alert.tsx`, `badge.tsx`, `dialog.tsx`, `alert-dialog.tsx`, `sheet.tsx` | U03 | No hover on base rows; skeleton uses `border` and is still; four notice tones; overlays return an edge in forced colors | Low |

After U07: P on Overview, Tasks, a dialog and Messages, before continuing.

### Stage 2: shared components

New files live under `src/components/`. Each gets a render test covering its state matrix.

| Task | Goal and files | Depends | Done when | Risk |
|---|---|---|---|---|
| **U08** Rows | `list/row-list.tsx` | U07 | Clickable, selected and plain rows; row text x equals heading x within 1px; no hover on plain rows; bar visible in forced colors | Low |
| **U09** Page parts | `layout/page.tsx`, `page-header.tsx`, `section.tsx`, `link-tabs.tsx` | U07 | Three widths; heading level is a prop; one `h1` | Low |
| **U10** Forms | `forms/field.tsx`, `form-notice.tsx`, `choice-row.tsx`, `ui/switch.tsx`, `ui/form.tsx` | U05 | Label, hint and error linked by id; optional marked one way; choice row matrix; 44px on touch | Medium |
| **U11** Filters | `filters/filter-menu.tsx`, `filter-sheet.tsx`, `search-field.tsx`, `ui/toggle-chip.tsx`, `ui/segmented.tsx` | U06 | One toolbar height; clear is its own button; focus stays on the filter after use | Low |
| **U12** Dialog frame | `ui/command-dialog.tsx`, `ui/responsive-dialog.tsx`, `tests/unit/ui-primitives-dialog-close.test.ts` | U04, U10 | Dirty: outside click does nothing; Escape, X and Cancel ask Keep editing or Discard in the footer; busy blocks close; focus returns | Medium: data loss |
| **U13** Record parts | `detail/property-list.tsx`, `coordination/status-label.tsx`, `data-state/data-state.tsx`, `stale-notice.tsx`, `load-more.tsx`, `ui/icon-button.tsx` | U04 | Failed and empty look different; Load more keeps focus; icon button always has label + tooltip. Keep `DataState` padding as a temporary default until callers migrate | Low |
| **U14** Tables | `data-table/data-table.tsx` | U07, U08 | No frame; text on page edge; bar and focus not clipped; hover only with `onRowClick`; five users checked | Medium: `overflow-hidden` clips today |

### Stage 3: screens

`features/` means `src/app/features/`. New screens of the next batches (knowledge, workflows, clients, finance, assets) start directly on U08 to U14, and the frame guard rejects anything else.

| Task | Goal and files | Depends | Done when (1366 unless stated) | Risk |
|---|---|---|---|---|
| **U15** Tasks, **pilot** | `features/project-tasks/*` page, toolbar, list and board files; `components/execution/task-card.tsx`, `task-row.tsx`. "Move to" becomes a visible ghost; phone uses rows + Filters sheet | Stage 2 | F 12 becomes at most 3; search is the only outlined tool; "Move to: <title>" name kept; board cards omit their column's status | Medium |
| **U16** Task detail, **pilot** | `features/task-detail/*` sections; `components/coordination/assigned-comment-bar.tsx`. Two-column facts, row lists, quiet "+ Add", phone action bar | U15 | F about 10 becomes at most 3; at 390 the primary action stays visible; Submit, Cancel task, Reassign and Edit keep their names | Medium |
| **Review** | Owner looks at U15 and U16 on a real office screen and a phone | U16 | Approved or changed before U17 | none |
| **U17** Second panel | New `components/layout/side-panel.tsx`; `features/task-detail/task-detail-sheet.tsx`, project-tasks page and list | Review | Docks at 1440 and 1536, overlay at 1366, docks at 1366 with rail; list at least 720px; Back closes; row stays selected; focus not covered | Medium |
| **U18** Shell and project header † | `features/shell/shell-header.tsx`, `project-tabs/project-layout.tsx`, `client-layout/client-layout.tsx` | Review | First task at y 260 or less (373 before); at 390 at least 120px gained; one `h1` | High: 28 e2e files check headings |
| **U19** Overview, My Work | `features/workspace-overview/*`, `my-work/*`, `daily-checkin/checkin-card.tsx`. Overview `split`: next work, handovers, updates / conversations, projects, compact counts | U18 | Overview F at most 1, My Work at most 2 (9 before); empty section is one line; own name hidden in My Work | Medium |
| **U20** Inbox, Search, Activity † | `features/inbox/inbox-page.tsx`, `search/*`, `activity-log/*` | U18 | Inbox F at most 3 (9 before); first search result at 390 above y 400 (674 before); open activity row selected | Medium |
| **U21** Messages | `features/messages/*` panes, stream, composer, actions, saved | U18 | Only vertical pane edges; equal header heights; row marked while its menu is open; at 390 the stream gets at least 600px (493 before) | High: retained-history notice must stay visible unless its contract allows moving it |
| **U22** Projects | `features/project-directory/*`, `project-overview/*` | U18 | On track rows 44px; health and next milestone before settings; one "Change status" menu | Medium |
| **U23** Updates, Handovers, Timeline | `features/project-updates/*`, `project-handovers/*`, `project-timeline/*` | U18 | F at most 3 each; form not in a card; milestone groups are headings | Medium |
| **U24** Calendar, Teams | `features/calendar/*`, `team-workspace/*` | U18 | Week F at most 3 (about 16 before); month lines kept; page width equal to other screens | Low |
| **U25** Client editor, Sharing | `features/client-editor/*`, `client-sharing/*` | U18 | One action bar with saved state, Save and Publish; archived draft reads as text; public page unchanged | High: publishing flow; run its full suites |
| **U26** Settings | `features/member-admin/*`, `team-admin/*`, `integrations/*` | U14 | One table look; one title size; F at most 1 | Low |
| **U27** Remaining forms | Create, edit, assign and transition dialogs in the feature folders; remove `secondary` and old wrappers | U12, U15 to U26 | Every form dialog uses `CommandDialog`; dirty test per dialog; Edit task marks the wrong field; six `FieldError` copies gone | Medium: split by folder |

### Stage 4: forgotten details

| Task | Goal and files | Depends | Done when | Risk |
|---|---|---|---|---|
| **U28** Titles | Shell + route names; `tests/e2e/app-boot.spec.ts` | U18 | "<record> · <section> · DotTeam"; no name after access is lost | Low |
| **U29** Exact target | Inbox and Search links, task, updates and timeline routes | U20, U23 | A mention scrolls to, focuses and marks its comment; missing one says "not available" | Medium: access checks stay on the server |
| **U30** Back | `src/app/main.tsx`, project directory, activity log | U20, U22 | Scroll and filters return; peek and drawer close with Back; existing hand-made returns still win | Medium |
| **U31** Drafts | Comment, update and check-in composers | U16, U23 | Text survives closing and tab change; cleared at sign-out and change of person | Medium: private text |
| **U32** Names and times | New `components/time/time-text.tsx`, `ui/truncated-text.tsx`; list callers | Stage 3 | "Today 15:54" in lists; full WIB in audit, publication, sharing and handover records; cut names readable by touch and keyboard | Low |
| **U33** Loading and failure | `src/app/main.tsx`, `routes/app.tsx`, `DataState` shapes | U13 | Shell frame during first load; page error keeps navigation | Medium |
| **U34** Small finish | Print block, copy link, offline line | Stage 3 | Print hides shell and restores hairlines; offline notice on all pages | Low |

**Can wait without harm:** U32, U34. **Do not postpone:** U12, U29, U31.

## 6. Benchmark

"Documented" and "observed" are the labels of the research input. I did not reopen the pages.

| Rule | Source | Kind | Adapted for dotteam |
|---|---|---|---|
| Fewer, softer separators | [Linear refresh](https://linear.app/now/behind-the-latest-design-refresh) | documented | Border table; frames removed before colors change |
| One header anatomy | [Linear changelog](https://linear.app/changelog/2026-03-12-ui-refresh) | documented | `PageHeader`, `Section` |
| Space first, container last | [NN/g Common Region](https://www.nngroup.com/articles/common-region/) | documented | Separator order in 2.2 |
| No nested boxes | [Apple Boxes](https://developer.apple.com/design/human-interface-guidelines/boxes) | documented | One frame between page and control |
| Field edge 3:1; labelled buttons need no border | [W3C 1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html) | documented | Fields keep 3.42; buttons get lighter |
| Keep the full field rectangle | [NN/g Imitating Designs](https://www.nngroup.com/articles/risks-imitating-designs/) | documented | No underline-only fields |
| Field edge darker than panel edge | [Polaris tokens](https://raw.githubusercontent.com/Shopify/polaris-react/main/polaris-tokens/src/themes/base/color.ts) | observed | `control-boundary` for fields, `border` elsewhere |
| Do not remove cues from controls | [NN/g Flat UI](https://www.nngroup.com/articles/flat-ui-less-attention-cause-uncertainty/) | documented | Buttons keep a faint edge; row actions stay visible |
| Table without frame, text on page edge | [Outline Table](https://github.com/outline/outline/blob/main/app/components/Table.tsx) | observed | 12px outset; square fill instead of rounded |
| Row states without visible borders | [Primer ActionList CSS](https://raw.githubusercontent.com/primer/react/main/packages/react/src/ActionList/ActionList.module.css) | observed | Solid `muted`, not translucent grey |
| Selected always has a second cue | [Atlassian Color](https://atlassian.design/foundations/color) | documented | Bar, underline or check |
| 2px only for selected and focus | [Atlassian Border](https://atlassian.design/foundations/border) | documented | Same |
| Read-only is not disabled | [Carbon Read-only](https://carbondesignsystem.com/patterns/read-only-states-pattern/) | documented | Plain values, or `surface` + note |
| Second panel with one left line | [Plane peek](https://raw.githubusercontent.com/makeplane/plane/preview/apps/web/components/issues/peek-overview/view.tsx) | observed | 360 to 420px, not 50% |
| Panel for looking, focus view for forms | [Stripe Apps design](https://docs.stripe.com/stripe-apps/design) | documented | Records dock; forms stay dialogs |
| Filter shows value and clear | [Stripe filters](https://docs.stripe.com/stripe-apps/patterns/filter-controls) | documented | Clear is a separate button |
| Row stays marked while its menu is open | [Zulip sidebar](https://github.com/zulip/zulip/blob/main/web/styles/left_sidebar.css) | documented | Message rows |
| One border around the composer | [Zulip compose](https://github.com/zulip/zulip/blob/main/web/styles/compose.css) | documented | Our 3.42 edge, not their 10% black |
| Hover only where clicking works | [Baymard](https://baymard.com/blog/list-items-hover-and-hit-area) | documented, last step inferred | Base `TableRow` loses hover |
| Touch: actions visible, pressed state | [NN/g Contextual Menus](https://www.nngroup.com/articles/contextual-menus-guidelines/) | documented | Pressed on rows and tab bar |
| Forced colors removes shadows | [MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/forced-colors) | documented | Real outlines, transparent borders |
| Warn before losing changes | [Vercel guidelines](https://vercel.com/design/guidelines) | documented | `dirty` on `CommandDialog` |
| Squint test | [NN/g Hierarchy](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) | documented | Used at each picture review |

## 7. Not verified

- **Nothing was rendered, built or tested.** Hover, focus, forced colors, print, scroll return and first load come from code reading and earlier pictures.
- Ratios come from token values. Pale fills on the team's real monitors are unknown, which is why the pilot review exists.
- These need browser proof in their first task: transparent field border on focus, real outline on Radix options, darker ghost hover inside rows, inset hairlines in tables, container-based docking.
- A sticky table header is **not promised**. The table's own scroll container prevents it today; try it only after U14.
- Frame counts and y positions were read from pictures and can be off by one or two frames, or a few pixels. U02 sets the real baseline.
- Behaviour with a real phone keyboard is an inference. Test one Android phone and one iPhone before Messages opens.
- Overlap with open branches was checked by file list only for `TASK-120`, `TASK-121` and `stack-06`. Many other unmerged branches exist; recheck before each screen task.
- Benchmark pages were not reopened. Some describe older product versions.

## 8. Additions from a second audit

A second model audited 51 pictures of 18 screens without seeing this concept. About 45 of its
proposals were already covered. The points below were confirmed in the code on 2026-12-28, not
rendered; each belongs to the task named with it. Paths are under `apps/web/src/`.

| ID | Task | Gap | Smallest fix |
|---|---|---|---|
| A1 | `TASK-241` (U12) | A short confirmation fills the whole phone screen (`components/ui/responsive-dialog.tsx`) | A confirmation size: at the lower edge below 768px, own height up to 85% of the screen; forms stay full screen |
| A2 | `TASK-241` (U09) | Project tabs do not scroll from 768px up; an eighth tab would not fit | `LinkTabs` scrolls whenever it overflows, with a cue at the edge |
| A3 | `TASK-242` (U15) | A board title may have 200 characters and no limit on the card | Three lines on the card; the open task shows all |
| A4 | `TASK-243` (U18) | Header Search has no visible current state; the sidebar key `Ctrl/Cmd+B` is told nowhere; hover and pressed look the same in the navigation | Selected style of 2.4; key in the tooltip; `border` as the pressed fill of navigation rows only |
| A5 | `TASK-244` (U20) | Search types wrap to two rows at 390px | One scrolling row |
| A6 | `TASK-246` (U22) | "No milestone or open blocker to compute health from yet." repeats on many rows | Unknown keeps its reason in the peek; At risk keeps it in the row |
| A7 | `TASK-246` (U23) | The selected Timeline stage looks focused; Timeline confirms an action twice; the row of an open handover is not marked; Updates links to Handovers under a tab of the same name | Selected style of 2.4; one confirmation; mark the row; remove the button |
| A8 | `TASK-246` (U24) | Calendar filters always take a second row | One row that wraps |
| A9 | `TASK-247` (U25) | Below 1024px the option that is not chosen (Draft or Preview) looks chosen | `Segmented` of U11 |
| A10 | `TASK-247` (U26) | "Suspended" looks like "Active" | Status label with dot or icon and word |
| A11 | `TASK-247` (U27) | Sign-in, invitation and password pages were in no step | No frame around the single form; fields and errors as in 2.3 |
| A12 | `TASK-248` | No way to show a password while typing | A labelled show/hide button on the four fields |
| A13 | `TASK-245` (U21) | At 683x384 (200% zoom) a two-line draft leaves 51px for messages, 73px on arrival: the room or thread header, the disclosure and the label of the field take the rest | The header text scrolls away with the stream below 30rem of height, `Mute` moves beside the thread title, `Close` lines up with it; at least 96px for messages with a two-line draft |

**Limit on U25:** below 1024px, Publish stays with the preview, as today. The one action bar holds
Save in Draft and Publish only in Preview.

**Refused:** fields with a dark lower edge only, soft indigo on selected data rows (success text
would be 4.49:1), a grey canvas behind forms, a pill for every status, and moving the notice that
later members can read the history out of the channel header (`docs/spec/02` requires it there).

## 9. Sizes, spacing and anatomy

Added 2026-12-28 after a third audit: 20 findings from saved pages and evidence pictures at 390, 1366 and 1536px, and a review of published design systems. Every number below is a target for the task named with it. General rules live in the owner's `admin-dashboard` skill; this section holds what is particular to DotTeam. DotTeam keeps 18px section titles, a deliberate deviation from the 16px of the house contract.

### 9.1 Rules

| ID | Rule | Checked by |
|---|---|---|
| S1 | A title keeps at least 240px, or the whole row if the row is narrower. Its actions move to a line below before the title gets narrower. Titles wrap and are never cut | Matrix with a 60 character title and two buttons |
| S2 | No heading text lies over a control or another heading. At least 8px between a dialog title and Close, also with a long title | `title-overlap` in the geometry contract, matrix |
| S3 | Title sizes: page 24/32; section, dialog, sheet and conversation 18/24; panel section 16/24. Weight 600, the same on the phone. Sign-in counts as a page. Titles that look alike have the same level | `title-line-height`, spec per screen |
| S4 | A title and its actions share one middle line, at most 1px apart. Actions never change the gap from title to content | Matrix |
| S5 | A title has at least 4px to a line or edge above it, 8px in windows higher than 480px | `messages-zoom.spec.ts`, matrix |
| S6 | Order of every page: parent, title, meta, tabs, toolbar, list. Title to tabs 8, tabs to toolbar 16, toolbar to list 16 | Spec per screen |
| S7 | Inside a region, text starts at the edge of the title or at least 12px from it. Avatars and calendar cells are exempt | Spec per screen |
| S8 | Text of 12px is only for table headers, fact labels, counts, badges, times and calendar cells, never for a sentence | Review |
| S9 | Paragraphs use `max-w-prose` (about 80 characters), messages `max-w-xl`. The 768px of `reading` is for fields, tables and code | Review |
| S10 | The scrolling part of a dialog ends exactly at the line beside it | Matrix |
| S11 | The main column of a table gets at least 30% of the width | Spec per screen |
| S12 | A message about a finished action never moves content: toast for the eye, status text for screen readers | Spec per screen |

### 9.2 Anatomy

| Part | Values |
|---|---|
| List page, 1366px | Title at 88, meta 4 below, header to toolbar 24, all controls 32 high, first record at 250 or less; the count stands in the meta line |
| Project tab, 1366px | Parent link in the shell header; title, 8, tabs, 16, toolbar, 16, table. Table top at 232 or less, first row at 272 or less |
| Project tab, 390px | Title in the 64px bar, tabs 44, one tool row 44; first card at 200 or less |
| Detail | Parent, 8, title with actions at its end; facts in two columns, label and value 2 apart; title to content 12, between sections 32 |
| Conversation | Header padding 8, never below 4; messages 16 apart, name to text 2 |
| Dialog | Width 512, 672 or 576 (palette); side padding 24, phone 16; header and footer 16 above and below; label 20 high, 6 to the field, 16 to the next field |
| Settings | Title, then tabs with a gap of 24 (phone 16); section title to meta 4, to content 12 |

### 9.3 Findings and their tasks

| Task | Change |
|---|---|
| `TASK-240` or `TASK-247` | Tabs keep their own width: "Action needed" had 6px at its sides instead of 12 |
| `TASK-241` | `PageHeader` and `Section` give the title a 15rem basis and one middle line with the actions; dialogs reserve room for Close at every width, use 18/24 and have no gap between header, body and footer; labels are 20px high; `LinkTab` has no side padding; the title of a notice is never cut |
| `TASK-242` | "Updated" is hidden below 1536px and its width goes to the title, which had 21% of the table |
| `TASK-243` | Order and positions of 9.2. This replaces the target "first task at y 260 or less" of `U18`, which the steps could not reach |
| `TASK-244` | Project name inside the task row, 2px below the title; context in Activity 14/20 |
| `TASK-245` | On the phone, room name, team and actions move into the 64px bar. Only so the stream reaches 543px (600 of `U21` minus the tab bar). At 683x384 the thread title gets 4px above it, together with A13 |
| `TASK-246` | "Update posted." and "Baseline saved." follow S12; calendar controls on the phone in two rows without "Jump to Today"; facts of the project overview in two columns on the phone |
| `TASK-247` | Client editor: Publication and Sharing as `Segmented` in the header row, Publish and Refresh beside "Preview"; one tone per status word, "Active" is success |

Not checked: hover, focus and open menus, real phone keyboards, 768 to 1023px, and text at 200%. The tasks check them.
