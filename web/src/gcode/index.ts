import type { ParsedGcode } from './parse';

export type { ParsedGcode } from './parse';
export { legend, featureStyle } from './parse';

/** Parses G-code off the main thread so large prints do not freeze the UI. */
export function parseInWorker(text: string): Promise<ParsedGcode> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (ev: MessageEvent<ParsedGcode>) => {
      resolve(ev.data);
      worker.terminate();
    };
    worker.onerror = (ev) => {
      reject(new Error(ev.message || 'G-code parser failed'));
      worker.terminate();
    };
    worker.postMessage(text);
  });
}
