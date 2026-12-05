/** Main-thread handle on the CAD worker. */
import type { CadRequest } from './protocol';
import type { BodyDef, BooleanOp, BuildResult } from './types';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

class CadClient {
  private worker: Worker | null = null;
  private next = 1;
  private pending = new Map<number, Pending>();
  /** Assets already handed to the worker. */
  private sent = new Set<string>();
  readonly assets = new Map<string, Blob>();
  /** Calls in flight, for a busy indicator. */
  busy = 0;
  onBusy?: (busy: number) => void;

  private call<T>(req: CadRequest, transfer: Transferable[] = []): Promise<T> {
    if (!this.worker) {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
        const p = this.pending.get(ev.data.id);
        if (!p) return;
        this.pending.delete(ev.data.id);
        this.onBusy?.(--this.busy);
        if (ev.data.ok) p.resolve(ev.data.result);
        else p.reject(new Error(ev.data.error));
      };
    }
    const id = this.next++;
    this.onBusy?.(++this.busy);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ ...req, id }, transfer);
    });
  }

  private async syncAssets(keys: string[]) {
    for (const key of keys) {
      if (this.sent.has(key)) continue;
      const blob = this.assets.get(key);
      if (!blob) throw new Error('missing imported file data');
      await this.call({ type: 'putAsset', key, blob });
      this.sent.add(key);
    }
  }

  async addAsset(blob: Blob): Promise<string> {
    const key = crypto.randomUUID();
    this.assets.set(key, blob);
    await this.syncAssets([key]);
    return key;
  }

  async build(def: BodyDef, assetKeys: string[] = []): Promise<BuildResult> {
    await this.syncAssets(assetKeys);
    return this.call<BuildResult>({ type: 'build', def });
  }

  async exportStep(items: { def: BodyDef; matrix: number[] }[], assetKeys: string[] = []): Promise<Blob> {
    await this.syncAssets(assetKeys);
    return this.call<Blob>({ type: 'exportStep', items });
  }

  meshBoolean(op: BooleanOp, a: Float32Array, b: Float32Array): Promise<Float32Array> {
    return this.call<Float32Array>({ type: 'meshBoolean', op, a, b }, [a.buffer as ArrayBuffer, b.buffer as ArrayBuffer]);
  }
}

export const cad = new CadClient();
