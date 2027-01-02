import { answerFromBook } from './answer';
import { Book } from './book';
import { readLinkMap, type Ask, type Options } from './read';

const q = JSON.parse(await Bun.stdin.text()) as {
  map: string;
  asks: Ask[];
  book?: string;
  agent?: string;
  from?: string;
  known?: number;
  most?: number;
};
const o: Options = {
  agent: q.agent,
  from: q.from,
  known: q.known,
  most: q.most,
  progress: (what, n) => console.error(`at ${what} ${n}`),
};
const read = q.book
  ? answerFromBook(Book.open(q.book), q.asks, {
      known: q.known,
      most: q.most,
      progress: (n) => console.error(`at sites ${n}`),
    })
  : readLinkMap(q.map, q.asks, o);
await Bun.write(Bun.stdout, JSON.stringify(await read));
process.exit(0);
