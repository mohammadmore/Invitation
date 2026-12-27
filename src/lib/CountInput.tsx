import { useState } from 'react';
import { toLatinDigits } from '../shared/text';

/** Number-of-people field: can be emptied while typing (also with Persian digits); an empty or invalid value falls back to 1. */
export default function CountInput({ value, onChange, className, max = 20 }: { value: number; onChange: (n: number) => void; className?: string; max?: number }) {
  const [text, setText] = useState<string | null>(null);
  const clamp = (s: string) => Math.min(max, Math.max(1, Number(s) || 1));
  return (
    <input
      inputMode="numeric"
      autoComplete="off"
      value={text ?? String(value)}
      onFocus={e => e.target.select()}
      onChange={e => {
        const digits = toLatinDigits(e.target.value).replace(/\D/g, '').slice(0, 3);
        setText(digits);
        onChange(clamp(digits));
      }}
      onBlur={() => setText(null)}
      className={className}
    />
  );
}
