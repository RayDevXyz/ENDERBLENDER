import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { Settings } from '../api';
import type { BodyDef, BuildResult } from '../cad/types';
import type { ParsedGcode } from '../gcode';
import { paintOverhangs } from '../plate/overhang';
import { meshesToBinaryStl } from '../plate/stl';
import type { PlateItem, Role } from '../plate/threemf';

// Printer coordinates are Z-up; make three.js agree so bed X/Y map straight to G-code X/Y.
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

export type Mode = 'prepare' | 'preview';
export type GizmoMode = 'translate' | 'rotate';

export interface ObjectInfo {
  id: number;
  name: string;
  kind: 'mesh' | 'brep';
  role: Role;
  settings: Settings;
  def: BodyDef | null;
  failed: BuildResult['failed'] | null;
  position: [number, number, number];
  rotationDeg: [number, number, number];
  scale: number;
  size: [number, number, number];
  overhangArea: number;
  outsideBed: boolean;
  triangles: number;
  faceCount: number;
  edgeCount: number;
}

export interface SceneState {
  objects: ObjectInfo[];
  selected: number | null;
  edgeMode: boolean;
  /** B-Rep edge indices picked on the selected body. */
  selectedEdges: number[];
}

const PALETTE = [0x4f9dde, 0x6cc08b, 0xe0a458, 0xb48ead, 0x5fb3b3, 0xd08770];
const OVERHANG = new THREE.Color(0xff3b30);
const EDGE = new THREE.Color(0x14171c);
const EDGE_PICKED = new THREE.Color(0xffa13d);

/** How non-printing volumes look: translucent, in the colours PrusaSlicer uses for them. */
const ROLE_STYLE: Record<Exclude<Role, 'part'>, { color: number; opacity: number }> = {
  negative: { color: 0x9aa3ad, opacity: 0.35 },
  modifier: { color: 0xf2c94c, opacity: 0.3 },
  support_blocker: { color: 0xff5a52, opacity: 0.3 },
  support_enforcer: { color: 0x4f8cff, opacity: 0.3 },
};

interface PlateObject {
  id: number;
  name: string;
  kind: 'mesh' | 'brep';
  role: Role;
  settings: Settings;
  def: BodyDef | null;
  build: BuildResult | null;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  edges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null;
  color: THREE.Color;
  overhangArea: number;
}

export class PlateScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private orbit: OrbitControls;
  private gizmo: TransformControls;
  private bedGroup = new THREE.Group();
  private objects: PlateObject[] = [];
  private nextId = 1;
  private selected: PlateObject | null = null;
  private edgeMode = false;
  private pickedEdges = new Set<number>();
  private bedMin = new THREE.Vector2(0, 0);
  private bedMax = new THREE.Vector2(220, 220);
  private bedHeight = 250;
  private overhangThreshold = 45;
  private overhangEnabled = true;
  private mode: Mode = 'prepare';
  private toolpaths: THREE.LineSegments | null = null;
  private travel: THREE.LineSegments | null = null;
  private parsed: ParsedGcode | null = null;
  private layer = 0;
  private showTravel = false;
  private frame = 0;
  private listeners = new Set<(s: SceneState) => void>();
  private resizeObserver: ResizeObserver;
  private pointerDown: { x: number; y: number } | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x1b1e23);
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(40, 1, 1, 5000);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-200, -300, 500);
    this.scene.add(sun);
    this.scene.add(this.bedGroup);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.addEventListener('change', () => this.requestRender());

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.showZ = false;
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
      if (!e.value && this.selected) this.afterTransform(this.selected);
    });
    this.gizmo.addEventListener('objectChange', () => {
      if (this.selected) this.dropToBed(this.selected);
      this.requestRender();
    });
    this.gizmo.addEventListener('change', () => this.requestRender());
    this.scene.add(this.gizmo.getHelper());

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => (this.pointerDown = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => this.handleClick(e));

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.setBed([[0, 0], [220, 0], [220, 220], [0, 220]], 250);
    this.resize();
  }

  // ---- lifecycle & events -----------------------------------------------------------------

  dispose() {
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.gizmo.dispose();
    this.orbit.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  subscribe(fn: (s: SceneState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state());
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const s = this.state();
    this.listeners.forEach((fn) => fn(s));
  }

  state(): SceneState {
    return {
      objects: this.objects.map((o) => this.info(o)),
      selected: this.selected?.id ?? null,
      edgeMode: this.edgeMode,
      selectedEdges: [...this.pickedEdges].sort((a, b) => a - b),
    };
  }

  private info(o: PlateObject): ObjectInfo {
    const box = new THREE.Box3().setFromObject(o.mesh);
    const size = box.getSize(new THREE.Vector3());
    const r = o.mesh.rotation;
    const deg = THREE.MathUtils.radToDeg;
    return {
      id: o.id,
      name: o.name,
      kind: o.kind,
      role: o.role,
      settings: o.settings,
      def: o.def,
      failed: o.build?.failed ?? null,
      position: [o.mesh.position.x, o.mesh.position.y, o.mesh.position.z],
      rotationDeg: [deg(r.x), deg(r.y), deg(r.z)],
      scale: o.mesh.scale.x,
      size: [size.x, size.y, size.z],
      overhangArea: o.overhangArea,
      outsideBed: o.role === 'part' && this.isOutside(box),
      triangles: o.mesh.geometry.getAttribute('position').count / 3,
      faceCount: o.build?.faceCount ?? 0,
      edgeCount: o.build?.edgeCount ?? 0,
    };
  }

  private requestRender() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.renderer.render(this.scene, this.camera);
    });
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  private find(id: number): PlateObject | undefined {
    return this.objects.find((o) => o.id === id);
  }

  // ---- bed ----------------------------------------------------------------------------------

  setBed(shape: [number, number][], height: number) {
    this.bedGroup.clear();
    this.bedMin.set(Math.min(...shape.map((p) => p[0])), Math.min(...shape.map((p) => p[1])));
    this.bedMax.set(Math.max(...shape.map((p) => p[0])), Math.max(...shape.map((p) => p[1])));
    this.bedHeight = height > 0 ? height : 250;
    const size = new THREE.Vector2().subVectors(this.bedMax, this.bedMin);
    const center = new THREE.Vector2().addVectors(this.bedMin, this.bedMax).multiplyScalar(0.5);

    const plate = new THREE.Mesh(
      new THREE.ShapeGeometry(new THREE.Shape(shape.map(([x, y]) => new THREE.Vector2(x, y)))),
      new THREE.MeshStandardMaterial({ color: 0x2a2f37, roughness: 0.9 }),
    );
    plate.position.z = -0.05;
    this.bedGroup.add(plate);

    const step = 10;
    const pts: number[] = [];
    for (let x = Math.ceil(this.bedMin.x / step) * step; x <= this.bedMax.x; x += step) {
      pts.push(x, this.bedMin.y, 0, x, this.bedMax.y, 0);
    }
    for (let y = Math.ceil(this.bedMin.y / step) * step; y <= this.bedMax.y; y += step) {
      pts.push(this.bedMin.x, y, 0, this.bedMax.x, y, 0);
    }
    const grid = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)),
      new THREE.LineBasicMaterial({ color: 0x3b424d }),
    );
    this.bedGroup.add(grid);

    const volume = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, this.bedHeight)),
      new THREE.LineBasicMaterial({ color: 0x4a5260, transparent: true, opacity: 0.5 }),
    );
    volume.position.set(center.x, center.y, this.bedHeight / 2);
    this.bedGroup.add(volume);

    const axes = new THREE.AxesHelper(25);
    axes.position.set(this.bedMin.x, this.bedMin.y, 0.05);
    this.bedGroup.add(axes);

    this.orbit.target.set(center.x, center.y, 0);
    const span = Math.max(size.x, size.y);
    this.camera.position.set(center.x, center.y - span * 1.3, span * 0.95);
    this.orbit.update();
    this.objects.forEach((o) => this.refreshObject(o));
    this.emit();
    this.requestRender();
  }

  private isOutside(box: THREE.Box3) {
    const eps = 0.01;
    return (
      box.min.x < this.bedMin.x - eps || box.min.y < this.bedMin.y - eps ||
      box.max.x > this.bedMax.x + eps || box.max.y > this.bedMax.y + eps ||
      box.max.z > this.bedHeight + eps
    );
  }

  // ---- objects ------------------------------------------------------------------------------

  private createObject(
    name: string,
    kind: 'mesh' | 'brep',
    geometry: THREE.BufferGeometry,
    role: Role,
  ): PlateObject {
    const color = new THREE.Color(PALETTE[(this.nextId - 1) % PALETTE.length]);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.6, metalness: 0.05,
        // Pushes faces back a little so B-Rep edges draw cleanly on top.
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      }),
    );
    const obj: PlateObject = {
      id: this.nextId++, name, kind, role, settings: {}, def: null, build: null, mesh, edges: null, color, overhangArea: 0,
    };
    this.scene.add(mesh);
    this.objects.push(obj);
    return obj;
  }

  /** Places a new object at a free spot on the bed. */
  private place(obj: PlateObject, at?: THREE.Vector3) {
    obj.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj.mesh);
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    let spot = at;
    if (!spot) {
      const free = this.freeSpot(size.x, size.y, obj);
      spot = new THREE.Vector3(free.x, free.y, 0);
    }
    obj.mesh.position.x += spot.x - centre.x;
    obj.mesh.position.y += spot.y - centre.y;
    this.refreshObject(obj);
    this.select(obj.id);
  }

  /** Adds a mesh (STL/3MF/OBJ) to the plate, resting on the bed at a free spot. */
  addGeometry(name: string, source: THREE.BufferGeometry): number {
    const geometry = source.index ? source.toNonIndexed() : source;
    for (const key of Object.keys(geometry.attributes)) if (key !== 'position') geometry.deleteAttribute(key);
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox!;
    geometry.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -bb.min.z);
    geometry.computeVertexNormals();
    const obj = this.createObject(name, 'mesh', geometry, 'part');
    this.place(obj);
    return obj.id;
  }

  /**
   * Adds a B-Rep body. Its geometry stays in body coordinates (the kernel's frame) and only
   * the object transform moves it, so booleans can relate bodies to each other exactly.
   */
  addBrep(name: string, def: BodyDef, build: BuildResult, opts: { role?: Role; matrix?: THREE.Matrix4 } = {}): number {
    const obj = this.createObject(name, 'brep', new THREE.BufferGeometry(), opts.role ?? 'part');
    this.applyBuild(obj, def, build);
    if (opts.matrix) {
      opts.matrix.decompose(obj.mesh.position, obj.mesh.quaternion, obj.mesh.scale);
      this.refreshObject(obj);
      this.select(obj.id);
    } else {
      this.place(obj);
    }
    return obj.id;
  }

  /** Swaps in a re-evaluated body, keeping its placement. */
  updateBrep(id: number, def: BodyDef, build: BuildResult) {
    const obj = this.find(id);
    if (!obj) return;
    this.applyBuild(obj, def, build);
    if (obj === this.selected) this.pickedEdges.clear();
    this.refreshObject(obj);
    this.emit();
    this.requestRender();
  }

  private applyBuild(obj: PlateObject, def: BodyDef, build: BuildResult) {
    obj.def = def;
    obj.build = build;
    obj.kind = 'brep';
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(build.positions, 3));
    g.computeVertexNormals();
    obj.mesh.geometry.dispose();
    obj.mesh.geometry = g;

    if (obj.edges) {
      obj.mesh.remove(obj.edges);
      obj.edges.geometry.dispose();
      obj.edges.material.dispose();
    }
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(build.edgePositions, 3));
    eg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(build.edgePositions.length), 3));
    obj.edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ vertexColors: true }));
    obj.mesh.add(obj.edges);
    this.paintEdges(obj);
  }

  /** Replaces an object's shape with a world-space triangle soup (mesh boolean results). */
  replaceWithMesh(id: number, world: Float32Array) {
    const obj = this.find(id);
    if (!obj) return;
    if (obj.edges) {
      obj.mesh.remove(obj.edges);
      obj.edges.geometry.dispose();
      obj.edges = null;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(world, 3));
    g.computeBoundingBox();
    const c = g.boundingBox!.getCenter(new THREE.Vector3());
    g.translate(-c.x, -c.y, 0);
    g.computeVertexNormals();
    obj.mesh.geometry.dispose();
    obj.mesh.geometry = g;
    obj.mesh.position.set(c.x, c.y, 0);
    obj.mesh.quaternion.identity();
    obj.mesh.scale.setScalar(1);
    obj.kind = 'mesh';
    obj.def = null;
    obj.build = null;
    if (obj === this.selected) this.pickedEdges.clear();
    this.afterTransform(obj);
  }

  remove(id: number) {
    const obj = this.find(id);
    if (!obj) return;
    if (this.selected === obj) this.select(null);
    this.scene.remove(obj.mesh);
    obj.mesh.geometry.dispose();
    obj.mesh.material.dispose();
    obj.edges?.geometry.dispose();
    this.objects = this.objects.filter((o) => o !== obj);
    this.emit();
    this.requestRender();
  }

  clear() {
    [...this.objects].forEach((o) => this.remove(o.id));
  }

  /** Copies an object next to the original. Returns the new id. */
  duplicate(id: number): number | null {
    const obj = this.find(id);
    if (!obj) return null;
    let copyId: number;
    if (obj.kind === 'brep' && obj.def && obj.build) {
      const b = obj.build;
      const build: BuildResult = {
        ...b,
        positions: b.positions.slice(), triangleFace: b.triangleFace.slice(),
        edgePositions: b.edgePositions.slice(), segmentEdge: b.segmentEdge.slice(),
      };
      copyId = this.addBrep(`${obj.name} copy`, structuredClone(obj.def), build, { role: obj.role });
    } else {
      copyId = this.addGeometry(`${obj.name} copy`, obj.mesh.geometry.clone());
    }
    const copy = this.find(copyId)!;
    copy.settings = { ...obj.settings };
    copy.role = obj.role;
    copy.mesh.quaternion.copy(obj.mesh.quaternion);
    copy.mesh.scale.copy(obj.mesh.scale);
    this.place(copy);
    return copyId;
  }

  select(id: number | null) {
    const next = (id != null && this.find(id)) || null;
    if (next !== this.selected) this.pickedEdges.clear();
    const prev = this.selected;
    this.selected = next;
    if (prev) this.paintEdges(prev);
    if (next) this.paintEdges(next);
    for (const o of this.objects) this.applyEmissive(o);
    if (this.selected && this.mode === 'prepare' && !this.edgeMode) this.gizmo.attach(this.selected.mesh);
    else this.gizmo.detach();
    this.emit();
    this.requestRender();
  }

  setRole(id: number, role: Role) {
    const obj = this.find(id);
    if (!obj) return;
    obj.role = role;
    this.refreshObject(obj);
    this.emit();
    this.requestRender();
  }

  setSettings(id: number, settings: Settings) {
    const obj = this.find(id);
    if (!obj) return;
    obj.settings = settings;
    this.emit();
  }

  rename(id: number, name: string) {
    const obj = this.find(id);
    if (!obj || !name.trim()) return;
    obj.name = name.trim();
    this.emit();
  }

  setGizmoMode(mode: GizmoMode) {
    this.gizmo.setMode(mode);
    // Moving stays on the bed plane; free rotation is about Z, other axes via the panel.
    this.gizmo.showX = mode === 'translate';
    this.gizmo.showY = mode === 'translate';
    this.gizmo.showZ = mode === 'rotate';
    this.requestRender();
  }

  setTransform(
    id: number,
    t: Partial<{ x: number; y: number; rotX: number; rotY: number; rotZ: number; scale: number }>,
  ) {
    const obj = this.find(id);
    if (!obj) return;
    const m = obj.mesh;
    const rad = THREE.MathUtils.degToRad;
    if (t.x !== undefined) m.position.x = t.x;
    if (t.y !== undefined) m.position.y = t.y;
    if (t.rotX !== undefined) m.rotation.x = rad(t.rotX);
    if (t.rotY !== undefined) m.rotation.y = rad(t.rotY);
    if (t.rotZ !== undefined) m.rotation.z = rad(t.rotZ);
    if (t.scale !== undefined && t.scale > 0) m.scale.setScalar(t.scale);
    this.afterTransform(obj);
  }

  /** Rotates the object so its largest downward-facing area lies on the bed. */
  layFlat(id: number) {
    const obj = this.find(id);
    if (!obj) return;
    const pos = obj.mesh.geometry.getAttribute('position');
    const areas = new Map<string, { n: THREE.Vector3; area: number }>();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < pos.count; t += 3) {
      a.fromBufferAttribute(pos, t);
      b.fromBufferAttribute(pos, t + 1);
      c.fromBufferAttribute(pos, t + 2);
      const n = b.clone().sub(a).cross(c.clone().sub(a));
      const area = n.length() / 2;
      if (area === 0) continue;
      n.normalize();
      const key = `${n.x.toFixed(2)},${n.y.toFixed(2)},${n.z.toFixed(2)}`;
      const entry = areas.get(key) ?? { n, area: 0 };
      entry.area += area;
      areas.set(key, entry);
    }
    let best: { n: THREE.Vector3; area: number } | null = null;
    for (const e of areas.values()) if (!best || e.area > best.area) best = e;
    if (!best) return;
    obj.mesh.quaternion.setFromUnitVectors(best.n, new THREE.Vector3(0, 0, -1));
    this.afterTransform(obj);
  }

  /** Shelf-packs every printable part onto the bed, centred, with a gap between parts. */
  arrange(gap = 6) {
    const items = this.objects
      .filter((o) => o.role === 'part')
      .map((o) => ({ o, size: new THREE.Box3().setFromObject(o.mesh).getSize(new THREE.Vector3()) }))
      .sort((p, q) => q.size.y - p.size.y);
    const width = this.bedMax.x - this.bedMin.x;
    const rows: { items: typeof items; width: number; height: number }[] = [];
    for (const it of items) {
      let row = rows[rows.length - 1];
      if (!row || row.width + gap + it.size.x > width) {
        row = { items: [], width: -gap, height: 0 };
        rows.push(row);
      }
      row.items.push(it);
      row.width += gap + it.size.x;
      row.height = Math.max(row.height, it.size.y);
    }
    const total = rows.reduce((s, r) => s + r.height, 0) + gap * (rows.length - 1);
    const cx = (this.bedMin.x + this.bedMax.x) / 2;
    let y = (this.bedMin.y + this.bedMax.y) / 2 - total / 2;
    for (const row of rows) {
      let x = cx - row.width / 2;
      for (const { o, size } of row.items) {
        const box = new THREE.Box3().setFromObject(o.mesh);
        o.mesh.position.x += x - box.min.x;
        o.mesh.position.y += y + (row.height - size.y) / 2 - box.min.y;
        x += size.x + gap;
        this.refreshObject(o);
      }
      y += row.height + gap;
    }
    this.emit();
    this.requestRender();
  }

  private freeSpot(w: number, d: number, self: PlateObject): THREE.Vector2 {
    const center = new THREE.Vector2().addVectors(this.bedMin, this.bedMax).multiplyScalar(0.5);
    const boxes = this.objects.filter((o) => o !== self).map((o) => new THREE.Box3().setFromObject(o.mesh));
    const fits = (x: number, y: number) => {
      const b = new THREE.Box3(new THREE.Vector3(x - w / 2 - 3, y - d / 2 - 3, -1), new THREE.Vector3(x + w / 2 + 3, y + d / 2 + 3, 1e6));
      return !boxes.some((o) => o.intersectsBox(b));
    };
    for (let ring = 0; ring < 40; ring++) {
      const r = ring * 10;
      for (let k = 0; k < Math.max(1, ring * 8); k++) {
        const a = (k / Math.max(1, ring * 8)) * Math.PI * 2;
        const x = center.x + Math.cos(a) * r;
        const y = center.y + Math.sin(a) * r;
        if (fits(x, y)) return new THREE.Vector2(x, y);
      }
    }
    return center;
  }

  private dropToBed(o: PlateObject) {
    // Modifiers, blockers and negative volumes may float or sink; only parts rest on the bed.
    if (o.role !== 'part') return;
    o.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o.mesh, true);
    o.mesh.position.z -= box.min.z;
  }

  /** Moves a volume up or down (non-part roles only; parts always rest on the bed). */
  setZ(id: number, z: number) {
    const obj = this.find(id);
    if (!obj || obj.role === 'part') return;
    obj.mesh.position.z = z;
    this.afterTransform(obj);
  }

  private afterTransform(o: PlateObject) {
    this.refreshObject(o);
    this.emit();
    this.requestRender();
  }

  private applyEmissive(o: PlateObject) {
    const outside = o.role === 'part' && this.isOutside(new THREE.Box3().setFromObject(o.mesh));
    o.mesh.material.emissive.setHex(outside ? 0x550000 : o === this.selected ? 0x222222 : 0x000000);
  }

  private refreshObject(o: PlateObject) {
    this.dropToBed(o);
    o.mesh.updateMatrixWorld(true);
    const mat = o.mesh.material;
    if (o.role === 'part') {
      o.overhangArea = paintOverhangs(o.mesh, this.overhangThreshold, o.color, OVERHANG, this.overhangEnabled);
      mat.vertexColors = true;
      mat.color.setHex(0xffffff);
      mat.transparent = this.mode === 'preview';
      mat.opacity = this.mode === 'preview' ? 0.15 : 1;
      mat.depthWrite = true;
      mat.depthTest = true;
    } else {
      const style = ROLE_STYLE[o.role];
      o.overhangArea = 0;
      mat.vertexColors = false;
      mat.color.setHex(style.color);
      mat.transparent = true;
      mat.opacity = style.opacity;
      mat.depthWrite = false;
      // Volumes usually sit inside parts; draw them through the part so they stay visible.
      mat.depthTest = false;
    }
    mat.needsUpdate = true;
    o.mesh.renderOrder = o.role === 'part' ? 0 : 1;
    o.mesh.visible = this.mode === 'prepare' || (o.role === 'part' && !this.toolpaths);
    this.applyEmissive(o);
  }

  setOverhang(thresholdDeg: number, enabled: boolean) {
    this.overhangThreshold = thresholdDeg;
    this.overhangEnabled = enabled;
    this.objects.forEach((o) => this.refreshObject(o));
    this.emit();
    this.requestRender();
  }

  // ---- edge picking -------------------------------------------------------------------------

  setEdgeMode(on: boolean) {
    this.edgeMode = on;
    if (!on) this.pickedEdges.clear();
    if (this.selected) this.paintEdges(this.selected);
    this.select(this.selected?.id ?? null);
  }

  clearPickedEdges() {
    this.pickedEdges.clear();
    if (this.selected) this.paintEdges(this.selected);
    this.emit();
    this.requestRender();
  }

  private paintEdges(o: PlateObject) {
    if (!o.edges || !o.build) return;
    const colors = o.edges.geometry.getAttribute('color') as THREE.BufferAttribute;
    const picked = o === this.selected ? this.pickedEdges : new Set<number>();
    const seg = o.build.segmentEdge;
    for (let s = 0; s < seg.length; s++) {
      const c = picked.has(seg[s]) ? EDGE_PICKED : EDGE;
      colors.setXYZ(s * 2, c.r, c.g, c.b);
      colors.setXYZ(s * 2 + 1, c.r, c.g, c.b);
    }
    colors.needsUpdate = true;
    o.edges.material.linewidth = 1;
    this.requestRender();
  }

  private handleClick(e: PointerEvent) {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || this.mode !== 'prepare') return;
    if (this.gizmo.dragging) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);

    if (this.edgeMode) {
      // Pick threshold scales with distance so edges are equally easy to hit when zoomed out.
      ray.params.Line = { threshold: this.camera.position.distanceTo(this.orbit.target) * 0.006 };
      const lines = this.objects.filter((o) => o.edges && o.mesh.visible).map((o) => o.edges!);
      const meshHit = ray.intersectObjects(this.objects.map((o) => o.mesh), false)[0];
      const hits = ray.intersectObjects(lines, false)
        // Ignore edges hidden behind a surface.
        .filter((h) => !meshHit || h.distance <= meshHit.distance + 0.5);
      const hit = hits[0];
      if (hit) {
        const obj = this.objects.find((o) => o.edges === hit.object)!;
        if (obj !== this.selected) this.select(obj.id);
        const edge = obj.build!.segmentEdge[Math.floor(hit.index! / 2)];
        if (this.pickedEdges.has(edge)) this.pickedEdges.delete(edge);
        else this.pickedEdges.add(edge);
        this.paintEdges(obj);
        this.emit();
      }
      return;
    }

    const hit = ray.intersectObjects(this.objects.filter((o) => o.mesh.visible).map((o) => o.mesh), false)[0];
    if (hit) this.select(this.objects.find((o) => o.mesh === hit.object)!.id);
    else if (!this.gizmo.axis) this.select(null);
  }

  /**
   * Where the middle of a B-Rep edge appears on screen (client pixels), or null when that
   * edge does not exist. Used to place labels and by browser tests to click edges.
   */
  edgeScreenPosition(id: number, edge: number): { x: number; y: number } | null {
    const obj = this.find(id);
    if (!obj?.build || !obj.edges) return null;
    const segs: number[] = [];
    obj.build.segmentEdge.forEach((e, s) => e === edge && segs.push(s));
    if (!segs.length) return null;
    const s = segs[Math.floor(segs.length / 2)];
    const p = obj.build.edgePositions;
    const mid = new THREE.Vector3(
      (p[s * 6] + p[s * 6 + 3]) / 2, (p[s * 6 + 1] + p[s * 6 + 4]) / 2, (p[s * 6 + 2] + p[s * 6 + 5]) / 2,
    ).applyMatrix4(obj.mesh.matrixWorld).project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + ((mid.x + 1) / 2) * rect.width, y: rect.top + ((1 - mid.y) / 2) * rect.height };
  }

  // ---- geometry access for export and booleans --------------------------------------------

  matrixWorld(id: number): THREE.Matrix4 {
    const obj = this.find(id)!;
    obj.mesh.updateMatrixWorld(true);
    return obj.mesh.matrixWorld.clone();
  }

  /** Centre of an object's world bounding box. */
  worldCenter(id: number): THREE.Vector3 | null {
    const obj = this.find(id);
    return obj ? new THREE.Box3().setFromObject(obj.mesh).getCenter(new THREE.Vector3()) : null;
  }

  /** `tool`'s placement expressed in `target`'s body coordinates. */
  relativeMatrix(targetId: number, toolId: number): THREE.Matrix4 {
    return this.matrixWorld(targetId).invert().multiply(this.matrixWorld(toolId));
  }

  /** World-space triangle soup of an object. */
  worldPositions(id: number): Float32Array {
    const obj = this.find(id)!;
    obj.mesh.updateMatrixWorld(true);
    const src = obj.mesh.geometry.getAttribute('position');
    const out = new Float32Array(src.count * 3);
    const v = new THREE.Vector3();
    const flip = obj.mesh.matrixWorld.determinant() < 0;
    for (let i = 0; i < src.count; i++) {
      // Mirrored transforms flip winding; swap two vertices of each triangle to compensate.
      const j = flip && i % 3 !== 0 ? (i % 3 === 1 ? i + 1 : i - 1) : i;
      v.fromBufferAttribute(src, j).applyMatrix4(obj.mesh.matrixWorld);
      out.set([v.x, v.y, v.z], i * 3);
    }
    return out;
  }

  /** Everything on the plate, for the 3MF export. */
  plateItems(): PlateItem[] {
    return this.objects.map((o) => ({
      name: o.name, role: o.role, settings: o.settings, positions: this.worldPositions(o.id),
    }));
  }

  /** One object as binary STL, in bed coordinates. */
  exportStl(id: number): ArrayBuffer {
    return meshesToBinaryStl([this.find(id)!.mesh]);
  }

  // ---- toolpath preview ---------------------------------------------------------------------

  setMode(mode: Mode) {
    this.mode = mode;
    if (mode === 'preview' && this.edgeMode) this.edgeMode = false;
    this.objects.forEach((o) => this.refreshObject(o));
    if (this.toolpaths) this.toolpaths.visible = mode === 'preview';
    if (this.travel) this.travel.visible = mode === 'preview' && this.showTravel;
    this.select(this.selected?.id ?? null);
  }

  setToolpaths(parsed: ParsedGcode | null) {
    for (const l of [this.toolpaths, this.travel]) {
      if (l) {
        this.scene.remove(l);
        l.geometry.dispose();
        (l.material as THREE.Material).dispose();
      }
    }
    this.toolpaths = this.travel = null;
    this.parsed = parsed;
    if (parsed) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
      g.setAttribute('color', new THREE.BufferAttribute(parsed.colors, 3));
      this.toolpaths = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true }));
      this.toolpaths.frustumCulled = false;
      const tg = new THREE.BufferGeometry();
      tg.setAttribute('position', new THREE.BufferAttribute(parsed.travelPositions, 3));
      this.travel = new THREE.LineSegments(tg, new THREE.LineBasicMaterial({ color: 0x5ac8fa, transparent: true, opacity: 0.35 }));
      this.travel.frustumCulled = false;
      this.scene.add(this.toolpaths, this.travel);
      this.layer = parsed.layerEnds.length - 1;
    }
    this.setMode(this.mode);
    this.setLayer(this.layer);
  }

  setLayer(layer: number) {
    if (!this.parsed || !this.toolpaths || !this.travel) return this.requestRender();
    const n = this.parsed.layerEnds.length;
    this.layer = Math.max(0, Math.min(n - 1, layer));
    this.toolpaths.geometry.setDrawRange(0, n ? this.parsed.layerEnds[this.layer] : 0);
    this.travel.geometry.setDrawRange(0, n ? this.parsed.travelLayerEnds[this.layer] : 0);
    this.requestRender();
  }

  setShowTravel(show: boolean) {
    this.showTravel = show;
    if (this.travel) this.travel.visible = this.mode === 'preview' && show;
    this.requestRender();
  }
}
