import { useState } from 'react';
import type { PlaceSeen } from '@ranktape/shared/src/domain';
import { strengthAt } from '@ranktape/shared/src/tape';
import { Tape, type OnTape } from '../pages/grow/Tape';
import { reach } from '../pages/grow/tapeMarks';

/**
 * The first line of the first look: the web as a tape measure, pulled out to where this domain stands, or to
 * where its first link would bring it. The rivals the test finds step onto it as they are found.
 */
export default function PlaceTape({ p, domain, still }: { p: PlaceSeen; domain: string; still: boolean }) {
  const [looked, setLooked] = useState<string | null>(null);
  const at = (place: number) => strengthAt(place, p.of);
  const nice = (place: number) => `#${place.toLocaleString('en-US')}`;
  const you = p.place === null ? null : at(p.place);
  const marks: OnTape[] = [
    ...(you === null ? [] : [{ key: 'you', name: 'You', host: domain, at: you, you: true, says: '' }]),
    ...p.others.map((o) => ({
      key: o.host,
      name: o.name,
      host: o.host,
      at: at(o.place),
      says: `${o.name} is ${nice(o.place)}`,
    })),
  ];
  const ghost = p.first ? { at: at(p.first.place), says: 'With one link' } : null;
  return (
    <Tape
      of={p.of}
      to={reach([...marks.map((m) => m.at), ghost?.at ?? 0])}
      you={you}
      marks={marks}
      ghost={ghost}
      looked={looked}
      onLook={setLooked}
      pull={!still}
      foot={p.from.length > 0 && `Strongest: ${p.from.join(', ')}`}
      label={`${p.place === null ? 'No place yet' : `You at ${nice(p.place)}`}. ${p.others.map((o) => `${o.name} at ${nice(o.place)}`).join(', ')}`}
    />
  );
}
