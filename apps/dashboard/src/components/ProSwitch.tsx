import { useApp } from '../context';
import { Seg } from './ui';

/** Simple or Pro: two halves in the menu behind the round picture, where you can always reach it. */
export function ProSwitch({ className = '' }: { className?: string }) {
  const { pro, setPro } = useApp();
  return (
    <Seg className={className} role="radiogroup" aria-label="How much to show" data-tour="pro">
      {(
        [
          [false, 'Simple', 'The few numbers that matter'],
          [true, 'Pro', 'Every chart and screen'],
        ] as const
      ).map(([on, label, title]) => (
        <button
          key={label}
          type="button"
          role="radio"
          aria-checked={pro === on}
          aria-selected={pro === on}
          title={title}
          onClick={() => pro !== on && setPro(on)}
        >
          {label}
        </button>
      ))}
    </Seg>
  );
}
