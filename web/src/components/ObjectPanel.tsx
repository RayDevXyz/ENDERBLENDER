import type { GizmoMode, ObjectInfo, PlateScene } from '../viewport/scene';

interface Props {
  scene: PlateScene;
  objects: ObjectInfo[];
  selected: number | null;
  gizmo: GizmoMode;
  onGizmo: (m: GizmoMode) => void;
}

function NumberField({ label, value, onChange, step = 1, suffix }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; suffix?: string;
}) {
  return (
    <label className="field">
      <span>{label}{suffix ? ` (${suffix})` : ''}</span>
      <input
        type="number"
        step={step}
        // Keyed by value so external changes (gizmo drags) refresh the input.
        key={value.toFixed(3)}
        defaultValue={Number(value.toFixed(2))}
        onBlur={(e) => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v !== value) onChange(v); }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      />
      {suffix && <em>{suffix}</em>}
    </label>
  );
}

export function ObjectPanel({ scene, objects, selected, gizmo, onGizmo }: Props) {
  const obj = objects.find((o) => o.id === selected);
  return (
    <section className="panel">
      <header>
        <h2>Plate</h2>
        <div className="row">
          <button onClick={() => scene.arrange()} disabled={!objects.length} title="Pack all objects onto the bed">Arrange</button>
          <button onClick={() => scene.clear()} disabled={!objects.length}>Clear</button>
        </div>
      </header>
      {!objects.length && <p className="hint">Drop STL, 3MF or OBJ files anywhere, or use “Add models”.</p>}
      <ul className="list">
        {objects.map((o) => (
          <li key={o.id} className={o.id === selected ? 'active' : ''} onClick={() => scene.select(o.id)}>
            <span className="grow" title={o.name}>{o.name}</span>
            {o.outsideBed && <span className="badge bad" title="Outside the build volume">off plate</span>}
            {o.overhangArea > 1 && <span className="badge warn" title="Faces below the support threshold">{o.overhangArea.toFixed(0)} mm² overhang</span>}
          </li>
        ))}
      </ul>
      {obj && (
        <div className="transform">
          <div className="row">
            <button className={gizmo === 'translate' ? 'on' : ''} onClick={() => onGizmo('translate')} title="Move (G)">Move</button>
            <button className={gizmo === 'rotate' ? 'on' : ''} onClick={() => onGizmo('rotate')} title="Rotate (R)">Rotate</button>
            <button onClick={() => scene.layFlat(obj.id)} title="Put the largest flat face on the bed">Lay flat</button>
            <button onClick={() => scene.duplicate(obj.id)}>Duplicate</button>
            <button className="danger" onClick={() => scene.remove(obj.id)} title="Delete (Del)">Delete</button>
          </div>
          <div className="grid3">
            <NumberField label="X" value={obj.position[0]} suffix="mm" onChange={(x) => scene.setTransform(obj.id, { x })} />
            <NumberField label="Y" value={obj.position[1]} suffix="mm" onChange={(y) => scene.setTransform(obj.id, { y })} />
            <NumberField label="Scale" step={0.05} value={obj.scale} onChange={(scale) => scene.setTransform(obj.id, { scale })} />
            <NumberField label="Rot X" step={15} value={obj.rotationDeg[0]} suffix="°" onChange={(rotX) => scene.setTransform(obj.id, { rotX })} />
            <NumberField label="Rot Y" step={15} value={obj.rotationDeg[1]} suffix="°" onChange={(rotY) => scene.setTransform(obj.id, { rotY })} />
            <NumberField label="Rot Z" step={15} value={obj.rotationDeg[2]} suffix="°" onChange={(rotZ) => scene.setTransform(obj.id, { rotZ })} />
          </div>
          <p className="hint">
            {obj.size.map((s) => s.toFixed(1)).join(' × ')} mm · {obj.triangles.toLocaleString()} triangles
          </p>
        </div>
      )}
    </section>
  );
}
