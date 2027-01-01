import { useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { Button, Modal } from './ui';

const TOLD = 'rt-google-told';
export const told = (): boolean => {
  try {
    return localStorage.getItem(TOLD) === '1';
  } catch {
    return false;
  }
};

interface Props {
  checking: boolean | undefined;
  href: string;
  asks?: 'searches' | 'who';
  className: string;
  wide?: boolean;
  children: ReactNode;
}

export function ToGoogle({ checking, href, asks = 'searches', className, wide, children }: Props) {
  const [open, setOpen] = useState(false);
  if (!checking)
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
          if (asks === 'who' || told() || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Google is still checking RankTape"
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
      title="Google is still checking us"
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
            <p>
              RankTape is new, and Google’s check takes some days. Until it is done, Google shows a warning first. The
              way on is small:
            </p>
            <Warning />
          </>
        ) : (
          <p>
            RankTape is new, and Google’s check takes some days. You can sign in with Google today. Or type that same
            email instead: it opens the same account.
          </p>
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
