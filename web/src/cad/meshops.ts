/**
 * Mesh booleans with manifold, for STL/3MF/OBJ parts and for mixing meshes with B-Rep
 * bodies (the B-Rep side is tessellated first). Runs in the CAD worker and under Node.
 */
import type { ManifoldToplevel } from 'manifold-3d';
import type { BooleanOp } from './types';

let wasm: ManifoldToplevel | null = null;

export function initMeshOps(module: ManifoldToplevel) {
  module.setup();
  wasm = module;
}

/**
 * Welds a triangle soup into an indexed mesh. Vertices closer than `epsilon` merge, which
 * closes the cracks STL files store between triangles.
 */
export function weld(positions: Float32Array, epsilon = 1e-4): { vertices: Float32Array; indices: Uint32Array } {
  const map = new Map<string, number>();
  const vertices: number[] = [];
  const indices = new Uint32Array(positions.length / 3);
  const q = (v: number) => Math.round(v / epsilon);
  for (let i = 0; i < indices.length; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = `${q(x)},${q(y)},${q(z)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = vertices.length / 3;
      vertices.push(x, y, z);
      map.set(key, idx);
    }
    indices[i] = idx;
  }
  return { vertices: Float32Array.from(vertices), indices };
}

function toManifold(positions: Float32Array, label: string) {
  if (!wasm) throw new Error('mesh kernel not initialised');
  const { vertices, indices } = weld(positions);
  // Drop triangles that collapsed while welding.
  const tris: number[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: vertices, triVerts: Uint32Array.from(tris) });
  const problem = (detail: string) =>
    new Error(`${label} is not a closed solid (${detail}); booleans need watertight meshes`);
  let manifold;
  try {
    manifold = new wasm.Manifold(mesh);
  } catch (e) {
    throw problem(e instanceof Error ? e.message : String(e));
  }
  const status = manifold.status();
  if (status !== 'NoError') {
    manifold.delete();
    throw problem(status);
  }
  return manifold;
}

/** Boolean of two world-space triangle soups; returns a world-space triangle soup. */
export function meshBoolean(op: BooleanOp, a: Float32Array, b: Float32Array): Float32Array {
  const ma = toManifold(a, 'the target');
  const mb = toManifold(b, 'the tool');
  try {
    const out = op === 'union' ? ma.add(mb) : op === 'cut' ? ma.subtract(mb) : ma.intersect(mb);
    try {
      if (out.isEmpty()) throw new Error('the result is empty: the bodies do not overlap');
      const mesh = out.getMesh();
      const n = mesh.numProp;
      const result = new Float32Array(mesh.triVerts.length * 3);
      for (let i = 0; i < mesh.triVerts.length; i++) {
        const v = mesh.triVerts[i];
        result[i * 3] = mesh.vertProperties[v * n];
        result[i * 3 + 1] = mesh.vertProperties[v * n + 1];
        result[i * 3 + 2] = mesh.vertProperties[v * n + 2];
      }
      return result;
    } finally {
      out.delete();
    }
  } finally {
    ma.delete();
    mb.delete();
  }
}
