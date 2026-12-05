# API reference

Base path `/api`. Requests and responses are JSON unless noted. Errors look like
`{"error": "message"}`. When the server runs with `EB_AUTH_TOKEN`, send
`Authorization: Bearer <token>`. Where a header cannot be set (WebSocket, download
links), use `?token=<token>`.

## Health
`GET /health` → `{ name, version, slicer: { backend, version }, model_extensions }`

## Profiles
Kinds: `printer`, `print`, `filament`. Settings are PrusaSlicer configuration keys, with
values as strings.

| Method | Path | Body / result |
|---|---|---|
| GET | `/profiles` | `[{ kind, name }]` |
| GET | `/profiles/{kind}/{name}` | `{ kind, name, settings: { key: value } }` |
| PUT | `/profiles/{kind}/{name}` | body `{ key: value }`; creates or replaces → 204 |
| DELETE | `/profiles/{kind}/{name}` | 204 |

## Jobs
`POST /jobs` takes `multipart/form-data` with two parts:

- `params`: JSON
  ```json
  { "name": "bracket", "printer": "Generic 220x220 (Marlin)", "print": "0.20mm Standard",
    "filament": "Generic PLA", "overrides": { "fill_density": "40%" }, "arrange": false }
  ```
  `arrange: true` lets the slicer centre and arrange the model. Use it for files that were
  not placed on a plate, such as a STEP file straight from CAD. With `false` (the default),
  coordinates are used as bed coordinates.
- `model`: the file (`.stl`, `.3mf`, `.obj`, `.step`, `.stp`)

The response is 202 with the job. Job fields: `id, name, state (queued|running|done|failed|cancelled),
progress (0-100), message, created_at, finished_at, profiles, stats, error`. `stats`
holds `bytes, layers, max_z, estimated_seconds, filament_mm, filament_cm3, filament_g,
extents [min_x, min_y, max_x, max_y]`.

| Method | Path | Notes |
|---|---|---|
| GET | `/jobs` | newest first |
| GET | `/jobs/{id}` | |
| POST | `/jobs/{id}/cancel` | 202; 409 if not running |
| DELETE | `/jobs/{id}` | 204; 409 while running |
| GET | `/jobs/{id}/gcode` | `text/x.gcode` download; 409 until done |
| GET | `/jobs/{id}/log` | slicer output |

Example:

```bash
curl -F 'params={"printer":"Generic 220x220 (Marlin)","print":"0.20mm Standard","filament":"Generic PLA","arrange":true}' \
     -F model=@part.step http://localhost:8080/api/jobs
```

## Printers
| Method | Path | Body / result |
|---|---|---|
| GET | `/printers` | `[{ id, name, kind, url, has_api_key }]` |
| POST | `/printers` | `{ name, kind: "moonraker"\|"octoprint", url, api_key? }` → 201 |
| PUT | `/printers/{id}` | same body; omit `api_key` to keep it, `""` to remove it |
| DELETE | `/printers/{id}` | 204 |
| GET | `/printers/{id}/status` | `{ online, state, progress (0-1), file, extruder, bed }` |
| POST | `/printers/{id}/send` | `{ job_id, start: bool }` → `{ file, started }`; 502 if the printer refuses |

## Events
`GET /events` (WebSocket). On connect the server sends `{"type":"snapshot","jobs":[...]}`,
then `{"type":"job","job":{...}}` on every job change.
