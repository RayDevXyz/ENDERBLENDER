# Project file format (draft, not yet implemented)

> Part of this already exists: the plate upload (`web/src/plate/threemf.ts`) writes
> `3D/3dmodel.model` and `Metadata/Slic3r_PE_model.config` with one object per part,
> volume types (`ModelPart`, `NegativeVolume`, `ParameterModifier`, `SupportBlocker`,
> `SupportEnforcer`) and per-object/per-volume settings. The `EnderBlender/` parts below
> are not written yet.

An EnderBlender project is a **3MF package** (OPC/ZIP). Any 3MF-aware slicer can still open
it and see the meshes. EnderBlender-specific data goes in its own namespace and parts, which
3MF consumers ignore.

```
project.3mf
├── [Content_Types].xml
├── _rels/.rels
├── 3D/3dmodel.model              # core 3MF: one <object> per body, tessellated, + build items
├── Metadata/
│   ├── thumbnail.png
│   ├── Slic3r_PE.config          # merged slicer config, as PrusaSlicer writes it (interop)
│   └── Slic3r_PE_model.config    # per-object/volume overrides, as PrusaSlicer writes it
└── EnderBlender/
    ├── project.json              # version, units, variables, plates, profile refs
    ├── timeline.json             # parametric feature tree (Phase 3)
    ├── brep/<body-id>.brep       # exact geometry (OCCT BRep, or STEP AP242)
    ├── modifiers.json            # slicer settings bound to feature/face IDs
    ├── profiles/*.ini            # profiles the project uses, embedded for portability
    └── gcode/<plate-id>.gcode    # optional: last sliced output, with its config hash
```

## Principles

1. **Meshes are derived; B-Rep and the timeline are the source of truth.** `3dmodel.model`
   is regenerated from `brep/` on save, so other tools stay compatible.
2. **Stable feature IDs.** Modifiers, painted seams and support blockers refer to topology
   by feature ID plus a face selector that survives regeneration, never by triangle index.
   This is what lets a "100 % infill" tag follow a boss when it is resized.
3. **Cache keys, not caches.** G-code is stored with a hash of
   `(geometry, merged config, slicer version)`. On open, the stored G-code is used only
   if the hash matches.
4. **Diffable.** All EnderBlender parts are text (JSON/INI) except B-Rep and G-code, so
   Git-style history can show meaningful diffs.

## `project.json` (sketch)

```json
{
  "format": "enderblender/1",
  "units": "mm",
  "variables": { "wall_thickness": "2.4", "screw_diameter": "3.2" },
  "plates": [
    {
      "id": "plate-1",
      "printer": "Generic 350x350 (Klipper)",
      "print": "0.20mm Standard",
      "items": [
        { "body": "body-7", "transform": [1,0,0,0, 0,1,0,0, 0,0,1,0, 110,95,0,1],
          "filament": "Generic PETG" }
      ]
    }
  ]
}
```

## `modifiers.json` (sketch)

```json
[
  {
    "target": { "feature": "boss-3", "faces": "all" },
    "settings": { "fill_density": "100%", "perimeters": "6" }
  }
]
```

When slicing, each modifier becomes a 3MF modifier volume generated from the current
geometry of its target, written to `Slic3r_PE_model.config`.
