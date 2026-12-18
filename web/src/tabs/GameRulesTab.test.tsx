import { act, fireEvent, render, screen } from '@testing-library/react';
import type { GameRule, ServerSummary } from '@mcconsole/shared';
import { describe, expect, it, vi } from 'vitest';
import { deferred, mockApi, type Reply } from '../testing/fetch';
import GameRulesTab, { IntRule } from './GameRulesTab';

const RULE: GameRule = { key: 'minecraft:spawn_radius', type: 'integer', value: 10 };

describe('IntRule', () => {
  const setup = (onSave: (v: number) => Promise<boolean>) => {
    render(<IntRule rule={RULE} disabled={false} onSave={onSave} />);
    return screen.getByLabelText(RULE.key) as HTMLInputElement;
  };

  it('puts the current value back for a blank or invalid entry, without saving', () => {
    const onSave = vi.fn(async () => true);
    const input = setup(onSave);
    for (const text of ['', '   ', '1.5', '1e999']) {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.blur(input);
      expect(input.value).toBe('10');
    }
    expect(onSave).not.toHaveBeenCalled();
  });

  it('saves once for Enter followed by blur', async () => {
    const save = deferred<boolean>();
    const onSave = vi.fn(() => save.promise);
    const input = setup(onSave);
    fireEvent.change(input, { target: { value: '20' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    await act(async () => save.resolve(true));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(20);
  });

  it('shows the confirmed value again when the server refuses the change', async () => {
    const input = setup(async () => false);
    fireEvent.change(input, { target: { value: '20' } });
    await act(async () => fireEvent.blur(input));
    expect(input.value).toBe('10');
  });
});

describe('GameRulesTab', () => {
  const server = { id: 's1', msmp: { connected: true } } as ServerSummary;
  const rules: GameRule[] = [
    { key: 'minecraft:keep_inventory', type: 'boolean', value: false },
    { key: 'minecraft:do_fire_tick', type: 'boolean', value: true },
  ];

  it('tracks each rule that is being saved on its own', async () => {
    const replies = new Map<string, ReturnType<typeof deferred<Reply>>>();
    mockApi((method, path, body) => {
      if (method === 'GET') return { body: rules };
      const { key, value } = body as { key: string; value: boolean };
      const reply = deferred<Reply>();
      replies.set(key, reply);
      return reply.promise.then((r) => ({ body: { ...rules.find((x) => x.key === key), value }, ...r }));
    });
    render(<GameRulesTab server={server} />);
    const keep = (await screen.findByLabelText('minecraft:keep_inventory')) as HTMLInputElement;
    const fire = screen.getByLabelText('minecraft:do_fire_tick') as HTMLInputElement;

    fireEvent.click(keep);
    fireEvent.click(fire);
    expect(keep.disabled && fire.disabled).toBe(true);

    await act(async () => replies.get('minecraft:keep_inventory')!.resolve({}));
    expect(keep.disabled).toBe(false);
    expect(keep.checked).toBe(true);
    expect(fire.disabled).toBe(true); // still saving

    await act(async () => replies.get('minecraft:do_fire_tick')!.resolve({ status: 500, body: { error: 'nope' } }));
    expect(fire.disabled).toBe(false);
    expect(fire.checked).toBe(true); // refused: the confirmed value stays
  });
});
