# Roadmap

## Phase 1: Headless slicer + web viewport (MVP), in progress

Done:
- [x] Slicing engine in a container behind an API (PrusaSlicer CLI; job queue with
      parallel workers, progress, cancellation and persistence)
- [x] Browser build plate: STL/3MF/OBJ import; move, rotate, scale, lay flat, arrange
- [x] Slicer-aware overhang highlighting driven by the active profile
- [x] Out-of-volume detection in the browser and in the server's G-code check
- [x] Printer, process and filament profiles (PrusaSlicer INI), editor UI, per-job overrides
- [x] G-code preview: feature colours, layer slider, travel moves, G2/G3 arcs
- [x] Moonraker and OctoPrint: status, upload, upload-and-print
- [x] Docker image + compose, optional bearer-token auth

Next:
- [ ] OrcaSlicer CLI backend (its profiles are JSON, so it needs a key/format mapping layer)
- [ ] Plate upload as 3MF with one object per part, plus per-object settings
- [ ] Thicker toolpath rendering (instanced tubes) and a per-layer move scrubber
- [ ] Printer webcam stream (Moonraker `/server/webcams/list`, OctoPrint webcam URL)
- [ ] Import PrusaSlicer/OrcaSlicer profile bundles

## Phase 2: Direct modelling & boolean remixing
- STEP import with exact B-Rep display (OpenCascade)
- Primitives, booleans, chamfers/fillets, and negative-volume cut-outs on the build plate
- Mesh + B-Rep mixed booleans for remixing STLs
- Modifier volumes and support blockers/enforcers as plate objects

## Phase 3: Parametric sketcher & timeline
- 2D constraint sketcher, feature history tree, user variables table
- Feature-linked slicer modifiers that follow their feature through edits
- Automatic re-slice on parameter change (debounced, incremental where possible)
- Project file format v1 ([FILE_FORMAT.md](FILE_FORMAT.md))

## Phase 4: Collaboration, plugins & mobile
- Multi-user with RBAC, shared libraries
- Real-time multiplayer viewing
- Python/Lua scripting API for procedural parts
- Mobile companion for monitoring and reprinting
- Desktop wrapper (Tauri) with local USB/serial printers

## Open technical questions
- **B-Rep slicing**: slicing exact surfaces needs `libslic3r` changes (it works on meshes).
  A realistic first step is high-resolution tessellation plus arc fitting, measured
  against true analytic perimeters on cylinders.
- **Incremental re-slicing**: `libslic3r` can invalidate per step and per object. The CLI
  cannot, so the zero-export loop in Phase 3 needs the in-process engine.
