# Roadmap

## Phase 1: Headless slicer + web viewport (MVP), done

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

Carried over:
- [ ] OrcaSlicer CLI backend (its profiles are JSON, so it needs a key/format mapping layer)
- [ ] Thicker toolpath rendering (instanced tubes) and a per-layer move scrubber
- [ ] Printer webcam stream (Moonraker `/server/webcams/list`, OctoPrint webcam URL)
- [ ] Import PrusaSlicer/OrcaSlicer profile bundles

## Phase 2: Direct modelling & boolean remixing, in progress

Done:
- [x] OpenCascade (replicad build) in a Web Worker, loaded on first use; served gzipped
      and cached permanently
- [x] B-Rep bodies as feature lists (base → fillet/chamfer/boolean), re-evaluated on every
      edit; a failing feature is flagged and the body before it is kept
- [x] Primitives: box, cylinder, sphere, cone, torus, polygon prism, with editable dimensions
- [x] STEP import with exact edges and faces; STEP and STL export
- [x] Edge picking in the viewport; fillet and chamfer on picked edges
- [x] Exact B-Rep booleans that stay editable (the tool body is kept inside the feature)
- [x] Mesh + mesh and mesh + B-Rep booleans (manifold) for remixing STLs
- [x] Negative volumes, modifiers, support blockers and enforcers as plate objects
- [x] Plate sent as a PrusaSlicer 3MF: one object per part, volumes attached to the parts
      they overlap, per-part and per-modifier settings. Each volume type is verified
      against real PrusaSlicer output in tests.

Next:
- [ ] Push/pull of planar faces (offset a face along its normal)
- [ ] Face picking (the face of each triangle is already tracked) for "sketch on face" and face-based modifiers
- [ ] Shell (hollow) and draft (`BRepOffsetAPI_MakeThickSolid`, `BRepOffsetAPI_DraftAngle`)
- [ ] Server-side OpenCascade for large assemblies (same feature model, native speed)
- [ ] Save/load the plate as a project file (see [FILE_FORMAT.md](FILE_FORMAT.md));
      today the plate lives in the browser tab
- [ ] Undo/redo
- [ ] Thicker edge highlighting (WebGL draws 1 px lines)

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
