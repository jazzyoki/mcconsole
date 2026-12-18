import { useRef, useState } from 'react';
import type { VersionInfo } from '@mcconsole/shared';
import { currentTheme, setTheme, type Theme } from '../theme';
import { useLoad } from '../useLoad';
import { useModal } from './useModal';

export const REPOSITORY_URL = 'https://github.com/jazzyoki/mcconsole';

const THEMES: { value: Theme; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const trapTab = useModal(dialogRef, onClose);
  const [theme, setThemeState] = useState<Theme>(currentTheme);
  const [saved, setSaved] = useState(true);
  const about = useLoad<VersionInfo>('/version');

  const choose = (next: Theme) => {
    setSaved(setTheme(next));
    setThemeState(next);
  };

  const version = about.data ? (about.data.version ?? 'unknown') : about.error ? 'unknown' : '…';

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialogRef} className="dialog narrow" role="dialog" aria-modal="true" aria-labelledby="settings-title" onKeyDown={trapTab}>
        <h1 id="settings-title" className="dialog-title">
          Settings
        </h1>

        <fieldset className="plain">
          <legend className="lbl">Theme</legend>
          <div className="segmented choice">
            {THEMES.map((t) => (
              <label key={t.value}>
                <input type="radio" className="sr-only" name="theme" value={t.value} checked={theme === t.value} onChange={() => choose(t.value)} />
                {t.label}
              </label>
            ))}
          </div>
          <div className="hint">{saved ? 'Saved in this browser.' : "This browser doesn't allow saving it, so the theme goes back to dark when you reload."}</div>
        </fieldset>

        <section className="about" aria-labelledby="about-title">
          <h2 id="about-title" className="lbl">
            About
          </h2>
          <dl className="info">
            <dt>Version</dt>
            <dd className="mono">{version}</dd>
            <dt>Source code</dt>
            <dd>
              <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">
                github.com/jazzyoki/mcconsole<span className="sr-only"> (opens in a new tab)</span>
              </a>
            </dd>
          </dl>
        </section>

        <div className="dialog-actions">
          <button type="button" className="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
