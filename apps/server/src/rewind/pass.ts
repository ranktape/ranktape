import { addCopy, copiesIn, copyNo, openCatalogue } from './catalogue';

const [path, agent, ...ids] = process.argv.slice(2);
const db = openCatalogue(path!);
const have = new Set(copiesIn(db));
let bad = 0;
for (const id of ids) {
  const no = copyNo(id);
  if (have.has(no)) continue;
  const r = await fetch(`https://data.commoncrawl.org/cc-index/collections/${id}/indexes/cluster.idx`, {
    headers: { 'User-Agent': agent! },
  });
  if (r.status === 403 || r.status === 429 || r.status === 503) {
    // Asked to slow down: the rest can wait for the next night.
    console.error(`[rewind] the archive said ${r.status}`);
    process.exit(3);
  }
  const long = Number(r.headers.get('content-length'));
  let got = 0;
  const pieces = async function* () {
    for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
      got += p.length;
      yield p;
    }
  };
  try {
    if (!r.ok || !r.body) throw new Error(`it answered ${r.status}`);
    const blocks = await addCopy(db, no, pieces());
    if (got !== long) throw new Error(`it broke off at ${got} of ${long}`);
    console.log(`${id} ${blocks}`);
    bad = 0;
  } catch (e) {
    db.query('DELETE FROM copy WHERE no = ?').run(no);
    console.error(`[rewind] ${id}: ${(e as Error).message}`);
    if (++bad >= 3) process.exit(1);
  }
}
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.close();
process.exit(0);
