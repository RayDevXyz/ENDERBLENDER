import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { build, evaluate, exportStep, makePrimitive, tessellate } from './kernel';
import { meshBoolean } from './meshops';
import { PRIMITIVE_DEFAULTS, type BodyDef, type PrimitiveType } from './types';
import { initKernelsForTests } from './testkit';

beforeAll(() => initKernelsForTests(), 60_000);

const box = (x = 20, y = 20, z = 10): BodyDef => ({
  features: [{ id: 'base', kind: 'primitive', spec: { type: 'box', size: [x, y, z] } }],
});

function bounds(positions: Float32Array) {
  const b = new THREE.Box3();
  b.setFromArray(positions);
  return b;
}

describe('primitives', () => {
  it.each(Object.keys(PRIMITIVE_DEFAULTS) as PrimitiveType[])('%s rests on z=0, centred on Z', (type) => {
    const t = tessellate(makePrimitive(PRIMITIVE_DEFAULTS[type]));
    const b = bounds(t.positions);
    // Tessellation chords sit just inside curved surfaces.
    expect(b.min.z).toBeCloseTo(0, 2);
    expect((b.min.x + b.max.x) / 2).toBeCloseTo(0, 1);
    expect((b.min.y + b.max.y) / 2).toBeCloseTo(0, 1);
    expect(t.volume).toBeGreaterThan(0);
  });

  it('volumes match the analytic values', () => {
    const cyl = tessellate(makePrimitive({ type: 'cylinder', radius: 10, height: 20 }));
    expect(cyl.volume).toBeCloseTo(Math.PI * 100 * 20, -1);
    const cone = tessellate(makePrimitive({ type: 'cone', bottomRadius: 10, topRadius: 0, height: 30 }));
    expect(cone.volume).toBeCloseTo((Math.PI * 100 * 30) / 3, -1);
  });

  it('rejects bad parameters with a readable message', () => {
    expect(() => makePrimitive({ type: 'box', size: [0, 10, 10] })).toThrow(/X size/);
    expect(() => makePrimitive({ type: 'torus', majorRadius: 5, minorRadius: 6 })).toThrow(/minor radius/);
  });
});

describe('features', () => {
  it('fillets only the picked edge and maps faces and edges', async () => {
    const plain = await build(box(), new Map());
    expect(plain.edgeCount).toBe(12);
    expect(plain.faceCount).toBe(6);
    expect(new Set(plain.triangleFace).size).toBe(6);
    expect(Math.max(...plain.segmentEdge)).toBe(11);

    const def = box();
    def.features.push({ id: 'f1', kind: 'fillet', edges: [0], radius: 3 });
    const filleted = await build(def, new Map());
    expect(filleted.failed).toBeUndefined();
    expect(filleted.faceCount).toBe(7);
    // A 3 mm round along one 10 mm edge removes (1 - π/4)·9·10 mm³.
    expect(filleted.volume).toBeCloseTo(4000 - (1 - Math.PI / 4) * 90, 0);
  });

  it('subtracts a placed tool body', async () => {
    const def = box();
    const matrix = new THREE.Matrix4().makeTranslation(0, 0, -5).toArray();
    def.features.push({
      id: 'b1', kind: 'boolean', op: 'cut', matrix,
      tool: { features: [{ id: 't', kind: 'primitive', spec: { type: 'cylinder', radius: 4, height: 30 } }] },
    });
    const r = await build(def, new Map());
    expect(r.volume).toBeCloseTo(4000 - Math.PI * 16 * 10, -1);
  });

  it('reports the failing feature and keeps the body before it', async () => {
    const def = box();
    def.features.push({ id: 'bad', kind: 'fillet', edges: [0], radius: 50 });
    const r = await build(def, new Map());
    expect(r.failed?.featureId).toBe('bad');
    expect(r.volume).toBeCloseTo(4000, 0);
    def.features[1] = { id: 'gone', kind: 'chamfer', edges: [99], distance: 1 };
    expect((await build(def, new Map())).failed?.message).toMatch(/edge 99/);
  });

  it('round-trips STEP, including rotated and scaled placement', async () => {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(100, 50, 0),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
      new THREE.Vector3(2, 2, 2),
    );
    const blob = await exportStep([{ def: box(20, 10, 5), matrix: m.toArray() }], new Map());
    const assets = new Map([['a', blob]]);
    const back = await evaluate({ features: [{ id: 's', kind: 'step', asset: 'a', fileName: 'x.step' }] }, assets);
    const b = bounds(tessellate(back.shape).positions);
    // Rotated 90° about Z and doubled: 20×10 becomes 20 wide in X, 40 deep in Y.
    expect(b.max.x - b.min.x).toBeCloseTo(20, 2);
    expect(b.max.y - b.min.y).toBeCloseTo(40, 2);
    expect(b.max.z).toBeCloseTo(10, 2);
    expect((b.min.x + b.max.x) / 2).toBeCloseTo(100, 2);
  });
});

describe('mesh booleans', () => {
  it('cuts a B-Rep tessellation with a mesh and keeps it watertight', async () => {
    const a = (await build(box(), new Map())).positions;
    const cyl = tessellate(makePrimitive({ type: 'cylinder', radius: 4, height: 30 })).positions;
    const shifted = cyl.map((v, i) => (i % 3 === 2 ? v - 5 : v));
    const out = meshBoolean('cut', a, shifted);
    let vol = 0;
    for (let t = 0; t < out.length; t += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = out.subarray(t, t + 9);
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    expect(vol).toBeCloseTo(4000 - Math.PI * 16 * 10, -1);
  });

  it('refuses open meshes', () => {
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(() => meshBoolean('union', tri, tri)).toThrow(/closed solid/);
  });
});
