# Architecture

```
 Browser (React + three.js)                         Server (Rust, axum)
┌───────────────────────────────┐   HTTP / WS   ┌────────────────────────────────────┐
│ Build plate  (scene.ts)       │──────────────▶│ /api/jobs     job queue (jobs.rs)  │
│  ├ STL/3MF/OBJ/STEP import    │  plate.3mf +  │   └ Slicer adapter (slicer/)       │
│  ├ overhang analysis          │  profile refs │       └ prusa-slicer CLI ──▶ .gcode│
│  └ plate → PrusaSlicer 3MF    │               │ /api/profiles  INI store           │
│ CAD worker (cad/worker.ts)    │               │                                    │
│  ├ OpenCascade (replicad)     │               │                                    │
│  └ manifold (mesh booleans)   │               │                                    │
│ G-code preview (Web Worker)   │◀──────────────│ /api/printers  Moonraker/OctoPrint │
│ Panels: plate, slice, jobs,   │  job events   │ /api/events    WebSocket fan-out   │
│         printers, profiles    │               │ data/  profiles, printers, jobs    │
└───────────────────────────────┘               └────────────────────────────────────┘
```

## Decisions in Phase 1, and why

**The slicer runs as a CLI subprocess, not a linked library.** Wrapping `libslic3r`
directly (the long-term plan) means a C++ build of PrusaSlicer/OrcaSlicer, an FFI layer
and AGPL obligations. The CLI gives the same engine today with progress output
(`NN => stage`), cancellation by killing the process, and crash isolation: a slicer
segfault fails one job, not the server. `slicer::Slicer` is an enum, so an OrcaSlicer CLI
backend or an in-process `libslic3r` backend can be added without touching the API.

**The plate is sent in bed coordinates and sliced with `--dont-arrange`.** The browser owns
placement, so what you see is what prints. Since Phase 2 the upload is a 3MF with one
object per part (see Modelling, below); the API still accepts plain STL/OBJ/STEP.

**Bounds are checked on the G-code, not the mesh.** The PrusaSlicer CLI exports G-code even
when a part hangs off the bed. The server reads the extrusion extents of the result (skipping
purge lines in the start G-code) and fails the job if they leave `bed_shape` or exceed
`max_print_height`. This works for any input format, STEP included.

**Profiles are PrusaSlicer INI files.** They are human-readable and diffable (ready for the
planned Git-style versioning), and they import directly from PrusaSlicer exports.
Merge order: printer → process → filament → per-job overrides.

**Rust + axum on the server.** The desktop wrapper (Tauri) is Rust as well, so the job
queue, printer connectors and the file format can later run in-process in the desktop app.

**React + three.js (WebGL) in the client.** WebGPU is the target, but three.js's WebGPU
renderer is not yet a drop-in for line-heavy G-code previews in every browser. All
rendering sits behind `PlateScene`, so switching renderer is a local change.

**The G-code preview is flat line buffers.** The parser (`web/src/gcode/parse.ts`) emits
one `Float32Array` of segment endpoints ordered by layer, plus per-layer end offsets.
Scrubbing layers is a single `setDrawRange`, with no geometry rebuild. Parsing runs in a
Web Worker and the buffers are transferred, not copied.

## Modelling (Phase 2)

**Bodies are feature lists, evaluated in a worker.** A B-Rep body is a `BodyDef`
(`web/src/cad/types.ts`): a base (primitive or imported STEP) followed by fillets, chamfers
and booleans. Every edit re-evaluates the whole list in OpenCascade, which takes about
50–100 ms for typical parts. If a feature fails, evaluation stops there: the body before it
is shown and the feature is flagged, never silently dropped. The worker returns
non-indexed triangles with a face index per triangle, plus edge polylines with an edge
index per segment. Those indices are OpenCascade's explorer order, which is the order
fillets and chamfers use to address edges.

**The kernel runs in the browser, not on the server, for now.** Interactive edits
(dragging a dimension, picking edges) need round trips well under 100 ms, and the
replicad build of OpenCascade gives the full kernel as one 23 MB WebAssembly module (7 MB
gzipped, cached permanently after the first load). The kernel code (`kernel.ts`) does
not depend on the browser; tests run it under Node. A native server-side evaluator for
heavy assemblies can implement the same `BodyDef` contract.

**Placement is not part of the body.** Body geometry stays in body coordinates, and the
plate object's transform places it. A boolean stores the tool's placement relative to the
target (`matrix`), so moving the combined body later moves the cut with it.

**Mixed booleans go through manifold.** When either side is a mesh, both are converted to
world-space triangles, welded, checked for watertightness, and combined with manifold. The
result is a mesh, because a B-Rep cannot be recovered from triangles reliably.

**Slicer volumes are exported as volumes, not baked in.** Negative volumes, modifiers,
blockers and enforcers stay separate objects on the plate. The 3MF writer
(`plate/threemf.ts`) attaches each one to every part whose bounding box it overlaps, using
PrusaSlicer's `volume_type` metadata, and the slicer applies them. This keeps them movable
and non-destructive, and matches how PrusaSlicer users already work. Tests slice
generated plates with the real CLI and check the G-code for each volume type.

## Data layout

```
data/
  profiles/{printer,print,filament}/<name>.ini
  printers.json                 # includes API keys; written with mode 600
  jobs/<uuid>/
    model.stl                   # uploaded plate (or .3mf/.obj/.step)
    config.ini                  # merged settings given to the slicer
    slicer.log
    output.gcode
    job.json                    # state, stats, profiles used
```

Finished jobs are reloaded at start-up. Jobs that were running when the server stopped are
marked failed.

## Security model (Phase 1)

Single-tenant. With `EB_AUTH_TOKEN` set, every `/api` route needs the bearer token. The UI
and WebSocket pass it as `?token=` where headers are not possible. Printer API keys are
never returned by the API. Profile names and setting keys are validated so they cannot
escape the data directory or inject extra INI lines. RBAC and multiple users come in
Phase 4.

## Where the later phases plug in

| Phase | Component | Fits in as |
|---|---|---|
| 2 | OpenCascade (opencascade.js in the client for interaction, native OCCT on the server for heavy booleans) | New `cad` service next to `slicer`; the plate holds B-Rep bodies alongside meshes |
| 2 | Per-object / per-feature settings | Plate upload becomes 3MF with modifier volumes |
| 3 | Sketcher + feature timeline | Client document model, serialised per [FILE_FORMAT.md](FILE_FORMAT.md) |
| 3 | Feature-linked modifiers | Feature IDs → 3MF modifier volumes, regenerated on each rebuild |
| 4 | Collaboration | Document as a CRDT; the server relays and persists |
