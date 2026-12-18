import type { EventLevel, Health } from '@mcconsole/shared';

export const HEALTH: Record<Health, { label: string; color: string }> = {
  healthy: { label: 'Healthy', color: 'var(--green)' },
  degraded: { label: 'Degraded', color: 'var(--amber)' },
  idle: { label: 'Idle', color: 'var(--blue)' },
  starting: { label: 'Starting', color: 'var(--blue)' },
  offline: { label: 'Offline', color: 'var(--red)' },
  auth_error: { label: 'Auth failed', color: 'var(--red)' },
};

export const LEVEL_COLOR: Record<EventLevel, string> = {
  success: 'var(--green)',
  info: 'var(--blue)',
  warn: 'var(--amber)',
  error: 'var(--red)',
};

export function needsAttention(h: Health): boolean {
  return h === 'degraded' || h === 'offline' || h === 'auth_error';
}

export function duration(ms: number): string {
  const min = Math.floor(ms / 60000);
  if (min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ${min % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function since(ts: number | null, now = Date.now()): string {
  return ts === null ? '–' : duration(now - ts);
}

export function clock(ts: number, seconds = false): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
}

export function dateTime(ts: number): string {
  return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const AVATAR_COLORS = ['#4E7A3A', '#7A5A3A', '#3A5F7A', '#7A3A55', '#5B4E86', '#2F6B60', '#7A6430', '#6B4E3A'];

export function avatarColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length]!;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}
