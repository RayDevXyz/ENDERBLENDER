import { useState } from 'react';
import type { Settings } from '../api';

/** Settings people most often change per part or per modifier volume. */
const SUGGESTED: [string, string][] = [
  ['fill_density', '100%'],
  ['fill_pattern', 'gyroid'],
  ['perimeters', '4'],
  ['top_solid_layers', '6'],
  ['bottom_solid_layers', '5'],
  ['layer_height', '0.12'],
  ['solid_infill_every_layers', '0'],
  ['infill_every_layers', '1'],
  ['support_material', '1'],
  ['brim_width', '5'],
  ['seam_position', 'rear'],
];

interface Props {
  title: string;
  hint: string;
  settings: Settings;
  onChange: (s: Settings) => void;
}

export function SettingsEditor({ title, hint, settings, onChange }: Props) {
  const [key, setKey] = useState('');
  const entries = Object.entries(settings);
  const add = (k: string) => {
    const name = k.trim();
    if (!/^[a-z0-9_]+$/.test(name) || name in settings) return;
    onChange({ ...settings, [name]: SUGGESTED.find(([s]) => s === name)?.[1] ?? '' });
    setKey('');
  };
  return (
    <div className="subpanel">
      <h3>{title}</h3>
      <p className="hint">{hint}</p>
      {entries.map(([k, v]) => (
        <label key={k} className="kv">
          <code title={k}>{k}</code>
          <input value={v} onChange={(e) => onChange({ ...settings, [k]: e.target.value })} />
          <button className="icon" title="Remove" onClick={() => {
            const next = { ...settings };
            delete next[k];
            onChange(next);
          }}>✕</button>
        </label>
      ))}
      <form className="row" onSubmit={(e) => { e.preventDefault(); add(key); }}>
        <input className="grow" list="setting-keys" placeholder="setting, e.g. fill_density" value={key} onChange={(e) => setKey(e.target.value)} />
        <button type="submit" disabled={!key.trim()}>Add</button>
        <datalist id="setting-keys">
          {SUGGESTED.filter(([k]) => !(k in settings)).map(([k]) => <option key={k} value={k} />)}
        </datalist>
      </form>
    </div>
  );
}
