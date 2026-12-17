# PDF Editor

**A desktop PDF editor for RED OS** — layers-based editing with instant undo, text and signatures, page rotation and cropping, compression, and export. Works fully offline.

> Русская версия: [README.md](README.md)

[![Release](https://img.shields.io/badge/release-v2.1.2-emerald)](https://github.com/flytimopheev-sketch/pdf-editor/releases)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![OS](https://img.shields.io/badge/RED%20OS-8%20(x86__64)-blue)](https://redos.red-soft.ru/)

## Features

- **Layers & history** — every change (text, drawing, rotation, paste) is a separate layer; jump to any state, Ctrl+Z / Ctrl+Y everywhere.
- **Document tabs** — up to 8 PDFs in one window (Ctrl+Tab, Ctrl+1…8, drag & drop → new tab, unsaved-changes guard).
- **Editing tools** — text (29 Windows & Linux/RED OS fonts: Liberation, DejaVu, PT, Noto…), pen, eraser (paints with the page background color), highlight / underline / strikethrough, sticky notes, fragments between tabs, Photoshop-style dodge / burn / smudge brushes; **keyboard shortcuts for every tool** (T, P, E, S, H, N, I, V, L, D, B, U, K).
- **Pages** — rotate ±90° and fine ±1° scan straightening, duplicate / delete / reorder (drag & drop), extract selected pages, delete blank pages, grayscale / black-and-white page modes with exact binarization.
- **Search & OCR** — full-text search with page highlight; scanned pages are recognized offline (rus+eng) on demand.
- **Import** — PDF, JPEG / PNG / WebP (become PDF pages); append and merge PDFs; recent files in the menu.
- **Export** — PDF with baked layers, Word (.docx), Excel (.xlsx), PNG / JPG in ZIP, compression with DPI presets, print preview.
- **Document properties** — File → Properties: file size, page count, page size (pt/mm), PDF version, author, created/modified dates, edit-layer count.
- **UX** — command palette (Ctrl+K), view/edit modes, fit-width, thumbnails on demand, ru/en interface, 12 themes (readable dark surfaces, high-contrast tooltips), keyboard shortcuts dialog with search, e-mail sharing with attachment.

## Install (RED OS 8)

Download `pdf-editor-2.1.2-1.el8.x86_64.rpm` from [Releases](https://github.com/flytimopheev-sketch/pdf-editor/releases) and:

```bash
sudo dnf install ./pdf-editor-2.1.2-1.el8.x86_64.rpm
```

Or unpack the `tar.gz` and run `sudo ./install.sh`.

The app appears in the applications menu as «Редактор PDF», associates with `.pdf` files, and keeps up to 10 recent documents.

## Development

```bash
bun install
bun run dev          # web version (standalone) on :3000
bun run lint && bunx tsc --noEmit && bun test

# Desktop build (static export → Electron, no Node server):
bash build-electron.sh
python3 build-rpm.py
```

Architecture highlights: the desktop renderer is a **static export** served over a custom `app://` protocol (no Node process, no ports); OCR runs as a child process and is called via IPC; the page bitmap cache, thumbnail cache and history budget are all memory-capped (see `docs/memory-profiler.md`).

## Documentation

- [ROADMAP.md](ROADMAP.md) — completed (1–38) and planned work
- [docs/memory-profiler.md](docs/memory-profiler.md) — memory measurement methodology
- [docs/data-storage.md](docs/data-storage.md) — where app data lives
- [CHANGELOG.md](CHANGELOG.md)

## License

MIT
