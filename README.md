# DrawTool

A tiny [Excalidraw](https://excalidraw.com)-style whiteboard built with plain HTML, CSS, and JavaScript — **no framework, no build step, zero dependencies**. It deploys to Vercel as a static site in seconds.

## Features

- **Tools**: select, hand/pan, rectangle, diamond, ellipse, arrow, line, freehand draw, text, image, eraser
- **Hand-drawn rendering** with 3 sloppiness levels (architect / artist / cartoonist)
- **Per-element styles**: stroke color (+custom), background fill (+custom), stroke width, stroke style (solid/dashed/dotted), edges (sharp/round), opacity
- **Text**: 3 font families (hand-drawn / normal / code), 4 sizes, left/center/right align
- **Edit**: move, resize (8 bounding-box handles, line endpoints, **multi-select & group resize**), marquee select
- **Organize**: group/ungroup (⌘G / ⌘⇧G), layers (to back / backward / forward / to front)
- **Clipboard**: copy/cut/paste, duplicate, copy selection to clipboard as PNG
- **Right-click context menu** with all element actions
- **Canvas**: infinite pan & zoom, zoom-to-fit, lock tool toggle
- **Persistence**: auto-saves to the browser, export to **PNG**, save/open `.draw` files

## Project structure

```
.
├── index.html      # markup
├── styles.css      # styles
├── app.js          # all drawing logic (vanilla JS, IIFE)
├── vercel.json     # static hosting config (clean URLs, cache + security headers)
├── package.json    # metadata + local dev script
└── README.md
```

There is no bundler or compile step — the browser loads `index.html`, which pulls in `styles.css` and `app.js` directly.

## Run locally

Because the app loads `app.js`/`styles.css` over HTTP, open it through a tiny static server (not `file://`):

```bash
npm run dev
# serves the folder at http://localhost:3000
```

Any static server works (`python3 -m http.server`, `npx serve`, the VS Code Live Server extension, etc.).

## Deploy to Vercel

This is a zero-config static deployment.

### Option A — Git (recommended)

1. Push this folder to a GitHub/GitLab/Bitbucket repo.
2. In the [Vercel dashboard](https://vercel.com/new), **Import** the repo.
3. Framework Preset: **Other**. Leave Build Command and Output Directory **empty**.
4. **Deploy**. Every push to the default branch ships to production; PRs get preview URLs.

### Option B — Vercel CLI

```bash
npm i -g vercel
vercel          # preview deployment
vercel --prod   # production deployment
```

That's it — Vercel serves `index.html`, `styles.css`, and `app.js` straight from the project root. `vercel.json` adds clean URLs plus sensible cache and security headers.

## Keyboard shortcuts

| Action | Keys |
|---|---|
| Tools (letters) | `V` select · `R` rect · `D` diamond · `O` ellipse · `A` arrow · `L` line · `P` draw · `T` text · `E` eraser · `H` hand |
| Tools (numbers) | `1` select · `2` rect · `3` diamond · `4` ellipse · `5` arrow · `6` line · `7` draw · `8` text · `9` image · `0` eraser |
| Lock tool | `Q` |
| Undo / Redo | `⌘/Ctrl+Z` / `⌘/Ctrl+Shift+Z` |
| Copy / Cut / Paste | `⌘/Ctrl+C` / `⌘/Ctrl+X` / `⌘/Ctrl+V` |
| Duplicate | `⌘/Ctrl+D` |
| Group / Ungroup | `⌘/Ctrl+G` / `⌘/Ctrl+Shift+G` |
| Select all | `⌘/Ctrl+A` |
| Bring to front / send to back | `⌘/Ctrl+]` / `⌘/Ctrl+[` |
| Delete | `Delete` / `Backspace` |
| Pan | hold `Space` and drag, or scroll |
| Zoom / Zoom to fit | `⌘/Ctrl` + scroll (or pinch) / `Shift+1` |
| Constrain (square / aspect ratio) | hold `Shift` while drawing or resizing |

## License

MIT
