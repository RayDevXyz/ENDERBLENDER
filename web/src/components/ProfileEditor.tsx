import { useEffect, useMemo, useState } from 'react';
import { api, type ProfileKind, type Settings } from '../api';

interface Props {
  kind: ProfileKind;
  name: string;
  onClose: (savedAs?: string) => void;
  onError: (e: unknown) => void;
}

/**
 * Raw key/value editor for a profile. Keys are PrusaSlicer configuration keys, so any
 * setting the slicer understands can be set here.
 */
export function ProfileEditor({ kind, name, onClose, onError }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [filter, setFilter] = useState('');
  const [saveName, setSaveName] = useState(name);
  const [newKey, setNewKey] = useState('');

  useEffect(() => {
    api.profile(kind, name).then((p) => setSettings(p.settings)).catch(onError);
  }, [kind, name, onError]);

  const keys = useMemo(
    () => Object.keys(settings ?? {}).filter((k) => k.includes(filter.toLowerCase())).sort(),
    [settings, filter],
  );

  const save = async () => {
    if (!settings) return;
    try {
      await api.saveProfile(kind, saveName.trim(), settings);
      onClose(saveName.trim());
    } catch (e) {
      onError(e);
    }
  };
  const remove = async () => {
    if (!confirm(`Delete the ${kind} profile “${name}”?`)) return;
    try {
      await api.deleteProfile(kind, name);
      onClose('');
    } catch (e) {
      onError(e);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{kind} profile: {name}</h2>
          <button className="icon" onClick={() => onClose()}>✕</button>
        </header>
        <input placeholder="Filter settings…" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
        <div className="settings-table">
          {settings && keys.map((k) => (
            <label key={k}>
              <code>{k}</code>
              <input value={settings[k]} onChange={(e) => setSettings({ ...settings, [k]: e.target.value })} />
              <button className="icon" title="Remove setting" onClick={() => {
                const next = { ...settings };
                delete next[k];
                setSettings(next);
              }}>✕</button>
            </label>
          ))}
        </div>
        <form className="row" onSubmit={(e) => {
          e.preventDefault();
          const k = newKey.trim();
          if (settings && k && !(k in settings)) setSettings({ ...settings, [k]: '' });
          setNewKey('');
          setFilter(k);
        }}>
          <input placeholder="add_setting_key (PrusaSlicer name)" value={newKey} onChange={(e) => setNewKey(e.target.value)} pattern="[A-Za-z0-9_]+" />
          <button type="submit">Add</button>
        </form>
        <footer className="row">
          <button className="danger" onClick={remove}>Delete profile</button>
          <span className="grow" />
          <input value={saveName} onChange={(e) => setSaveName(e.target.value)} title="Save under this name" />
          <button className="primary" onClick={save}>{saveName.trim() === name ? 'Save' : 'Save as new'}</button>
        </footer>
      </div>
    </div>
  );
}
