// Live state from the backend's server-sent-events stream: server summaries and events.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ServerEvent, ServerSummary, StreamMessage } from '@mcconsole/shared';
import { api } from './api';

const MAX_EVENTS = 500;

interface LiveState {
  servers: Record<string, ServerSummary>;
  events: ServerEvent[];
  connected: boolean;
  loaded: boolean;
}

const LiveContext = createContext<LiveState>({ servers: {}, events: [], connected: false, loaded: false });

export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveState>({ servers: {}, events: [], connected: false, loaded: false });

  useEffect(() => {
    let source: EventSource | null = null;
    let retry: number | undefined;
    let disposed = false;

    const close = () => {
      window.clearTimeout(retry);
      source?.close();
      source = null;
    };

    const open = () => {
      close();
      source = new EventSource('/api/stream');
      source.onopen = () => setState((s) => ({ ...s, connected: true }));
      source.onmessage = (e: MessageEvent<string>) => {
        const msg = JSON.parse(e.data) as StreamMessage;
        setState((s) => apply(s, msg));
      };
      source.onerror = () => {
        setState((s) => ({ ...s, connected: false }));
        if (source?.readyState === EventSource.CLOSED) {
          source.close();
          // A 401 here means the session expired; api.get triggers the logout event.
          void api.get('/auth/me').catch(() => undefined);
          if (!disposed) retry = window.setTimeout(open, 3000);
        }
      };
    };
    // Browsers keep recently left pages alive for the Back button, and such a page would keep its stream open.
    // Over HTTP/1.1 a browser opens only six connections per server, so a few of those block every other
    // request. Close the stream when the page is hidden and reopen it (with a fresh snapshot) when it's back.
    const onPageHide = () => {
      close();
      setState((s) => ({ ...s, connected: false }));
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted && !disposed) open();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);

    open();
    return () => {
      disposed = true;
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      close();
    };
  }, []);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}

function apply(s: LiveState, msg: StreamMessage): LiveState {
  switch (msg.type) {
    case 'snapshot':
      return { ...s, loaded: true, servers: Object.fromEntries(msg.servers.map((x) => [x.id, x])), events: msg.events };
    case 'server':
      return { ...s, servers: { ...s.servers, [msg.server.id]: msg.server } };
    case 'removed': {
      const { [msg.id]: _removed, ...rest } = s.servers;
      return { ...s, servers: rest, events: s.events.filter((e) => e.serverId !== msg.id) };
    }
    case 'event': {
      const events = [...s.events, msg.event];
      return { ...s, events: events.length > MAX_EVENTS ? events.slice(-MAX_EVENTS) : events };
    }
  }
}

export function useLive(): LiveState {
  return useContext(LiveContext);
}

export function useServers(): ServerSummary[] {
  const { servers } = useLive();
  return useMemo(() => Object.values(servers).sort((a, b) => a.name.localeCompare(b.name)), [servers]);
}

export function useServerEvents(serverId: string | undefined): ServerEvent[] {
  const { events } = useLive();
  return useMemo(() => (serverId ? events.filter((e) => e.serverId === serverId) : events), [events, serverId]);
}

/** Re-renders every `ms` so relative times ("3 min") stay fresh. */
export function useNow(ms = 30000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}
