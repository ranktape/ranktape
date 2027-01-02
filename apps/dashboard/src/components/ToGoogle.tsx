import { useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { Button, Modal } from './ui';

/**
 * Every button that leads to Google, while Google hasn't checked this server's app there.
 *
 * Google shows its own warning to whoever gives an unchecked app their Search Console, and somebody who meets
 * it without a word turns back. So the button carries an (i) with what is going on, and the first press in a
 * browser says it before Google does. Once Google has checked it, or when only your own organisation uses it,
 * GOOGLE_CHECKED=1 in .env makes all of this a plain link again.
 */

const TITLE = 'Google shows a warning first';
const ABOUT = 'About Google’s warning';
const WARNS =
  'This server asks Google with an app of its own, and Google has not checked that app. So it shows a warning first. The way on is small:';
const WHO = 'You can sign in with Google. Or type that same email instead: it opens the same account.';

const TOLD = 'rt-google-told';
/** This browser was told about Google's warning, or came to it by the button once. */
export const told = (): boolean => {
  try {
    return localStorage.getItem(TOLD) === '1';
  } catch {
    return false;
  }
};

interface Props {
  /** me.features.googleChecking */
  checking: boolean | undefined;
  href: string;
  /** what this press asks Google for: the searches (with Google's warning), or only who they are (without) */
  asks?: 'searches' | 'who';
  className: string;
  /** around the button and its (i), where the button fills its row */
  wide?: boolean;
  children: ReactNode;
}

export function ToGoogle({ checking, href, asks = 'searches', className, wide, children }: Props) {
  const [open, setOpen] = useState(false);
  // Google warns about an app that asks for somebody's searches, never about one that only asks who they are.
  const plain = !checking || asks === 'who';
  if (plain)
    return (
      <a href={href} className={className} data-open-google>
        {children}
      </a>
    );
  return (
    <span className={`relative ${wide ? 'flex w-full' : 'inline-flex'}`}>
      <a
        href={href}
        className={`${className} ${wide ? 'w-full' : '!pr-12'}`}
        data-open-google
        onClick={(e) => {
          if (told() || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={ABOUT}
        aria-haspopup="dialog"
        data-google-why
        className={`absolute inset-y-0 right-0 grid place-items-center rounded-[inherit] opacity-70 hover:opacity-100 ${wide ? 'w-14' : 'w-12'}`}
      >
        <Icon name="info" size={18} />
      </button>
      <GoogleSheet open={open} onClose={() => setOpen(false)} href={href} asks={asks} />
    </span>
  );
}

/**
 * What is going on, what Google will show, and the way on. Also opened by Connect's tiles, which ask the
 * server first where to go.
 */
export function GoogleSheet({
  open,
  onClose,
  href,
  onGo,
  asks = 'searches',
}: {
  open: boolean;
  onClose: () => void;
  href?: string;
  onGo?: () => void;
  asks?: 'searches' | 'who';
}) {
  const go = () => {
    try {
      localStorage.setItem(TOLD, '1');
    } catch {}
    onClose();
    if (onGo) onGo();
    else if (href) window.location.assign(href);
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      width={460}
      title={TITLE}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <Button variant="primary" onClick={go}>
            Go on to Google
          </Button>
        </>
      }
    >
      <div className="text-left text-[16px] leading-snug text-ink-2" data-google-sheet>
        {asks === 'searches' ? (
          <>
            <p>{WARNS}</p>
            <Warning />
          </>
        ) : (
          <p>{WHO}</p>
        )}
        <ul className="mt-4 grid gap-2.5">
          {(asks === 'searches'
            ? [
                'We read your searches and visits, and tell Google about your pages.',
                'We can’t see your mail, your files or your password.',
                'You can take it back any time, here or at Google.',
              ]
            : ['We get your name and email. Never your password.', 'Nothing else in your Google account opens.']
          ).map((t) => (
            <li key={t} className="flex gap-2.5">
              <Icon name="check" size={17} strokeWidth={2.4} className="mt-[3px] shrink-0 text-ink" />
              {t}
            </li>
          ))}
          <li className="flex gap-2.5">
            <Icon name="lock" size={17} className="mt-[3px] shrink-0 text-ink" />
            <span>
              The page must be at <b className="font-semibold text-ink">accounts.google.com</b>. If it isn’t, close it.
            </span>
          </li>
        </ul>
      </div>
    </Modal>
  );
}

/**
 * Google's warning, drawn small: first "Advanced" is pressed, then the line that opens under it (styles.css
 * .gw).
 */
function Warning() {
  return (
    <div
      className="gw mt-4"
      role="img"
      aria-label="Google’s warning says: Google hasn’t verified this app. Press Advanced, then the line that begins with Go to."
    >
      <div className="gw-head">
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
          <path d="M12 3.2 22 20.5H2z" fill="var(--critical)" />
          <path d="M12 9.5v5.2M12 17.4v.2" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </svg>
        Google hasn’t verified this app
      </div>
      <div className="gw-row">
        <span className="gw-key" data-n="1">
          Advanced
        </span>
        <span className="gw-dull">Back to safety</span>
      </div>
      <div className="gw-more">
        <span className="gw-key" data-n="2">
          Go to … (unsafe)
        </span>
      </div>
    </div>
  );
}
