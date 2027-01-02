import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { createApp } from '../app';
import { createSession, createTeam, createUser } from '../auth/accounts';
import { config } from '../config';
import { createSite } from '../db/app';
import { recordDeploy } from '../grow/deploys';
import { jobOf } from '../ops/queue';
import {
  askForPicture,
  fileOf,
  KEEP,
  keepPicture,
  PICTURE_KIND,
  pictureRelease,
  picturesOf,
  setPictureStore,
  SIZE,
  type Camera,
  type Picture,
  type PictureStore,
} from './pictures';

/** Release pictures, against a stand-in bucket. */
const app = createApp({ trackerJs: '', widgetJs: '', viewJs: '' });
const stamp = Date.now().toString(36);

const files = new Map<string, Uint8Array>();
const store: PictureStore = {
  put: async (k, b) => void files.set(k, b),
  get: async (k) => files.get(k) ?? null,
  remove: async (k) => void files.delete(k),
};
const wasOn = config.pictures.on;
beforeEach(() => {
  files.clear();
  setPictureStore(store);
  config.pictures.on = true;
});
afterAll(() => {
  setPictureStore(undefined);
  config.pictures.on = wasOn;
});

async function workspace(tag: string) {
  const owner = await createUser({ email: `pic-${tag}-${stamp}@example.com`, password: 'a long test password' });
  const team = await createTeam('Test', owner.id);
  const site = await createSite({ domain: `pic-${tag}-${stamp}.example.com`, teamId: team.id });
  return { site, cookie: `rt_s=${await createSession(owner.id)}` };
}
const get = (cookie: string, path: string) =>
  app.request(path, { headers: { Cookie: cookie, Origin: config.appOrigin } });
const picture = (release: string, at: number): Picture => ({
  release,
  at,
  page: '/',
  w: SIZE.width,
  h: SIZE.height,
  boxes: [],
  share: 0,
  before: null,
});
const bytes = (n: number) => new Uint8Array([0xff, 0xd8, n]);

describe('asking for a release picture', () => {
  test('a new release asks once, three minutes later, so the CDN serves the new version first', async () => {
    const w = await workspace('ask');
    const now = Date.now();
    const row = await recordDeploy(w.site.id, { source: 'cli', sha: 'abc1234', message: 'New pricing' }, now);
    // onDeploy does not wait for the job to be written.
    await Bun.sleep(50);
    const job = await jobOf(`picture:${w.site.id}:${row.id}`);
    expect(job).toMatchObject({
      kind: PICTURE_KIND,
      siteId: w.site.id,
      state: 'waiting',
      payload: { release: row.id, at: now },
    });
    expect(job!.runAt - now).toBeGreaterThanOrEqual(3 * 60_000);
    expect(await askForPicture(w.site, row)).toBe(false);
  });

  test('nothing is asked unless PICTURES=1 and a bucket is set: no job waits for a worker that is not there', async () => {
    const w = await workspace('off');
    config.pictures.on = false;
    expect(await askForPicture(w.site, { id: 'rel1', at: Date.now() })).toBe(false);
    config.pictures.on = true;
    setPictureStore(null);
    expect(await askForPicture(w.site, { id: 'rel2', at: Date.now() })).toBe(false);
    setPictureStore(store);
    expect(await askForPicture(w.site, { id: '../../etc', at: Date.now() })).toBe(false);
    expect(await askForPicture(w.site, { id: 'rel3', at: Date.now() })).toBe(true);
  });
});

describe('keeping pictures', () => {
  test(`each site keeps its newest ${KEEP} releases; older pictures leave the bucket`, async () => {
    const w = await workspace('keep');
    for (let i = 0; i < KEEP + 2; i++)
      await keepPicture(w.site.id, picture(`r${i}`, 1000 + i), bytes(i), i % 2 ? bytes(100 + i) : null, store);
    const list = await picturesOf(w.site.id);
    expect(list.length).toBe(KEEP);
    expect(list[0]!.release).toBe(`r${KEEP + 1}`);
    expect(list.at(-1)!.release).toBe('r2');
    expect(files.has(fileOf(w.site.id, 'r0', 'after'))).toBe(false);
    expect(files.has(fileOf(w.site.id, 'r1', 'marked'))).toBe(false);
    expect(files.has(fileOf(w.site.id, 'r2', 'after'))).toBe(true);
    expect(files.has(fileOf(w.site.id, 'r3', 'marked'))).toBe(true);
  });

  test('a release pictured again replaces its own row, never adds a second', async () => {
    const w = await workspace('again');
    await keepPicture(w.site.id, picture('same', 1), bytes(1), null, store);
    await keepPicture(w.site.id, { ...picture('same', 1), share: 4.5 }, bytes(2), null, store);
    const list = await picturesOf(w.site.id);
    expect(list.map((p) => [p.release, p.share])).toEqual([['same', 4.5]]);
  });

  test('a release id that would escape its folder is refused', async () => {
    const w = await workspace('unsafe');
    expect(keepPicture(w.site.id, picture('../x', 1), bytes(1), null, store)).rejects.toThrow('not safe');
  });
});

describe('picturing a release', () => {
  // A stand-in camera: each picture is one byte, and two pictures differ in one box when their bytes differ.
  const shot: string[] = [];
  const camera = (face: number): Camera => ({
    shoot: async (url) => (shot.push(url), bytes(face)),
    compare: async (a, b) =>
      a[2] === b[2]
        ? { boxes: [], share: 0, marked: bytes(0) }
        : { boxes: [{ x: 1, y: 2, w: 3, h: 4 }], share: 0.1, marked: bytes(200 + b[2]!) },
  });

  test('the first release has nothing to compare with; the next is compared with it, and only a change keeps a marked picture', async () => {
    const w = await workspace('release');
    shot.length = 0;
    const first = await pictureRelease(w.site.id, 'a1', 100, camera(1));
    expect(shot).toEqual([`https://${w.site.domain}/`]);
    expect(first).toMatchObject({ release: 'a1', boxes: null, before: null, w: 1280, h: 800 });

    const same = await pictureRelease(w.site.id, 'a2', 200, camera(1));
    expect(same).toMatchObject({ boxes: [], share: 0, before: 'a1' });
    expect(files.has(fileOf(w.site.id, 'a2', 'marked'))).toBe(false);

    const changed = await pictureRelease(w.site.id, 'a3', 300, camera(7));
    expect(changed).toMatchObject({ boxes: [{ x: 1, y: 2, w: 3, h: 4 }], share: 0.1, before: 'a2' });
    expect([...files.get(fileOf(w.site.id, 'a3', 'marked'))!]).toEqual([...bytes(207)]);
    expect((await picturesOf(w.site.id)).map((p) => p.release)).toEqual(['a3', 'a2', 'a1']);
  });

  test('a release pictured late (a retry) is compared with the one before it, not a newer one', async () => {
    const w = await workspace('late');
    await pictureRelease(w.site.id, 'b1', 100, camera(1));
    await pictureRelease(w.site.id, 'b3', 300, camera(3));
    expect(await pictureRelease(w.site.id, 'b2', 200, camera(2))).toMatchObject({ before: 'b1' });
  });

  test('a picture whose earlier file is gone from the bucket says it compared with nothing', async () => {
    const w = await workspace('gone');
    await pictureRelease(w.site.id, 'c1', 100, camera(1));
    files.delete(fileOf(w.site.id, 'c1', 'after'));
    expect(await pictureRelease(w.site.id, 'c2', 200, camera(2))).toMatchObject({ boxes: null, before: null });
  });

  test('without a bucket the job fails in plain words, so the queue tries again later', async () => {
    const w = await workspace('nobucket');
    setPictureStore(null);
    expect(pictureRelease(w.site.id, 'd1', 100, camera(1))).rejects.toThrow('No bucket for pictures');
  });
});

describe('showing pictures', () => {
  test('the owner sees the list and the pictures; a stranger and an unknown picture get nothing', async () => {
    const w = await workspace('show');
    const other = await workspace('other');
    await keepPicture(
      w.site.id,
      { ...picture('rel9', 5), boxes: [{ x: 10, y: 20, w: 30, h: 40 }], share: 0.1, before: 'rel8' },
      bytes(9),
      bytes(99),
      store,
    );

    const list = await get(w.cookie, `/api/sites/${w.site.id}/pictures`);
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      on: true,
      size: SIZE,
      pictures: [{ release: 'rel9', before: 'rel8', boxes: [{ x: 10, y: 20, w: 30, h: 40 }] }],
    });

    const after = await get(w.cookie, `/api/sites/${w.site.id}/pictures/rel9/after.jpg`);
    expect(after.status).toBe(200);
    expect(after.headers.get('content-type')).toBe('image/jpeg');
    expect([...new Uint8Array(await after.arrayBuffer())]).toEqual([...bytes(9)]);
    const marked = await get(w.cookie, `/api/sites/${w.site.id}/pictures/rel9/marked.jpg`);
    expect([...new Uint8Array(await marked.arrayBuffer())]).toEqual([...bytes(99)]);

    expect((await get(w.cookie, `/api/sites/${w.site.id}/pictures/rel8/after.jpg`)).status).toBe(404);
    expect((await get(w.cookie, `/api/sites/${w.site.id}/pictures/rel9/other.png`)).status).toBe(404);
    expect((await get(other.cookie, `/api/sites/${w.site.id}/pictures`)).status).toBeGreaterThanOrEqual(403);
    expect((await get(other.cookie, `/api/sites/${w.site.id}/pictures/rel9/after.jpg`)).status).toBeGreaterThanOrEqual(
      403,
    );
  });
});
