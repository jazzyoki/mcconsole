import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ServerSummary } from '@mcconsole/shared';
import { describe, expect, it, vi } from 'vitest';
import { deferred, mockApi, type Reply } from '../testing/fetch';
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

describe('Console drafts', () => {
  const server = {
    id: 's1',
    name: 'Survival',
    players: [{ name: 'Steve', id: 'u1' }],
    msmp: { connected: true },
    rcon: { enabled: true, connected: true },
  } as unknown as ServerSummary;

  /** Every request waits until the test answers it. */
  const setup = () => {
    const replies: ReturnType<typeof deferred<Reply>>[] = [];
    const fetch = mockApi(() => {
      const reply = deferred<Reply>();
      replies.push(reply);
      return reply.promise;
    });
    render(<ConsoleTab server={server} />);
    return { replies, fetch };
  };
  const input = () => screen.getByLabelText('Server command') as HTMLInputElement;
  const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  const runButton = () => within(input().closest('form')!).getByRole('button', { name: 'Run' });

  it('clears the command once it ran, unless something new was typed meanwhile', async () => {
    const { replies } = setup();
    type(input(), 'list');
    fireEvent.click(runButton());
    await act(async () => replies[0]!.resolve({}));
    expect(input().value).toBe('');

    type(input(), 'weather clear');
    fireEvent.click(runButton());
    type(input(), 'time set day'); // the next command, typed while waiting
    await act(async () => replies[1]!.resolve({}));
    expect(input().value).toBe('time set day');
  });

  it('leaves the draft alone when a saved command runs', async () => {
    const { replies, fetch } = setup();
    type(input(), 'difficulty hard');
    fireEvent.click(screen.getByTitle('Run "list"'));
    await act(async () => replies[0]!.resolve({}));
    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toEqual({ command: 'list' });
    expect(input().value).toBe('difficulty hard');
  });

  it('keeps a broadcast message that failed to send', async () => {
    const { replies } = setup();
    const message = screen.getByLabelText('Message to all players') as HTMLTextAreaElement;
    type(message, 'Restart in 10 minutes');
    fireEvent.click(screen.getByRole('button', { name: /^Send to/ }));
    await act(async () => replies[0]!.resolve({ status: 502, body: { error: 'Not connected' } }));
    expect(message.value).toBe('Restart in 10 minutes');

    fireEvent.click(screen.getByRole('button', { name: /^Send to/ }));
    type(message, 'Restart in 5 minutes'); // edited while sending
    await act(async () => replies[1]!.resolve({}));
    expect(message.value).toBe('Restart in 5 minutes');

    fireEvent.click(screen.getByRole('button', { name: /^Send to/ }));
    await act(async () => replies[2]!.resolve({}));
    expect(message.value).toBe('');
  });
});

describe('Quick actions', () => {
  it('each button says which action it runs', () => {
    const server = { id: 's1', name: 'Survival', players: [{ name: 'Steve' }], msmp: { connected: true }, rcon: { enabled: true } } as unknown as ServerSummary;
    render(<ConsoleTab server={server} />);
    const actions = screen.getByRole('heading', { name: 'Quick actions' }).parentElement!;
    expect(within(actions).getAllByRole('button')).toHaveLength(4);
    for (const name of ['Run: Save world', 'Run: Save & flush to disk', 'Run: Kick all players', 'Stop server']) {
      expect(within(actions).getByRole('button', { name })).toBeTruthy();
    }
  });
});
