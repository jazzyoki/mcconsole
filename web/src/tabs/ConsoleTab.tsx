import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import type { ServerSummary } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { clock } from '../format';
import { useServerEvents } from '../live';
import { useToast } from '../toast';

const DEFAULT_SAVED = ['list', 'weather clear', 'time set day', 'save-all'];
const HISTORY_MAX = 50;

/** Saved commands from browser storage. Storage can be blocked or hold anything: fall back to the defaults. */
export function loadSaved(id: string): string[] {
  try {
    const raw = localStorage.getItem(`mcc:saved:${id}`);
    if (!raw) return DEFAULT_SAVED;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((c) => typeof c === 'string') ? parsed.slice(0, 100) : DEFAULT_SAVED;
  } catch {
    return DEFAULT_SAVED;
  }
}

/** Stores the saved commands; false if the browser refuses (blocked storage, full quota). */
function storeSaved(id: string, saved: string[]): boolean {
  try {
    localStorage.setItem(`mcc:saved:${id}`, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

export default function ConsoleTab({ server }: { server: ServerSummary }) {
  const notify = useToast();
  const events = useServerEvents(server.id);
  const [clearedAt, setClearedAt] = useState(0);
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyPos, setHistoryPos] = useState(-1);
  const [saved, setSaved] = useState<string[]>(() => loadSaved(server.id));
  const [storageFailed, setStorageFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [overlay, setOverlay] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const rconReady = server.rcon.enabled;
  const online = server.msmp.connected;

  const log = events.filter((e) => e.ts >= clearedAt && e.source !== 'system');

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log.length]);

  useEffect(() => {
    // Without storage the list still works; it just lasts until the page is reloaded.
    setStorageFailed(!storeSaved(server.id, saved));
  }, [saved, server.id]);

  /** Runs a command. `fromInput`: it was typed in the input, which is cleared if it still holds that command. */
  const run = async (cmd: string, fromInput: boolean) => {
    const text = cmd.trim();
    if (!text) return;
    setRunning(true);
    setHistory((h) => [text, ...h.filter((x) => x !== text)].slice(0, HISTORY_MAX));
    setHistoryPos(-1);
    try {
      await api.post(`/servers/${server.id}/rcon`, { command: text });
      // Whatever was typed while the command ran is a new draft: keep it.
      if (fromInput) setCommand((current) => (current === cmd ? '' : current));
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setRunning(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' && history.length) {
      e.preventDefault();
      const pos = Math.min(historyPos + 1, history.length - 1);
      setHistoryPos(pos);
      setCommand(history[pos] ?? '');
    } else if (e.key === 'ArrowDown' && historyPos >= 0) {
      e.preventDefault();
      const pos = historyPos - 1;
      setHistoryPos(pos);
      setCommand(pos >= 0 ? history[pos] ?? '' : '');
    }
  };

  /** Runs an action and says how it went; true if it succeeded. */
  const action = async (key: string, fn: () => Promise<unknown>, done: string): Promise<boolean> => {
    setBusy(key);
    try {
      await fn();
      notify(done);
      return true;
    } catch (err) {
      notify(errorText(err), 'error');
      return false;
    } finally {
      setBusy(null);
    }
  };

  const broadcast = async (e: FormEvent) => {
    e.preventDefault();
    const sent = message;
    // A failed send keeps the message for another try; an edit made meanwhile is kept too.
    if (await action('broadcast', () => api.post(`/servers/${server.id}/message`, { message: sent, overlay }), 'Message sent')) {
      setMessage((current) => (current === sent ? '' : current));
    }
  };

  const stop = () => {
    if (!window.confirm(`Stop ${server.name}? Players will be disconnected.`)) return;
    void action('stop', () => api.post(`/servers/${server.id}/stop`), `${server.name} is stopping`);
  };

  const kickAll = () => {
    if (!server.players.length || !window.confirm(`Kick all ${server.players.length} players?`)) return;
    void action('kick', () => api.post(`/servers/${server.id}/players/kick`, { players: server.players.map((p) => ({ name: p.name, id: p.id })) }), 'Kicked everyone');
  };

  const rconBadge = !rconReady
    ? { color: 'var(--gray)', text: 'RCON off' }
    : server.rcon.connected
      ? { color: 'var(--green)', text: 'RCON connected' }
      : { color: 'var(--red)', text: `RCON: ${server.rcon.error ?? 'not connected'}` };

  return (
    <div className="stack">
      <section className="console">
        <div className="console-head">
          <h2 style={{ flex: 1, fontSize: 16, fontWeight: 600 }}>Console</h2>
          <span className="badge" style={{ '--c': rconBadge.color } as CSSProperties}>
            <span className="dot" />
            {rconBadge.text}
          </span>
          <span className="badge" style={{ '--c': online ? 'var(--blue)' : 'var(--red)' } as CSSProperties}>
            <span className="dot" />
            MSMP events
          </span>
          <button type="button" className="btn small" onClick={() => setClearedAt(Date.now())}>
            Clear
          </button>
        </div>
        <div ref={logRef} className="console-log" role="log" aria-label="Console output">
          {log.length === 0 && <div className="muted">No output yet.{rconReady ? ' Run a command below.' : ''}</div>}
          {log.map((e) => (
            <div key={e.id}>
              <div>
                <span className="ts">{clock(e.ts, true)}</span> <span style={{ color: e.source === 'rcon' ? 'var(--green)' : 'var(--blue)' }}>{e.source.toUpperCase()}</span>{' '}
                <span style={{ color: e.source === 'rcon' ? 'var(--text)' : undefined }}>{e.text}</span>
              </div>
              {e.detail ? <div className="out">{e.detail}</div> : null}
            </div>
          ))}
        </div>
        {rconReady ? (
          <>
            <form
              className="console-input"
              onSubmit={(e) => {
                e.preventDefault();
                void run(command, true);
              }}
            >
              <span aria-hidden="true" className="mono" style={{ alignSelf: 'center', color: 'var(--green)' }}>
                &gt;
              </span>
              <input
                className="in"
                aria-label="Server command"
                placeholder="Type a command, e.g. weather clear (↑ for history)"
                value={command}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setCommand(e.target.value)}
                onKeyDown={onKeyDown}
              />
              <button type="submit" className="btn primary" disabled={running || !command.trim()}>
                {running ? 'Running…' : 'Run'}
              </button>
            </form>
            <div className="saved">
              <span className="muted" style={{ fontSize: 12 }}>
                Saved
              </span>
              {saved.map((c) => (
                <span key={c} style={{ display: 'inline-flex' }}>
                  <button type="button" className="btn" disabled={running} onClick={() => void run(c, false)} title={`Run "${c}"`}>
                    {c}
                  </button>
                  <button type="button" className="btn remove" aria-label={`Remove saved command ${c}`} onClick={() => setSaved((s) => s.filter((x) => x !== c))}>
                    ×
                  </button>
                </span>
              ))}
              <button type="button" className="btn subtle" style={{ fontFamily: 'var(--sans)' }} disabled={!command.trim() || saved.includes(command.trim())} onClick={() => setSaved((s) => [...s, command.trim()])}>
                + Save current
              </button>
              {storageFailed && (
                <span className="muted" role="status" style={{ fontSize: 12 }}>
                  This browser doesn't let MC Console store them: saved commands last until you reload.
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="console-input muted" style={{ fontSize: 13 }}>
            Free-form commands need RCON. Turn it on in the connection settings (gear icon above).
          </div>
        )}
      </section>

      <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))' }}>
        <form className="panel stack" style={{ gap: 14 }} onSubmit={(e) => void broadcast(e)}>
          <div>
            <h2 className="panel-title">Broadcast message</h2>
            <div className="key" style={{ marginTop: 2 }}>
              minecraft:server/system_message
            </div>
          </div>
          <div>
            <label className="lbl" htmlFor="msg">
              Message to all players
            </label>
            <textarea id="msg" className="in" rows={3} maxLength={512} placeholder="Server restarts in 10 minutes. Find a safe spot!" value={message} onChange={(e) => setMessage(e.target.value)} />
          </div>
          <label className="toggle-row">
            <span>Show above the hotbar (overlay)</span>
            <input type="checkbox" className="sw" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
          </label>
          <button type="submit" className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!online || !message.trim() || busy !== null}>
            {busy === 'broadcast' ? 'Sending…' : `Send to ${server.players.length} player${server.players.length === 1 ? '' : 's'}`}
          </button>
        </form>

        <section className="panel">
          <h2 className="panel-title" style={{ marginBottom: 8 }}>
            Quick actions
          </h2>
          <ul className="list">
            <QuickAction title="Save world" method="minecraft:server/save" disabled={!online || busy !== null} onRun={() => void action('save', () => api.post(`/servers/${server.id}/save`, { flush: false }), 'Saving the world…')} />
            <QuickAction title="Save & flush to disk" method="minecraft:server/save · flush: true" disabled={!online || busy !== null} onRun={() => void action('flush', () => api.post(`/servers/${server.id}/save`, { flush: true }), 'Saved and flushed')} />
            <QuickAction title="Kick all players" method="minecraft:players/kick" tone="warn" disabled={!online || busy !== null || server.players.length === 0} onRun={kickAll} />
            <QuickAction title="Stop server" method="minecraft:server/stop" tone="danger" label="Stop…" disabled={!online || busy !== null} onRun={stop} />
          </ul>
        </section>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Console commands go over RCON and run as the server console, with full permissions. Everything else on this page uses MSMP.
      </p>
    </div>
  );
}

function QuickAction({ title, method, onRun, disabled, tone, label = 'Run' }: { title: string; method: string; onRun: () => void; disabled: boolean; tone?: 'warn' | 'danger'; label?: string }) {
  // The accessible name says which action (several buttons read "Run") and starts with the visible label.
  const verb = label.replace(/…$/, '');
  const name = title.toLowerCase().startsWith(verb.toLowerCase()) ? title : `${verb}: ${title}`;
  return (
    <li>
      <div style={{ flex: 1 }}>
        <div style={{ fontWeight: 500 }}>{title}</div>
        <div className="key">{method}</div>
      </div>
      <button type="button" className={`btn ${tone ?? ''}`} aria-label={name} disabled={disabled} onClick={onRun}>
        {label}
      </button>
    </li>
  );
}
