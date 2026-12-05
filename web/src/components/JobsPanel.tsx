import { useState } from 'react';
import { api, formatDuration, type Job, type Printer } from '../api';

interface Props {
  jobs: Job[];
  printers: Printer[];
  previewing: string | null;
  onPreview: (job: Job) => void;
  onError: (e: unknown) => void;
  onInfo: (msg: string) => void;
}

function JobRow({ job, printers, previewing, onPreview, onError, onInfo }: Omit<Props, 'jobs'> & { job: Job }) {
  const [printer, setPrinter] = useState('');
  const [busy, setBusy] = useState(false);
  const target = printer || printers[0]?.id || '';
  const running = job.state === 'queued' || job.state === 'running';
  const s = job.stats;

  const send = async (start: boolean) => {
    if (start && !confirm(`Upload “${job.name}” and start printing now?`)) return;
    setBusy(true);
    try {
      const r = await api.send(target, job.id, start);
      onInfo(`${r.file} ${start ? 'sent and started' : 'uploaded'}`);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`job ${job.state} ${previewing === job.id ? 'active' : ''}`}>
      <div className="row">
        <strong className="grow" title={job.name}>{job.name}</strong>
        <span className={`badge ${job.state}`}>{job.state}</span>
      </div>
      <div className="hint">{job.profiles.printer} · {job.profiles.print} · {job.profiles.filament}</div>
      {running && (
        <>
          <progress max={100} value={job.progress} />
          <div className="hint">{job.message}</div>
        </>
      )}
      {job.state === 'failed' && <pre className="error">{job.error}</pre>}
      {s && (
        <div className="stats">
          <span title="Estimated print time">⏱ {formatDuration(s.estimated_seconds)}</span>
          <span title="Filament">🧵 {s.filament_g ? `${s.filament_g.toFixed(1)} g` : s.filament_mm ? `${(s.filament_mm / 1000).toFixed(2)} m` : '–'}</span>
          <span title="Layers">☰ {s.layers}</span>
          <span title="G-code size">{(s.bytes / 1e6).toFixed(1)} MB</span>
        </div>
      )}
      <div className="row">
        {running && <button onClick={() => api.cancelJob(job.id).catch(onError)}>Cancel</button>}
        {job.state === 'done' && (
          <>
            <button onClick={() => onPreview(job)}>Preview</button>
            <a className="button" href={api.gcodeUrl(job.id)} download>Download</a>
          </>
        )}
        {!running && <a className="button" href={api.logUrl(job.id)} target="_blank" rel="noreferrer">Log</a>}
        {!running && <button className="danger" onClick={() => api.deleteJob(job.id).catch(onError)}>Delete</button>}
      </div>
      {job.state === 'done' && printers.length > 0 && (
        <div className="row">
          <select value={target} onChange={(e) => setPrinter(e.target.value)}>
            {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button disabled={busy} onClick={() => send(false)}>Upload</button>
          <button disabled={busy} className="primary" onClick={() => send(true)}>Print</button>
        </div>
      )}
    </li>
  );
}

export function JobsPanel(props: Props) {
  return (
    <section className="panel">
      <header><h2>Jobs</h2></header>
      {!props.jobs.length && <p className="hint">Sliced plates show up here.</p>}
      <ul className="list jobs">
        {props.jobs.map((job) => <JobRow key={job.id} job={job} {...props} />)}
      </ul>
    </section>
  );
}
