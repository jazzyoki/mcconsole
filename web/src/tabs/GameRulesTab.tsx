import { useState } from 'react';
import type { GameRule, ServerSummary } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { useToast } from '../toast';
import { useLoad } from '../useLoad';

export default function GameRulesTab({ server }: { server: ServerSummary }) {
  const notify = useToast();
  const rules = useLoad<GameRule[]>(server.msmp.connected ? `/servers/${server.id}/gamerules` : null);
  const [query, setQuery] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  const update = async (key: string, value: boolean | number) => {
    setPending(key);
    try {
      const updated = await api.put<GameRule>(`/servers/${server.id}/gamerules`, { key, value });
      rules.setData((list) => list?.map((r) => (r.key === key ? updated : r)) ?? null);
    } catch (err) {
      notify(errorText(err), 'error');
      rules.reload();
    } finally {
      setPending(null);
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
              <input type="checkbox" className="sw" aria-label={r.key} checked={r.value === true} disabled={pending === r.key} onChange={(e) => void update(r.key, e.target.checked)} />
            ) : (
              <IntRule key={`${r.key}=${String(r.value)}`} rule={r} disabled={pending === r.key} onSave={(v) => void update(r.key, v)} />
            )}
          </li>
        ))}
      </ul>
      {visible.length === 0 && <p className="empty">No rules match.</p>}
    </section>
  );
}

/** Number input that saves on Enter or when it loses focus. */
function IntRule({ rule, disabled, onSave }: { rule: GameRule; disabled: boolean; onSave: (v: number) => void }) {
  const [text, setText] = useState(String(rule.value));
  const commit = () => {
    const n = Number(text);
    if (!Number.isInteger(n)) setText(String(rule.value));
    else if (n !== rule.value) onSave(n);
  };
  return (
    <input
      type="number"
      className="in"
      aria-label={rule.key}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      style={{ width: 120 }}
    />
  );
}
