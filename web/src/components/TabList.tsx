import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
}

/** The id of the tab button for `id`: the panel names it in aria-labelledby. */
export const tabId = (panelId: string, id: string) => `${panelId}-tab-${id}`;

/**
 * Tabs that control one panel (`panelId`), with the keyboard behaviour of the WAI-ARIA tabs pattern: only the
 * selected tab is in the Tab order, Left and Right arrows move to the previous and next tab and select it, Home and
 * End go to the first and last. The panel gets `id={panelId}` and `aria-labelledby={tabId(panelId, selected)}`.
 */
export function TabList<T extends string>({
  tabs,
  selected,
  onSelect,
  label,
  panelId,
}: {
  tabs: readonly TabItem<T>[];
  selected: T;
  onSelect: (id: T) => void;
  label: string;
  panelId: string;
}) {
  const buttons = useRef(new Map<T, HTMLButtonElement>());

  const onKeyDown = (e: KeyboardEvent) => {
    const index = tabs.findIndex((t) => t.id === selected);
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
    const next = moves[e.key];
    if (next === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const target = tabs[(next + tabs.length) % tabs.length]!;
    onSelect(target.id);
    buttons.current.get(target.id)?.focus();
  };

  return (
    <div role="tablist" aria-label={label} className="tabs" onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            if (el) buttons.current.set(t.id, el);
          }}
          id={tabId(panelId, t.id)}
          type="button"
          role="tab"
          className="tab"
          aria-selected={t.id === selected}
          aria-controls={panelId}
          tabIndex={t.id === selected ? 0 : -1}
          onClick={() => onSelect(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
