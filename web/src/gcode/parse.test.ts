import { describe, expect, it } from 'vitest';
import { featureStyle, parseGcode } from './parse';

describe('parseGcode', () => {
  it('splits layers on ;LAYER_CHANGE and colours by ;TYPE:', () => {
    const g = parseGcode([
      'G90', 'M83',
      'G1 X5 Y5 E10 ; purge before layers is ignored',
      ';LAYER_CHANGE', ';Z:0.2', 'G1 Z0.2',
      ';TYPE:External perimeter',
      'G1 X10 Y10', 'G1 X20 Y10 E1', 'G1 X20 Y20 E1',
      ';LAYER_CHANGE', ';Z:0.4', 'G1 Z0.4',
      ';TYPE:Solid infill',
      'G1 X10 Y10 E0.5',
    ].join('\n'));
    expect(Array.from(g.layerZ)).toEqual([0.2, 0.4].map(Math.fround));
    expect(Array.from(g.layerEnds)).toEqual([4, 6]);
    expect(Array.from(g.colors.slice(0, 3))).toEqual(featureStyle('External perimeter').color.map(Math.fround));
    expect(Array.from(g.colors.slice(12, 15))).toEqual(featureStyle('Solid infill').color.map(Math.fround));
    expect(g.bounds?.max[0]).toBe(20);
    // Travel to the first point of layer 1 is kept separately.
    expect(g.travelPositions.length / 3).toBeGreaterThan(0);
  });

  it('falls back to Z changes without layer markers and handles absolute E', () => {
    const g = parseGcode(['M82', 'G1 Z0.3', 'G1 X1 Y0 E1', 'G1 X2 Y0 E2', 'G1 Z0.6', 'G92 E0', 'G1 X3 Y0 E1'].join('\n'));
    expect(g.layerZ.length).toBe(2);
    expect(Array.from(g.layerEnds)).toEqual([4, 6]);
  });

  it('tessellates arcs', () => {
    // Counter-clockwise half circle of radius 10 around (10, 0).
    const g = parseGcode([';LAYER_CHANGE', ';Z:0.2', 'M83', 'G1 X0 Y0 Z0.2', 'G3 X20 Y0 I10 J0 E5'].join('\n'));
    const n = g.positions.length / 6;
    expect(n).toBeGreaterThan(20);
    let minY = 0;
    for (let k = 1; k < g.positions.length; k += 3) minY = Math.min(minY, g.positions[k]);
    // Counter-clockwise from (0,0) to (20,0) around (10,0) passes through (10,-10).
    expect(minY).toBeCloseTo(-10, 1);
  });
});
