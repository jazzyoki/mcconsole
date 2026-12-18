import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ConnectionTestResult, ServerConfigInput, ServerConfigView } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { CheckIcon } from './Icons';

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Random letters and digits, without modulo bias (bytes >= 248 are re-rolled). */
function randomString(length: number): string {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < 248 && out.length < length) out += ALNUM[b % 62];
    }
  }
  return out;
}

const FOCUSABLE = 'input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function focusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

interface Props {
  /** Present when editing an existing server. */
  existing?: ServerConfigView;
  onClose: () => void;
  onSaved: (id: string) => void;
  onDeleted?: () => void;
}

export default function ServerDialog({ existing, onClose, onSaved, onDeleted }: Props) {
  const editing = !!existing;
  const [form, setForm] = useState<ServerConfigInput>({
    name: existing?.name ?? '',
    host: existing?.host ?? '',
    msmpPort: existing?.msmpPort ?? 25585,
    msmpSecret: '',
    msmpTls: existing?.msmpTls ?? false,
    msmpTlsInsecure: existing?.msmpTlsInsecure ?? false,
    msmpTlsFingerprint: existing?.msmpTlsFingerprint ?? '',
    rconEnabled: existing?.rconEnabled ?? true,
    rconPort: existing?.rconPort ?? 25575,
    rconPassword: '',
  });
  const [showSecret, setShowSecret] = useState(false);
  const [test, setTest] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | 'delete' | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  // Parents pass a new onClose on every render (live updates re-render them often): keep the latest in a ref,
  // so the effect below runs once and never moves the focus while someone is typing.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  /** Bumped on every edit: a test result belongs to the form as it was when the test started. */
  const revision = useRef(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.querySelector<HTMLInputElement>('input')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    // A modal keeps the keyboard focus inside: focus that lands outside goes back to the dialog.
    const onFocusIn = (e: FocusEvent) => {
      if (dialog && e.target instanceof Node && !dialog.contains(e.target)) focusable(dialog)[0]?.focus();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
      previous?.focus?.();
    };
  }, []);

  /** Tab and Shift+Tab wrap around inside the dialog. */
  const trapTab = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const items = focusable(dialogRef.current);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const set = <K extends keyof ServerConfigInput>(key: K, value: ServerConfigInput[K]) => {
    revision.current++;
    setForm((f) => ({ ...f, [key]: value }));
    setTest(null);
  };

  const payload = () => ({ ...form, msmpPort: Number(form.msmpPort), rconPort: Number(form.rconPort) });

  const runTest = async () => {
    const started = revision.current;
    setBusy('test');
    setError(null);
    setTest(null);
    try {
      const result = await api.post<ConnectionTestResult>('/servers/test', { ...payload(), id: existing?.id });
      // Fields changed while the test ran: this result is about values that are no longer in the form.
      if (revision.current === started) setTest(result);
    } catch (err) {
      if (revision.current === started) setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setError(null);
    try {
      const saved = editing ? await api.put<ServerConfigView>(`/servers/${existing.id}`, payload()) : await api.post<ServerConfigView>('/servers', payload());
      onSaved(saved.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!existing || !window.confirm(`Remove ${existing.name} from MC Console? The Minecraft server itself is not touched.`)) return;
    setBusy('delete');
    try {
      await api.del(`/servers/${existing.id}`);
      onDeleted?.();
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  };

  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(form.host.trim());
  const pinned = form.msmpTls && !!form.msmpTlsFingerprint?.trim();
  // The backend reuses a saved secret only while host and port stay the same and the TLS check is the same or
  // stricter (see trustKept in server/src/store.ts).
  const msmpMoved =
    editing &&
    (form.host.trim().toLowerCase() !== existing.host.toLowerCase() ||
      Number(form.msmpPort) !== existing.msmpPort ||
      !trustKept(trustOf(existing.msmpTls, existing.msmpTlsInsecure, existing.msmpTlsFingerprint), trustOf(form.msmpTls, form.msmpTlsInsecure, form.msmpTlsFingerprint)));
  const rconMoved = editing && (form.host.trim().toLowerCase() !== existing.host.toLowerCase() || Number(form.rconPort) !== existing.rconPort);
  const secretPlaceholder =
    editing && existing.hasMsmpSecret ? (msmpMoved ? 'Enter the secret again for the new address' : 'Leave empty to keep the saved secret') : '40 letters and digits';
  const rconPlaceholder =
    editing && existing.hasRconPassword ? (rconMoved ? 'Enter the password again for the new address' : 'Leave empty to keep the saved password') : 'RCON password';

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form ref={dialogRef} className="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title" onSubmit={save} onKeyDown={trapTab}>
        <div>
          <h1 id="dlg-title" className="dialog-title">
            {editing ? `Connection: ${existing.name}` : 'Add a server'}
          </h1>
          <p className="sub" style={{ lineHeight: 1.5 }}>
            Management runs over MSMP, console commands over RCON. The host only needs to be reachable from the machine MC Console runs on.
          </p>
        </div>

        <div>
          <label className="lbl" htmlFor="name">
            Display name
          </label>
          <input id="name" className="in" required maxLength={64} value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Survival" />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '3fr 1fr', gap: 12, alignItems: 'end' }}>
          <div>
            <label className="lbl" htmlFor="host">
              Host: Tailscale IP or MagicDNS name
            </label>
            <input id="host" className="in mono" required value={form.host} onChange={(e) => set('host', e.target.value)} placeholder="100.64.0.12" style={{ fontSize: 13 }} />
          </div>
          <div>
            <label className="lbl" htmlFor="port">
              MSMP port
            </label>
            <input id="port" className="in mono" type="number" min={1} max={65535} required value={form.msmpPort} onChange={(e) => set('msmpPort', Number(e.target.value))} style={{ fontSize: 13 }} />
          </div>
        </div>

        <div>
          <label className="lbl" htmlFor="secret">
            MSMP secret <span className="key">management-server-secret</span>
          </label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id="secret"
              className="in mono"
              type={showSecret ? 'text' : 'password'}
              autoComplete="off"
              required={!editing}
              value={form.msmpSecret}
              placeholder={secretPlaceholder}
              onChange={(e) => set('msmpSecret', e.target.value)}
            />
            <button type="button" className="btn" onClick={() => setShowSecret((v) => !v)}>
              {showSecret ? 'Hide' : 'Show'}
            </button>
            <button type="button" className="btn" onClick={() => { set('msmpSecret', randomString(40)); setShowSecret(true); }}>
              Generate
            </button>
          </div>
          <div className="hint">Secrets and passwords stay on the MC Console backend and never reach the browser again.</div>
        </div>

        <label className="toggle-row">
          <span>
            Use TLS (wss://)
            <small>Must match management-server-tls-enabled. Inside a tailnet, WireGuard already encrypts the traffic.</small>
          </span>
          <input type="checkbox" className="sw" checked={form.msmpTls} onChange={(e) => set('msmpTls', e.target.checked)} />
        </label>
        {form.msmpTls && (
          <>
            <div>
              <label className="lbl" htmlFor="fingerprint">
                Trusted certificate <span className="key">SHA-256 fingerprint</span>
              </label>
              <input
                id="fingerprint"
                className="in mono"
                autoComplete="off"
                spellCheck={false}
                value={form.msmpTlsFingerprint}
                placeholder="AB:CD:EF:… (for a self-signed certificate)"
                onChange={(e) => set('msmpTlsFingerprint', e.target.value)}
                style={{ fontSize: 12 }}
              />
              <div className="hint">
                MSMP certificates are usually self-signed. MC Console then trusts exactly the certificate with this fingerprint. Leave it empty if a CA this machine trusts signed the certificate. <em>Test connection</em> shows the server's fingerprint.
              </div>
            </div>
            <label className="toggle-row">
              <span>
                Skip the certificate check
                <small>Not recommended: MC Console then sends the MSMP secret to any server that answers at this address.</small>
              </span>
              <input type="checkbox" className="sw" checked={form.msmpTlsInsecure && !pinned} disabled={pinned} onChange={(e) => set('msmpTlsInsecure', e.target.checked)} />
            </label>
          </>
        )}

        <div className="subcard">
          <label className="toggle-row">
            <span>
              <strong style={{ fontWeight: 500 }}>RCON for the console</strong>
              <small>Runs free-form commands in the Console tab</small>
            </span>
            <input type="checkbox" className="sw" checked={form.rconEnabled} onChange={(e) => set('rconEnabled', e.target.checked)} />
          </label>
          {form.rconEnabled && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 12, alignItems: 'end' }}>
                <div>
                  <label className="lbl" htmlFor="rport">
                    RCON port
                  </label>
                  <input id="rport" className="in mono" type="number" min={1} max={65535} value={form.rconPort} onChange={(e) => set('rconPort', Number(e.target.value))} style={{ fontSize: 13 }} />
                </div>
                <div>
                  <label className="lbl" htmlFor="rpass">
                    RCON password
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input id="rpass" className="in mono" type={showSecret ? 'text' : 'password'} autoComplete="off" value={form.rconPassword} placeholder={rconPlaceholder} onChange={(e) => set('rconPassword', e.target.value)} />
                    <button type="button" className="btn" onClick={() => { set('rconPassword', randomString(24)); setShowSecret(true); }}>
                      Generate
                    </button>
                  </div>
                </div>
              </div>
              <div className="hint" style={{ marginTop: 0 }}>
                RCON itself isn't encrypted. Inside your tailnet, WireGuard encrypts it, so never forward the RCON port to the internet.
              </div>
            </>
          )}
        </div>

        {test && <TestResult result={test} onTrust={(fingerprint) => set('msmpTlsFingerprint', fingerprint)} />}
        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}

        <div>
          <div className="lbl">
            On the server: <span className="mono" style={{ fontSize: 12 }}>server.properties</span>
          </div>
          <pre className="snippet">
            <span className="c"># Minecraft 1.21.9+. Bind MSMP to the tailnet IP only.</span>
            {'\n'}management-server-enabled=<span className="v">true</span>
            {'\n'}management-server-host=<span className="v">{isIp ? form.host.trim() : '<tailnet IP of the server>'}</span>
            {'\n'}management-server-port=<span className="v">{form.msmpPort || '<port>'}</span>
            {'\n'}management-server-secret=<span className="v">{showSecret && form.msmpSecret ? form.msmpSecret : '<the secret above>'}</span>
            {'\n'}management-server-tls-enabled=<span className="v">{String(form.msmpTls)}</span>
            {form.rconEnabled && (
              <>
                {'\n'}
                <span className="c"># RCON for console commands</span>
                {'\n'}enable-rcon=<span className="v">true</span>
                {'\n'}rcon.port=<span className="v">{form.rconPort || '<port>'}</span>
                {'\n'}rcon.password=<span className="v">{showSecret && form.rconPassword ? form.rconPassword : '<the password above>'}</span>
              </>
            )}
          </pre>
          <div className="hint">Restart the Minecraft server after changing these.</div>
        </div>

        <div className="dialog-actions">
          {editing && (
            <button type="button" className="btn danger" style={{ marginRight: 'auto' }} onClick={() => void remove()} disabled={busy !== null}>
              Remove server
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={() => void runTest()} disabled={busy !== null || !form.host}>
            {busy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="submit" className="btn primary" disabled={busy !== null}>
            {busy === 'save' ? 'Saving…' : editing ? 'Save' : 'Add server'}
          </button>
        </div>
      </form>
    </div>
  );
}

/** The TLS trust setting, as the backend compares it. */
function trustOf(tls: boolean, insecure: boolean, fingerprint: string | null | undefined): string {
  const pin = (fingerprint ?? '').replace(/[\s:]/g, '').toUpperCase();
  if (!tls) return 'plain';
  if (pin) return `pin:${pin}`;
  return insecure ? 'insecure' : 'verify';
}

function trustKept(before: string, after: string): boolean {
  return before === after || before === 'plain' || (before === 'insecure' && after !== 'plain');
}

function TestResult({ result, onTrust }: { result: ConnectionTestResult; onTrust: (fingerprint: string) => void }) {
  const ok = result.msmp.ok && (result.rcon.ok || result.rcon.skipped);
  const cert = result.msmp.certificate;
  return (
    <div role="status" className={`alert ${ok ? 'ok' : 'error'}`} style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
      {ok && <CheckIcon />}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div>
          <strong>MSMP:</strong>{' '}
          {result.msmp.ok
            ? `connected in ${result.msmp.pingMs} ms · ${result.msmp.version ?? 'unknown version'} · ${result.msmp.players ?? 0}${result.msmp.maxPlayers ? ` / ${result.msmp.maxPlayers}` : ''} players`
            : result.msmp.error}
        </div>
        {cert && (
          <div>
            Certificate fingerprint (SHA-256):
            <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all', margin: '4px 0' }}>{cert.fingerprint}</div>
            Compare it with the server's certificate (see the README) before you trust it.{' '}
            <button type="button" className="btn" onClick={() => onTrust(cert.fingerprint)}>
              Trust this certificate
            </button>
          </div>
        )}
        <div>
          <strong>RCON:</strong> {result.rcon.skipped ? 'off' : result.rcon.ok ? `connected in ${result.rcon.pingMs} ms` : result.rcon.error}
        </div>
      </div>
    </div>
  );
}
