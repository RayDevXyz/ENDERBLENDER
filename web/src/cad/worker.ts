/// <reference lib="webworker" />
/**
 * CAD worker: OpenCascade (B-Rep) and manifold (mesh booleans), each loaded on first use.
 * The OpenCascade build is ~23 MB of WebAssembly, so it stays off the main thread and out
 * of the page load.
 */
import opencascade from 'replicad-opencascadejs';
import ocWasmUrl from 'replicad-opencascadejs/wasm?url';
import manifold from 'manifold-3d';
import manifoldWasmUrl from 'manifold-3d/manifold.wasm?url';
import { build, exportStep, initKernel, type AssetStore } from './kernel';
import { initMeshOps, meshBoolean } from './meshops';
import type { CadRequest } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const assets: AssetStore = new Map();
let occ: Promise<void> | null = null;
let mesh: Promise<void> | null = null;

const ensureOcc = () =>
  (occ ??= (opencascade as unknown as (o: object) => Promise<Parameters<typeof initKernel>[0]>)({
    locateFile: () => ocWasmUrl,
  }).then(initKernel));
const ensureMesh = () => (mesh ??= manifold({ locateFile: () => manifoldWasmUrl }).then(initMeshOps));

async function handle(req: CadRequest): Promise<{ result: unknown; transfer: Transferable[] }> {
  switch (req.type) {
    case 'putAsset':
      assets.set(req.key, req.blob);
      return { result: null, transfer: [] };
    case 'build': {
      await ensureOcc();
      const r = await build(req.def, assets);
      return {
        result: r,
        transfer: [r.positions.buffer, r.triangleFace.buffer, r.edgePositions.buffer, r.segmentEdge.buffer] as ArrayBuffer[],
      };
    }
    case 'exportStep':
      await ensureOcc();
      return { result: await exportStep(req.items, assets), transfer: [] };
    case 'meshBoolean': {
      await ensureMesh();
      const out = meshBoolean(req.op, req.a, req.b);
      return { result: out, transfer: [out.buffer as ArrayBuffer] };
    }
  }
}

scope.onmessage = async (ev: MessageEvent<CadRequest & { id: number }>) => {
  const { id } = ev.data;
  try {
    const { result, transfer } = await handle(ev.data);
    scope.postMessage({ id, ok: true, result }, transfer);
  } catch (e) {
    scope.postMessage({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
