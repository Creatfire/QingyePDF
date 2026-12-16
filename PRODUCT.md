# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Knowledge workers, researchers, and students on desktop (primarily macOS, with Windows compatibility) who spend long sessions reading dense PDFs, annotating, writing linked Markdown notes side-by-side, and occasionally organizing or converting Office/Markdown documents.

## Product Purpose

Provide a fast, local-first, open-source desktop PDF reader and reading workbench (Qingye PDF / 青页 PDF) that makes reading, annotating, linked note-taking, and offline document conversion calm, focused, and distraction-free. Success means the document owns the screen, chrome stays crisp and quiet, and desktop controls feel native and orderly rather than like a stitched-together web dashboard.

## Positioning

A lightweight (~74 MB on Tauri 2), fully offline desktop reading and note-taking studio with native-grade PDF viewing, linked Markdown notes, and built-in Rust document conversion—no cloud account, no Electron bloat, and no stacked Acrobat-style ribbons.

## Operating Context

Long-form desktop reading sessions on macOS (primary) and Windows. Core surfaces: Home Reading Desk (continue reading, bookshelf, linked notes, excerpts, omni-search), PDF Reading Workbench (tabs, navigation rail, streamlined toolbar, collapsible outline/bookmark/page/annotation sidebar, floating annotation controls, immersive PDF stage), side-by-side Markdown notes, Document Library, Workspaces, Conversion Center, AI Assistant panel, and Settings/Tools dialogs.

## Capabilities and Constraints

- Existing HTML DOM IDs, JS event hooks (`ui/app.mjs`, `ui/chrome.mjs`, `ui/home.mjs`, `ui/toolbar.mjs`, `ui/views.mjs`, etc.), keyboard shortcuts, and automated smoke tests (`npm run verify`, `npm run smoke:tauri`) must continue to work without regressions.
- Must support both light and dark modes (`body.dark`), macOS traffic-light safe areas (`body.platform-darwin`), and fullscreen mode (`body.isFullscreen`).
- **Binding visual constraint**: Preserve the existing Qingye jade-green light and dark color palette (`ui/app.css` `:root` and `body.dark` color tokens). Everything else—layout architecture, chrome layering, home desk composition, typography hierarchy, density, component craft, borders, shadows, spacing, and visual rhythm—is open for complete redesign.
- Redesign rollout priority: Phase 1 focuses on the main application shell, Home Reading Desk, and PDF Reading Workbench (titlebar, left rail, toolbar, sidebar, annotation strip/panel, viewer stage, status bar), while keeping secondary panels visually coherent through shared tokens.

## Brand Commitments

- Name: 青页 PDF / Qingye PDF.
- Palette: Existing jade-green light/dark palette (`#f1f5f2` / `#fcfdfc` / `#1d7a57` light; `#111a16` / `#16211c` / `#5ccb98` dark) is pinned by the user.

## Evidence on Hand

- Existing frontend source in `ui/` (`index.html`, `app.css`, `shell.css`, `layout.css`, `home.css`, `viewer.css`, `annot-panel.css`, `design.css`, `icons.css`, etc.).
- Built Tauri 2 app bundle at `dist/tauri/mac-arm64/QingyePDF.app` and sample PDFs in `ui/sample-guide.pdf` / `ui/sample-guide-mac.pdf`.

## Product Principles

1. **Document first, chrome recedes**: Reading and thinking own the viewport; eliminate stacked toolbar clutter and visual noise around the PDF page.
2. **Native desktop order over web-dashboard cards**: Use crisp hairline dividers, unified desktop control heights (24–28px), clear selection states, and disciplined spacing rather than loose web cards.
3. **Calm, scannable hierarchy**: Every surface (Home desk, sidebar, toolbar, annotation panel) has one clear focal point and quiet supporting metadata.
4. **Honest, tactile craft**: Consistent radii, subtle elevation only where layering truly exists, and crisp typography with tabular numerals for page counts and metrics.

## Accessibility & Inclusion

- Keyboard-navigable controls, visible focus rings, sufficient contrast across both light and dark themes, and `prefers-reduced-motion` support.
