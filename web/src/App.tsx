import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, ApiError, errorText, LOGOUT_EVENT } from './api';
import { LiveProvider } from './live';
import Login from './pages/Login';
import Overview from './pages/Overview';
import ServerDetail from './pages/ServerDetail';

type AuthState =
  | { status: 'loading' }
  | { status: 'anon' }
  | { status: 'authed'; username: string }
  /** The logout request failed: the session may still be valid, so nothing of the console is shown. */
  | { status: 'logout_failed'; reason: string };

export default function App() {
  const [auth, setAuth] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    api
      .get<{ username: string }>('/auth/me')
      .then((me) => setAuth({ status: 'authed', username: me.username }))
      .catch(() => setAuth({ status: 'anon' }));
    const onLogout = () => setAuth({ status: 'anon' });
    window.addEventListener(LOGOUT_EVENT, onLogout);
    return () => window.removeEventListener(LOGOUT_EVENT, onLogout);
  }, []);

  // Only a logout the server confirmed counts. If the request fails (network, server error), the HttpOnly
  // cookie may still be valid: say so, hide the console, and offer to try again.
  const logout = async () => {
    try {
      await api.post('/auth/logout');
      setAuth({ status: 'anon' });
    } catch (err) {
      // 401: the server no longer knows the session, which is what logging out is for.
      if (err instanceof ApiError && err.status === 401) setAuth({ status: 'anon' });
      else setAuth({ status: 'logout_failed', reason: errorText(err) });
    }
  };

  if (auth.status === 'loading') return null;
  if (auth.status === 'anon') return <Login onLogin={(username) => setAuth({ status: 'authed', username })} />;
  if (auth.status === 'logout_failed') return <LogoutFailed reason={auth.reason} onRetry={() => void logout()} />;

  return (
    <LiveProvider>
      <Routes>
        <Route path="/" element={<Overview onLogout={logout} />} />
        <Route path="/servers/:id" element={<ServerDetail onLogout={logout} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </LiveProvider>
  );
}

function LogoutFailed({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <main className="login">
      <div className="panel" role="alert" style={{ maxWidth: 420, display: 'grid', gap: 12, padding: 32 }}>
        <h1 className="dialog-title">Logout didn't finish</h1>
        <p className="sub" style={{ lineHeight: 1.5 }}>
          MC Console couldn't reach the server to end your session ({reason}). Until it does, this browser may still be logged in: reloading the page would open the console again.
        </p>
        <div>
          <button type="button" className="btn primary" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    </main>
  );
}
