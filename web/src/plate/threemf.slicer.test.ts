/**
 * Slices generated 3MF plates with the real PrusaSlicer CLI and checks the G-code.
 * Skipped when `prusa-slicer` (or EB_SLICER_BIN) is not installed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Settings } from '../api';
import { build } from '../cad/kernel';
import { initKernelsForTests } from '../cad/testkit';
import type { BodyDef, PrimitiveSpec } from '../cad/types';
import { parseGcode } from '../gcode/parse';
import { buildPlate3mf, type PlateItem, type Role } from './threemf';

const SLICER = process.env.EB_SLICER_BIN ?? 'prusa-slicer';
const available = spawnSync(SLICER, ['--help']).status === 0;
const profiles = join(__dirname, '../../../server/profiles');

function config(extra: Settings = {}): string {
  const text = ['printer/generic-marlin.ini', 'print/standard.ini', 'filament/pla.ini']
    .map((f) => readFileSync(join(profiles, f), 'utf8'))
    .join('\n');
  const lines = text.split('\n').filter((l) => !Object.keys(extra).some((k) => l.startsWith(`${k} =`)));
  return [...lines, ...Object.entries(extra).map(([k, v]) => `${k} = ${v}`)].join('\n');
}

function slice(items: PlateItem[], extra: Settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eb3mf-'));
  const { data, unused } = buildPlate3mf(items);
  writeFileSync(join(dir, 'plate.3mf'), data);
  writeFileSync(join(dir, 'config.ini'), config(extra));
  execFileSync(SLICER, ['--export-gcode', '--dont-arrange', '--load', 'config.ini', '--output', 'out.gcode', 'plate.3mf'], {
    cwd: dir, stdio: 'pipe',
  });
  const text = readFileSync(join(dir, 'out.gcode'), 'utf8');
  const filament = Number(/filament used \[mm\] = ([\d.]+)/.exec(text)?.[1]);
  return { text, gcode: parseGcode(text), filament, unused };
}

async function item(name: string, role: Role, spec: PrimitiveSpec | BodyDef, at: [number, number, number], settings: Settings = {}): Promise<PlateItem> {
  const def: BodyDef = 'features' in spec ? spec : { features: [{ id: 'p', kind: 'primitive', spec }] };
  const { positions } = await build(def, new Map());
  const moved = positions.map((v, i) => v + at[i % 3]);
  return { name, role, positions: moved, settings };
}

/** Extrusion points on the layer closest to `z`. */
function layerPoints(g: ReturnType<typeof parseGcode>, z: number): [number, number][] {
  let layer = 0;
  g.layerZ.forEach((lz, i) => { if (Math.abs(lz - z) < Math.abs(g.layerZ[layer] - z)) layer = i; });
  const start = layer ? g.layerEnds[layer - 1] : 0;
  const pts: [number, number][] = [];
  for (let v = start; v < g.layerEnds[layer]; v++) pts.push([g.positions[v * 3], g.positions[v * 3 + 1]]);
  return pts;
}

describe.skipIf(!available)('3MF plates sliced by PrusaSlicer', () => {
  beforeAll(() => initKernelsForTests(), 60_000);
  const cube: PrimitiveSpec = { type: 'box', size: [20, 20, 10] };

  it('keeps parts where they were placed', async () => {
    const { gcode } = slice([await item('a', 'part', cube, [60, 60, 0]), await item('b', 'part', cube, [150, 120, 0])]);
    const xs = layerPoints(gcode, 5).map((p) => p[0]);
    expect(Math.min(...xs)).toBeGreaterThan(49);
    expect(Math.max(...xs)).toBeLessThan(161);
    expect(xs.some((x) => x < 71)).toBe(true);
    expect(xs.some((x) => x > 139)).toBe(true);
  });

  it('cuts a hole with a negative volume', async () => {
    const part = await item('block', 'part', cube, [110, 110, 0]);
    const hole = await item('hole', 'negative', { type: 'cylinder', radius: 4, height: 30 }, [110, 110, -5]);
    const near = (pts: [number, number][]) => pts.filter(([x, y]) => Math.hypot(x - 110, y - 110) < 3).length;
    expect(near(layerPoints(slice([part]).gcode, 5))).toBeGreaterThan(0);
    expect(near(layerPoints(slice([part, hole]).gcode, 5))).toBe(0);
  });

  it('applies modifier and per-part settings', async () => {
    const part = await item('block', 'part', cube, [110, 110, 0]);
    const base = slice([part], { fill_density: '10%' }).filament;
    const modifier = await item('dense', 'modifier', { type: 'box', size: [10, 20, 10] }, [105, 110, 0], { fill_density: '100%' });
    const withModifier = slice([part, modifier], { fill_density: '10%' }).filament;
    const dense = slice([{ ...part, settings: { fill_density: '100%' } }], { fill_density: '10%' }).filament;
    expect(withModifier).toBeGreaterThan(base * 1.15);
    expect(dense).toBeGreaterThan(withModifier);
  });

  it('honours support blockers and enforcers', async () => {
    // A tee: the wings overhang and need support.
    const tee: BodyDef = {
      features: [
        { id: 'p', kind: 'primitive', spec: { type: 'box', size: [10, 10, 20] } },
        { id: 'b', kind: 'boolean', op: 'union', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 20, 1],
          tool: { features: [{ id: 't', kind: 'primitive', spec: { type: 'box', size: [40, 10, 5] } }] } },
      ],
    };
    const part = await item('tee', 'part', tee, [110, 110, 0]);
    const supports = (r: { text: string }) => r.text.includes(';TYPE:Support material');
    expect(supports(slice([part], { support_material: '1' }))).toBe(true);
    const blocker = await item('block', 'support_blocker', { type: 'box', size: [50, 20, 30] }, [110, 110, 0]);
    expect(supports(slice([part, blocker], { support_material: '1' }))).toBe(false);
    // Enforcers need supports on; with automatic supports off, support appears only under them.
    const enforcedOnly = { support_material: '1', support_material_auto: '0' };
    expect(supports(slice([part], enforcedOnly))).toBe(false);
    const enforcer = await item('force', 'support_enforcer', { type: 'box', size: [10, 10, 22] }, [125, 110, 0]);
    expect(supports(slice([part, enforcer], enforcedOnly))).toBe(true);
    expect(supports(slice([part, enforcer], { support_material: '0' }))).toBe(false);
  });

  it('reports volumes that touch no part', async () => {
    const part = await item('block', 'part', cube, [50, 50, 0]);
    const far = await item('stray', 'negative', cube, [150, 150, 0]);
    expect(slice([part, far]).unused).toEqual(['stray']);
  });
});
