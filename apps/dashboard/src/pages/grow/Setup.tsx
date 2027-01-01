import { Icon } from '../../components/icons';
import { StepRing } from '../../components/kit';
import { usePhone } from '../../media';

export interface Step {
  id: string;
  label: string;
  done: boolean;
  go: () => void;
}

export function Journey({ steps }: { steps: Step[] }) {
  const next = steps.findIndex((s) => !s.done);
  const phone = usePhone();
  const step = steps[next];
  if (phone && step) {
    return (
      <button
        type="button"
        onClick={step.go}
        className="press rise flex w-full items-center gap-3 rounded-[16px] bg-surface px-4 py-3 text-left"
      >
        <StepRing done={steps.filter((s) => s.done).length} total={steps.length} />
        <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-[-0.01em]">{step.label}</span>
        <Icon name="chevronRight" size={16} className="shrink-0 text-muted" />
      </button>
    );
  }
  return (
    <ol className="no-scrollbar rise flex items-center gap-0 overflow-x-auto py-1" aria-label="Your steps">
      {steps.map((s, i) => {
        const isNext = i === next;
        return (
          <li key={s.id} className="flex min-w-0 shrink-0 items-center">
            {i > 0 && (
              <span
                className={`mx-1.5 h-px w-4 sm:w-7 ${steps[i - 1]!.done ? 'bg-[var(--d1)]' : 'bg-[var(--border-strong)]'}`}
              />
            )}
            <button
              type="button"
              onClick={s.go}
              aria-current={isNext ? 'step' : undefined}
              className={`press inline-flex h-9 items-center gap-2 rounded-full pl-1.5 pr-3.5 text-[15px] ${isNext ? 'bg-s1 font-semibold text-on-s1' : s.done ? 'text-ink hover:bg-hover' : 'text-muted hover:bg-hover'}`}
            >
              <span
                className={`grid h-6 w-6 place-items-center rounded-full text-[15px] font-semibold ${s.done ? 'bg-s1 text-on-s1' : isNext ? 'bg-[var(--on-s1)] text-[var(--s1)]' : 'bg-hover'}`}
              >
                {s.done ? <Icon name="check" size={13} /> : i + 1}
              </span>
              {s.label}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
