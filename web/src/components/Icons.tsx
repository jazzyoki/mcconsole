// Inline stroke icons (decorative: aria-hidden).
const base = { width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, fill: 'none' } as const;

export function Logo() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <rect x="2" y="2" width="24" height="24" rx="5" fill="#5A4130" />
      <path d="M2 7a5 5 0 0 1 5-5h14a5 5 0 0 1 5 5v5h-4v3h-4v-3h-6v4H8v-4H2z" fill="#6CC24A" />
      <path d="M9 20l3-2.5L9 15" stroke="#E8EAED" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M14 20.5h5" stroke="#E8EAED" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg {...base}>
      <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg {...base}>
      <circle cx="7" cy="7" r="4.5" stroke="var(--muted)" strokeWidth="1.6" />
      <path d="M10.5 10.5L14 14" stroke="var(--muted)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function BroadcastIcon() {
  return (
    <svg {...base}>
      <path d="M2 6v4h3l5 3V3L5 6z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

export function SaveIcon() {
  return (
    <svg {...base}>
      <path d="M3 2h8l2 2v10H3z M5 2v4h6V2 M5 14v-4h6v4" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

export function StopIcon() {
  return (
    <svg {...base}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function GearIcon() {
  return (
    <svg {...base}>
      <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function CheckIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none">
      <circle cx="10" cy="10" r="8" stroke="var(--green)" strokeWidth="1.6" />
      <path d="M6.5 10.2l2.4 2.3 4.6-5" stroke="var(--green)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
