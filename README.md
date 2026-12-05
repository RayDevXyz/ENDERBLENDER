# EnderBlender

A self-hostable CAD + slicer + print-farm workspace that runs in the browser. The goal is to
replace the *model in CAD → export STL → import to slicer → slice → upload to the printer*
loop with a single workspace in which a dimension change re-slices automatically.

**Status: Phase 1 (headless slicer + web viewport) works end to end.** You can drop
models on a build plate in the browser, slice them on the server with PrusaSlicer's engine,
inspect the toolpaths layer by layer, and send the G-code to Klipper (Moonraker) or OctoPrint.
CAD modelling (Phases 2–3) has not started yet. See [docs/ROADMAP.md](docs/ROADMAP.md).

![Build plate with a sliced preview at layer 61](docs/images/preview.png)

| | |
|---|---|
| Vision & feature pillars | [docs/VISION.md](docs/VISION.md) |
| Architecture & tech choices | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Roadmap & phase status | [docs/ROADMAP.md](docs/ROADMAP.md) |
| HTTP / WebSocket API | [docs/API.md](docs/API.md) |
| Project file format (draft) | [docs/FILE_FORMAT.md](docs/FILE_FORMAT.md) |

## What works today

- **Build plate in the browser**: load STL, 3MF and OBJ files (drag and drop). Move or rotate them
  with a gizmo or exact numbers, scale them, lay a part flat on its largest face, duplicate it,
  and auto-arrange the plate. The bed size and height come from the selected printer profile.
- **Slicer-aware overhang highlighting**: faces that would need support are painted red as you
  rotate a part. The angle comes from the process profile's `support_material_threshold`.
  Parts outside the build volume are flagged.
- **Server-side slicing**: the plate is sliced by the PrusaSlicer CLI as a queued job with live
  progress over a WebSocket. Several jobs can run in parallel. Positions on the plate are kept
  exactly, and a job fails if its G-code would print outside the bed.
- **Profiles**: printer, process and filament profiles in PrusaSlicer's INI format, editable in
  the UI (any PrusaSlicer key), with quick overrides per job (layer height, infill, supports,
  brim).
- **G-code preview**: toolpaths coloured by feature type, a layer slider, optional travel
  moves, and arcs (G2/G3) drawn as curves. Parsing happens in a Web Worker.
- **Printers**: Moonraker and OctoPrint connectors with live status (state, progress,
  temperatures), upload, and upload-and-print.
- **Self-hosting**: one Docker image, persisted data directory, and an optional access token.

## Quick start (Docker)

```bash
docker compose up -d --build
```

Open <http://localhost:8080>. Data (profiles, printers, jobs) lives in the `enderblender-data`
volume. If the port is reachable by anyone else, set `EB_AUTH_TOKEN` in
`docker-compose.yml`: anyone who can reach the API can start prints.

## Development

Prerequisites: Rust (stable), Node 22+, and `prusa-slicer` on your `PATH`
(`apt install prusa-slicer` on Debian or Ubuntu, or set `EB_SLICER_BIN` to the binary from
the PrusaSlicer AppImage).

```bash
cd server && cargo run          # API on :8080, data in ./data
```

```bash
cd web && npm install && npm run dev   # UI on :5173, proxies /api to :8080
```

Tests:

```bash
cd server && cargo test         # includes a real slice when prusa-slicer is installed
```

```bash
cd web && npm test && npm run typecheck
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `EB_BIND` | `0.0.0.0:8080` | Listen address |
| `EB_DATA_DIR` | `./data` | Profiles, printers (`printers.json`, mode 600) and job directories |
| `EB_WEB_DIR` | `./web/dist` if present | Built web client to serve |
| `EB_SLICER_BIN` | `prusa-slicer` | Slicer executable |
| `EB_WORKERS` | half the CPUs | Concurrent slicing jobs |
| `EB_MAX_UPLOAD_MB` | `512` | Upload size limit |
| `EB_AUTH_TOKEN` | unset | When set, every API call needs `Authorization: Bearer <token>` |

## Repository layout

```
server/   Rust (axum) API: job queue, slicer adapter, profiles, printer connectors
  profiles/   built-in default profiles (seeded into the data dir on first start)
web/      React + three.js client: build plate, overhang analysis, G-code preview
docs/     vision, architecture, roadmap, API and file-format drafts
```

## Licence

Not chosen yet. PrusaSlicer and OrcaSlicer are AGPL-3.0. Phase 1 only runs the slicer as a
separate program, but Phase 2 plans to link `libslic3r` directly, which would make AGPL-3.0
the practical choice. Decide this before accepting outside contributions.
