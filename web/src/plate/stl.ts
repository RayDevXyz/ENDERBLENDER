import * as THREE from 'three';

/**
 * Writes meshes as one binary STL in world (= bed) coordinates. The server slices with
 * `--dont-arrange`, so positions chosen on the plate are the positions printed.
 */
export function meshesToBinaryStl(meshes: THREE.Mesh[]): ArrayBuffer {
  let triangles = 0;
  for (const m of meshes) {
    const g = m.geometry;
    triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
  }
  const buffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(buffer);
  const header = 'EnderBlender plate';
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i));
  view.setUint32(80, triangles, true);

  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  let offset = 84;
  for (const m of meshes) {
    m.updateWorldMatrix(true, false);
    const pos = m.geometry.getAttribute('position');
    const index = m.geometry.index;
    const count = index ? index.count : pos.count;
    // A mirrored transform flips winding; swap two vertices to keep normals outward.
    const flip = m.matrixWorld.determinant() < 0;
    for (let t = 0; t < count; t += 3) {
      const ia = index ? index.getX(t) : t;
      const ib = index ? index.getX(t + 1) : t + 1;
      const ic = index ? index.getX(t + 2) : t + 2;
      a.fromBufferAttribute(pos, ia).applyMatrix4(m.matrixWorld);
      b.fromBufferAttribute(pos, flip ? ic : ib).applyMatrix4(m.matrixWorld);
      c.fromBufferAttribute(pos, flip ? ib : ic).applyMatrix4(m.matrixWorld);
      const n = ab.subVectors(b, a).cross(ac.subVectors(c, a)).normalize();
      for (const v of [n, a, b, c]) {
        view.setFloat32(offset, v.x, true);
        view.setFloat32(offset + 4, v.y, true);
        view.setFloat32(offset + 8, v.z, true);
        offset += 12;
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return buffer;
}
