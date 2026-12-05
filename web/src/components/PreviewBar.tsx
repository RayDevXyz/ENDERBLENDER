import { legend, type ParsedGcode } from '../gcode';

interface Props {
  parsed: ParsedGcode;
  layer: number;
  onLayer: (n: number) => void;
  showTravel: boolean;
  onShowTravel: (v: boolean) => void;
  onClose: () => void;
  name: string;
}

export function PreviewBar({ parsed, layer, onLayer, showTravel, onShowTravel, onClose, name }: Props) {
  const n = parsed.layerEnds.length;
  return (
    <div className="preview-bar">
      <div className="row">
        <strong>Preview: {name}</strong>
        <span className="grow" />
        <label className="check"><input type="checkbox" checked={showTravel} onChange={(e) => onShowTravel(e.target.checked)} /> Travel moves</label>
        <button onClick={onClose}>Back to plate</button>
      </div>
      <div className="row">
        <button className="icon" onClick={() => onLayer(layer - 1)} disabled={layer <= 0}>◀</button>
        <input className="grow" type="range" min={0} max={Math.max(0, n - 1)} value={layer} onChange={(e) => onLayer(+e.target.value)} />
        <button className="icon" onClick={() => onLayer(layer + 1)} disabled={layer >= n - 1}>▶</button>
        <span className="layer-label">Layer {n ? layer + 1 : 0}/{n} · Z {n ? parsed.layerZ[layer].toFixed(2) : '–'} mm</span>
      </div>
      <div className="legend">
        {legend().map((l) => (
          <span key={l.label}><i style={{ background: `rgb(${l.color.map((c) => c * 255).join(',')})` }} />{l.label}</span>
        ))}
      </div>
    </div>
  );
}
