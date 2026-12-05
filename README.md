# EnderBlender

A self-hostable CAD + slicer + print-farm workspace that runs in the browser. The goal is to
replace the *model in CAD → export STL → import to slicer → slice → upload to the printer*
loop with a single workspace in which a dimension change re-slices automatically.

**Status: Phase 1 is complete and Phase 2 (direct modelling and boolean remixing) is
under way.** On the build plate in the browser you can create and edit exact B-Rep solids
(OpenCascade), import STEP, fillet and chamfer picked edges, and combine bodies with
booleans. Mesh and B-Rep parts can be mixed, and negative volumes, modifiers and support
blockers/enforcers can be placed directly on parts. The server slices the plate with
PrusaSlicer's engine. You can inspect the toolpaths and send the G-code to Klipper
(Moonraker) or OctoPrint. The parametric sketcher and timeline (Phase 3) have not started.
See [docs/ROADMAP.md](docs/ROADMAP.md).

![Modelling: a filleted box with an exact boolean cut and a negative volume](docs/images/modelling.png)

![Build plate with a sliced preview at layer 61](docs/images/preview.png)

| | |
|---|---|
| Vision & feature pillars | [docs/VISION.md](docs/VISION.md) |
| Architecture & tech choices | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Roadmap & phase status | [docs/ROADMAP.md](docs/ROADMAP.md) |
| HTTP / WebSocket API | [docs/API.md](docs/API.md) |
| Project file format (draft) | [docs/FILE_FORMAT.md](docs/FILE_FORMAT.md) |

## What works today

- **Direct modelling (B-Rep, in the browser)**: create boxes, cylinders, spheres, cones,
  tori and polygon prisms and edit their dimensions at any time. Pick edges in the
  viewport to fillet or chamfer them. Union, subtract or intersect two bodies exactly; the
  result stays editable because the boolean is a feature of the body. Import STEP and
  export bodies as STEP or STL. The OpenCascade kernel runs as WebAssembly in a worker and
  is only downloaded the first time you use it.
- **Mesh remixing**: booleans between an STL/3MF/OBJ mesh and another mesh or a B-Rep body
  (with manifold). The result is a mesh.
- **Slicer volumes on the plate**: negative volumes (holes and slots without touching the
  model), modifiers with their own settings, support blockers and support enforcers. All
  are shown see-through and can be moved like any part. Parts can also carry their own
  setting overrides. The plate is sent to the slicer as a PrusaSlicer 3MF, so the slicer
  applies these natively.
- **Build plate in the browser**: load STL, 3MF, OBJ and STEP files (drag and drop). Move or rotate them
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
cd web && npm test && npm run typecheck   # CAD kernel tests run under Node; 3MF tests slice with prusa-slicer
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
  src/cad/    B-Rep kernel (OpenCascade via replicad) and mesh booleans (manifold), in a worker
  src/plate/  plate export (PrusaSlicer 3MF with volumes), mesh loaders, overhang analysis
docs/     vision, architecture, roadmap, API and file-format drafts
```

## Licence

Not chosen yet. The browser CAD kernel is `replicad-opencascadejs` (OpenCascade,
LGPL-2.1). It is loaded as a separate, replaceable WebAssembly file, which is the usual
way to meet LGPL terms, but the source offer still needs to be in the eventual NOTICE file.

PrusaSlicer and OrcaSlicer are AGPL-3.0. Phase 1 only runs the slicer as a
separate program, but Phase 2 plans to link `libslic3r` directly, which would make AGPL-3.0
the practical choice. Decide this before accepting outside contributions.
