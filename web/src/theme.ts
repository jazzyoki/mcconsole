export type Theme = 'dark' | 'light';

/** Where this browser keeps the theme. index.html reads the same key to apply it before the first paint. */
export const THEME_KEY = 'mcc:theme';

/** The theme saved in this browser; dark when none is saved or storage is blocked. */
export function savedTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

/** The theme the page shows right now. */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme: Theme): void {
  if (theme === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
}

/** Shows the theme and saves it in this browser. Returns false if the browser refused to save it. */
export function setTheme(theme: Theme): boolean {
  applyTheme(theme);
  try {
    localStorage.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}
