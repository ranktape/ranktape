import type { CSSProperties, ReactNode } from 'react';
import { RowBar } from './kit';
import { Short } from './ui';

interface LineCol<T> {
  key: string;
  head?: string;
  w: number;
  phone?: number;
  get: (r: T) => ReactNode;
  title?: (r: T) => string | undefined;
  strong?: boolean;
}

export function Lines<T>({
  rows,
  id,
  name,
  note,
  icon,
  bar,
  was,
  hue = 'var(--d1)',
  cols,
  onOpen,
  isOpen,
  body,
  side,
  title,
  first = 10,
  head,
  mono,
  wrap,
  empty = 'Nothing in these dates.',
}: {
  rows: T[];
  id: (r: T) => string;
  name: (r: T) => ReactNode;
  note?: (r: T) => ReactNode;
  icon?: (r: T) => ReactNode;
  bar?: (r: T) => number;
  was?: (r: T) => number | undefined;
  hue?: string | ((r: T) => string);
  cols: Array<LineCol<T>>;
  onOpen?: (r: T) => void;
  isOpen?: (r: T) => boolean;
  body?: (r: T) => ReactNode;
  side?: (r: T) => ReactNode;
  title?: (r: T) => string | undefined;
  first?: number;
  head?: string;
  mono?: boolean;
  wrap?: boolean;
  empty?: ReactNode;
}) {
  if (!rows.length && empty === null) return null;
  if (!rows.length) return <p className="px-4 py-10 text-center text-[16px] text-muted">{empty}</p>;
  const size = (c: LineCol<T>): CSSProperties =>
    ({ '--w': `${c.w}px`, '--ph': `${c.phone ?? c.w}px` }) as CSSProperties;
  return (
    <>
      {cols.some((c) => c.head) && (
        <div className={`line-row line-head ${side ? 'line-head-side' : ''}`} aria-hidden>
          {icon && <span className="w-6" />}
          <span className="min-w-0 flex-1">{head}</span>
          {cols.map((c) => (
            <span key={c.key} className="line-col" style={size(c)}>
              {c.head}
            </span>
          ))}
        </div>
      )}
      <Short rows={rows} first={first}>
        {(shown) => (
          <ul className="line-list">
            {shown.map((r, i) => {
              const Tag = onOpen ? 'button' : 'div';
              const on = isOpen?.(r);
              return (
                <li key={id(r)} style={{ '--i': i } as CSSProperties}>
                  <Beside side={side?.(r)}>
                    <Tag
                      type={onOpen ? 'button' : undefined}
                      onClick={onOpen && (() => onOpen(r))}
                      aria-expanded={isOpen ? on : undefined}
                      title={title?.(r)}
                      className={`line-row ${onOpen ? 'press line-press' : ''}`}
                    >
                      {icon && <span className="grid w-6 shrink-0 place-items-center">{icon(r)}</span>}
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-2 leading-[22px]">
                          <span
                            className={`max-w-full truncate ${wrap ? 'line-wrap' : ''} ${note ? 'shrink-0 sm:max-w-[75%]' : ''} ${mono ? 'font-mono text-[15px]' : 'text-[16px] font-medium'}`}
                          >
                            {name(r)}
                          </span>
                          {note && (
                            <span className="min-w-0 truncate text-[15px] text-muted max-sm:hidden">{note(r)}</span>
                          )}
                        </span>
                        {bar && (
                          <RowBar under w={bar(r)} was={was?.(r)} hue={typeof hue === 'function' ? hue(r) : hue} />
                        )}
                      </span>
                      {cols.map((c) => (
                        <span
                          key={c.key}
                          className="line-col tnum"
                          data-strong={c.strong || undefined}
                          data-off={c.phone === 0 || undefined}
                          style={size(c)}
                          title={c.title?.(r)}
                        >
                          {c.get(r)}
                        </span>
                      ))}
                    </Tag>
                  </Beside>
                  {on && body?.(r)}
                </li>
              );
            })}
          </ul>
        )}
      </Short>
    </>
  );
}

const Beside = ({ side, children }: { side: ReactNode; children: ReactNode }) =>
  side ? (
    <div className="flex items-center gap-1">
      <div className="min-w-0 flex-1">{children}</div>
      {side}
    </div>
  ) : (
    <>{children}</>
  );
