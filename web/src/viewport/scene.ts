import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { ParsedGcode } from '../gcode';
import { paintOverhangs } from '../plate/overhang';
import { meshesToBinaryStl } from '../plate/stl';

// Printer coordinates are Z-up; make three.js agree so bed X/Y map straight to G-code X/Y.
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

export type Mode = 'prepare' | 'preview';
export type GizmoMode = 'translate' | 'rotate';

export interface ObjectInfo {
  id: number;
  name: string;
  position: [number, number, number];
  rotationDeg: [number, number, number];
  scale: number;
  size: [number, number, number];
  overhangArea: number;
  outsideBed: boolean;
  triangles: number;
}

export interface SceneState {
  objects: ObjectInfo[];
  selected: number | null;
}

const PALETTE = [0x4f9dde, 0x6cc08b, 0xe0a458, 0xb48ead, 0x5fb3b3, 0xd08770];
const OVERHANG = new THREE.Color(0xff3b30);

interface PlateObject {
  id: number;
  name: string;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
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
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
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
    this.gizmo.setTranslationSnap(null);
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
    return { objects: this.objects.map((o) => this.info(o)), selected: this.selected?.id ?? null };
  }

  private info(o: PlateObject): ObjectInfo {
    const box = new THREE.Box3().setFromObject(o.mesh);
    const size = box.getSize(new THREE.Vector3());
    const r = o.mesh.rotation;
    const deg = THREE.MathUtils.radToDeg;
    return {
      id: o.id,
      name: o.name,
      position: [o.mesh.position.x, o.mesh.position.y, o.mesh.position.z],
      rotationDeg: [deg(r.x), deg(r.y), deg(r.z)],
      scale: o.mesh.scale.x,
      size: [size.x, size.y, size.z],
      overhangArea: o.overhangArea,
      outsideBed: this.isOutside(box),
      triangles: o.mesh.geometry.getAttribute('position').count / 3,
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
    this.camera.position.set(center.x, center.y - span * 1.5, span * 1.1);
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

  /** Adds a mesh to the plate, resting on the bed at a free spot. */
  addGeometry(name: string, source: THREE.BufferGeometry): number {
    const geometry = source.index ? source.toNonIndexed() : source;
    for (const key of Object.keys(geometry.attributes)) if (key !== 'position') geometry.deleteAttribute(key);
    geometry.computeBoundingBox();
    const bb = geometry.boundingBox!;
    geometry.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -bb.min.z);
    geometry.computeVertexNormals();

    const color = new THREE.Color(PALETTE[(this.nextId - 1) % PALETTE.length]);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.05 }),
    );
    const obj: PlateObject = { id: this.nextId++, name, mesh, color, overhangArea: 0 };
    this.scene.add(mesh);
    this.objects.push(obj);
    const size = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3());
    const spot = this.freeSpot(size.x, size.y);
    mesh.position.set(spot.x, spot.y, 0);
    this.refreshObject(obj);
    this.select(obj.id);
    return obj.id;
  }

  remove(id: number) {
    const obj = this.objects.find((o) => o.id === id);
    if (!obj) return;
    if (this.selected === obj) this.select(null);
    this.scene.remove(obj.mesh);
    obj.mesh.geometry.dispose();
    obj.mesh.material.dispose();
    this.objects = this.objects.filter((o) => o !== obj);
    this.emit();
    this.requestRender();
  }

  clear() {
    [...this.objects].forEach((o) => this.remove(o.id));
  }

  duplicate(id: number) {
    const obj = this.objects.find((o) => o.id === id);
    if (!obj) return;
    const copyId = this.addGeometry(`${obj.name} copy`, obj.mesh.geometry.clone());
    const copy = this.objects.find((o) => o.id === copyId)!;
    copy.mesh.rotation.copy(obj.mesh.rotation);
    copy.mesh.scale.copy(obj.mesh.scale);
    this.afterTransform(copy);
  }

  select(id: number | null) {
    this.selected = this.objects.find((o) => o.id === id) ?? null;
    for (const o of this.objects) o.mesh.material.emissive.setHex(o === this.selected ? 0x222222 : 0x000000);
    if (this.selected && this.mode === 'prepare') this.gizmo.attach(this.selected.mesh);
    else this.gizmo.detach();
    this.emit();
    this.requestRender();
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
    const obj = this.objects.find((o) => o.id === id);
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
    const obj = this.objects.find((o) => o.id === id);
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
    const q = new THREE.Quaternion().setFromUnitVectors(best.n, new THREE.Vector3(0, 0, -1));
    obj.mesh.quaternion.copy(q);
    this.afterTransform(obj);
  }

  /** Shelf-packs every object onto the bed, centred, with a gap between parts. */
  arrange(gap = 6) {
    const items = this.objects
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

  private freeSpot(w: number, d: number): THREE.Vector2 {
    const center = new THREE.Vector2().addVectors(this.bedMin, this.bedMax).multiplyScalar(0.5);
    const boxes = this.objects.slice(0, -1).map((o) => new THREE.Box3().setFromObject(o.mesh));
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
    o.mesh.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o.mesh);
    o.mesh.position.z -= box.min.z;
  }

  private afterTransform(o: PlateObject) {
    this.refreshObject(o);
    this.emit();
    this.requestRender();
  }

  private refreshObject(o: PlateObject) {
    this.dropToBed(o);
    o.mesh.updateMatrixWorld(true);
    o.overhangArea = paintOverhangs(o.mesh, this.overhangThreshold, o.color, OVERHANG, this.overhangEnabled);
    const outside = this.isOutside(new THREE.Box3().setFromObject(o.mesh));
    o.mesh.material.emissive.setHex(outside ? 0x550000 : o === this.selected ? 0x222222 : 0x000000);
  }

  setOverhang(thresholdDeg: number, enabled: boolean) {
    this.overhangThreshold = thresholdDeg;
    this.overhangEnabled = enabled;
    this.objects.forEach((o) => this.refreshObject(o));
    this.emit();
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
    const hit = ray.intersectObjects(this.objects.map((o) => o.mesh), false)[0];
    if (hit) this.select(this.objects.find((o) => o.mesh === hit.object)!.id);
    else if (!this.gizmo.axis) this.select(null);
  }

  /** The whole plate as one binary STL in bed coordinates. */
  exportStl(): ArrayBuffer {
    return meshesToBinaryStl(this.objects.map((o) => o.mesh));
  }

  // ---- toolpath preview ---------------------------------------------------------------------

  setMode(mode: Mode) {
    this.mode = mode;
    for (const o of this.objects) {
      o.mesh.visible = mode === 'prepare' || !this.toolpaths;
      o.mesh.material.transparent = mode === 'preview';
      o.mesh.material.opacity = mode === 'preview' ? 0.15 : 1;
    }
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
