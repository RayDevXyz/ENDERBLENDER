import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api, ApiError, parseBedShape, subscribeJobs, token,
  type Health, type Job, type Printer, type ProfileKind, type ProfileSummary, type Settings,
} from './api';
import { parseInWorker, type ParsedGcode } from './gcode';
import { loadMeshFile } from './plate/load';
import type { GizmoMode, PlateScene, SceneState } from './viewport/scene';
import { Viewport } from './components/Viewport';
import { ObjectPanel } from './components/ObjectPanel';
import { SlicePanel, type Selection } from './components/SlicePanel';
import { JobsPanel } from './components/JobsPanel';
import { PrintersPanel } from './components/PrintersPanel';
import { ProfileEditor } from './components/ProfileEditor';
import { PreviewBar } from './components/PreviewBar';

const SELECTION_KEY = 'enderblender.selection';

function pickSelection(profiles: ProfileSummary[], current: Partial<Selection>): Selection {
  const pick = (kind: ProfileKind) => {
    const names = profiles.filter((p) => p.kind === kind).map((p) => p.name);
    if (current[kind] && names.includes(current[kind]!)) return current[kind]!;
    // First run: prefer the everyday defaults over whatever sorts first.
    const preferred = { printer: '', print: 'Standard', filament: 'PLA' }[kind];
    return names.find((n) => preferred && n.includes(preferred)) ?? names[0] ?? '';
  };
  return { printer: pick('printer'), print: pick('print'), filament: pick('filament') };
}

export default function App() {
  const [scene, setScene] = useState<PlateScene | null>(null);
  const [sceneState, setSceneState] = useState<SceneState>({ objects: [], selected: null });
  const [gizmo, setGizmo] = useState<GizmoMode>('translate');
  const [health, setHealth] = useState<Health | null>(null);
  const [needToken, setNeedToken] = useState(false);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selection, setSelection] = useState<Selection>(() => JSON.parse(localStorage.getItem(SELECTION_KEY) ?? '{}'));
  const [printerSettings, setPrinterSettings] = useState<Settings>({});
  const [printSettings, setPrintSettings] = useState<Settings>({});
  const [overrides, setOverrides] = useState<Settings>({});
  const [showOverhangs, setShowOverhangs] = useState(true);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [connected, setConnected] = useState(false);
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<{ kind: ProfileKind; name: string } | null>(null);
  const [preview, setPreview] = useState<{ job: Job; parsed: ParsedGcode } | null>(null);
  const [layer, setLayer] = useState(0);
  const [showTravel, setShowTravel] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const autoPreview = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const onError = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) setNeedToken(true);
    setToast({ text: e instanceof Error ? e.message : String(e), bad: true });
  }, []);
  const onInfo = useCallback((text: string) => setToast({ text, bad: false }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.bad ? 8000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // ---- server data -------------------------------------------------------------------------

  const loadProfiles = useCallback(async () => {
    const list = await api.profiles();
    setProfiles(list);
    setSelection((s) => pickSelection(list, s));
  }, []);
  const loadPrinters = useCallback(() => api.printers().then(setPrinters).catch(onError), [onError]);

  useEffect(() => {
    api.health().then(setHealth).catch(onError);
    loadProfiles().catch(onError);
    loadPrinters();
  }, [loadProfiles, loadPrinters, onError, needToken]);

  useEffect(
    () =>
      subscribeJobs(
        (ev) => {
          if (ev.type === 'snapshot') setJobs(ev.jobs);
          else
            setJobs((list) => {
              const rest = list.filter((j) => j.id !== ev.job.id);
              return [ev.job, ...rest].sort((a, b) => b.created_at - a.created_at);
            });
        },
        setConnected,
      ),
    [needToken],
  );

  useEffect(() => {
    if (selection.printer) localStorage.setItem(SELECTION_KEY, JSON.stringify(selection));
  }, [selection]);
  useEffect(() => {
    if (selection.printer) api.profile('printer', selection.printer).then((p) => setPrinterSettings(p.settings)).catch(onError);
  }, [selection.printer, onError]);
  useEffect(() => {
    if (selection.print) api.profile('print', selection.print).then((p) => setPrintSettings(p.settings)).catch(onError);
  }, [selection.print, onError]);

  // ---- scene wiring ------------------------------------------------------------------------

  useEffect(() => scene?.subscribe(setSceneState), [scene]);
  useEffect(() => {
    scene?.setBed(parseBedShape(printerSettings.bed_shape), parseFloat(printerSettings.max_print_height) || 250);
  }, [scene, printerSettings]);
  useEffect(() => {
    const threshold = parseFloat(overrides.support_material_threshold ?? printSettings.support_material_threshold ?? '45');
    scene?.setOverhang(threshold || 45, showOverhangs);
  }, [scene, printSettings, overrides, showOverhangs]);
  useEffect(() => scene?.setGizmoMode(gizmo), [scene, gizmo]);
  useEffect(() => {
    scene?.setToolpaths(preview?.parsed ?? null);
    scene?.setMode(preview ? 'preview' : 'prepare');
    if (preview) setLayer(preview.parsed.layerEnds.length - 1);
  }, [scene, preview]);
  useEffect(() => scene?.setLayer(layer), [scene, layer]);
  useEffect(() => scene?.setShowTravel(showTravel), [scene, showTravel]);

  const addFiles = useCallback(
    async (files: FileList | File[]) => {
      if (!scene) return;
      setPreview(null);
      for (const file of Array.from(files)) {
        try {
          scene.addGeometry(file.name.replace(/\.[^.]+$/, ''), await loadMeshFile(file));
        } catch (e) {
          onError(new Error(`${file.name}: ${e instanceof Error ? e.message : e}`));
        }
      }
    },
    [scene, onError],
  );

  const openPreview = useCallback(
    async (job: Job) => {
      try {
        onInfo(`Loading preview of ${job.name}…`);
        const parsed = await parseInWorker(await api.gcode(job.id));
        setPreview({ job, parsed });
        setToast(null);
      } catch (e) {
        onError(e);
      }
    },
    [onError, onInfo],
  );

  // Open the preview as soon as the plate we just sent finishes slicing.
  useEffect(() => {
    const job = jobs.find((j) => j.id === autoPreview.current);
    if (!job) return;
    if (job.state === 'done') {
      autoPreview.current = null;
      openPreview(job);
    } else if (job.state === 'failed' || job.state === 'cancelled') {
      autoPreview.current = null;
      if (job.error) onError(new Error(job.error));
    }
  }, [jobs, openPreview, onError]);

  const slice = async () => {
    if (!scene) return;
    const outside = sceneState.objects.filter((o) => o.outsideBed);
    if (outside.length && !confirm(`${outside.map((o) => o.name).join(', ')} ${outside.length > 1 ? 'are' : 'is'} outside the build volume. Slice anyway?`)) return;
    setUploading(true);
    try {
      const names = sceneState.objects.map((o) => o.name);
      const name = names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
      const stl = new Blob([scene.exportStl()], { type: 'model/stl' });
      const job = await api.slice(stl, 'plate.stl', { name, ...selection, overrides });
      autoPreview.current = job.id;
    } catch (e) {
      onError(e);
    } finally {
      setUploading(false);
    }
  };

  // ---- keyboard & drag-and-drop -----------------------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea') || !scene) return;
      const sel = sceneState.selected;
      if (e.key === 'g') setGizmo('translate');
      else if (e.key === 'r') setGizmo('rotate');
      else if (e.key === 'a') scene.arrange();
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel != null) scene.remove(sel);
      else if (e.key === 'Escape') scene.select(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scene, sceneState.selected]);

  return (
    <div
      className={`app ${dragging ? 'dragging' : ''}`}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
    >
      <header className="topbar">
        <h1>Ender<b>Blender</b></h1>
        <button onClick={() => fileInput.current?.click()}>Add models</button>
        <input ref={fileInput} type="file" multiple accept=".stl,.3mf,.obj" hidden
          onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
        <span className="grow" />
        <span className={`dot ${connected ? 'ok' : 'bad'}`} title={connected ? 'Connected to server' : 'Not connected'} />
        <span className="hint">{health ? `${health.slicer.version ?? 'slicer not found'} · v${health.version}` : 'connecting…'}</span>
      </header>

      <aside className="left">
        {scene && (
          <ObjectPanel scene={scene} objects={sceneState.objects} selected={sceneState.selected} gizmo={gizmo} onGizmo={setGizmo} />
        )}
      </aside>

      <main className="center">
        <Viewport onReady={setScene} />
        {preview && (
          <PreviewBar
            parsed={preview.parsed} name={preview.job.name} layer={layer} onLayer={setLayer}
            showTravel={showTravel} onShowTravel={setShowTravel} onClose={() => setPreview(null)}
          />
        )}
        {dragging && <div className="drop-hint">Drop models to add them to the plate</div>}
      </main>

      <aside className="right">
        <SlicePanel
          profiles={profiles} selection={selection} onSelect={setSelection}
          onEdit={(kind, name) => setEditing({ kind, name })}
          printSettings={printSettings} overrides={overrides} onOverrides={setOverrides}
          showOverhangs={showOverhangs} onShowOverhangs={setShowOverhangs}
          canSlice={sceneState.objects.length > 0 && !!selection.printer} slicing={uploading} onSlice={slice}
        />
        <JobsPanel jobs={jobs} printers={printers} previewing={preview?.job.id ?? null} onPreview={openPreview} onError={onError} onInfo={onInfo} />
        <PrintersPanel printers={printers} onChanged={loadPrinters} onError={onError} />
      </aside>

      {editing && (
        <ProfileEditor
          kind={editing.kind} name={editing.name} onError={onError}
          onClose={async (savedAs) => {
            const kind = editing.kind;
            setEditing(null);
            if (savedAs === undefined) return;
            await loadProfiles().catch(onError);
            if (savedAs) setSelection((s) => ({ ...s, [kind]: savedAs }));
            else setSelection((s) => ({ ...s, [kind]: '' }));
            // Re-read the edited profile even when its name did not change.
            if (kind === 'printer' && savedAs) api.profile('printer', savedAs).then((p) => setPrinterSettings(p.settings));
            if (kind === 'print' && savedAs) api.profile('print', savedAs).then((p) => setPrintSettings(p.settings));
          }}
        />
      )}

      {needToken && (
        <div className="modal-backdrop">
          <form className="modal small" onSubmit={(e) => {
            e.preventDefault();
            token.set(String(new FormData(e.currentTarget).get('token') ?? ''));
            setNeedToken(false);
          }}>
            <h2>Access token</h2>
            <p className="hint">This server requires the token set in <code>EB_AUTH_TOKEN</code>.</p>
            <input name="token" type="password" autoFocus defaultValue={token.get()} />
            <button className="primary" type="submit">Connect</button>
          </form>
        </div>
      )}

      {toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} onClick={() => setToast(null)}>{toast.text}</div>}
    </div>
  );
}
