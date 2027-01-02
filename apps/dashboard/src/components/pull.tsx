import { useEffect, useRef } from 'react';
import { PULL_CSS, pullHtml, pullTape, type Pull } from '@ranktape/shared';

/**
 * Pull the tape to say yes (packages/shared/src/pull.ts): for the few answers that let someone in or can't be
 * taken back lightly. `onPull` runs when the tape is out. If it returns false (or throws) the answer didn't
 * go through, and the tape goes back in.
 */
export function PullTape({
  say,
  word,
  onPull,
  disabled = false,
  onPage = false,
}: {
  say: string;
  word: string;
  onPull: () => Promise<unknown> | unknown;
  disabled?: boolean;
  onPage?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onPull);
  latest.current = onPull;
  useEffect(() => {
    const root = box.current?.querySelector<HTMLElement>('.pull');
    if (!root) return;
    let gone = false;
    const pull: Pull = pullTape(root, () => {
      void (async () => {
        let ok = false;
        try {
          ok = (await latest.current()) !== false;
        } finally {
          if (!ok && !gone) pull.back();
        }
      })();
    });
    return () => {
      gone = true;
      pull.stop();
    };
  }, [say, word]);
  return (
    <>
      <style href="pull-tape" precedence="default">
        {PULL_CSS}
      </style>
      <div
        ref={box}
        inert={disabled}
        className={`w-full transition-opacity ${disabled ? 'opacity-40' : ''}`}
        style={
          {
            '--pull-track': onPage ? 'var(--surface)' : 'var(--sunken)',
            '--pull-tape': 'var(--s1)',
            '--pull-on': 'var(--on-s1)',
            '--pull-fold': 'var(--brand)',
            '--pull-say': 'var(--muted)',
            '--pull-ground': onPage ? 'var(--page)' : 'var(--surface)',
          } as React.CSSProperties
        }
        dangerouslySetInnerHTML={{ __html: pullHtml({ say, word }) }}
      />
    </>
  );
}
