/**
 * Modelling actions that tie the UI to the scene and the CAD worker. Each action
 * re-evaluates the affected body and only commits the change if the kernel accepts it.
 */
import { cad } from './cad/client';
import {
  assetsOf, describeFeature, featureId, PRIMITIVE_DEFAULTS, PRIMITIVE_LABELS,
  type BodyDef, type BooleanOp, type Feature, type PrimitiveSpec, type PrimitiveType,
} from './cad/types';
import { ROLE_LABELS, type Role } from './plate/threemf';
import type { PlateScene } from './viewport/scene';

export function download(data: BlobPart, fileName: string, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const safeName = (s: string) => s.replace(/[^\w.-]+/g, '_') || 'body';

export class Workbench {
  constructor(private scene: PlateScene) {}

  private info(id: number) {
    const info = this.scene.state().objects.find((o) => o.id === id);
    if (!info) throw new Error('that object no longer exists');
    return info;
  }

  async createPrimitive(type: PrimitiveType, role: Role = 'part', spec?: PrimitiveSpec): Promise<number> {
    const def: BodyDef = { features: [{ id: featureId(), kind: 'primitive', spec: spec ?? structuredClone(PRIMITIVE_DEFAULTS[type]) }] };
    const result = await cad.build(def);
    const name = role === 'part' ? PRIMITIVE_LABELS[type] : `${ROLE_LABELS[role]} (${PRIMITIVE_LABELS[type].toLowerCase()})`;
    const id = this.scene.addBrep(name, def, result, { role });
    // A new negative volume or modifier usually goes onto the part being worked on.
    return id;
  }

  async importStep(file: File): Promise<number> {
    const asset = await cad.addAsset(file);
    const def: BodyDef = { features: [{ id: featureId(), kind: 'step', asset, fileName: file.name }] };
    const result = await cad.build(def, [asset]);
    return this.scene.addBrep(file.name.replace(/\.[^.]+$/, ''), def, result);
  }

  /**
   * Re-evaluates a body with a new definition. If `strict`, a failure in any feature
   * rejects the change and the body stays as it was.
   */
  async rebuild(id: number, def: BodyDef, strict = true): Promise<void> {
    const result = await cad.build(def, assetsOf(def));
    if (strict && result.failed) {
      const f = def.features.find((x) => x.id === result.failed!.featureId);
      throw new Error(`${f ? describeFeature(f) : 'A feature'} failed: ${result.failed.message}`);
    }
    this.scene.updateBrep(id, def, result);
  }

  /** Edits the base primitive. Later features that fail are kept but flagged. */
  async setPrimitive(id: number, spec: PrimitiveSpec) {
    const def = structuredClone(this.info(id).def!);
    const base = def.features[0];
    if (base.kind !== 'primitive') throw new Error('this body was not created from a primitive');
    base.spec = spec;
    // Parameter edits are allowed to break later features: the UI shows which one failed.
    const result = await cad.build(def, assetsOf(def));
    if (result.failed?.featureId === base.id) throw new Error(result.failed.message);
    this.scene.updateBrep(id, def, result);
  }

  async addEdgeFeature(id: number, kind: 'fillet' | 'chamfer', size: number, edges: number[]) {
    if (!edges.length) throw new Error('pick one or more edges first');
    const def = structuredClone(this.info(id).def!);
    const feature: Feature = kind === 'fillet'
      ? { id: featureId(), kind, edges, radius: size }
      : { id: featureId(), kind, edges, distance: size };
    def.features.push(feature);
    await this.rebuild(id, def);
  }

  async removeFeature(id: number, fid: string) {
    const def = structuredClone(this.info(id).def!);
    if (def.features[0]?.id === fid) throw new Error('the base of a body cannot be removed; delete the object instead');
    def.features = def.features.filter((f) => f.id !== fid);
    await this.rebuild(id, def, false);
  }

  /**
   * Combines `toolId` into `targetId` and removes the tool from the plate. Two B-Rep
   * bodies combine exactly and stay editable (the boolean is a feature of the target).
   * If either is a mesh, the result is a mesh.
   */
  async combine(targetId: number, toolId: number, op: BooleanOp): Promise<'brep' | 'mesh'> {
    const target = this.info(targetId);
    const tool = this.info(toolId);
    if (target.kind === 'brep' && tool.kind === 'brep') {
      const def = structuredClone(target.def!);
      def.features.push({
        id: featureId(), kind: 'boolean', op,
        tool: structuredClone(tool.def!),
        matrix: this.scene.relativeMatrix(targetId, toolId).toArray(),
      });
      await this.rebuild(targetId, def);
      this.scene.remove(toolId);
      this.scene.select(targetId);
      return 'brep';
    }
    const result = await cad.meshBoolean(op, this.scene.worldPositions(targetId), this.scene.worldPositions(toolId));
    this.scene.replaceWithMesh(targetId, result);
    this.scene.remove(toolId);
    this.scene.select(targetId);
    return 'mesh';
  }

  async exportStep(ids: number[]) {
    const items = ids.map((id) => {
      const info = this.info(id);
      if (info.kind !== 'brep' || !info.def) throw new Error(`${info.name} is a mesh; export it as STL`);
      return { def: info.def, matrix: this.scene.matrixWorld(id).toArray() };
    });
    const keys = items.flatMap((i) => assetsOf(i.def));
    const blob = await cad.exportStep(items, keys);
    const name = ids.length === 1 ? safeName(this.info(ids[0]).name) : 'plate';
    download(blob, `${name}.step`, 'model/step');
  }

  exportStl(id: number) {
    download(this.scene.exportStl(id), `${safeName(this.info(id).name)}.stl`, 'model/stl');
  }

  /** Places a new volume (negative, modifier, …) centred on the selected part. */
  async createVolumeOn(type: PrimitiveType, role: Role, partId: number | null) {
    const id = await this.createPrimitive(type, role);
    if (partId == null) return id;
    const centre = this.scene.worldCenter(partId);
    if (centre) this.scene.setTransform(id, { x: centre.x, y: centre.y });
    this.scene.select(id);
    return id;
  }
}
