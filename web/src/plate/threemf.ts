/**
 * Writes the build plate as a PrusaSlicer-flavoured 3MF.
 *
 * Each printable part becomes one 3MF object. Negative volumes, modifiers and support
 * blockers/enforcers become extra volumes of every part they overlap, so the slicer
 * applies them natively: a negative volume cuts, a modifier changes settings inside its
 * volume, and so on. Per-part settings are written as object metadata.
 *
 * Coordinates are world (bed) coordinates and every build item uses the identity
 * transform. The server slices with `--dont-arrange`, so parts print where they sit.
 */
import { strToU8, zipSync } from 'fflate';
import type { Settings } from '../api';
import { weld } from '../cad/meshops';

export type Role = 'part' | 'negative' | 'modifier' | 'support_blocker' | 'support_enforcer';

export const ROLE_LABELS: Record<Role, string> = {
  part: 'Part',
  negative: 'Negative volume',
  modifier: 'Modifier',
  support_blocker: 'Support blocker',
  support_enforcer: 'Support enforcer',
};

const VOLUME_TYPE: Record<Role, string> = {
  part: 'ModelPart',
  negative: 'NegativeVolume',
  modifier: 'ParameterModifier',
  support_blocker: 'SupportBlocker',
  support_enforcer: 'SupportEnforcer',
};

export interface PlateItem {
  name: string;
  role: Role;
  /** World-space, non-indexed triangles. */
  positions: Float32Array;
  /** Per-part (parts) or in-volume (modifiers) slicer settings. */
  settings: Settings;
}

export interface Plate3mf {
  data: Uint8Array;
  /** Non-part volumes that touch no part and were left out. */
  unused: string[];
}

type Box = [number, number, number, number, number, number];

function bbox(p: Float32Array): Box {
  const b: Box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      b[k] = Math.min(b[k], p[i + k]);
      b[k + 3] = Math.max(b[k + 3], p[i + k]);
    }
  }
  return b;
}

const overlaps = (a: Box, b: Box) =>
  a[0] <= b[3] && b[0] <= a[3] && a[1] <= b[4] && b[1] <= a[4] && a[2] <= b[5] && b[2] <= a[5];

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const num = (v: number) => {
  const s = v.toFixed(5).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
};

/** Only plain config keys go into metadata; anything else could break the XML or the slicer. */
function settingsXml(type: 'object' | 'volume', settings: Settings, indent: string): string {
  return Object.entries(settings)
    .filter(([k]) => /^[a-z0-9_]+$/.test(k))
    .map(([k, v]) => `${indent}<metadata type="${type}" key="${k}" value="${esc(v)}"/>\n`)
    .join('');
}

export function buildPlate3mf(items: PlateItem[]): Plate3mf {
  const boxes = items.map((it) => bbox(it.positions));
  const parts = items.map((it, i) => ({ it, i })).filter(({ it }) => it.role === 'part');
  const extras = items.map((it, i) => ({ it, i })).filter(({ it }) => it.role !== 'part');
  const used = new Set<number>();

  let model = '';
  let config = '';
  parts.forEach(({ it: part, i: partIndex }, n) => {
    const id = n + 1;
    const volumes = [
      part,
      ...extras.filter(({ i }) => overlaps(boxes[i], boxes[partIndex])).map(({ it, i }) => (used.add(i), it)),
    ];
    let vertices = '';
    let triangles = '';
    let vertexBase = 0;
    let triBase = 0;
    let volumeXml = '';
    for (const vol of volumes) {
      const { vertices: v, indices } = weld(vol.positions);
      for (let k = 0; k < v.length; k += 3) {
        vertices += `     <vertex x="${num(v[k])}" y="${num(v[k + 1])}" z="${num(v[k + 2])}"/>\n`;
      }
      let tris = 0;
      for (let t = 0; t < indices.length; t += 3) {
        const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
        if (a === b || b === c || a === c) continue;
        triangles += `     <triangle v1="${a + vertexBase}" v2="${b + vertexBase}" v3="${c + vertexBase}"/>\n`;
        tris++;
      }
      volumeXml +=
        `  <volume firstid="${triBase}" lastid="${triBase + tris - 1}">\n` +
        `   <metadata type="volume" key="name" value="${esc(vol.name)}"/>\n` +
        `   <metadata type="volume" key="volume_type" value="${VOLUME_TYPE[vol.role]}"/>\n` +
        (vol.role === 'modifier' ? settingsXml('volume', vol.settings, '   ') : '') +
        `  </volume>\n`;
      vertexBase += v.length / 3;
      triBase += tris;
    }
    model +=
      `  <object id="${id}" type="model">\n   <mesh>\n    <vertices>\n${vertices}    </vertices>\n` +
      `    <triangles>\n${triangles}    </triangles>\n   </mesh>\n  </object>\n`;
    config +=
      ` <object id="${id}" instances_count="1">\n` +
      `  <metadata type="object" key="name" value="${esc(part.name)}"/>\n` +
      settingsXml('object', part.settings, '  ') +
      volumeXml +
      ` </object>\n`;
  });

  const build = parts.map((_, n) => `  <item objectid="${n + 1}" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1"/>\n`).join('');
  const modelXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ` +
    `xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n` +
    ` <metadata name="slic3rpe:Version3mf">1</metadata>\n` +
    ` <metadata name="Application">EnderBlender</metadata>\n` +
    ` <resources>\n${model} </resources>\n <build>\n${build} </build>\n</model>\n`;
  const configXml = `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${config}</config>\n`;

  const data = zipSync({
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
        '<Default Extension="config" ContentType="text/xml"/></Types>\n',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
        '</Relationships>\n',
    ),
    '3D/3dmodel.model': strToU8(modelXml),
    'Metadata/Slic3r_PE_model.config': strToU8(configXml),
  }, { level: 6 });

  const unused = extras.filter(({ i }) => !used.has(i)).map(({ it }) => it.name);
  return { data, unused };
}
