import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api';
import { Logo } from '../components/Icons';

export default function Login({ onLogin }: { onLogin: (username: string) => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const me = await api.post<{ username: string }>('/auth/login', { username, password });
      onLogin(me.username);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="panel" onSubmit={submit} style={{ padding: 32 }}>
        <div className="brand" style={{ fontSize: 22 }}>
          <Logo />
          MC Console
        </div>
        <p className="sub" style={{ marginTop: -4 }}>
          Log in to manage your servers.
        </p>
        <div>
          <label className="lbl" htmlFor="user">
            Username
          </label>
          <input id="user" className="in" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div>
          <label className="lbl" htmlFor="pass">
            Password
          </label>
          <input id="pass" className="in" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && (
          <div className="alert error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="btn primary" disabled={busy || !password}>
          {busy ? 'Logging in…' : 'Log in'}
        </button>
      </form>
    </main>
  );
}
