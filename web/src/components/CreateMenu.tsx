import { PRIMITIVE_LABELS, type PrimitiveType } from '../cad/types';
import { ROLE_LABELS, type Role } from '../plate/threemf';

interface Props {
  onCreate: (type: PrimitiveType, role: Role) => void;
  disabled?: boolean;
}

const PRIMITIVES = Object.keys(PRIMITIVE_LABELS) as PrimitiveType[];

const VOLUMES: { role: Role; type: PrimitiveType; hint: string }[] = [
  { role: 'negative', type: 'cylinder', hint: 'Cuts a hole wherever it overlaps a part' },
  { role: 'negative', type: 'box', hint: 'Cuts a pocket or slot' },
  { role: 'modifier', type: 'box', hint: 'Different slicer settings inside this volume' },
  { role: 'support_blocker', type: 'box', hint: 'No supports inside this volume' },
  { role: 'support_enforcer', type: 'box', hint: 'Always support overhangs inside this volume' },
];

function close(e: React.MouseEvent) {
  (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open');
}

export function CreateMenu({ onCreate, disabled }: Props) {
  return (
    <>
      <details className="menu">
        <summary className={disabled ? 'disabled' : ''}>Create ▾</summary>
        <div className="menu-items">
          {PRIMITIVES.map((t) => (
            <button key={t} onClick={(e) => { close(e); onCreate(t, 'part'); }}>{PRIMITIVE_LABELS[t]}</button>
          ))}
        </div>
      </details>
      <details className="menu">
        <summary className={disabled ? 'disabled' : ''}>Volume ▾</summary>
        <div className="menu-items">
          {VOLUMES.map((v) => (
            <button key={`${v.role}-${v.type}`} title={v.hint} onClick={(e) => { close(e); onCreate(v.type, v.role); }}>
              <i className={`swatch ${v.role}`} />
              {ROLE_LABELS[v.role]}{v.role === 'negative' ? ` (${PRIMITIVE_LABELS[v.type].toLowerCase()})` : ''}
            </button>
          ))}
        </div>
      </details>
    </>
  );
}
