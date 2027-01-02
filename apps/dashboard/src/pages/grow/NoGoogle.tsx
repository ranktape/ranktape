import { GoogleWord, withGoogle } from '../../components/googleWord';
import { useApp } from '../../context';
import { navigate } from '../../router';
import { OpenGoogle, useOwnGoogle } from './OpenGoogle';
import { CopyPrompt } from './shared';
import { BTN, BTN_SOFT } from './trafficKit';
import type { TrafficView } from './trafficTypes';

/** A page of Google's numbers without them: it says so once, and hands over the way to get them. */
export function NoGoogle({ v, canEdit }: { v: TrafficView; canEdit: boolean }) {
  const { me, isAdmin } = useApp();
  const own = useOwnGoogle();
  const item = v.plan.find((p) => p.id === 'connect');
  return (
    <section className="card rise flex flex-col items-start gap-6 p-6 sm:p-10">
      <div className="num max-w-[22ch] text-[34px] leading-[1.1] [text-wrap:balance] sm:text-[44px]">
        {withGoogle("Google's numbers aren't here yet")}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {own && <OpenGoogle />}
        {canEdit && item && (
          <CopyPrompt primary={!own} text={item.prompt} id="connect" label="Give it to my AI" className={BTN} />
        )}
        {!own && isAdmin && me?.features.googleSearch && (
          <button
            type="button"
            onClick={() => navigate({ view: 'grow', params: { tab: 'connect' } })}
            className={BTN_SOFT}
          >
            Connect <GoogleWord />
          </button>
        )}
      </div>
    </section>
  );
}
