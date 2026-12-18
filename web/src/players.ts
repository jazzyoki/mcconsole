import type { OnlinePlayer, Operator } from '@mcconsole/shared';

const uuid = (id: string | undefined) => (id ? id.replace(/-/g, '').toLowerCase() : '');

/**
 * True if `player` is one of the operators. UUIDs decide when both sides have one (names can change);
 * otherwise the name decides, ignoring case.
 */
export function isOperator(player: OnlinePlayer, operators: readonly Operator[]): boolean {
  const id = uuid(player.id);
  const name = player.name.toLowerCase();
  return operators.some(({ player: op }) => {
    const opId = uuid(op.id);
    if (id && opId) return id === opId;
    return !!name && name === op.name?.toLowerCase();
  });
}
