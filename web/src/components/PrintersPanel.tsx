import { useEffect, useState } from 'react';
import { api, type Printer, type PrinterInput, type PrinterStatus } from '../api';

interface Props {
  printers: Printer[];
  onChanged: () => void;
  onError: (e: unknown) => void;
}

function PrinterForm({ initial, onDone, onError }: { initial?: Printer; onDone: () => void; onError: (e: unknown) => void }) {
  const [form, setForm] = useState<PrinterInput>({
    name: initial?.name ?? '',
    kind: initial?.kind ?? 'moonraker',
    url: initial?.url ?? 'http://',
  });
  const [key, setKey] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // An empty key field keeps the stored key when editing.
    const input: PrinterInput = { ...form, ...(key || !initial ? { api_key: key } : {}) };
    try {
      if (initial) await api.updatePrinter(initial.id, input);
      else await api.addPrinter(input);
      onDone();
    } catch (err) {
      onError(err);
    }
  };
  return (
    <form className="printer-form" onSubmit={submit}>
      <input placeholder="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as PrinterInput['kind'] })}>
        <option value="moonraker">Moonraker (Klipper)</option>
        <option value="octoprint">OctoPrint</option>
      </select>
      <input placeholder="http://printer.local" required value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
      <input
        type="password"
        placeholder={initial?.has_api_key ? 'API key (unchanged)' : form.kind === 'octoprint' ? 'API key' : 'API key (optional)'}
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <div className="row">
        <button type="submit" className="primary">{initial ? 'Save' : 'Add printer'}</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

function Status({ id }: { id: string }) {
  const [status, setStatus] = useState<PrinterStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const poll = () => api.printerStatus(id).then((s) => alive && setStatus(s)).catch(() => {});
    poll();
    const timer = setInterval(poll, 5000);
    return () => { alive = false; clearInterval(timer); };
  }, [id]);
  if (!status) return <span className="hint">checking…</span>;
  if (!status.online) return <span className="badge bad" title={status.state}>offline</span>;
  const t = (x: PrinterStatus['bed']) => (x ? `${x.actual.toFixed(0)}/${x.target.toFixed(0)}°` : '–');
  return (
    <span className="hint">
      <span className="badge ok">{status.state}</span>
      {status.progress != null && ` ${(status.progress * 100).toFixed(0)}%`}
      {` · nozzle ${t(status.extruder)} · bed ${t(status.bed)}`}
    </span>
  );
}

export function PrintersPanel({ printers, onChanged, onError }: Props) {
  const [editing, setEditing] = useState<Printer | 'new' | null>(null);
  return (
    <section className="panel">
      <header>
        <h2>Printers</h2>
        {!editing && <button onClick={() => setEditing('new')}>Add</button>}
      </header>
      {editing && (
        <PrinterForm
          initial={editing === 'new' ? undefined : editing}
          onError={onError}
          onDone={() => { setEditing(null); onChanged(); }}
        />
      )}
      {!printers.length && !editing && <p className="hint">Add a Klipper (Moonraker) or OctoPrint printer to send prints directly.</p>}
      <ul className="list">
        {printers.map((p) => (
          <li key={p.id}>
            <div className="grow">
              <strong>{p.name}</strong> <span className="hint">{p.kind}</span>
              <div><Status id={p.id} /></div>
            </div>
            <a className="button" href={p.url} target="_blank" rel="noreferrer" title="Open the printer's web UI">↗</a>
            <button onClick={() => setEditing(p)}>Edit</button>
            <button className="danger" onClick={async () => {
              if (!confirm(`Remove ${p.name}?`)) return;
              await api.deletePrinter(p.id).catch(onError);
              onChanged();
            }}>✕</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
