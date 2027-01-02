import { useApp } from '../../context';
import { ToGoogle } from '../../components/ToGoogle';
import { BTN } from './trafficKit';

/** True for somebody who can bring Google's numbers in with one yes on Google's own page. */
export function useOwnGoogle(): boolean {
  const { me, isAdmin, isDemo } = useApp();
  return Boolean(me?.features.google) && isAdmin && !isDemo;
}

/** One press to Google's own page (getfound/routes.ts). It comes back to Connect by itself. */
export function OpenGoogle() {
  const { base, me } = useApp();
  return (
    <ToGoogle
      checking={me?.features.googleChecking}
      href={`${base}/found/google`}
      className={`press btn-ink inline-flex items-center justify-center rounded-xl font-medium ${BTN}`}
    >
      Connect Google
    </ToGoogle>
  );
}
