import { useApp } from '../context';
import { setParams } from '../router';
import { Icon } from './icons';
import { Popover } from './ui';

export type Sort = 'recent' | 'value' | 'intent' | 'frustration' | 'duration';
export type Has = '' | 'revenue' | 'conversion' | 'frustration' | 'hesitation' | 'identified' | 'ready';

/** Which visits to show: each a question an owner asks. (It used to be two rows: a filter and a sort.) */
export const LOOKS: Array<{ id: string; label: string; icon: string; sort: Sort; has: Has }> = [
  { id: 'all', label: 'Everyone', icon: 'visitors', sort: 'recent', has: '' },
  { id: 'bought', label: 'Bought', icon: 'money', sort: 'value', has: 'revenue' },
  { id: 'keen', label: 'Ready to buy', icon: 'bolt', sort: 'intent', has: 'ready' },
  { id: 'stuck', label: 'Got stuck', icon: 'x', sort: 'frustration', has: 'frustration' },
  { id: 'unsure', label: 'Hesitated', icon: 'pause', sort: 'recent', has: 'hesitation' },
  { id: 'known', label: 'Signed in', icon: 'key', sort: 'recent', has: 'identified' },
];

export function useLook() {
  const { route } = useApp();
  // Links from Behaviour and from insights say which visits with "has" (hesitation, frustration…).
  const has = route.params.has;
  return (
    LOOKS.find((l) => l.id === route.params.look) ?? (has ? LOOKS.find((l) => l.has === has) : undefined) ?? LOOKS[0]!
  );
}

export function pickLook(id: string) {
  setParams({ look: id === 'all' ? null : id, has: null });
}

/** Phones: the same choices in one button, next to the filter, instead of a row of six. */
export function LookPicker() {
  const look = useLook();
  return (
    <Popover
      align="right"
      width={240}
      trigger={(open, toggle) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className={`key key-sm inline-flex items-center gap-2 !font-semibold ${open ? 'is-on' : ''}`}
        >
          <Icon name={look.icon} size={16} />
          {look.label}
          <Icon name="chevronDown" size={14} className="text-muted" />
        </button>
      )}
    >
      {(close) => (
        <div className="py-1.5">
          {LOOKS.map((l) => (
            <button
              key={l.id}
              type="button"
              onClick={() => {
                pickLook(l.id);
                close();
              }}
              className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[16px] hover:bg-hover"
            >
              <Icon name={l.icon} size={16} className="text-muted" />
              <span className="flex-1">{l.label}</span>
              {l.id === look.id && <Icon name="check" size={16} strokeWidth={2.25} />}
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}
