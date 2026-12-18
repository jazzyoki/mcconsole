import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { TabList, tabId } from './TabList';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'players', label: 'Players · 3' },
  { id: 'console', label: 'Console' },
] as const;
type Id = (typeof TABS)[number]['id'];

function Sections() {
  const [tab, setTab] = useState<Id>('overview');
  return (
    <>
      <TabList label="Server sections" panelId="panel" tabs={TABS} selected={tab} onSelect={setTab} />
      <div role="tabpanel" id="panel" aria-labelledby={tabId('panel', tab)} tabIndex={0}>
        {tab} content
      </div>
    </>
  );
}

const tab = (name: string) => screen.getByRole('tab', { name });
const selected = () => screen.getByRole('tab', { selected: true });

describe('TabList', () => {
  it('links the selected tab and the panel', () => {
    render(<Sections />);
    expect(screen.getByRole('tablist', { name: 'Server sections' })).toBeTruthy();
    expect(screen.getByRole('tabpanel', { name: 'Overview' }).textContent).toBe('overview content');
    for (const t of screen.getAllByRole('tab')) expect(t.getAttribute('aria-controls')).toBe('panel');
    fireEvent.click(tab('Console'));
    expect(screen.getByRole('tabpanel', { name: 'Console' }).textContent).toBe('console content');
  });

  it('keeps only the selected tab in the Tab order', () => {
    render(<Sections />);
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    fireEvent.click(tab('Players · 3'));
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('moves with the arrow keys, Home and End, wrapping around', () => {
    render(<Sections />);
    tab('Overview').focus();
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

    press('ArrowRight');
    expect(selected()).toBe(tab('Players · 3'));
    expect(document.activeElement).toBe(selected());
    press('End');
    expect(selected()).toBe(tab('Console'));
    press('ArrowRight');
    expect(selected()).toBe(tab('Overview'));
    press('ArrowLeft');
    expect(selected()).toBe(tab('Console'));
    press('Home');
    expect(selected()).toBe(tab('Overview'));
    expect(document.activeElement).toBe(selected());
  });
});
