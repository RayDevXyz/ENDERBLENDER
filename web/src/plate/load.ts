import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';

export const MESH_EXTENSIONS = ['stl', '3mf', 'obj'];

/** Flattens a loaded scene graph into one position-only geometry in its own coordinates. */
function flatten(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    let g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    const onlyPosition = new THREE.BufferGeometry();
    onlyPosition.setAttribute('position', g.getAttribute('position'));
    g = onlyPosition.applyMatrix4(mesh.matrixWorld);
    parts.push(g);
  });
  if (!parts.length) throw new Error('file contains no meshes');
  return parts.length === 1 ? parts[0] : mergeGeometries(parts)!;
}

export async function loadMeshFile(file: File): Promise<THREE.BufferGeometry> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'stl':
      return new STLLoader().parse(await file.arrayBuffer());
    case '3mf':
      return flatten(new ThreeMFLoader().parse(await file.arrayBuffer()));
    case 'obj':
      return flatten(new OBJLoader().parse(await file.text()));
    default:
      throw new Error(`.${ext} files cannot be placed on the plate yet (supported: ${MESH_EXTENSIONS.join(', ')})`);
  }
}
