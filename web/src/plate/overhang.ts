import * as THREE from 'three';

/**
 * Slicer-aware highlighting: colours the faces a slicer would support.
 *
 * A face needs support when it faces downward and its slope from the horizontal is below
 * `thresholdDeg` (PrusaSlicer's `support_material_threshold`, 0 = automatic ≈ 45°).
 * Faces resting on the bed never need support. Works on non-indexed geometry (one colour
 * per face) and writes into its `color` attribute. Returns the overhanging area in mm².
 */
export function paintOverhangs(
  mesh: THREE.Mesh,
  thresholdDeg: number,
  base: THREE.Color,
  overhang: THREE.Color,
  enabled = true,
): number {
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  let colors = g.getAttribute('color') as THREE.BufferAttribute | undefined;
  if (!colors || colors.count !== pos.count) {
    colors = new THREE.BufferAttribute(new Float32Array(pos.count * 3), 3);
    g.setAttribute('color', colors);
  }
  mesh.updateWorldMatrix(true, false);
  const m = mesh.matrixWorld;
  const flip = m.determinant() < 0 ? -1 : 1;
  const limit = Math.cos(THREE.MathUtils.degToRad(thresholdDeg > 0 ? thresholdDeg : 45));
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  let area = 0;
  for (let t = 0; t < pos.count; t += 3) {
    a.fromBufferAttribute(pos, t).applyMatrix4(m);
    b.fromBufferAttribute(pos, t + 1).applyMatrix4(m);
    c.fromBufferAttribute(pos, t + 2).applyMatrix4(m);
    const n = ab.subVectors(b, a).cross(ac.subVectors(c, a));
    const len = n.length();
    let needsSupport = false;
    if (enabled && len > 0) {
      const nz = (flip * n.z) / len;
      const onBed = Math.max(a.z, b.z, c.z) < 0.05;
      needsSupport = !onBed && -nz > limit;
      if (needsSupport) area += len / 2;
    }
    const col = needsSupport ? overhang : base;
    for (let k = 0; k < 3; k++) colors.setXYZ(t + k, col.r, col.g, col.b);
  }
  colors.needsUpdate = true;
  return area;
}
