import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api, ApiError, parseBedShape, subscribeJobs, token,
  type Health, type Job, type Printer, type ProfileKind, type ProfileSummary, type Settings,
} from './api';
import { parseInWorker, type ParsedGcode } from './gcode';
import { cad } from './cad/client';
import type { PrimitiveType } from './cad/types';
import { loadMeshFile } from './plate/load';
import { buildPlate3mf, type Role } from './plate/threemf';
import type { GizmoMode, PlateScene, SceneState } from './viewport/scene';
import { Workbench } from './workbench';
import { CreateMenu } from './components/CreateMenu';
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
  const [sceneState, setSceneState] = useState<SceneState>({ objects: [], selected: null, edgeMode: false, selectedEdges: [] });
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
  const [cadBusy, setCadBusy] = useState(0);
  const autoPreview = useRef<string | null>(null);
  const bench = useMemo(() => (scene ? new Workbench(scene) : null), [scene]);
  useEffect(() => {
    cad.onBusy = setCadBusy;
  }, []);
  // A handle for scripting the workspace from the browser console (and for browser tests).
  useEffect(() => {
    (window as unknown as { enderblender: unknown }).enderblender = { scene, bench, cad };
  }, [scene, bench]);
  const fileInput = useRef<HTMLInputElement>(null);

  const onError = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) setNeedToken(true);
    setToast({ text: e instanceof Error ? e.message : String(e), bad: true });
  }, []);
  const onInfo = useCallback((text: string) => setToast({ text, bad: false }), []);
  const run = useCallback(
    (action: () => unknown, done?: string) => {
      Promise.resolve()
        .then(action)
        .then(() => done && onInfo(done))
        .catch(onError);
    },
    [onError, onInfo],
  );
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
          if (/\.(step|stp)$/i.test(file.name)) {
            onInfo(`Importing ${file.name}… (the CAD kernel loads on first use)`);
            await bench!.importStep(file);
            setToast(null);
          } else {
            scene.addGeometry(file.name.replace(/\.[^.]+$/, ''), await loadMeshFile(file));
          }
        } catch (e) {
          onError(new Error(`${file.name}: ${e instanceof Error ? e.message : e}`));
        }
      }
    },
    [scene, bench, onError, onInfo],
  );

  const create = useCallback(
    (type: PrimitiveType, role: Role) => {
      if (!bench) return;
      setPreview(null);
      const target = sceneState.objects.find((o) => o.id === sceneState.selected && o.role === 'part')?.id ?? null;
      run(() => (role === 'part' ? bench.createPrimitive(type) : bench.createVolumeOn(type, role, target)));
    },
    [bench, run, sceneState.objects, sceneState.selected],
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
    const failed = sceneState.objects.filter((o) => o.failed);
    if (failed.length && !confirm(`${failed.map((o) => o.name).join(', ')} ha${failed.length > 1 ? 've' : 's'} a failed feature and will print without it. Slice anyway?`)) return;
    if (outside.length && !confirm(`${outside.map((o) => o.name).join(', ')} ${outside.length > 1 ? 'are' : 'is'} outside the build volume. Slice anyway?`)) return;
    setUploading(true);
    try {
      const names = sceneState.objects.filter((o) => o.role === 'part').map((o) => o.name);
      const name = names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`;
      const { data, unused } = buildPlate3mf(scene.plateItems());
      if (unused.length) onInfo(`Not touching any part, so ignored: ${unused.join(', ')}`);
      // PrusaSlicer only honours support enforcers with supports switched on; with automatic
      // supports off it then supports only inside the enforcers.
      const jobOverrides = { ...overrides };
      const supportsOn = (overrides.support_material ?? printSettings.support_material ?? '0') === '1';
      if (!supportsOn && sceneState.objects.some((o) => o.role === 'support_enforcer')) {
        Object.assign(jobOverrides, { support_material: '1', support_material_auto: '0' });
      }
      const model = new Blob([data as BlobPart], { type: 'model/3mf' });
      const job = await api.slice(model, 'plate.3mf', { name, ...selection, overrides: jobOverrides });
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
      else if (e.key === 'e') scene.setEdgeMode(!sceneState.edgeMode);
      else if (e.key === 'd' && sel != null) scene.duplicate(sel);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel != null) scene.remove(sel);
      else if (e.key === 'Escape') {
        if (sceneState.edgeMode) scene.setEdgeMode(false);
        else scene.select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [scene, sceneState.selected, sceneState.edgeMode]);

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
        <CreateMenu onCreate={create} disabled={!bench} />
        <input ref={fileInput} type="file" multiple accept=".stl,.3mf,.obj,.step,.stp" hidden
          onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
        <span className="grow" />
        {cadBusy > 0 && <span className="hint busy">CAD kernel working…</span>}
        <span className={`dot ${connected ? 'ok' : 'bad'}`} title={connected ? 'Connected to server' : 'Not connected'} />
        <span className="hint">{health ? `${health.slicer.version ?? 'slicer not found'} · v${health.version}` : 'connecting…'}</span>
      </header>

      <aside className="left">
        {scene && bench && (
          <ObjectPanel scene={scene} bench={bench} state={sceneState} gizmo={gizmo} onGizmo={setGizmo} busy={cadBusy > 0} run={run} />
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
        {dragging && <div className="drop-hint">Drop STL, 3MF, OBJ or STEP files to add them to the plate</div>}
        {sceneState.edgeMode && <div className="mode-hint">Click edges to pick them for a fillet or chamfer · Esc to finish</div>}
      </main>

      <aside className="right">
        <SlicePanel
          profiles={profiles} selection={selection} onSelect={setSelection}
          onEdit={(kind, name) => setEditing({ kind, name })}
          printSettings={printSettings} overrides={overrides} onOverrides={setOverrides}
          showOverhangs={showOverhangs} onShowOverhangs={setShowOverhangs}
          canSlice={sceneState.objects.some((o) => o.role === 'part') && !!selection.printer && cadBusy === 0} slicing={uploading} onSlice={slice}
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
