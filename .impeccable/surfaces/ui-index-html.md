---
version: 1
slug: "ui-index-html"
primary_target: "ui/index.html"
related_targets: ["ui/app.css","ui/shell.css","ui/home.css","ui/annot-panel.css","ui/viewer.css"]
---

# Surface Brief: Qingye PDF Desktop Shell & Home Split Workbench

- **Scope**: Main desktop application shell (`ui/index.html`, `ui/app.css`, `ui/shell.css`, `ui/annot-panel.css`, `ui/viewer.css`) and Home Split Workbench (`ui/home.css`, `ui/index.html` `#home`).
- **Visitor Mode**: Operate
- **Audience & Job**: Desktop knowledge workers, researchers, and students (macOS primary, Windows compatible) who open, read, annotate, and link Markdown notes to local PDFs and Office/Markdown documents.
- **Constraints**: Preserve Qingye's pinned jade-green light/dark palette (`#f1f5f2` / `#fcfdfc` / `#1d7a57` light; `#111a16` / `#16211c` / `#5ccb98` dark), all existing DOM IDs, JS hooks, keyboard shortcuts, and `npm run verify` / `npm run smoke:tauri` passing tests.

## Direction contract

- **THESIS**: Replace Qingye's stacked multi-row web-like chrome and card-heavy Home page with a razor-clean Precision Drafting desktop workbench where 1px hairline divisions, 26–28px macOS desktop density, and a full-viewport Split Workbench Home give the document and active reading flow immediate visual authority.
- **OWN-WORLD**: Qingye's pinned jade-green light/dark palette (`#f1f5f2`, `#e9efeb`, `#fcfdfc`, `#f7faf8`, `#e5ebe7`, `#1d7a57`, `#142019`; dark `#111a16`, `#0e1512`, `#16211c`, `#5ccb98`) rendered with 1px hairline borders, unified `6px` control radius / `8px` panel radius, zero decorative shadows, tabular numerals (`tabular-nums`) for all page/progress/date metrics, native macOS selection states (`--active`), and zero eyebrow/kicker clutter or fake 3D shelf plates.
- **STORY**: On launch, the user lands on a full-bleed Split Workbench Home with instant command/file search at top, their active document + clean flat-cover Bookshelf on the left, and live Notes, Excerpts, Workspaces, and Quick PDF Tools in the right hairline-divided inspector—then opening a PDF enters a calm, stripped-down reading stage where chrome occupies minimal vertical height and annotations float cleanly over the canvas edge.
- **FIRST VIEWPORT**: 36px slim titlebar (tabs + compact search pill) + 48px slim icon rail (no 56×52 clunky stacked text tiles) + full-bleed Home Split Workbench: 46px unified command/action header (`#homeOmniInput`, Open, New Note, date), then a 1px hairline split with Left (~62%) showing the crisp horizontal Continue Reading strip + collection-filtered flat Bookshelf, and Right (~38%, `400px` desktop) showing Notes, Excerpts, Workspaces, and a compact 2-column Quick Tools grid. In PDF mode: 36px slim single-row toolbar, compact 260px sidebar with hairline tabs, floating canvas-edge annotation pill (instead of pushing the document down 40px), and 24px tabular-num status bar.
- **FORM**: Precision Drafting (`assigned`, `seed:ecb6b1e33843abc7`) paired with Home Split Workbench (`home-split`, position 2 of 5, `seed:efd6694adf5f316a`).
- **FINISH**: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance.
