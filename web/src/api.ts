/** Typed client for the EnderBlender server API (see docs/API.md). */

export type ProfileKind = 'printer' | 'print' | 'filament';
export type Settings = Record<string, string>;

export interface ProfileSummary {
  kind: ProfileKind;
  name: string;
}

export interface Profile extends ProfileSummary {
  settings: Settings;
}

export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface GcodeStats {
  bytes: number;
  layers: number;
  max_z: number;
  estimated_seconds: number | null;
  filament_mm: number | null;
  filament_cm3: number | null;
  filament_g: number | null;
  extents: [number, number, number, number] | null;
}

export interface Job {
  id: string;
  name: string;
  state: JobState;
  progress: number;
  message: string;
  created_at: number;
  finished_at: number | null;
  profiles: { printer: string; print: string; filament: string; overrides: Settings; arrange: boolean };
  stats: GcodeStats | null;
  error: string | null;
}

export type PrinterKind = 'moonraker' | 'octoprint';

export interface Printer {
  id: string;
  name: string;
  kind: PrinterKind;
  url: string;
  has_api_key: boolean;
}

export interface PrinterInput {
  name: string;
  kind: PrinterKind;
  url: string;
  api_key?: string;
}

export interface PrinterStatus {
  online: boolean;
  state: string;
  progress: number | null;
  file: string | null;
  extruder: { actual: number; target: number } | null;
  bed: { actual: number; target: number } | null;
}

export interface Health {
  name: string;
  version: string;
  slicer: { backend: string; version: string | null };
  model_extensions: string[];
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const TOKEN_KEY = 'enderblender.token';
export const token = {
  get: () => localStorage.getItem(TOKEN_KEY) ?? '',
  set: (t: string) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY)),
};

async function request<T>(method: string, path: string, body?: BodyInit | object): Promise<T> {
  const headers: Record<string, string> = {};
  const t = token.get();
  if (t) headers.Authorization = `Bearer ${t}`;
  let payload: BodyInit | undefined;
  if (body instanceof FormData || typeof body === 'string' || body instanceof Blob) {
    payload = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const resp = await fetch(`/api${path}`, { method, headers, body: payload });
  if (!resp.ok) {
    let message = `${resp.status} ${resp.statusText}`;
    try {
      message = (await resp.json()).error ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(resp.status, message);
  }
  const type = resp.headers.get('content-type') ?? '';
  if (resp.status === 204) return undefined as T;
  return (type.includes('application/json') ? resp.json() : resp.text()) as Promise<T>;
}

const enc = encodeURIComponent;

export const api = {
  health: () => request<Health>('GET', '/health'),

  profiles: () => request<ProfileSummary[]>('GET', '/profiles'),
  profile: (kind: ProfileKind, name: string) => request<Profile>('GET', `/profiles/${kind}/${enc(name)}`),
  saveProfile: (kind: ProfileKind, name: string, settings: Settings) =>
    request<void>('PUT', `/profiles/${kind}/${enc(name)}`, settings),
  deleteProfile: (kind: ProfileKind, name: string) => request<void>('DELETE', `/profiles/${kind}/${enc(name)}`),

  jobs: () => request<Job[]>('GET', '/jobs'),
  slice: (
    model: Blob,
    fileName: string,
    params: { name?: string; printer: string; print: string; filament: string; overrides: Settings; arrange?: boolean },
  ) => {
    const form = new FormData();
    form.append('params', JSON.stringify(params));
    form.append('model', model, fileName);
    return request<Job>('POST', '/jobs', form);
  },
  cancelJob: (id: string) => request<void>('POST', `/jobs/${id}/cancel`),
  deleteJob: (id: string) => request<void>('DELETE', `/jobs/${id}`),
  gcode: (id: string) => request<string>('GET', `/jobs/${id}/gcode`),
  gcodeUrl: (id: string) => `/api/jobs/${id}/gcode${token.get() ? `?token=${enc(token.get())}` : ''}`,
  logUrl: (id: string) => `/api/jobs/${id}/log${token.get() ? `?token=${enc(token.get())}` : ''}`,

  printers: () => request<Printer[]>('GET', '/printers'),
  addPrinter: (p: PrinterInput) => request<Printer>('POST', '/printers', p),
  updatePrinter: (id: string, p: PrinterInput) => request<Printer>('PUT', `/printers/${id}`, p),
  deletePrinter: (id: string) => request<void>('DELETE', `/printers/${id}`),
  printerStatus: (id: string) => request<PrinterStatus>('GET', `/printers/${id}/status`),
  send: (printerId: string, jobId: string, start: boolean) =>
    request<{ file: string; started: boolean }>('POST', `/printers/${printerId}/send`, { job_id: jobId, start }),
};

export type JobEvent = { type: 'snapshot'; jobs: Job[] } | { type: 'job'; job: Job };

/** Subscribes to job updates, reconnecting with backoff. Returns an unsubscribe function. */
export function subscribeJobs(onEvent: (e: JobEvent) => void, onConnection?: (up: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let delay = 500;
  const connect = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const t = token.get();
    ws = new WebSocket(`${proto}://${location.host}/api/events${t ? `?token=${enc(t)}` : ''}`);
    ws.onopen = () => {
      delay = 500;
      onConnection?.(true);
    };
    ws.onmessage = (ev) => onEvent(JSON.parse(ev.data));
    ws.onclose = () => {
      onConnection?.(false);
      if (!closed) setTimeout(connect, (delay = Math.min(delay * 2, 10_000)));
    };
  };
  connect();
  return () => {
    closed = true;
    ws?.close();
  };
}

/** Parses PrusaSlicer's `bed_shape` (`0x0,220x0,220x220,0x220`). */
export function parseBedShape(value: string | undefined): [number, number][] {
  const pts = (value ?? '')
    .split(',')
    .map((p) => p.trim().split('x').map(Number))
    .filter((p): p is [number, number] => p.length === 2 && p.every(Number.isFinite));
  return pts.length >= 3 ? pts : [[0, 0], [220, 0], [220, 220], [0, 220]];
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '–';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m ${Math.round(seconds % 60)}s`;
}
