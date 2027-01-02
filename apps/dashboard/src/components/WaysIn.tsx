import { useCallback, useEffect, useState } from 'react';
import { getJSON, send, toast } from '../api';
import { timeAgo } from '../format';
import { addPasskey, canOffer } from '../signin';
import { PasswordSquares } from './SixNumbers';
import { Icon } from './icons';
import { Button, Field, Input, Modal, Short } from './ui';

/** The same as the server's PASSWORD_LEAST (auth/accounts.ts), which is the one that decides. */
export const PASSWORD_LEAST = 12;

interface Doors {
  browsers: Array<{ id: string; device: string; place: string; seen_at: number; here: boolean }>;
  passkeys: Array<{ id: string; name: string; created_at: number; used_at: number | null }>;
}

const Line = ({
  icon,
  name,
  more,
  children,
}: {
  icon: string;
  name: string;
  more: string;
  children?: React.ReactNode;
}) => (
  <li className="flex items-center gap-4 py-2.5">
    <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[13px] bg-sunken text-ink">
      <Icon name={icon} size={20} />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[16px] font-medium">{name}</span>
      <span className="block truncate text-[15px] text-muted">{more}</span>
    </span>
    {children}
  </li>
);

/** How this account is opened, and where it is open right now. Anything that isn't theirs goes with one press. */
export function WaysIn({ hasPassword, onChanged }: { hasPassword: boolean; onChanged: () => void }) {
  const [doors, setDoors] = useState<Doors | null>(null);
  const [failed, setFailed] = useState('');
  const [can, setCan] = useState(false);
  const [busy, setBusy] = useState('');
  const [changing, setChanging] = useState(false);
  const load = useCallback(
    () =>
      getJSON<Doors>('/api/auth/doors')
        .then((d) => (setDoors(d), setFailed('')))
        .catch((e: Error) => setFailed(e.message)),
    [],
  );
  useEffect(() => {
    void load();
    void canOffer(true).then(setCan);
  }, [load]);
  const act = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    try {
      // A question that was closed is an answer: nothing is said.
      if ((await fn()) !== false) toast(done);
      await load();
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
    setBusy('');
  };
  const others = doors?.browsers.filter((b) => !b.here) ?? [];
  return (
    <section className="card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.012em]">Ways in</h2>
        {can && (
          <Button
            size="sm"
            variant="secondary"
            loading={busy === 'add'}
            onClick={() => void act('add', addPasskey, 'This device opens your account now')}
          >
            Use this device
          </Button>
        )}
      </div>
      <ul className="mt-2">
        <Line icon="mail" name="A code by email" more="Always works" />
        {doors?.passkeys.map((p) => (
          <Line
            key={p.id}
            icon="key"
            name={p.name}
            more={p.used_at ? `Last used ${timeAgo(p.used_at)}` : `Added ${timeAgo(p.created_at)}`}
          >
            <Button
              size="sm"
              variant="ghost"
              loading={busy === p.id}
              onClick={() => void act(p.id, () => send('DELETE', `/api/auth/passkeys/${p.id}`), 'Taken off')}
            >
              Remove
            </Button>
          </Line>
        ))}
        <Line icon="lock" name="Password" more={hasPassword ? 'On' : 'None, so nobody can guess it'}>
          <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>
            {hasPassword ? 'Change' : 'Set one'}
          </Button>
        </Line>
      </ul>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[17px] font-semibold tracking-[-0.012em]">Open right now</h2>
        {others.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            loading={busy === 'all'}
            onClick={() => void act('all', () => send('DELETE', '/api/auth/doors'), 'Only this browser is left')}
          >
            Sign out the others
          </Button>
        )}
      </div>
      {failed && <p className="mt-2 text-[16px] text-muted">{failed}</p>}
      <Short rows={doors?.browsers ?? []} first={3}>
        {(shown) => (
          <ul className="mt-2">
            {shown.map((b) => (
              <Line
                key={b.id}
                icon={/phone|iOS|Android/.test(b.device) ? 'phone' : 'laptop'}
                name={b.device || 'A browser'}
                more={[b.here ? 'This browser' : timeAgo(b.seen_at), b.place].filter(Boolean).join(' · ')}
              >
                {!b.here && (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === b.id}
                    onClick={() => void act(b.id, () => send('DELETE', `/api/auth/doors/${b.id}`), 'Signed out there')}
                  >
                    Sign out
                  </Button>
                )}
              </Line>
            ))}
          </ul>
        )}
      </Short>
      <NewPassword
        open={changing}
        has={hasPassword}
        onClose={() => setChanging(false)}
        onSaved={() => (setChanging(false), onChanged(), void load())}
      />
    </section>
  );
}

function NewPassword({
  open,
  has,
  onClose,
  onSaved,
}: {
  open: boolean;
  has: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [pw, setPw] = useState({ current: '', next: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  return (
    <Modal open={open} onClose={onClose} title={has ? 'Change password' : 'Set a password'}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setMsg('');
          try {
            await send('POST', '/api/auth/password', { current: pw.current || undefined, password: pw.next });
            setPw({ current: '', next: '' });
            toast('Password saved. Other browsers are signed out.');
            onSaved();
          } catch (x) {
            setMsg((x as Error).message);
          }
          setBusy(false);
        }}
      >
        {has && (
          <Field label="Current password">
            <Input
              type="password"
              autoComplete="current-password"
              value={pw.current}
              onChange={(e) => setPw({ ...pw, current: e.target.value })}
              required
            />
          </Field>
        )}
        <div>
          <Field label="New password">
            <Input
              type="password"
              autoComplete="new-password"
              value={pw.next}
              onChange={(e) => setPw({ ...pw, next: e.target.value })}
              maxLength={200}
              required
            />
          </Field>
          <PasswordSquares length={pw.next.length} least={PASSWORD_LEAST} />
        </div>
        {msg && (
          <p role="status" className="text-[16px] text-[var(--critical)]">
            {msg}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={busy} disabled={pw.next.length < PASSWORD_LEAST}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
