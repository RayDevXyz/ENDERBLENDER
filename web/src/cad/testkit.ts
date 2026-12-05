/** Node-side initialisation of both kernels for tests. */
import { createRequire } from 'node:module';
import opencascade from 'replicad-opencascadejs';
import manifold from 'manifold-3d';
import { initKernel } from './kernel';
import { initMeshOps } from './meshops';

let ready: Promise<void> | null = null;

export function initKernelsForTests(): Promise<void> {
  const require = createRequire(import.meta.url);
  ready ??= (async () => {
    const ocWasm = require.resolve('replicad-opencascadejs/wasm');
    const oc = await (opencascade as unknown as (o: object) => Promise<Parameters<typeof initKernel>[0]>)({
      locateFile: () => ocWasm,
    });
    initKernel(oc);
    const mfWasm = require.resolve('manifold-3d/manifold.wasm');
    initMeshOps(await manifold({ locateFile: () => mfWasm }));
  })();
  return ready;
}
