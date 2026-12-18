import { useRef, useState } from 'react';
import type { GameRule, ServerSummary } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { useToast } from '../toast';
import { useLoad } from '../useLoad';

export default function GameRulesTab({ server }: { server: ServerSummary }) {
  const notify = useToast();
  const rules = useLoad<GameRule[]>(server.msmp.connected ? `/servers/${server.id}/gamerules` : null);
  const [query, setQuery] = useState('');
  // Each rule has its own pending state, so one edit finishing doesn't re-enable another rule's control.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  /** Sends one change. Returns false if the server refused it; the shown value is then the confirmed one. */
  const update = async (key: string, value: boolean | number): Promise<boolean> => {
    setPending((p) => new Set(p).add(key));
    try {
      const updated = await api.put<GameRule>(`/servers/${server.id}/gamerules`, { key, value });
      rules.setData((list) => list?.map((r) => (r.key === key ? updated : r)) ?? null);
      return true;
    } catch (err) {
      notify(`${key}: ${errorText(err)}`, 'error');
      return false;
    } finally {
      setPending((p) => {
        const next = new Set(p);
        next.delete(key);
        return next;
      });
    }
  };

  if (!server.msmp.connected) return <p className="empty">The server isn't connected.</p>;
  if (rules.error) return <div className="alert error">{rules.error}</div>;
  if (!rules.data) return <p className="empty">Loading game rules…</p>;

  const q = query.trim().toLowerCase().replace(/[_\s]/g, '');
  const visible = rules.data.filter((r) => r.key.toLowerCase().replace(/[_:]/g, '').includes(q));

  return (
    <section className="panel" style={{ padding: 0 }}>
      <div className="toolbar" style={{ padding: '16px 20px', borderBottom: '1px solid var(--line-soft)' }}>
        <h2 className="panel-title" style={{ flex: 1 }}>
          Game rules <span className="key" style={{ fontSize: 12 }}>minecraft:gamerules</span>
        </h2>
        <input type="search" className="in" aria-label="Filter game rules" placeholder="Filter rules" value={query} onChange={(e) => setQuery(e.target.value)} style={{ width: 260 }} />
      </div>
      <ul className="list rules" style={{ padding: '0 20px' }}>
        {visible.map((r) => (
          <li key={r.key}>
            <div style={{ flex: 1, minWidth: 0 }} className="mono">
              <span style={{ fontSize: 13, fontWeight: 500, overflowWrap: 'anywhere' }}>{r.key.replace(/^minecraft:/, '')}</span>
            </div>
            {r.type === 'boolean' ? (
              <input type="checkbox" className="sw" aria-label={r.key} checked={r.value === true} disabled={pending.has(r.key)} onChange={(e) => void update(r.key, e.target.checked)} />
            ) : (
              <IntRule key={`${r.key}=${String(r.value)}`} rule={r} disabled={pending.has(r.key)} onSave={(v) => update(r.key, v)} />
            )}
          </li>
        ))}
      </ul>
      {visible.length === 0 && <p className="empty">No rules match.</p>}
    </section>
  );
}

/** Number input that saves on Enter or when it loses focus. A blank or invalid entry goes back to the current value. */
export function IntRule({ rule, disabled, onSave }: { rule: GameRule; disabled: boolean; onSave: (v: number) => Promise<boolean> }) {
  const [text, setText] = useState(String(rule.value));
  const saving = useRef(false);
  const commit = async () => {
    if (saving.current) return; // Enter, then blur: one save
    const trimmed = text.trim();
    const n = Number(trimmed);
    if (trimmed === '' || !Number.isSafeInteger(n)) {
      setText(String(rule.value));
      return;
    }
    if (n === rule.value) return;
    saving.current = true;
    const ok = await onSave(n);
    saving.current = false;
    // On success the parent re-renders this rule with the new value; on failure show the confirmed one again.
    if (!ok) setText(String(rule.value));
  };
  return (
    <input
      type="number"
      className="in"
      aria-label={rule.key}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => e.key === 'Enter' && void commit()}
      style={{ width: 120 }}
    />
  );
}
