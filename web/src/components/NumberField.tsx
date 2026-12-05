/** Number input that commits on blur or Enter, and follows external changes. */
export function NumberField({ label, value, onChange, step = 1, min, title }: {
  label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; title?: string;
}) {
  return (
    <label className="field" title={title}>
      <span>{label}</span>
      <input
        type="number"
        step={step}
        min={min}
        key={value.toFixed(4)}
        defaultValue={Number(value.toFixed(3))}
        onBlur={(e) => {
          const v = parseFloat(e.target.value);
          if (Number.isFinite(v) && Math.abs(v - value) > 1e-9) onChange(v);
          else e.target.value = String(Number(value.toFixed(3)));
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      />
    </label>
  );
}
