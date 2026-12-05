/// <reference lib="webworker" />
import { parseGcode } from './parse';

self.onmessage = (ev: MessageEvent<string>) => {
  const parsed = parseGcode(ev.data);
  const transfer = [
    parsed.positions.buffer, parsed.colors.buffer, parsed.layerEnds.buffer,
    parsed.layerZ.buffer, parsed.travelPositions.buffer, parsed.travelLayerEnds.buffer,
  ] as ArrayBuffer[];
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(parsed, transfer);
};
