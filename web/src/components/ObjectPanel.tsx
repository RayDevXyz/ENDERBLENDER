import { useState } from 'react';
import type { BooleanOp } from '../cad/types';
import { ROLE_LABELS, type Role } from '../plate/threemf';
import type { GizmoMode, PlateScene, SceneState } from '../viewport/scene';
import type { Workbench } from '../workbench';
import { BodyPanel } from './BodyPanel';
import { NumberField } from './NumberField';
import { SettingsEditor } from './SettingsEditor';

interface Props {
  scene: PlateScene;
  bench: Workbench;
  state: SceneState;
  gizmo: GizmoMode;
  onGizmo: (m: GizmoMode) => void;
  busy: boolean;
  /** Runs an action, reporting errors. */
  run: (action: () => unknown, done?: string) => void;
}

const ROLES = Object.keys(ROLE_LABELS) as Role[];

function Combine({ state, targetId, busy, onCombine }: {
  state: SceneState; targetId: number; busy: boolean; onCombine: (toolId: number, op: BooleanOp) => void;
}) {
  const others = state.objects.filter((o) => o.id !== targetId);
  const [tool, setTool] = useState<number | ''>('');
  const toolId = others.some((o) => o.id === tool) ? (tool as number) : others[0]?.id;
  if (!others.length) return null;
  const target = state.objects.find((o) => o.id === targetId)!;
  const toolInfo = others.find((o) => o.id === toolId);
  const exact = target.kind === 'brep' && toolInfo?.kind === 'brep';
  return (
    <div className="subpanel">
      <h3>Combine</h3>
      <div className="row">
        <select className="grow" value={toolId} onChange={(e) => setTool(Number(e.target.value))}>
          {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </div>
      <div className="row">
        <button disabled={busy} onClick={() => onCombine(toolId!, 'union')}>Union</button>
        <button disabled={busy} onClick={() => onCombine(toolId!, 'cut')}>Subtract</button>
        <button disabled={busy} onClick={() => onCombine(toolId!, 'intersect')}>Intersect</button>
      </div>
      <p className="hint">
        {exact
          ? 'Exact B-Rep boolean; it stays editable as a feature of this body.'
          : 'A mesh is involved, so the result becomes a mesh.'}
      </p>
    </div>
  );
}

export function ObjectPanel({ scene, bench, state, gizmo, onGizmo, busy, run }: Props) {
  const { objects, selected } = state;
  const obj = objects.find((o) => o.id === selected);
  const parts = objects.filter((o) => o.role === 'part').length;
  return (
    <section className="panel">
      <header>
        <h2>Plate</h2>
        <div className="row">
          <button onClick={() => scene.arrange()} disabled={!parts} title="Pack all parts onto the bed (A)">Arrange</button>
          <button onClick={() => confirm('Remove everything from the plate?') && scene.clear()} disabled={!objects.length}>Clear</button>
        </div>
      </header>
      {!objects.length && (
        <p className="hint">Drop STL, 3MF, OBJ or STEP files anywhere, or create a shape with “Create”.</p>
      )}
      <ul className="list">
        {objects.map((o) => (
          <li key={o.id} className={o.id === selected ? 'active' : ''} onClick={() => scene.select(o.id)}>
            <span className={`kind ${o.kind}`} title={o.kind === 'brep' ? 'Exact B-Rep body' : 'Triangle mesh'}>{o.kind === 'brep' ? '◆' : '▲'}</span>
            {o.role !== 'part' && <i className={`swatch ${o.role}`} title={ROLE_LABELS[o.role]} />}
            <span className="grow" title={o.name}>{o.name}</span>
            {o.failed && <span className="badge bad" title={o.failed.message}>error</span>}
            {o.outsideBed && <span className="badge bad" title="Outside the build volume">off plate</span>}
            {o.overhangArea > 1 && <span className="badge warn" title="Faces below the support threshold">{o.overhangArea.toFixed(0)} mm²</span>}
          </li>
        ))}
      </ul>

      {obj && (
        <div className="transform">
          <div className="row">
            <input className="grow name" key={obj.id + obj.name} defaultValue={obj.name}
              onBlur={(e) => scene.rename(obj.id, e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
            <select value={obj.role} onChange={(e) => scene.setRole(obj.id, e.target.value as Role)} title="What the slicer does with this object">
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
          </div>
          <div className="row">
            <button className={gizmo === 'translate' ? 'on' : ''} onClick={() => onGizmo('translate')} title="Move (G)">Move</button>
            <button className={gizmo === 'rotate' ? 'on' : ''} onClick={() => onGizmo('rotate')} title="Rotate (R)">Rotate</button>
            <button onClick={() => scene.layFlat(obj.id)} title="Put the largest flat face on the bed">Lay flat</button>
            <button onClick={() => scene.duplicate(obj.id)} title="Duplicate (D)">Duplicate</button>
            <button className="danger" onClick={() => scene.remove(obj.id)} title="Delete (Del)">Delete</button>
          </div>
          <div className="grid3 stacked">
            <NumberField label="X (mm)" value={obj.position[0]} onChange={(x) => scene.setTransform(obj.id, { x })} />
            <NumberField label="Y (mm)" value={obj.position[1]} onChange={(y) => scene.setTransform(obj.id, { y })} />
            {obj.role === 'part'
              ? <NumberField label="Scale" step={0.05} value={obj.scale} onChange={(scale) => scene.setTransform(obj.id, { scale })} />
              : <NumberField label="Z (mm)" value={obj.position[2]} onChange={(z) => scene.setZ(obj.id, z)} />}
            <NumberField label="Rot X (°)" step={15} value={obj.rotationDeg[0]} onChange={(rotX) => scene.setTransform(obj.id, { rotX })} />
            <NumberField label="Rot Y (°)" step={15} value={obj.rotationDeg[1]} onChange={(rotY) => scene.setTransform(obj.id, { rotY })} />
            <NumberField label="Rot Z (°)" step={15} value={obj.rotationDeg[2]} onChange={(rotZ) => scene.setTransform(obj.id, { rotZ })} />
          </div>
          <p className="hint">
            {obj.size.map((s) => s.toFixed(1)).join(' × ')} mm · {obj.triangles.toLocaleString()} triangles
          </p>

          {obj.kind === 'brep' && obj.def && (
            <BodyPanel
              obj={obj}
              edgeMode={state.edgeMode}
              selectedEdges={state.selectedEdges}
              busy={busy}
              onEdgeMode={(on) => scene.setEdgeMode(on)}
              onClearEdges={() => scene.clearPickedEdges()}
              onPrimitive={(spec) => run(() => bench.setPrimitive(obj.id, spec))}
              onEdgeFeature={(kind, size) => run(() => bench.addEdgeFeature(obj.id, kind, size, state.selectedEdges))}
              onRemoveFeature={(fid) => run(() => bench.removeFeature(obj.id, fid))}
            />
          )}

          <Combine state={state} targetId={obj.id} busy={busy}
            onCombine={(toolId, op) => run(() => bench.combine(obj.id, toolId, op))} />

          {(obj.role === 'part' || obj.role === 'modifier') && (
            <SettingsEditor
              title={obj.role === 'part' ? 'Part settings' : 'Settings inside this volume'}
              hint={obj.role === 'part'
                ? 'Override the process profile for this part only.'
                : 'Applied to every part this modifier overlaps, inside the volume.'}
              settings={obj.settings}
              onChange={(s) => scene.setSettings(obj.id, s)}
            />
          )}

          <div className="row">
            {obj.kind === 'brep' && <button disabled={busy} onClick={() => run(() => bench.exportStep([obj.id]))}>Export STEP</button>}
            <button onClick={() => bench.exportStl(obj.id)}>Export STL</button>
          </div>
        </div>
      )}
    </section>
  );
}
