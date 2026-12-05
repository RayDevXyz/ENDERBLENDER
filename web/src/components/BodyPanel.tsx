import { useState } from 'react';
import { describeFeature, type PrimitiveSpec } from '../cad/types';
import type { ObjectInfo } from '../viewport/scene';
import { NumberField } from './NumberField';

interface Props {
  obj: ObjectInfo;
  edgeMode: boolean;
  selectedEdges: number[];
  busy: boolean;
  onEdgeMode: (on: boolean) => void;
  onClearEdges: () => void;
  onPrimitive: (spec: PrimitiveSpec) => void;
  onEdgeFeature: (kind: 'fillet' | 'chamfer', size: number) => void;
  onRemoveFeature: (featureId: string) => void;
}

function PrimitiveFields({ spec, onChange }: { spec: PrimitiveSpec; onChange: (s: PrimitiveSpec) => void }) {
  const f = (label: string, value: number, apply: (v: number) => PrimitiveSpec, step = 1) => (
    <NumberField key={label} label={label} value={value} step={step} min={0} onChange={(v) => onChange(apply(v))} />
  );
  switch (spec.type) {
    case 'box':
      return <>{['X', 'Y', 'Z'].map((axis, i) => f(axis, spec.size[i], (v) => {
        const size = [...spec.size] as [number, number, number];
        size[i] = v;
        return { ...spec, size };
      }))}</>;
    case 'cylinder':
      return <>{f('Radius', spec.radius, (radius) => ({ ...spec, radius }), 0.5)}{f('Height', spec.height, (height) => ({ ...spec, height }))}</>;
    case 'sphere':
      return f('Radius', spec.radius, (radius) => ({ ...spec, radius }), 0.5);
    case 'cone':
      return <>
        {f('Bottom r', spec.bottomRadius, (bottomRadius) => ({ ...spec, bottomRadius }), 0.5)}
        {f('Top r', spec.topRadius, (topRadius) => ({ ...spec, topRadius }), 0.5)}
        {f('Height', spec.height, (height) => ({ ...spec, height }))}
      </>;
    case 'torus':
      return <>{f('Major r', spec.majorRadius, (majorRadius) => ({ ...spec, majorRadius }), 0.5)}{f('Minor r', spec.minorRadius, (minorRadius) => ({ ...spec, minorRadius }), 0.5)}</>;
    case 'prism':
      return <>
        {f('Sides', spec.sides, (sides) => ({ ...spec, sides: Math.round(sides) }))}
        {f('Radius', spec.radius, (radius) => ({ ...spec, radius }), 0.5)}
        {f('Height', spec.height, (height) => ({ ...spec, height }))}
      </>;
  }
}

export function BodyPanel(p: Props) {
  const [size, setSize] = useState(1);
  const def = p.obj.def!;
  const base = def.features[0];
  return (
    <div className="subpanel">
      {base.kind === 'primitive' && (
        <>
          <h3>Parameters</h3>
          <div className="grid3 stacked"><PrimitiveFields spec={base.spec} onChange={p.onPrimitive} /></div>
        </>
      )}

      <h3>Features</h3>
      <ol className="features">
        {def.features.map((f, i) => {
          const failed = p.obj.failed?.featureId === f.id;
          const skipped = p.obj.failed && def.features.findIndex((x) => x.id === p.obj.failed!.featureId) < i;
          return (
            <li key={f.id} className={failed ? 'failed' : skipped ? 'skipped' : ''} title={failed ? p.obj.failed!.message : undefined}>
              <span className="grow">{describeFeature(f)}</span>
              {failed && <span className="badge bad">failed</span>}
              {i > 0 && <button className="icon" title="Remove this feature" disabled={p.busy} onClick={() => p.onRemoveFeature(f.id)}>✕</button>}
            </li>
          );
        })}
      </ol>
      {p.obj.failed && <p className="error-text">{p.obj.failed.message}</p>}

      <h3>Edges</h3>
      <div className="row">
        <button className={p.edgeMode ? 'on' : ''} onClick={() => p.onEdgeMode(!p.edgeMode)} title="Click edges in the viewport (E)">
          {p.edgeMode ? 'Picking edges…' : 'Pick edges'}
        </button>
        <span className="hint grow">{p.selectedEdges.length} of {p.obj.edgeCount} selected</span>
        {p.selectedEdges.length > 0 && <button className="link" onClick={p.onClearEdges}>clear</button>}
      </div>
      <div className="row">
        <input type="number" className="small" min={0.05} step={0.25} value={size} onChange={(e) => setSize(parseFloat(e.target.value))} />
        <span className="hint">mm</span>
        <button disabled={p.busy || !p.selectedEdges.length || !(size > 0)} onClick={() => p.onEdgeFeature('fillet', size)}>Fillet</button>
        <button disabled={p.busy || !p.selectedEdges.length || !(size > 0)} onClick={() => p.onEdgeFeature('chamfer', size)}>Chamfer</button>
      </div>
      <p className="hint">{p.obj.faceCount} faces · {p.obj.edgeCount} edges · exact B-Rep</p>
    </div>
  );
}
