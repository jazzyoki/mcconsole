import { useState, type FormEvent, type ReactNode } from 'react';
import type { AccessListName, AccessLists, ServerSummary } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { dateTime } from '../format';
import { useToast } from '../toast';
import { useLoad } from '../useLoad';

interface Entry {
  key: string;
  title: string;
  meta: string;
  remove: { list: AccessListName; body: Record<string, unknown> };
}

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:]+$/i;

export default function AccessTab({ server }: { server: ServerSummary }) {
  const notify = useToast();
  const lists = useLoad<AccessLists>(server.msmp.connected ? `/servers/${server.id}/access` : null);
  const [busy, setBusy] = useState(false);

  const call = async (list: AccessListName, action: 'add' | 'remove', body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api.post(`/servers/${server.id}/access/${list}/${action}`, body);
      notify(done);
      lists.reload();
      return true;
    } catch (err) {
      notify(errorText(err), 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!server.msmp.connected) return <p className="empty">The server isn't connected.</p>;
  if (lists.error) return <div className="alert error">{lists.error}</div>;
  if (!lists.data) return <p className="empty">Loading…</p>;
  const d = lists.data;

  const name = (p: { name?: string; id?: string }) => p.name ?? p.id ?? '?';
  const expires = (e?: string) => (e ? `until ${dateTime(Date.parse(e))}` : 'permanent');

  const allowlist: Entry[] = d.allowlist.map((p) => ({ key: p.id ?? name(p), title: name(p), meta: p.id ?? '', remove: { list: 'allowlist', body: { name: p.name, id: p.id } } }));
  const operators: Entry[] = d.operators.map((o) => ({
    key: o.player.id ?? name(o.player),
    title: name(o.player),
    meta: `Level ${o.permissionLevel ?? '?'}${o.bypassesPlayerLimit ? ' · bypasses player limit' : ''}`,
    remove: { list: 'operators', body: { name: o.player.name, id: o.player.id } },
  }));
  const bans: Entry[] = [
    ...d.bans.map((b) => ({
      key: `p:${b.player.id ?? name(b.player)}`,
      title: name(b.player),
      meta: ['Player', b.reason ? `“${b.reason}”` : null, expires(b.expires)].filter(Boolean).join(' · '),
      remove: { list: 'bans' as const, body: { name: b.player.name, id: b.player.id } },
    })),
    ...d.ipBans.map((b) => ({
      key: `ip:${b.ip}`,
      title: b.ip,
      meta: ['IP', b.reason ? `“${b.reason}”` : null, expires(b.expires)].filter(Boolean).join(' · '),
      remove: { list: 'ip_bans' as const, body: { ip: b.ip } },
    })),
  ];

  return (
    <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
      <AccessCard
        title="Allowlist"
        method="minecraft:allowlist"
        entries={allowlist}
        busy={busy}
        onRemove={(e) => void call(e.remove.list, 'remove', e.remove.body, `Removed ${e.title} from the allowlist`)}
        form={(done) => <NameForm label="Add player to allowlist" busy={busy} onSubmit={async (n) => (await call('allowlist', 'add', { name: n }, `Added ${n} to the allowlist`)) && done()} />}
      />
      <AccessCard
        title="Operators"
        method="minecraft:operators"
        entries={operators}
        busy={busy}
        onRemove={(e) => void call(e.remove.list, 'remove', e.remove.body, `${e.title} is no longer an operator`)}
        form={(done) => <OperatorForm busy={busy} onSubmit={async (n, level) => (await call('operators', 'add', { name: n, permissionLevel: level }, `${n} is now an operator`)) && done()} />}
      />
      <AccessCard
        title="Bans"
        method="minecraft:bans · minecraft:ip_bans"
        entries={bans}
        busy={busy}
        onRemove={(e) => void call(e.remove.list, 'remove', e.remove.body, `Unbanned ${e.title}`)}
        form={(done) => (
          <BanForm
            busy={busy}
            onSubmit={async (target, reason) => {
              const ok = IP_RE.test(target)
                ? await call('ip_bans', 'add', { ip: target, reason }, `Banned IP ${target}`)
                : await call('bans', 'add', { name: target, reason }, `Banned ${target}`);
              if (ok) done();
            }}
          />
        )}
      />
    </div>
  );
}

function AccessCard({ title, method, entries, busy, onRemove, form }: { title: string; method: string; entries: Entry[]; busy: boolean; onRemove: (e: Entry) => void; form: (done: () => void) => ReactNode }) {
  const [formKey, setFormKey] = useState(0);
  return (
    <section className="panel stack" style={{ gap: 12 }}>
      <div>
        <h2 className="panel-title">
          {title} <span style={{ color: 'var(--faint)', fontWeight: 500 }}>{entries.length}</span>
        </h2>
        <div className="key" style={{ marginTop: 2 }}>
          {method}
        </div>
      </div>
      <div key={formKey}>{form(() => setFormKey((k) => k + 1))}</div>
      {entries.length === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Empty.
        </p>
      ) : (
        <ul className="list">
          {entries.map((e) => (
            <li key={e.key}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{e.title}</div>
                {e.meta && (
                  <div className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                    {e.meta}
                  </div>
                )}
              </div>
              <button type="button" className="btn subtle small" aria-label={`Remove ${e.title}`} disabled={busy} onClick={() => onRemove(e)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function NameForm({ label, busy, onSubmit }: { label: string; busy: boolean; onSubmit: (name: string) => void }) {
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSubmit(name.trim());
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: 8 }}>
      <input className="in" aria-label={label} placeholder="Player name" value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn" disabled={busy || !name.trim()}>
        Add
      </button>
    </form>
  );
}

function OperatorForm({ busy, onSubmit }: { busy: boolean; onSubmit: (name: string, level: number) => void }) {
  const [name, setName] = useState('');
  const [level, setLevel] = useState(4);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onSubmit(name.trim(), level);
  };
  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: 8 }}>
      <input className="in" aria-label="Add operator" placeholder="Player name" value={name} onChange={(e) => setName(e.target.value)} />
      <select className="in" aria-label="Permission level" value={level} onChange={(e) => setLevel(Number(e.target.value))} style={{ width: 80 }}>
        {[1, 2, 3, 4].map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
      <button type="submit" className="btn" disabled={busy || !name.trim()}>
        Add
      </button>
    </form>
  );
}

function BanForm({ busy, onSubmit }: { busy: boolean; onSubmit: (target: string, reason: string) => void }) {
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (target.trim()) onSubmit(target.trim(), reason.trim());
  };
  return (
    <form onSubmit={submit} className="stack" style={{ gap: 8 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <input className="in" aria-label="Ban player or IP" placeholder="Player name or IP" value={target} onChange={(e) => setTarget(e.target.value)} />
        <button type="submit" className="btn" disabled={busy || !target.trim()}>
          Ban
        </button>
      </div>
      <input className="in" aria-label="Reason (optional)" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
    </form>
  );
}
