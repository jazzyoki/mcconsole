import { useState, type CSSProperties } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useLive } from '../live';
import { GearIcon, Logo, PlusIcon } from './Icons';
import SettingsDialog from './SettingsDialog';

export default function Header({ onAddServer, onLogout }: { onAddServer?: () => void; onLogout: () => void }) {
  const { connected } = useLive();
  const [settings, setSettings] = useState(false);
  return (
    <>
      <header className="header">
        <div className="header-inner">
          <Link to="/" className="brand">
            <Logo />
            MC Console
          </Link>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end>
              Servers
            </NavLink>
          </nav>
          <div className="header-right">
            <span className="pill" title={connected ? 'Receiving live updates' : 'Reconnecting to the backend…'}>
              <span className="dot" style={{ '--c': connected ? 'var(--green)' : 'var(--amber)' } as CSSProperties} />
              {connected ? 'Live' : 'Reconnecting…'}
            </span>
            {onAddServer && (
              <button type="button" className="btn primary" onClick={onAddServer}>
                <PlusIcon />
                Add server
              </button>
            )}
            <button type="button" className="btn subtle" aria-haspopup="dialog" onClick={() => setSettings(true)}>
              <GearIcon />
              Settings
            </button>
            <button type="button" className="btn subtle" onClick={onLogout}>
              Log out
            </button>
          </div>
        </div>
      </header>
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
    </>
  );
}
