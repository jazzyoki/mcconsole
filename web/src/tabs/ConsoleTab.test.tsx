import { render, screen } from '@testing-library/react';
import type { ServerSummary } from '@mcconsole/shared';
import { describe, expect, it, vi } from 'vitest';
import ConsoleTab, { loadSaved } from './ConsoleTab';

const DEFAULTS = loadSaved('nothing-stored');

describe('Saved console commands', () => {
  it('uses stored commands only when they are a list of strings', () => {
    const cases: [string, string[]][] = [
      ['["list","say hi"]', ['list', 'say hi']],
      ['{"a":1}', DEFAULTS],
      ['["list",3]', DEFAULTS],
      ['"list"', DEFAULTS],
      ['null', DEFAULTS],
      ['not json', DEFAULTS],
    ];
    for (const [stored, expected] of cases) {
      localStorage.setItem('mcc:saved:s1', stored);
      expect(loadSaved('s1'), stored).toEqual(expected);
    }
  });

  it('falls back to the defaults when the browser blocks storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    });
    expect(loadSaved('s1')).toEqual(DEFAULTS);
  });

  it('keeps working, in memory, when storage refuses to save', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const server = { id: 's1', name: 'Survival', players: [], msmp: { connected: true }, rcon: { enabled: true } } as unknown as ServerSummary;
    render(<ConsoleTab server={server} />);
    expect(screen.getByText(/saved commands last until you reload/)).toBeTruthy();
    expect(screen.getByText(DEFAULTS[0]!)).toBeTruthy();
  });
});
