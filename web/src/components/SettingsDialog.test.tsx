import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, type Reply } from '../testing/fetch';
import { THEME_KEY, applyTheme } from '../theme';
import Header from './Header';
import SettingsDialog, { REPOSITORY_URL } from './SettingsDialog';

const radio = (name: string) => screen.getByLabelText(name) as HTMLInputElement;
const versionApi = (reply: Reply | (() => never)) => mockApi((_m, path) => (path === '/version' ? (typeof reply === 'function' ? reply() : reply) : { status: 404 }));

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('Settings', () => {
  it('opens from the header with the version and the repository link, and gives the focus back on Escape', async () => {
    versionApi({ body: { version: '1.0.1' } });
    render(
      <MemoryRouter>
        <Header onLogout={() => undefined} />
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name: 'Settings' });
    button.focus();
    fireEvent.click(button);

    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(document.activeElement).toBe(radio('Dark'));
    expect(await screen.findByText('1.0.1')).toBeTruthy();
    const link = screen.getByRole('link', { name: /github\.com\/jazzyoki\/mcconsole/ }) as HTMLAnchorElement;
    expect(link.href).toBe(REPOSITORY_URL);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noreferrer');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('switches between dark and light and saves the choice in this browser', () => {
    versionApi({ body: { version: '1.0.1' } });
    render(<SettingsDialog onClose={() => undefined} />);
    expect(radio('Dark').checked).toBe(true);
    expect(document.documentElement.dataset.theme).toBeUndefined();

    fireEvent.click(radio('Light'));
    expect(radio('Light').checked).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');

    fireEvent.click(radio('Dark'));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(screen.getByText('Saved in this browser.')).toBeTruthy();
  });

  it('opens with the theme the page shows', () => {
    versionApi({ body: { version: '1.0.1' } });
    applyTheme('light');
    render(<SettingsDialog onClose={() => undefined} />);
    expect(radio('Light').checked).toBe(true);
    expect(document.activeElement).toBe(radio('Light'));
  });

  it('still switches when the browser refuses to save, and says so', () => {
    versionApi({ body: { version: '1.0.1' } });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    render(<SettingsDialog onClose={() => undefined} />);
    fireEvent.click(radio('Light'));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByText(/doesn't allow saving it/)).toBeTruthy();
  });

  it('shows "unknown" without a valid version.txt', async () => {
    versionApi({ body: { version: null } });
    render(<SettingsDialog onClose={() => undefined} />);
    expect(await screen.findByText('unknown')).toBeTruthy();
  });

  it('shows "unknown" when the version request fails', async () => {
    versionApi(() => {
      throw new TypeError('Failed to fetch');
    });
    render(<SettingsDialog onClose={() => undefined} />);
    expect(await screen.findByText('unknown')).toBeTruthy();
  });
});
