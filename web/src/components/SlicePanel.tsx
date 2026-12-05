import type { ProfileKind, ProfileSummary, Settings } from '../api';

export interface Selection {
  printer: string;
  print: string;
  filament: string;
}

interface Props {
  profiles: ProfileSummary[];
  selection: Selection;
  onSelect: (s: Selection) => void;
  onEdit: (kind: ProfileKind, name: string) => void;
  printSettings: Settings;
  overrides: Settings;
  onOverrides: (o: Settings) => void;
  showOverhangs: boolean;
  onShowOverhangs: (v: boolean) => void;
  canSlice: boolean;
  slicing: boolean;
  onSlice: () => void;
}

const KINDS: { kind: ProfileKind; label: string }[] = [
  { kind: 'printer', label: 'Printer' },
  { kind: 'print', label: 'Process' },
  { kind: 'filament', label: 'Filament' },
];

export function SlicePanel(p: Props) {
  const value = (key: string) => p.overrides[key] ?? p.printSettings[key] ?? '';
  const set = (key: string, v: string | null) => {
    const next = { ...p.overrides };
    if (v === null || v === p.printSettings[key]) delete next[key];
    else next[key] = v;
    p.onOverrides(next);
  };
  const supports = value('support_material') === '1';
  const overridden = Object.keys(p.overrides).length;

  return (
    <section className="panel">
      <header><h2>Slice</h2></header>
      {KINDS.map(({ kind, label }) => {
        const names = p.profiles.filter((x) => x.kind === kind).map((x) => x.name);
        return (
          <label className="field wide" key={kind}>
            <span>{label}</span>
            <select value={p.selection[kind]} onChange={(e) => p.onSelect({ ...p.selection, [kind]: e.target.value })}>
              {names.map((n) => <option key={n}>{n}</option>)}
            </select>
            <button className="icon" title={`Edit ${label.toLowerCase()} profile`} onClick={() => p.onEdit(kind, p.selection[kind])}>✎</button>
          </label>
        );
      })}

      <h3>Quick settings {overridden > 0 && <button className="link" onClick={() => p.onOverrides({})}>reset {overridden}</button>}</h3>
      <div className="grid2">
        <label className="field">
          <span>Layer</span>
          <select value={value('layer_height')} onChange={(e) => set('layer_height', e.target.value)}>
            {[...new Set(['0.08', '0.12', '0.16', '0.2', '0.24', '0.28', value('layer_height')])]
              .filter(Boolean).sort((a, b) => +a - +b).map((v) => <option key={v} value={v}>{v} mm</option>)}
          </select>
        </label>
        <label className="field">
          <span>Infill</span>
          <input type="range" min={0} max={100} step={5} value={parseInt(value('fill_density')) || 0}
            onChange={(e) => set('fill_density', `${e.target.value}%`)} />
          <em>{value('fill_density') || '–'}</em>
        </label>
        <label className="field">
          <span>Brim</span>
          <input type="number" min={0} step={1} value={value('brim_width') || '0'} onChange={(e) => set('brim_width', e.target.value)} />
          <em>mm</em>
        </label>
        <label className="check">
          <input type="checkbox" checked={supports} onChange={(e) => {
            const next: Settings = { ...p.overrides, support_material: e.target.checked ? '1' : '0', support_material_auto: '1' };
            if ((e.target.checked ? '1' : '0') === (p.printSettings.support_material ?? '0')) {
              delete next.support_material;
              delete next.support_material_auto;
            }
            p.onOverrides(next);
          }} />
          Supports
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={p.showOverhangs} onChange={(e) => p.onShowOverhangs(e.target.checked)} />
        Highlight overhangs below {value('support_material_threshold') && value('support_material_threshold') !== '0' ? value('support_material_threshold') : 45}°
      </label>
      <button className="primary big" disabled={!p.canSlice || p.slicing} onClick={p.onSlice}>
        {p.slicing ? 'Uploading…' : 'Slice plate'}
      </button>
    </section>
  );
}
