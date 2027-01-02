import type { CSSProperties, ReactNode } from 'react';
import { send, type Me } from '../api';
import { setTheme, useThemeChoice, type ThemeChoice } from '../theme';
import { Icon } from './icons';
import { Popover, Seg } from './ui';

const THEMES: Array<[ThemeChoice, string, string]> = [
  ['light', 'Light', 'sun'],
  ['dark', 'Dark', 'moon'],
  ['system', 'Same as this device', 'auto'],
];

/** Light, dark, or whatever the device uses: three small pictures. */
export function ThemeSwitch() {
  const choice = useThemeChoice();
  return (
    <Seg className="seg-icons" role="radiogroup" aria-label="Theme">
      {THEMES.map(([v, label, icon]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={choice === v}
          aria-selected={choice === v}
          onClick={() => setTheme(v)}
          title={label}
          aria-label={label}
        >
          <Icon name={icon} size={16} />
        </button>
      ))}
    </Seg>
  );
}

/** You, as your initial: ink and paper, like the rest of the app. */
function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return (
    <span
      className="avatar grid shrink-0 place-items-center rounded-full font-semibold"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) } as CSSProperties}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

interface MenuRow {
  label: string;
  icon: string;
  note?: string;
  run: () => void;
}

export function AccountMenu({ me, groups, look }: { me: Me; groups: MenuRow[][]; look?: ReactNode }) {
  const u = me.user!;
  const name = u.name || u.email.split('@')[0] || u.email;
  return (
    <Popover
      align="right"
      width={280}
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          data-tour="you"
          data-guide="you"
          className="press grid h-10 w-10 place-items-center rounded-full"
          aria-label="You and your settings"
          title="You and your settings"
        >
          <Avatar name={name} size={34} />
        </button>
      )}
    >
      {(close) => (
        <div className="p-1.5 text-[16px]">
          <div className="flex items-center gap-3 px-2.5 pb-3 pt-2">
            <Avatar name={name} size={42} />
            <div className="min-w-0">
              <div className="truncate font-semibold">{name}</div>
              <div className="truncate text-[15px] text-muted">{u.email}</div>
            </div>
          </div>
          {look}
          {groups.map((g, i) => (
            <div key={i} className="menu-group">
              {g.map((r) => (
                <button
                  key={r.label}
                  type="button"
                  className="menu-row"
                  onClick={() => {
                    r.run();
                    close();
                  }}
                >
                  <Icon name={r.icon} size={17} className="text-muted" />
                  {r.label}
                  {r.note && <span className="tnum ml-auto text-[15px] text-muted">{r.note}</span>}
                </button>
              ))}
            </div>
          ))}
          <div className="menu-group flex items-center justify-between py-1 pl-2.5">
            <span className="text-muted">Theme</span>
            <ThemeSwitch />
          </div>
          <div className="menu-group">
            <a href="/privacy" target="_blank" rel="noopener" className="menu-row text-muted">
              <Icon name="lock" size={17} />
              Privacy
            </a>
            <button
              type="button"
              className="menu-row text-muted"
              onClick={() => void send('POST', '/api/auth/logout').finally(() => (window.location.href = '/'))}
            >
              <Icon name="logout" size={17} />
              Log out
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
