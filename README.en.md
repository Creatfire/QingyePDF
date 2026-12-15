# Qingye PDF · 青页 PDF

[中文](README.md) · [Website](https://creatfire.github.io/QingyePDF/) · [Download](https://github.com/Creatfire/QingyePDF/releases/latest) · [Report an issue](https://github.com/Creatfire/QingyePDF/issues/new/choose)

Read a PDF and write Markdown in the same window. Save a passage or figure with a link to its location, then follow it back when you need to check the source. Reading and annotation work locally without an account.

![A PDF open alongside a Markdown note](docs/images/notes-split.png)

## Try it on desktop

1. Open a PDF, enter notes mode and save a Markdown file.
2. Select text and use the context menu to send it to your note. For a chart or equation, use the crop button on the divider and draw a rectangle. Qingye saves a PNG alongside the note.
3. Click the excerpt link. The PDF returns to the page and briefly outlines your selection. As you read, the note can follow the current page without interrupting your typing.

| Capture a figure | Follow the page |
| --- | --- |
| ![Region selection](docs/images/region.png) | ![Synchronized scrolling](docs/images/scroll-sync.png) |

You can also search your local library, compare PDFs, export citations, run OCR and save a workspace for later.

## Install

Open [v0.24.1](https://github.com/Creatfire/QingyePDF/releases/tag/v0.24.1) and select the file ending in the suffix below. Each platform has a SHA-256 checksum file.

| Platform | File suffix |
| --- | --- |
| Windows 10 or 11, x64 | `Setup-x64.exe` or `win-x64.zip` |
| macOS, Apple silicon | `mac-arm64.dmg` |
| macOS, Intel | `mac-x64.dmg` |
| Android, test build | `android-debug.apk` |

Desktop Office conversion asks permission to download LibreOffice once (about 300–400 MB). Conversion runs locally. Mobile features differ from desktop. See the [platform notes](docs/platforms/ANDROID.md) in Chinese.

## What leaves the device?

Optional AI features can send your prompts and document excerpts to the provider you configure. Online citation lookup, manual update checks and engine downloads also use the network. See [conversion details](docs/features/CONVERSION.md) for external resources and advanced options.

## Run from source

Use Node.js 22.12+ on the 22.x line or Node.js 24+, npm 11.21.1 and Python 3.12.

```sh
git clone https://github.com/Creatfire/QingyePDF.git
cd QingyePDF
npm ci
npm test
npm start
```

For the PDF backend and conversion engines, follow the [build guide](docs/development/BUILDING.md). For a reproducible release checkout, switch to the v0.24.1 tag before installing dependencies. The main branch also contains subsequent fixes.

## Contribute

Include your OS, app version, steps and a non-sensitive sample when reporting a rendering problem. See the [contribution guide](docs/development/CONTRIBUTING.md) and [security policy](docs/security/SECURITY.md).

[AGPL-3.0-only](docs/legal/LICENSE) · [Third-party notices](docs/legal/THIRD_PARTY_NOTICES.md)
