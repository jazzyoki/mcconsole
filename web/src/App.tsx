import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, LOGOUT_EVENT } from './api';
import { LiveProvider } from './live';
import Login from './pages/Login';
import Overview from './pages/Overview';
import ServerDetail from './pages/ServerDetail';

type AuthState = { status: 'loading' } | { status: 'anon' } | { status: 'authed'; username: string };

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

  if (auth.status === 'loading') return null;
  if (auth.status === 'anon') return <Login onLogin={(username) => setAuth({ status: 'authed', username })} />;

  const logout = async () => {
    await api.post('/auth/logout').catch(() => undefined);
    setAuth({ status: 'anon' });
  };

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
