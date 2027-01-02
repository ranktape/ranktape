import { useCallback, useEffect, useState } from 'react';
import { send, toast, type Me } from './api';
import { DEMO_EMAIL } from './context';
import { usePhone } from './media';

/**
 * Simple and Pro. Pro is every screen and card RankTape has, and what a computer starts on. Simple is the few
 * numbers that matter, and what a phone starts on. The choice belongs to the person, once for their computers
 * and once for their phones; the demo is one account for everybody, so there it stays in the browser.
 */
const KEY = { pc: 'rt-pro', phone: 'rt-pro-phone' } as const;
type Device = keyof typeof KEY;
const START: Record<Device, boolean> = { pc: true, phone: false };
const kept = (on: Device): boolean => {
  try {
    const v = localStorage.getItem(KEY[on]);
    return v === null ? START[on] : v === '1';
  } catch {
    return START[on];
  }
};
/**
 * Which of the two this person looks at on this device, and the way to change it: at once on the screen, then
 * in their account.
 */
export function usePro(me: Me | null, reloadMe: () => void): [pro: boolean, setPro: (on: boolean) => void] {
  const device: Device = usePhone() ? 'phone' : 'pc';
  const [pressed, setPressed] = useState<Partial<Record<Device, boolean>>>({});
  const u = me?.user;
  const own = Boolean(u) && u!.email !== DEMO_EMAIL;
  const pro =
    pressed[device] ?? (own ? (device === 'phone' ? Boolean(u!.proOnPhone) : u!.pro !== false) : kept(device));
  useEffect(() => {
    try {
      localStorage.setItem(KEY[device], pro ? '1' : '0');
    } catch {}
  }, [pro, device]);
  const setPro = useCallback(
    (on: boolean) => {
      setPressed((p) => ({ ...p, [device]: on }));
      window.scrollTo({ top: 0 });
      if (!own) return;
      send('PATCH', '/api/auth/me', device === 'phone' ? { proOnPhone: on } : { pro: on }).then(
        reloadMe,
        (e: Error) => {
          setPressed((p) => ({ ...p, [device]: undefined }));
          toast(e.message, 'bad');
        },
      );
    },
    [own, device, reloadMe],
  );
  return [pro, setPro];
}
