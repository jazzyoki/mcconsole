import { useEffect, useState } from 'react';
import type { ServerSummary, SettingValue, Settings } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { useToast } from '../toast';
import { useLoad } from '../useLoad';

type Field =
  | { key: string; label: string; type: 'text' }
  | { key: string; label: string; type: 'int'; min?: number; max?: number }
  | { key: string; label: string; type: 'range'; min: number; max: number; unit: string }
  | { key: string; label: string; type: 'bool' }
  | { key: string; label: string; type: 'select'; options: [string, string][] };

const GROUPS: { title: string; fields: Field[] }[] = [
  {
    title: 'General',
    fields: [
      { key: 'motd', label: 'Message of the day', type: 'text' },
      { key: 'max_players', label: 'Max players', type: 'int', min: 0 },
      { key: 'difficulty', label: 'Difficulty', type: 'select', options: [['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']] },
      { key: 'game_mode', label: 'Default game mode', type: 'select', options: [['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure'], ['spectator', 'Spectator']] },
      { key: 'force_game_mode', label: 'Force game mode', type: 'bool' },
      { key: 'allow_flight', label: 'Allow flight', type: 'bool' },
    ],
  },
  {
    title: 'World & performance',
    fields: [
      { key: 'view_distance', label: 'View distance', type: 'range', min: 2, max: 32, unit: 'chunks' },
      { key: 'simulation_distance', label: 'Simulation distance', type: 'range', min: 2, max: 32, unit: 'chunks' },
      { key: 'spawn_protection_radius', label: 'Spawn protection', type: 'int', min: 0 },
      { key: 'pause_when_empty_seconds', label: 'Pause when empty (s)', type: 'int', min: 0 },
      { key: 'entity_broadcast_range', label: 'Entity broadcast range (%)', type: 'int', min: 10, max: 1000 },
      { key: 'autosave', label: 'Autosave', type: 'bool' },
    ],
  },
  {
    title: 'Players & status',
    fields: [
      { key: 'player_idle_timeout', label: 'Idle kick (min)', type: 'int', min: 0 },
      { key: 'operator_user_permission_level', label: 'Op level', type: 'select', options: [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']] },
      { key: 'use_allowlist', label: 'Use allowlist', type: 'bool' },
      { key: 'enforce_allowlist', label: 'Enforce allowlist', type: 'bool' },
      { key: 'hide_online_players', label: 'Hide online players', type: 'bool' },
      { key: 'status_replies', label: 'Answer server list pings', type: 'bool' },
      { key: 'accept_transfers', label: 'Accept transfers', type: 'bool' },
      { key: 'status_heartbeat_interval', label: 'MSMP heartbeat (s, 0 = off)', type: 'int', min: 0 },
    ],
  },
];

export default function SettingsTab({ server }: { server: ServerSummary }) {
  const notify = useToast();
  const loaded = useLoad<{ settings: Settings; unavailable: string[] }>(server.msmp.connected ? `/servers/${server.id}/settings` : null);
  const [draft, setDraft] = useState<Settings>({});
  const [saving, setSaving] = useState(false);
  const original = loaded.data?.settings ?? {};

  useEffect(() => {
    if (loaded.data) setDraft(loaded.data.settings);
  }, [loaded.data]);

  const changed = Object.keys(draft).filter((k) => draft[k] !== original[k]);
  const set = (key: string, value: SettingValue) => setDraft((d) => ({ ...d, [key]: value }));

  const apply = async () => {
    setSaving(true);
    try {
      const body = Object.fromEntries(changed.map((k) => [k, draft[k]]));
      const res = await api.put<{ settings: Settings }>(`/servers/${server.id}/settings`, body);
      loaded.setData({ settings: { ...original, ...res.settings }, unavailable: loaded.data?.unavailable ?? [] });
      notify(`${changed.length} setting${changed.length === 1 ? '' : 's'} applied`);
    } catch (err) {
      notify(errorText(err), 'error');
      loaded.reload();
    } finally {
      setSaving(false);
    }
  };

  if (!server.msmp.connected) return <p className="empty">The server isn't connected.</p>;
  if (loaded.error) return <div className="alert error">{loaded.error}</div>;
  if (!loaded.data) return <p className="empty">Loading settings…</p>;
  const unavailable = new Set(loaded.data.unavailable);

  return (
    <div className="stack">
      <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
        {GROUPS.map((g) => (
          <section key={g.title} className="panel stack">
            <h2 className="panel-title">{g.title}</h2>
            {g.fields.map((f) => (
              <SettingField key={f.key} field={f} value={draft[f.key]} disabled={unavailable.has(f.key) || saving} onChange={(v) => set(f.key, v)} />
            ))}
          </section>
        ))}
      </div>
      <div className="savebar">
        <span style={{ flex: '1 1 320px', fontSize: 13, color: 'var(--text-2)' }}>
          <strong style={{ color: 'var(--text)' }}>{changed.length === 0 ? 'No unsaved changes.' : `${changed.length} unsaved change${changed.length === 1 ? '' : 's'}.`}</strong> Changes apply live via{' '}
          <span className="key" style={{ fontSize: 12 }}>
            minecraft:serversettings/*
          </span>
          , no restart needed.
        </span>
        <button type="button" className="btn" disabled={changed.length === 0 || saving} onClick={() => setDraft(original)}>
          Discard
        </button>
        <button type="button" className="btn primary" disabled={changed.length === 0 || saving} onClick={() => void apply()}>
          {saving ? 'Applying…' : 'Apply changes'}
        </button>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Seed, level type, ports and other <span className="key" style={{ fontSize: 12 }}>server.properties</span> keys can't be changed over MSMP. Edit the file on the host and
        restart the server.
      </p>
    </div>
  );
}

function SettingField({ field: f, value, disabled, onChange }: { field: Field; value: SettingValue | undefined; disabled: boolean; onChange: (v: SettingValue) => void }) {
  const id = `set-${f.key}`;
  const label = (
    <>
      {f.label} <span className="key">{f.key}</span>
    </>
  );
  if (value === undefined) {
    return (
      <div>
        <span className="lbl">{label}</span>
        <span className="muted" style={{ fontSize: 12 }}>
          Not available on this server version
        </span>
      </div>
    );
  }
  switch (f.type) {
    case 'bool':
      return (
        <label className="toggle-row">
          <span>{label}</span>
          <input type="checkbox" className="sw" checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        </label>
      );
    case 'text':
      return (
        <div>
          <label className="lbl" htmlFor={id}>
            {label}
          </label>
          <input id={id} className="in" value={String(value)} maxLength={256} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
        </div>
      );
    case 'int':
      return (
        <div>
          <label className="lbl" htmlFor={id}>
            {label}
          </label>
          <input id={id} className="in" type="number" min={f.min} max={f.max} value={Number(value)} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />
        </div>
      );
    case 'range':
      return (
        <div>
          <label className="lbl" htmlFor={id}>
            {f.label}: {Number(value)} {f.unit} <span className="key">{f.key}</span>
          </label>
          <input id={id} type="range" min={f.min} max={f.max} value={Number(value)} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} style={{ width: '100%', accentColor: 'var(--green)' }} />
        </div>
      );
    case 'select': {
      const numeric = typeof value === 'number';
      return (
        <div>
          <label className="lbl" htmlFor={id}>
            {label}
          </label>
          <select id={id} className="in" value={String(value)} disabled={disabled} onChange={(e) => onChange(numeric ? Number(e.target.value) : e.target.value)}>
            {f.options.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
      );
    }
  }
}
