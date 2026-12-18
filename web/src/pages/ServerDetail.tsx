import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { ServerConfigView } from '@mcconsole/shared';
import { api, errorText } from '../api';
import Header from '../components/Header';
import { BroadcastIcon, GearIcon, SaveIcon, StopIcon } from '../components/Icons';
import ServerDialog from '../components/ServerDialog';
import { TabList, tabId } from '../components/TabList';
import StatusChip from '../components/StatusChip';
import { useLive } from '../live';
import AccessTab from '../tabs/AccessTab';
import ConsoleTab from '../tabs/ConsoleTab';
import GameRulesTab from '../tabs/GameRulesTab';
import OverviewTab from '../tabs/OverviewTab';
import PlayersTab from '../tabs/PlayersTab';
import SettingsTab from '../tabs/SettingsTab';
import { useToast } from '../toast';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'players', label: 'Players' },
  { id: 'settings', label: 'Settings' },
  { id: 'rules', label: 'Game rules' },
  { id: 'access', label: 'Access' },
  { id: 'console', label: 'Console' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export default function ServerDetail({ onLogout }: { onLogout: () => void }) {
  const { id = '' } = useParams();
  const { servers, loaded } = useLive();
  const server = servers[id];
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get('tab'))?.id ?? 'overview') as TabId;
  const setTab = (t: TabId) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true });
  const [editing, setEditing] = useState<ServerConfigView | null>(null);
  const [busy, setBusy] = useState<'save' | 'stop' | null>(null);
  const navigate = useNavigate();
  const notify = useToast();

  if (!server) {
    return (
      <>
        <Header onLogout={onLogout} />
        <main className="main">{loaded ? <p className="empty">This server doesn't exist (anymore). <Link to="/">Back to all servers</Link></p> : null}</main>
      </>
    );
  }

  const online = server.msmp.connected;

  const saveWorld = async () => {
    setBusy('save');
    try {
      await api.post(`/servers/${id}/save`, { flush: false });
      notify('Saving the world…');
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    if (!window.confirm(`Stop ${server.name}? Players will be disconnected. MC Console can't start it again: that's up to your service manager (e.g. systemd).`)) return;
    setBusy('stop');
    try {
      await api.post(`/servers/${id}/stop`);
      notify(`${server.name} is stopping`);
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setBusy(null);
    }
  };

  const openEdit = async () => {
    try {
      setEditing(await api.get<ServerConfigView>(`/servers/${id}/config`));
    } catch (err) {
      notify(errorText(err), 'error');
    }
  };

  return (
    <>
      <Header onLogout={onLogout} />
      <main className="main tight">
        <div className="stack" style={{ gap: 14 }}>
          <nav aria-label="Breadcrumb" className="breadcrumb">
            <Link to="/">Servers</Link> <span aria-hidden="true">/</span> {server.name}
          </nav>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '16px 24px' }}>
            <div style={{ flex: '1 1 420px', minWidth: 0 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <h1 className="detail-title">{server.name}</h1>
                <StatusChip health={server.health} title={server.healthReason} />
              </div>
              <div className="meta">
                <span>
                  <span style={{ color: 'var(--blue)' }}>MSMP</span> {server.msmp.tls ? 'wss' : 'ws'}://{server.host}:{server.msmp.port}
                </span>
                {server.rcon.enabled && (
                  <span>
                    <span style={{ color: 'var(--green)' }}>RCON</span> :{server.rcon.port}
                  </span>
                )}
                {server.version && <span>Minecraft {server.version.name}</span>}
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <button type="button" className="btn" onClick={() => setTab('console')}>
                <BroadcastIcon />
                Broadcast
              </button>
              <button type="button" className="btn" disabled={!online || busy !== null} onClick={() => void saveWorld()}>
                <SaveIcon />
                Save world
              </button>
              <button type="button" className="btn danger" disabled={!online || busy !== null} onClick={() => void stop()}>
                <StopIcon />
                Stop server
              </button>
              <button type="button" className="btn" onClick={() => void openEdit()} aria-label="Connection settings" title="Connection settings">
                <GearIcon />
              </button>
            </div>
          </div>
          {!online && (
            <div className="alert error" role="alert">
              {server.health === 'auth_error' ? 'MSMP rejected the secret. ' : 'Not connected over MSMP. '}
              {server.msmp.error ?? ''} Retrying automatically.
            </div>
          )}
        </div>

        <TabList
          label="Server sections"
          panelId="server-section"
          selected={tab}
          onSelect={setTab}
          tabs={TABS.map((t) => ({ id: t.id, label: t.id === 'players' && online ? `${t.label} · ${server.players.length}` : t.label }))}
        />

        <div role="tabpanel" id="server-section" aria-labelledby={tabId('server-section', tab)} tabIndex={0}>
          {tab === 'overview' && <OverviewTab server={server} />}
          {tab === 'players' && <PlayersTab server={server} onMessageAll={() => setTab('console')} />}
          {tab === 'settings' && <SettingsTab server={server} />}
          {tab === 'rules' && <GameRulesTab server={server} />}
          {tab === 'access' && <AccessTab server={server} />}
          {tab === 'console' && <ConsoleTab server={server} />}
        </div>
      </main>
      {editing && (
        <ServerDialog
          existing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notify('Connection saved, reconnecting…');
          }}
          onDeleted={() => navigate('/', { replace: true })}
        />
      )}
    </>
  );
}
