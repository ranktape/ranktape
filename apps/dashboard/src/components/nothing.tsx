import type { ReactNode } from 'react';
import { useData, type Overview } from '../api';
import { useApp } from '../context';
import { navigate } from '../router';
import { Button, Empty } from './ui';

/**
 * Is our line on the site, and can it speak? We look at the site itself, so nobody is asked for what is
 * already there.
 */
export function useLine(ask = true) {
  const { base, isShare } = useApp();
  const setup = useData<{
    server_is_public?: boolean;
    page?: { has_tag?: boolean; blocked_by_security_header?: unknown } | null;
  }>(ask && !isShare ? `${base}/setup` : null);
  const installed = Boolean(setup.data?.page?.has_tag);
  // On the page but stopped by the website's own security rules: nothing can arrive until that is fixed.
  const blocked = installed && Boolean(setup.data?.server_is_public && setup.data.page?.blocked_by_security_header);
  return { looked: setup.data !== null, installed, blocked };
}

/** The way to the line, or to what stops it. Nothing once it is there and speaking. */
export function LineButton({ line }: { line: ReturnType<typeof useLine> }) {
  if (!line.looked || (line.installed && !line.blocked)) return null;
  return (
    <Button variant="primary" onClick={() => navigate({ view: 'settings', params: { tab: 'install' } })}>
      {line.blocked ? 'Fix it' : 'Get the line'}
    </Button>
  );
}

/** Has anyone ever visited, whatever dates are picked? And if nobody has, is our line there? */
export function useNobodyYet() {
  const { base, qs } = useApp();
  const seen = useData<Pick<Overview, 'first_visit_at'>>(`${base}/overview?${qs}`);
  const never = seen.data?.first_visit_at === null;
  const line = useLine(never);
  return { known: Boolean(seen.data || seen.error), never, line };
}

/**
 * A screen with no visits to show. On a site nobody has visited yet, "try other dates" sends a new owner
 * looking for something that isn't there, so it offers the line instead. After the first visit it says what
 * the screen has to say.
 */
export function NoVisits({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  const { canEdit } = useApp();
  const { known, never, line } = useNobodyYet();
  // Neither answer yet: the space is kept, so no sentence flashes by.
  if (!known) return <div className="h-56" aria-hidden />;
  if (!never)
    return (
      <Empty icon={icon} title={title}>
        {children}
      </Empty>
    );
  return (
    <Empty
      icon={icon}
      title={line.blocked ? 'Your website is blocking RankTape' : 'Waiting for your first visitor'}
      action={canEdit ? <LineButton line={line} /> : undefined}
    >
      {line.blocked
        ? 'Nothing can arrive until that is fixed.'
        : line.installed
          ? 'The script is on your site. This fills in by itself.'
          : 'One line on your site, and this fills in by itself.'}
    </Empty>
  );
}
