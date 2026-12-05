/**
 * B-Rep evaluation with OpenCascade (through replicad). Runs inside the CAD worker in the
 * browser and directly under Node in tests; the caller initialises OpenCascade and passes
 * it to `initKernel`.
 */
import * as THREE from 'three';
import {
  cast,
  draw,
  drawCircle,
  drawPolysides,
  importSTEP,
  makeBox,
  makeCompound,
  makeCylinder,
  makeSphere,
  setOC,
  type AnyShape,
  type Shape3D,
} from 'replicad';
import type { BodyDef, BuildResult, Feature, PrimitiveSpec } from './types';

type OC = Parameters<typeof setOC>[0];

export function initKernel(oc: OC) {
  setOC(oc);
}

/** Linear (mm) and angular (rad) tessellation tolerances: fine enough to slice from. */
export const MESH_TOLERANCE = { tolerance: 0.01, angularTolerance: 0.1 };

function positive(v: number, what: string) {
  if (!(v > 0) || !Number.isFinite(v)) throw new Error(`${what} must be greater than 0`);
  return v;
}

/**
 * Primitives sit on z = 0 and are centred on the Z axis, so a fresh one lands flat on the
 * bed.
 */
export function makePrimitive(spec: PrimitiveSpec): Shape3D {
  switch (spec.type) {
    case 'box': {
      const [x, y, z] = spec.size.map((v, i) => positive(v, 'XYZ'[i] + ' size'));
      return makeBox([-x / 2, -y / 2, 0], [x / 2, y / 2, z]);
    }
    case 'cylinder':
      return makeCylinder(positive(spec.radius, 'radius'), positive(spec.height, 'height'));
    case 'sphere': {
      const r = positive(spec.radius, 'radius');
      return makeSphere(r).translate([0, 0, r]);
    }
    case 'cone': {
      const h = positive(spec.height, 'height');
      const r1 = positive(spec.bottomRadius, 'bottom radius');
      const r2 = spec.topRadius;
      if (!(r2 >= 0)) throw new Error('top radius cannot be negative');
      // Revolve the half-profile around Z. On the XZ plane, sketch Y is world Z.
      const profile = r2 > 0
        ? draw([0, 0]).lineTo([r1, 0]).lineTo([r2, h]).lineTo([0, h]).close()
        : draw([0, 0]).lineTo([r1, 0]).lineTo([0, h]).close();
      return profile.sketchOnPlane('XZ').revolve([0, 0, 1]) as Shape3D;
    }
    case 'torus': {
      const R = positive(spec.majorRadius, 'major radius');
      const r = positive(spec.minorRadius, 'minor radius');
      if (r >= R) throw new Error('the minor radius must be smaller than the major radius');
      return drawCircle(r).translate([R, r]).sketchOnPlane('XZ').revolve([0, 0, 1]) as Shape3D;
    }
    case 'prism': {
      const sides = Math.round(spec.sides);
      if (sides < 3 || sides > 64) throw new Error('a prism needs 3 to 64 sides');
      return drawPolysides(positive(spec.radius, 'radius'), sides)
        .sketchOnPlane('XY')
        .extrude(positive(spec.height, 'height')) as Shape3D;
    }
  }
}

/** Applies a column-major 4×4 matrix (rotation, uniform scale, translation) to a shape. */
export function transformShape(shape: Shape3D, matrix: number[]): Shape3D {
  const m = new THREE.Matrix4().fromArray(matrix);
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  m.decompose(p, q, s);
  if (m.determinant() < 0) throw new Error('mirrored bodies are not supported');
  if (Math.abs(s.x - s.y) > 1e-6 || Math.abs(s.x - s.z) > 1e-6) {
    throw new Error('B-Rep bodies only support uniform scaling');
  }
  let out = shape;
  if (Math.abs(s.x - 1) > 1e-9) out = out.scale(s.x, [0, 0, 0]);
  const w = Math.min(1, Math.max(-1, q.w));
  const angle = 2 * Math.acos(w);
  const sin = Math.sqrt(1 - w * w);
  if (angle > 1e-9 && sin > 1e-12) {
    out = out.rotate(THREE.MathUtils.radToDeg(angle), [0, 0, 0], [q.x / sin, q.y / sin, q.z / sin]);
  }
  if (p.lengthSq() > 0) out = out.translate([p.x, p.y, p.z]);
  return out;
}

export type AssetStore = Map<string, Blob>;

function asSolid(shape: AnyShape, what: string): Shape3D {
  const s = shape as Shape3D;
  if (typeof s.fillet !== 'function') throw new Error(`${what} is not a solid`);
  return s;
}

function pickEdges(shape: Shape3D, indices: number[]) {
  const edges = shape.edges;
  const picked = indices.map((i) => {
    const e = edges[i];
    if (!e) throw new Error(`edge ${i} no longer exists; re-select the edges`);
    return e;
  });
  if (!picked.length) throw new Error('no edges selected');
  return picked;
}

async function applyFeature(shape: Shape3D | null, f: Feature, assets: AssetStore): Promise<Shape3D> {
  if (f.kind === 'primitive') return makePrimitive(f.spec);
  if (f.kind === 'step') {
    const blob = assets.get(f.asset);
    if (!blob) throw new Error(`STEP data for ${f.fileName} is missing`);
    return asSolid(await importSTEP(blob), f.fileName);
  }
  if (!shape) throw new Error('a body must start with a primitive or an import');
  switch (f.kind) {
    case 'fillet': {
      const edges = pickEdges(shape, f.edges);
      return shape.fillet(positive(f.radius, 'fillet radius'), (e) => e.inList(edges));
    }
    case 'chamfer': {
      const edges = pickEdges(shape, f.edges);
      return shape.chamfer(positive(f.distance, 'chamfer distance'), (e) => e.inList(edges));
    }
    case 'boolean': {
      const tool = transformShape((await evaluate(f.tool, assets)).shape, f.matrix);
      if (f.op === 'union') return shape.fuse(tool);
      if (f.op === 'cut') return shape.cut(tool);
      return shape.intersect(tool);
    }
  }
}

/**
 * Runs every feature in order. If one fails, evaluation stops there and the shape built so
 * far is returned with the failure, so the UI can show the body and point at the culprit.
 */
export async function evaluate(
  def: BodyDef,
  assets: AssetStore,
): Promise<{ shape: Shape3D; failed?: { featureId: string; message: string } }> {
  let shape: Shape3D | null = null;
  for (const f of def.features) {
    try {
      shape = await applyFeature(shape, f, assets);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!shape) throw new Error(message);
      return { shape, failed: { featureId: f.id, message } };
    }
  }
  if (!shape) throw new Error('empty body');
  return { shape };
}

export function tessellate(shape: Shape3D): Omit<BuildResult, 'failed'> {
  const mesh = shape.mesh(MESH_TOLERANCE);
  const triCount = mesh.triangles.length / 3;
  const positions = new Float32Array(triCount * 9);
  const triangleFace = new Uint32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.triangles[t * 3 + k];
      positions[t * 9 + k * 3] = mesh.vertices[v * 3];
      positions[t * 9 + k * 3 + 1] = mesh.vertices[v * 3 + 1];
      positions[t * 9 + k * 3 + 2] = mesh.vertices[v * 3 + 2];
    }
  }
  // Face groups come in the same order as `shape.faces`; `start`/`count` index triangles' vertices.
  mesh.faceGroups.forEach((g, face) => {
    triangleFace.fill(face, g.start / 3, (g.start + g.count) / 3);
  });

  const edgeMesh = shape.meshEdges(MESH_TOLERANCE);
  // Each group is a polyline of `count` points; turn it into segments.
  let segments = 0;
  for (const g of edgeMesh.edgeGroups) segments += Math.max(0, g.count - 1);
  const edgePositions = new Float32Array(segments * 6);
  const segmentEdge = new Uint32Array(segments);
  let s = 0;
  edgeMesh.edgeGroups.forEach((g, edge) => {
    for (let i = 0; i < g.count - 1; i++, s++) {
      for (let k = 0; k < 6; k++) edgePositions[s * 6 + k] = edgeMesh.lines[(g.start + i) * 3 + k];
      segmentEdge[s] = edge;
    }
  });

  let volume = 0;
  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(o, o + 9);
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }

  return {
    positions,
    triangleFace,
    edgePositions,
    segmentEdge,
    edgeCount: edgeMesh.edgeGroups.length,
    faceCount: mesh.faceGroups.length,
    volume: Math.abs(volume),
  };
}

export async function build(def: BodyDef, assets: AssetStore): Promise<BuildResult> {
  const { shape, failed } = await evaluate(def, assets);
  return { ...tessellate(shape), failed };
}

/** Exports bodies, each placed by its matrix, as one STEP file. */
export async function exportStep(items: { def: BodyDef; matrix: number[] }[], assets: AssetStore): Promise<Blob> {
  const shapes: Shape3D[] = [];
  for (const it of items) shapes.push(transformShape((await evaluate(it.def, assets)).shape, it.matrix));
  const out = shapes.length === 1 ? shapes[0] : (cast(makeCompound(shapes).wrapped) as Shape3D);
  return out.blobSTEP();
}
