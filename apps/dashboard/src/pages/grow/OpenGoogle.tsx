import { useApp } from '../../context';
import { ToGoogle } from '../../components/ToGoogle';
import { BTN } from './trafficKit';

export function useOwnGoogle(): boolean {
  const { me, isAdmin, isDemo } = useApp();
  return Boolean(me?.features.google) && isAdmin && !isDemo;
}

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
