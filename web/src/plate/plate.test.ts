import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { paintOverhangs } from './overhang';
import { meshesToBinaryStl } from './stl';

function box(): THREE.Mesh {
  const g = new THREE.BoxGeometry(10, 10, 10).toNonIndexed();
  g.translate(0, 0, 5);
  return new THREE.Mesh(g);
}

describe('meshesToBinaryStl', () => {
  it('writes world-space triangles', () => {
    const m = box();
    m.position.set(100, 50, 0);
    const buf = meshesToBinaryStl([m]);
    const view = new DataView(buf);
    expect(view.getUint32(80, true)).toBe(12);
    expect(buf.byteLength).toBe(84 + 12 * 50);
    let minX = Infinity;
    for (let t = 0; t < 12; t++) {
      for (let v = 0; v < 3; v++) minX = Math.min(minX, view.getFloat32(84 + t * 50 + 12 + v * 12, true));
    }
    expect(minX).toBeCloseTo(95);
  });
});

describe('paintOverhangs', () => {
  const base = new THREE.Color(0, 0, 1);
  const red = new THREE.Color(1, 0, 0);

  it('ignores a box sitting on the bed', () => {
    expect(paintOverhangs(box(), 45, base, red)).toBe(0);
  });

  it('flags the underside of a raised box', () => {
    const m = box();
    m.position.z = 5;
    expect(paintOverhangs(m, 45, base, red)).toBeCloseTo(100);
  });

  it('lets a 60° slope print without support at a 45° threshold', () => {
    // A raised downward-facing plane, tilted so its slope from horizontal is 60° then 30°.
    const m = new THREE.Mesh(new THREE.PlaneGeometry(10, 10).toNonIndexed());
    m.position.z = 20;
    m.rotation.x = THREE.MathUtils.degToRad(180 - 60);
    expect(paintOverhangs(m, 45, base, red)).toBe(0);
    m.rotation.x = THREE.MathUtils.degToRad(180 - 30);
    expect(paintOverhangs(m, 45, base, red)).toBeCloseTo(100);
  });
});
