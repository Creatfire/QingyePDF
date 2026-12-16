# Design System — 青页 PDF (Qingye PDF)

**Visual World**: Precision Drafting · 精工阅览台 (`seed:ecb6b1e33843abc7`)
**Home Surface**: Split Workbench · 双区命令工作台 (`seed:efd6694adf5f316a`)
**Mode**: Operate (Desktop Application — macOS primary, Windows compatible)

## 1. Color Palette (Pinned Jade-Green Light & Dark)

Defined in [ui/app.css](ui/app.css) (`:root` and `body.dark`). Every surface and component reads exclusively from these tokens:

| Role | Light Token | Dark Token | Usage |
| --- | --- | --- | --- |
| `--bg` | `#f1f5f2` | `#111a16` | Main application canvas & Home left pane |
| `--titlebar` | `#e9efeb` | `#0e1512` | 36px titlebar & 48px slim left icon rail |
| `--surface` | `#fcfdfc` | `#16211c` | Primary elevated surfaces, toolbar, active tab, cards |
| `--surface-2` | `#f7faf8` | `#1a2621` | Secondary surfaces, right inspector, sidebar, status bar |
| `--surface-3` | `#edf2ef` | `#1f2d27` | Segmented control tracks, subtle fills |
| `--viewer-bg` | `#e5ebe7` | `#0b120f` | PDF reading stage mat |
| `--line` / `--line-strong` | `#dfe7e2` / `#c8d5ce` | `#26362e` / `#33483d` | 1px structural hairline dividers & control borders |
| `--ink` / `--ink-2` | `#142019` / `#2f4038` | `#e4eee8` / `#c0cfc7` | Primary & secondary text |
| `--muted` / `--faint` | `#56685f` / `#5f7067` | `#94a89e` / `#82978c` | Supporting metadata & placeholders |
| `--accent` / `--accent-hover` | `#1d7a57` / `#166a4b` | `#5ccb98` / `#74d6a9` | Primary actions, active states, progress bars |
| `--accent-soft` / `--active` | `#e1f1e8` / `#dcebe2` | `#1a3629` / `#28392f` | Tinted selection & active rail/chip states |
| `--danger` / `--warn` / `--mark` | `#b43b33` / `#9a6a12` / `#ffe28a` | `#f08a80` / `#e8c071` / `#8a6d12` | Semantic alerts & search highlights |

## 2. Typography & Tabular Numerals

- **UI Sans (`--font`)**: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Noto Sans SC", system-ui, sans-serif`
- **Monospace (`--mono`)**: `ui-monospace, "SF Mono", "Cascadia Mono", Consolas, monospace` — used strictly for keyboard shortcuts, format badges, page numbers, zoom percentages, and progress counters (`font-variant-numeric: tabular-nums`).
- **Desktop Scale**: `--fs-xs: 11px`, `--fs-sm: 12px`, `--fs-md: 13px` (base), `--fs-lg: 14px`, `--fs-h: 16px`, `--fs-xl: 20px`.

## 3. Desktop Density, Layout & Signature Moves

- **Chrome Dimensions**:
  - Titlebar: `--titlebar-h: 36px` with flat pill tabs (`26px` tall, `5px` radius)
  - Left Icon Rail: `--rail-w: 48px` with `34px × 34px` icon triggers (accessible labels via `aria-label` & tooltips)
  - PDF Toolbar: `--appbar-h: 38px` single-row bar with `26px` desktop controls
  - Navigation Sidebar: `--nav-w: 272px` hairline inspector with bottom-bordered tab strip
  - Status Bar: `--status-h: 24px` with centered tabular-num page & zoom navigator
- **Floating Canvas-Edge Annotation Pill**: `.annotStrip` floats (`position: fixed`, frosted `--glass`, `34px` tall) over the top edge of the PDF stage instead of pushing the document down 40px.
- **Home Split Workbench (`ui/home.css`)**:
  - Full-bleed desktop layout: 46px unified command header (`#homeOmniInput`, Open, New Note, greeting/date), followed by a 1px hairline split:
  - **Left Main Pane (`minmax(0, 1fr)`)**: Crisp 1px-bordered horizontal Continue Reading strip + flat-cover Bookshelf grid (no radial-gradient cards, no fake 3D shelf plates, no thick black dividers).
  - **Right Inspector Pane (`380px`, `var(--surface-2)`)**: Linked Notes, Recent Excerpts, Workspaces, and a compact 2-column Quick PDF Tools grid.
- **Radii & Elevation**: Unified `--radius-sm: 5px`, `--radius: 6px`, `--radius-lg: 8px`, `--radius-xl: 12px`. Structural regions divide by `1px solid var(--line)` rather than drop-shadow cards; elevation is reserved for floating popovers, dialogs, and the canvas-edge annotation pill.
