import type { CSSProperties, ReactNode } from 'react';
import type { Health } from '@mcconsole/shared';
import { HEALTH } from '../format';

export default function StatusChip({ health, title }: { health: Health; title?: string }) {
  const meta = HEALTH[health];
  return (
    <span className="chip" style={{ '--c': meta.color } as CSSProperties} title={title}>
      <span className="dot" />
      {meta.label}
    </span>
  );
}

/** A colored dot followed by a label, e.g. connection indicators. */
export function Indicator({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span>
      <span className="dot" style={{ '--c': color } as CSSProperties} />
      {children}
    </span>
  );
}
