import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { mockApi, type Reply } from './testing/fetch';

vi.mock('./live', () => ({ LiveProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('./pages/Overview', () => ({
  default: ({ onLogout }: { onLogout: () => void }) => (
    <button type="button" onClick={onLogout}>
      Log out
    </button>
  ),
}));
vi.mock('./pages/ServerDetail', () => ({ default: () => null }));
vi.mock('./pages/Login', () => ({ default: () => <p>Login screen</p> }));

describe('Logging out', () => {
  let logout: () => Reply | Promise<Reply>;

  beforeEach(() => {
    mockApi((method, path) => {
      if (path === '/auth/me') return { body: { username: 'admin' } };
      if (path === '/auth/logout') return logout();
      return { status: 404 };
    });
  });

  const clickLogout = async () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Log out' }));
  };

  it('shows the login screen once the server confirms', async () => {
    logout = () => ({ body: { ok: true } });
    await clickLogout();
    expect(await screen.findByText('Login screen')).toBeTruthy();
  });

  it('counts a 401 as logged out: the session is gone already', async () => {
    logout = () => ({ status: 401, body: { error: 'Not logged in' } });
    await clickLogout();
    expect(await screen.findByText('Login screen')).toBeTruthy();
  });

  it('says so when the request fails, hides the console, and can try again', async () => {
    logout = () => Promise.reject(new TypeError('Failed to fetch'));
    await clickLogout();
    expect(await screen.findByText("Logout didn't finish")).toBeTruthy();
    expect(screen.queryByText('Login screen')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();

    logout = () => ({ status: 500, body: { error: 'Internal error' } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Internal error/)).toBeTruthy();

    logout = () => ({ body: { ok: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Login screen')).toBeTruthy();
  });
});
