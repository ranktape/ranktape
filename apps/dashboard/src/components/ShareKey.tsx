import { useApp } from '../context';
import { Icon } from './icons';
import { WhoSees } from './privacy';
import { Popover } from './ui';

/** Who can see the dashboard: private, a link, or everyone (components/privacy.tsx). Admins only. */
export function ShareKey() {
  const { isAdmin } = useApp();
  if (!isAdmin) return null;
  return (
    <Popover
      align="right"
      width={340}
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className={`key key-sm key-icon !w-10 ${open ? 'is-on' : ''}`}
          aria-label="Share this dashboard"
          title="Share this dashboard"
        >
          <Icon name="share" size={18} />
        </button>
      )}
    >
      {() => (
        <div className="p-3.5">
          <div className="mb-2.5 text-[16px] font-semibold">Who can see it</div>
          <WhoSees />
        </div>
      )}
    </Popover>
  );
}
