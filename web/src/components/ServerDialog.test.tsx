import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ConnectionTestResult } from '@mcconsole/shared';
import { describe, expect, it, vi } from 'vitest';
import { deferred, mockApi, type Reply } from '../testing/fetch';
import ServerDialog from './ServerDialog';

const FINGERPRINT = Array.from({ length: 32 }, () => 'AB').join(':');

/** A page that re-renders on demand (live updates do that) and passes a new onClose every time. */
function Page({ onClose }: { onClose: (tick: number) => void }) {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Add server
      </button>
      <button type="button" onClick={() => setTick((t) => t + 1)}>
        Outside
      </button>
      {open && (
        <ServerDialog
          onClose={() => {
            onClose(tick);
            setOpen(false);
          }}
          onSaved={() => undefined}
        />
      )}
    </>
  );
}

const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

describe('ServerDialog focus', () => {
  it('keeps the focus where the user is typing when the page re-renders', () => {
    render(<Page onClose={() => undefined} />);
    fireEvent.click(screen.getByText('Add server'));
    expect(document.activeElement).toBe(field(/Display name/));

    field(/^Host/).focus();
    fireEvent.change(field(/^Host/), { target: { value: '100.64.0.12' } });
    act(() => (screen.getByText('Outside') as HTMLButtonElement).click()); // re-render with a new onClose
    expect(document.activeElement).toBe(field(/^Host/));
  });

  it('closes on Escape with the latest onClose and gives the focus back', () => {
    const onClose = vi.fn();
    render(<Page onClose={onClose} />);
    const opener = screen.getByText('Add server');
    opener.focus();
    fireEvent.click(opener);
    act(() => (screen.getByText('Outside') as HTMLButtonElement).click());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('keeps the keyboard focus inside the dialog', () => {
    render(<Page onClose={() => undefined} />);
    fireEvent.click(screen.getByText('Add server'));
    const dialog = screen.getByRole('dialog');
    const items = [...dialog.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')];
    const first = items[0]!;
    const last = items[items.length - 1]!;

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    (screen.getByText('Outside') as HTMLButtonElement).focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});

const OK: ConnectionTestResult = {
  msmp: { ok: true, pingMs: 12, version: '1.21.10', players: 1, maxPlayers: 20 },
  rcon: { ok: false, skipped: true },
} as ConnectionTestResult;

describe('ServerDialog connection test', () => {
  const open = (reply: () => Promise<Reply>) => {
    mockApi((method, path) => (path === '/servers/test' ? reply() : { status: 404 }));
    render(<ServerDialog onClose={() => undefined} onSaved={() => undefined} />);
    fireEvent.change(field(/^Host/), { target: { value: '100.64.0.12' } });
  };

  it('shows the result for the values that were tested', async () => {
    open(async () => ({ body: OK }));
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/connected in 12 ms/)).toBeTruthy();
  });

  it('drops a result that arrives after the form changed', async () => {
    const reply = deferred<Reply>();
    open(() => reply.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    fireEvent.change(field(/^Host/), { target: { value: '100.64.0.99' } });
    await act(async () => reply.resolve({ body: OK }));
    expect(screen.queryByText(/connected in 12 ms/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('drops an error that arrives after the form changed', async () => {
    const reply = deferred<Reply>();
    open(() => reply.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    fireEvent.change(field(/^Host/), { target: { value: '100.64.0.99' } });
    await act(async () => reply.resolve({ status: 400, body: { error: 'Invalid host' } }));
    expect(screen.queryByText('Invalid host')).toBeNull();
  });
});

describe('ServerDialog TLS', () => {
  it('checks certificates unless told otherwise, and can trust the one the test found', async () => {
    mockApi((method, path, body) => {
      if (path !== '/servers/test') return { status: 404 };
      const pinned = (body as { msmpTlsFingerprint?: string }).msmpTlsFingerprint === FINGERPRINT;
      return {
        body: pinned
          ? OK
          : { ...OK, msmp: { ok: false, error: "The server's certificate is not trusted", certificate: { fingerprint: FINGERPRINT, problem: 'self-signed' } } },
      };
    });
    render(<ServerDialog onClose={() => undefined} onSaved={() => undefined} />);
    fireEvent.change(field(/^Host/), { target: { value: 'mc.example.ts.net' } });
    fireEvent.click(field(/Use TLS/));
    expect(field(/Skip the certificate check/).checked).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    fireEvent.click(await screen.findByText('Trust this certificate'));
    expect(field(/Trusted certificate/).value).toBe(FINGERPRINT);
    expect(field(/Skip the certificate check/).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/connected in 12 ms/)).toBeTruthy();
  });
});
