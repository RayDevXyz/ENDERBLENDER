# Vision

An open-source, self-hostable, hybrid CAD + CAM (slicer) platform that unifies
parametric/direct 3D modelling with modern slicing and print-farm management.

Today the loop is fragmented: *model in Fusion → export STL/STEP → import into a slicer →
slice → upload to OctoPrint/Mainsail*. EnderBlender puts all of it in one workspace,
available in the browser (self-hosted with Docker or in the cloud) or as a native desktop
wrapper (Tauri).

## Core value propositions

- **Zero-export iteration loop.** Change a parametric dimension (say, hole tolerance from
  0.2 mm to 0.35 mm) and the slicer regenerates supports, modifiers and G-code in real time,
  keeping painted seams and custom support blockers.
- **Slicer-aware modelling.** Design with manufacturing limits in view: overhangs beyond what
  your printer's cooling profile can handle are highlighted while you extrude or fillet.
- **True hybrid deployment.** Heavy compute (B-Rep kernel + C++ slicing engine) runs on a home
  server, cloud instance or workstation. The UI is a lightweight cross-platform
  WebGPU/WebGL client.
- **Native STEP & B-Rep slicing.** Slice exact NURBS/B-Rep surfaces instead of triangle
  meshes. This removes faceting on curved walls and allows true arc output (G2/G3).

## Feature pillars

### 1. Hybrid parametric + direct modelling
- Timeline / feature tree: non-destructive history (sketches, extrudes, revolves, lofts,
  patterns) with a global variables table (`wall_thickness = 2.4mm`).
- Direct modelling in the style of Plasticity: radial context menus, smart face/edge
  selection, and push/pull/fillet gizmos for quick edits without constraints.
- Mesh-to-CAD remixing: boolean a bracket onto an imported STL/3MF without converting the
  whole mesh to B-Rep.

### 2. Next-generation slicing & print preparation
- Parametric slicer modifiers attached to CAD features ("this boss: 100 % infill,
  6 walls"), which follow the feature when it moves or resizes.
- Multi-plate and assembly management: auto-orient for minimal supports, and choose a
  filament and nozzle per part.
- Direct B-Rep toolpathing: perimeters from analytical curves, giving smoother cylinders
  and much smaller G-code.

### 3. Self-hosted cloud & print farm
- Git-style version control for designs and print profiles (branch, diff, roll back).
- Printer connectors: Moonraker (Klipper), OctoPrint, Bambu Lab LAN mode, PrusaConnect.
  Webcams and filament spool inventory.
- Multi-user with role-based access control (RBAC) for households, teams and makerspaces:
  shared filament presets, printer profiles and part libraries.

## Hard problems to solve early

- **Compute vs latency.** B-Rep booleans and slicing large models are CPU-heavy. Light UI
  manipulation runs locally (WebAssembly); heavy booleans and slicing run on the server's
  cores.
- **State serialisation.** One open, portable file format (an extended `.3mf`) holds the
  feature tree, exact B-Rep geometry, slicer overrides and sliced G-code. See
  [FILE_FORMAT.md](FILE_FORMAT.md).
