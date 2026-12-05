/**
 * Streaming-free G-code parser for the toolpath preview.
 *
 * Produces flat vertex buffers ready for `THREE.LineSegments`: every pair of vertices is one
 * move. Extrusion and travel moves are kept apart, and both are ordered by layer so a layer
 * range is a single draw range (`layerEnds[i]` = vertex count once layer `i` is complete).
 */

export interface FeatureStyle {
  label: string;
  color: [number, number, number];
}

/** Feature names written by PrusaSlicer (`;TYPE:`) and OrcaSlicer, mapped to one palette. */
const FEATURES: Record<string, FeatureStyle> = {
  'External perimeter': { label: 'Outer wall', color: [1.0, 0.55, 0.1] },
  'Outer wall': { label: 'Outer wall', color: [1.0, 0.55, 0.1] },
  Perimeter: { label: 'Inner wall', color: [1.0, 0.85, 0.3] },
  'Inner wall': { label: 'Inner wall', color: [1.0, 0.85, 0.3] },
  'Overhang perimeter': { label: 'Overhang wall', color: [0.1, 0.2, 1.0] },
  'Overhang wall': { label: 'Overhang wall', color: [0.1, 0.2, 1.0] },
  'Internal infill': { label: 'Sparse infill', color: [0.69, 0.19, 0.16] },
  'Sparse infill': { label: 'Sparse infill', color: [0.69, 0.19, 0.16] },
  'Solid infill': { label: 'Solid infill', color: [0.59, 0.33, 0.8] },
  'Internal solid infill': { label: 'Solid infill', color: [0.59, 0.33, 0.8] },
  'Top solid infill': { label: 'Top surface', color: [0.94, 0.25, 0.25] },
  'Top surface': { label: 'Top surface', color: [0.94, 0.25, 0.25] },
  'Bottom surface': { label: 'Bottom surface', color: [0.4, 0.43, 0.94] },
  'Bridge infill': { label: 'Bridge', color: [0.3, 0.5, 0.73] },
  Bridge: { label: 'Bridge', color: [0.3, 0.5, 0.73] },
  'Gap fill': { label: 'Gap fill', color: [1.0, 1.0, 1.0] },
  Ironing: { label: 'Ironing', color: [1.0, 0.55, 0.41] },
  'Skirt/Brim': { label: 'Skirt / brim', color: [0.0, 0.53, 0.43] },
  Skirt: { label: 'Skirt / brim', color: [0.0, 0.53, 0.43] },
  Brim: { label: 'Skirt / brim', color: [0.0, 0.53, 0.43] },
  'Support material': { label: 'Support', color: [0.0, 1.0, 0.0] },
  Support: { label: 'Support', color: [0.0, 1.0, 0.0] },
  'Support material interface': { label: 'Support interface', color: [0.5, 0.75, 0.5] },
  'Support interface': { label: 'Support interface', color: [0.5, 0.75, 0.5] },
  'Wipe tower': { label: 'Wipe tower', color: [0.7, 0.9, 0.97] },
  'Prime tower': { label: 'Wipe tower', color: [0.7, 0.9, 0.97] },
};
const UNKNOWN: FeatureStyle = { label: 'Other', color: [0.6, 0.6, 0.6] };

export function featureStyle(type: string): FeatureStyle {
  return FEATURES[type] ?? UNKNOWN;
}

/** Legend entries, one per distinct label. */
export function legend(): FeatureStyle[] {
  const seen = new Map<string, FeatureStyle>();
  for (const s of [...Object.values(FEATURES), UNKNOWN]) if (!seen.has(s.label)) seen.set(s.label, s);
  return [...seen.values()];
}

export interface ParsedGcode {
  /** xyz per vertex, two vertices per extrusion move. */
  positions: Float32Array;
  /** rgb per vertex. */
  colors: Float32Array;
  /** Extrusion vertex count at the end of each layer. */
  layerEnds: Uint32Array;
  /** Z height of each layer. */
  layerZ: Float32Array;
  travelPositions: Float32Array;
  travelLayerEnds: Uint32Array;
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
}

class FloatBuffer {
  data: Float32Array;
  length = 0;
  constructor(capacity = 1 << 16) {
    this.data = new Float32Array(capacity);
  }
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  finish(): Float32Array {
    return this.data.slice(0, this.length);
  }
}

/** Splits an arc (G2 clockwise / G3 counter-clockwise, I/J centre offsets) into segments. */
function arcPoints(
  x0: number, y0: number, x1: number, y1: number, i: number, j: number, clockwise: boolean,
): [number, number][] {
  const cx = x0 + i;
  const cy = y0 + j;
  const r = Math.hypot(i, j);
  let a0 = Math.atan2(y0 - cy, x0 - cx);
  let a1 = Math.atan2(y1 - cy, x1 - cx);
  if (clockwise) {
    if (a1 >= a0) a1 -= 2 * Math.PI;
  } else if (a1 <= a0) {
    a1 += 2 * Math.PI;
  }
  const sweep = a1 - a0;
  // About one segment per 0.5 mm of arc, at least 4, so curved walls look curved.
  const n = Math.max(4, Math.min(256, Math.ceil((Math.abs(sweep) * r) / 0.5)));
  const pts: [number, number][] = [];
  for (let k = 1; k <= n; k++) {
    const a = a0 + (sweep * k) / n;
    pts.push(k === n ? [x1, y1] : [cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

export function parseGcode(text: string): ParsedGcode {
  const pos = new FloatBuffer();
  const col = new FloatBuffer();
  const travel = new FloatBuffer();
  const layerEnds: number[] = [];
  const travelLayerEnds: number[] = [];
  const layerZ: number[] = [];

  let x = 0, y = 0, z = 0, e = 0;
  let relXYZ = false, relE = false;
  let color = UNKNOWN.color;
  // Slicers that mark layers do so throughout; otherwise layers are inferred from Z.
  const hasMarkers = text.includes(';LAYER_CHANGE');
  let layerOpen = false;
  let pendingMarker = false;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  const closeLayer = () => {
    if (layerOpen) {
      layerEnds.push(pos.length / 3);
      travelLayerEnds.push(travel.length / 3);
    }
  };
  const openLayer = (atZ: number) => {
    closeLayer();
    layerOpen = true;
    layerZ.push(atZ);
  };

  const lines = text.split('\n');
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    if (line.charCodeAt(0) === 59 /* ; */) {
      if (line.startsWith(';TYPE:')) {
        color = featureStyle(line.slice(6).trim()).color;
      } else if (line.startsWith(';LAYER_CHANGE')) {
        pendingMarker = true;
      } else if (line.startsWith(';Z:') && pendingMarker) {
        openLayer(parseFloat(line.slice(3)));
        pendingMarker = false;
      }
      continue;
    }
    const semi = line.indexOf(';');
    if (semi >= 0) line = line.slice(0, semi);
    line = line.trim();
    if (!line) continue;
    const words = line.split(/\s+/);
    const cmd = words[0].toUpperCase();

    if (cmd === 'G90') relXYZ = false;
    else if (cmd === 'G91') relXYZ = true;
    else if (cmd === 'M82') relE = false;
    else if (cmd === 'M83') relE = true;
    else if (cmd === 'G92') {
      for (let w = 1; w < words.length; w++) {
        const v = parseFloat(words[w].slice(1));
        if (Number.isNaN(v)) continue;
        switch (words[w][0].toUpperCase()) {
          case 'X': x = v; break;
          case 'Y': y = v; break;
          case 'Z': z = v; break;
          case 'E': e = v; break;
        }
      }
    } else if (cmd === 'G0' || cmd === 'G1' || cmd === 'G2' || cmd === 'G3') {
      let nx = x, ny = y, nz = z;
      let de = 0;
      let i = 0, j = 0;
      for (let w = 1; w < words.length; w++) {
        const v = parseFloat(words[w].slice(1));
        if (Number.isNaN(v)) continue;
        switch (words[w][0].toUpperCase()) {
          case 'X': nx = relXYZ ? x + v : v; break;
          case 'Y': ny = relXYZ ? y + v : v; break;
          case 'Z': nz = relXYZ ? z + v : v; break;
          case 'E': de = relE ? v : v - e; e = relE ? e + v : v; break;
          case 'I': i = v; break;
          case 'J': j = v; break;
        }
      }
      const extruding = de > 0 && (nx !== x || ny !== y);

      if (extruding && !hasMarkers && (!layerOpen || Math.abs(nz - layerZ[layerZ.length - 1]) > 1e-4)) {
        // No ;LAYER_CHANGE markers in this file: a new layer starts when extrusion changes Z.
        openLayer(nz);
      }
      if (layerOpen && (nx !== x || ny !== y || nz !== z)) {
        const pts: [number, number][] =
          cmd === 'G2' || cmd === 'G3' ? arcPoints(x, y, nx, ny, i, j, cmd === 'G2') : [[nx, ny]];
        let px = x, py = y;
        for (const [qx, qy] of pts) {
          if (extruding) {
            pos.push3(px, py, nz);
            pos.push3(qx, qy, nz);
            col.push3(color[0], color[1], color[2]);
            col.push3(color[0], color[1], color[2]);
            if (qx < min[0]) min[0] = qx; if (qx > max[0]) max[0] = qx;
            if (qy < min[1]) min[1] = qy; if (qy > max[1]) max[1] = qy;
            if (nz < min[2]) min[2] = nz; if (nz > max[2]) max[2] = nz;
          } else {
            travel.push3(px, py, z);
            travel.push3(qx, qy, nz);
          }
          px = qx;
          py = qy;
        }
      }
      x = nx; y = ny; z = nz;
    }
  }
  closeLayer();

  return {
    positions: pos.finish(),
    colors: col.finish(),
    layerEnds: Uint32Array.from(layerEnds),
    layerZ: Float32Array.from(layerZ),
    travelPositions: travel.finish(),
    travelLayerEnds: Uint32Array.from(travelLayerEnds),
    bounds: Number.isFinite(min[0]) ? { min, max } : null,
  };
}
