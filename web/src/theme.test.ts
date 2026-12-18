import { afterEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';
import { THEME_KEY, savedTheme } from './theme';

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('theme', () => {
  it('is dark unless light was saved', () => {
    expect(savedTheme()).toBe('dark');
    localStorage.setItem(THEME_KEY, 'light');
    expect(savedTheme()).toBe('light');
    localStorage.setItem(THEME_KEY, 'something else');
    expect(savedTheme()).toBe('dark');
  });

  it('is dark when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(savedTheme()).toBe('dark');
  });

  // index.html applies the saved theme before the app loads: it must read the same key.
  const script = /<script>([\s\S]*?)<\/script>/.exec(indexHtml)?.[1] ?? '';

  it("index.html's early script applies a saved light theme", () => {
    localStorage.setItem(THEME_KEY, 'light');
    new Function(script)();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it("index.html's early script leaves the page dark otherwise, also when storage is blocked", () => {
    new Function(script)();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(() => new Function(script)()).not.toThrow();
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
