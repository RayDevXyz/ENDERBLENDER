/**
 * The B-Rep body model.
 *
 * A body is an ordered list of features evaluated by OpenCascade: a base (primitive or
 * imported STEP), then operations such as fillets, chamfers and booleans. Edits are
 * non-destructive: changing a primitive's size re-runs every later feature.
 *
 * Edge references are indices into the shape's edge list *at that point in the history*
 * (the order is OpenCascade's TopExp explorer order, the same order the tessellated edges
 * come back in). They survive parameter changes that do not alter topology. Stable
 * topological naming across topology changes is a Phase 3 problem.
 */

export type PrimitiveSpec =
  | { type: 'box'; size: [number, number, number] }
  | { type: 'cylinder'; radius: number; height: number }
  | { type: 'sphere'; radius: number }
  | { type: 'cone'; bottomRadius: number; topRadius: number; height: number }
  | { type: 'torus'; majorRadius: number; minorRadius: number }
  | { type: 'prism'; sides: number; radius: number; height: number };

export type PrimitiveType = PrimitiveSpec['type'];

export type BooleanOp = 'union' | 'cut' | 'intersect';

export type Feature =
  | { id: string; kind: 'primitive'; spec: PrimitiveSpec }
  | { id: string; kind: 'step'; asset: string; fileName: string }
  | { id: string; kind: 'fillet'; edges: number[]; radius: number }
  | { id: string; kind: 'chamfer'; edges: number[]; distance: number }
  | {
      id: string;
      kind: 'boolean';
      op: BooleanOp;
      /** The tool body, in its own coordinates. */
      tool: BodyDef;
      /** Column-major 4×4 matrix placing the tool in this body's coordinates. */
      matrix: number[];
    };

export interface BodyDef {
  features: Feature[];
}

/** Tessellated body, ready for three.js. All arrays are in body coordinates. */
export interface BuildResult {
  /** Non-indexed triangles, xyz per vertex. */
  positions: Float32Array;
  /** B-Rep face index of each triangle. */
  triangleFace: Uint32Array;
  /** Edge polylines as segment pairs, xyz per vertex. */
  edgePositions: Float32Array;
  /** B-Rep edge index of each segment. */
  segmentEdge: Uint32Array;
  edgeCount: number;
  faceCount: number;
  volume: number;
  /** Set when a feature failed; the result is the body up to the feature before it. */
  failed?: { featureId: string; message: string };
}

export const PRIMITIVE_DEFAULTS: Record<PrimitiveType, PrimitiveSpec> = {
  box: { type: 'box', size: [20, 20, 20] },
  cylinder: { type: 'cylinder', radius: 10, height: 20 },
  sphere: { type: 'sphere', radius: 10 },
  cone: { type: 'cone', bottomRadius: 10, topRadius: 4, height: 20 },
  torus: { type: 'torus', majorRadius: 12, minorRadius: 4 },
  prism: { type: 'prism', sides: 6, radius: 8, height: 6 },
};

export const PRIMITIVE_LABELS: Record<PrimitiveType, string> = {
  box: 'Box',
  cylinder: 'Cylinder',
  sphere: 'Sphere',
  cone: 'Cone',
  torus: 'Torus',
  prism: 'Polygon prism',
};

let counter = 0;
export function featureId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${counter.toString(36)}`;
}

export function describeFeature(f: Feature): string {
  switch (f.kind) {
    case 'primitive':
      return PRIMITIVE_LABELS[f.spec.type];
    case 'step':
      return `STEP: ${f.fileName}`;
    case 'fillet':
      return `Fillet r${f.radius} (${f.edges.length} edge${f.edges.length === 1 ? '' : 's'})`;
    case 'chamfer':
      return `Chamfer ${f.distance} (${f.edges.length} edge${f.edges.length === 1 ? '' : 's'})`;
    case 'boolean':
      return { union: 'Union', cut: 'Subtract', intersect: 'Intersect' }[f.op] + ` ${describeFeature(f.tool.features[0])}`;
  }
}

/** Every STEP asset a body depends on, including those inside boolean tools. */
export function assetsOf(def: BodyDef): string[] {
  return def.features.flatMap((f) =>
    f.kind === 'step' ? [f.asset] : f.kind === 'boolean' ? assetsOf(f.tool) : [],
  );
}
