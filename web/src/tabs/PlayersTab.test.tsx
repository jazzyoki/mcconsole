import { fireEvent, render, screen, within } from '@testing-library/react';
import type { OnlinePlayer, Operator, ServerSummary } from '@mcconsole/shared';
import { describe, expect, it } from 'vitest';
import { isOperator } from '../players';
import { mockApi, type Reply } from '../testing/fetch';
import PlayersTab from './PlayersTab';

const STEVE = { id: '6f1c3a2e-0000-4000-8000-000000000001', name: 'Steve' };
const op = (player: Operator['player']): Operator => ({ player, permissionLevel: 4 });
const online = (name: string, id?: string): OnlinePlayer => ({ name, ...(id ? { id } : {}), joinedAt: null });

describe('isOperator', () => {
  it('matches by UUID when both sides have one, ignoring case and dashes', () => {
    expect(isOperator(online('Steve', STEVE.id.toUpperCase()), [op(STEVE)])).toBe(true);
    expect(isOperator(online('Steve', STEVE.id.replace(/-/g, '')), [op({ id: STEVE.id })])).toBe(true);
    // Same name, different account: the UUID decides.
    expect(isOperator(online('Steve', '6f1c3a2e-0000-4000-8000-000000000002'), [op(STEVE)])).toBe(false);
  });

  it('falls back to the name when either side has no UUID', () => {
    expect(isOperator(online('steve'), [op(STEVE)])).toBe(true); // name-only online record
    expect(isOperator(online('Steve', STEVE.id), [op({ name: 'STEVE' })])).toBe(true);
    expect(isOperator(online('Alex'), [op(STEVE)])).toBe(false);
    expect(isOperator(online('Alex'), [op({})])).toBe(false);
  });
});

describe('PlayersTab roles', () => {
  const server = {
    id: 's1',
    msmp: { connected: true },
    players: [online('Steve'), online('Alex', '6f1c3a2e-0000-4000-8000-000000000009')],
  } as unknown as ServerSummary;
  const roleOf = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell')[1]!.textContent;

  it('shows unknown roles and a retry when the operator list fails, not "Player"', async () => {
    let reply: Reply = { status: 502, body: { error: 'The server sent an invalid operator list' } };
    mockApi((method, path) => (path === '/servers/s1/operators' ? reply : { status: 404 }));
    render(<PlayersTab server={server} onMessageAll={() => undefined} />);

    expect(await screen.findByText(/Couldn't load the operator list/)).toBeTruthy();
    expect(roleOf('Steve')).toBe('Unknown');
    expect(roleOf('Alex')).toBe('Unknown');

    reply = { body: [op(STEVE)] };
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Operator')).toBeTruthy();
    expect(roleOf('Steve')).toBe('Operator');
    expect(roleOf('Alex')).toBe('Player');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("names each row's buttons after the player", async () => {
    mockApi(() => ({ body: [] }));
    render(<PlayersTab server={server} onMessageAll={() => undefined} />);
    for (const name of ['Kick Steve', 'Ban Steve', 'Kick Alex', 'Ban Alex']) expect(screen.getByRole('button', { name })).toBeTruthy();
    await screen.findAllByText('Player');
  });
});
