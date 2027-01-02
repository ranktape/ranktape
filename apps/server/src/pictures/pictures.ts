import { Hono } from 'hono';
import type { Box } from '@ranktape/shared';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { config } from '../config';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import { onDeploy, type Deploy } from '../grow/deploys';
import { HttpError } from '../lib/http';
import { openBucket } from '../ops/backup';
import { enqueue } from '../ops/queue';

/**
 * Before and after pictures of a site's public page for each release. When a release goes live, a job asks a
 * picture worker to picture the home page at 1280×800, the same size every time, and to mark what changed
 * since the last release's picture. The pictures go to the bucket the backups use, under "pictures/"; the
 * list of them is kept in the app database.
 *
 * Off unless PICTURES=1 says a worker runs somewhere and a bucket is set: no job is ever sent where none can
 * be done.
 */

export const PICTURE_KIND = 'release-picture';
/** How many releases' pictures each site keeps; older ones are removed from the bucket. */
export const KEEP = 20;
export const SIZE = { width: 1280, height: 800 } as const;
/** CDNs take a moment to serve a new version everywhere: the picture waits this long after the release. */
const SETTLE_MS = 3 * 60_000;

export interface Picture {
  release: string;
  at: number;
  /** the page pictured (the home page) */
  page: string;
  w: number;
  h: number;
  /** what changed since the release before, in the picture's own pixels; null for a site's first picture */
  boxes: Box[] | null;
  /** the share of the picture that changed, in percent */
  share: number;
  /** the release whose picture this one was compared with */
  before: string | null;
}

/** Where pictures are kept: the backup bucket's "pictures/" folder. Tests put a stand-in here. */
export interface PictureStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  remove(key: string): Promise<void>;
}
let standIn: PictureStore | null | undefined;
export function setPictureStore(s: PictureStore | null | undefined): void {
  standIn = s;
}
function bucketStore(): PictureStore | null {
  const { s3Url, s3Key, s3Secret } = config.backup;
  if (!s3Url || !s3Key || !s3Secret) return null;
  const b = openBucket(s3Url, s3Key, s3Secret);
  const at = (key: string) => `${b.prefix}pictures/${key}`;
  return {
    put: async (key, bytes) => void (await b.client.write(at(key), bytes, { type: 'image/jpeg' })),
    get: async (key) => {
      const f = b.client.file(at(key));
      return (await f.exists()) ? new Uint8Array(await f.arrayBuffer()) : null;
    },
    remove: async (key) => void (await b.client.delete(at(key))),
  };
}
const pictureStore = (): PictureStore | null => (standIn === undefined ? bucketStore() : standIn);
const picturesOn = (): boolean => config.pictures.on && pictureStore() !== null;

const SAFE = /^[A-Za-z0-9_-]{1,80}$/;
const listKey = (siteId: string) => `pictures:${siteId}`;
export const fileOf = (siteId: string, release: string, which: 'after' | 'marked') =>
  `${siteId}/${release}${which === 'marked' ? '-marked' : ''}.jpg`;

export async function picturesOf(siteId: string): Promise<Picture[]> {
  return (await kvGet<Picture[]>(listKey(siteId))) ?? [];
}

/** Asks for a release's picture, once however often it is asked. */
export async function askForPicture(
  site: Pick<Site, 'id'>,
  release: Pick<Deploy, 'id' | 'at'>,
  now = Date.now(),
): Promise<boolean> {
  if (!picturesOn() || !SAFE.test(release.id)) return false;
  return (
    await enqueue(PICTURE_KIND, {
      id: `picture:${site.id}:${release.id}`,
      siteId: site.id,
      payload: { release: release.id, at: release.at },
      runAt: now + SETTLE_MS,
      maxTries: 3,
    })
  ).added;
}

/** Keeps a release's pictures and its place in the list; the releases beyond the newest KEEP leave the bucket. */
export async function keepPicture(
  siteId: string,
  p: Picture,
  after: Uint8Array,
  marked: Uint8Array | null,
  store = pictureStore(),
): Promise<void> {
  if (!store) throw new Error('No bucket for pictures: set BACKUP_S3_URL, BACKUP_S3_KEY and BACKUP_S3_SECRET in .env.');
  if (!SAFE.test(p.release)) throw new Error('A release id that is not safe in a file name');
  await store.put(fileOf(siteId, p.release, 'after'), after);
  if (marked) await store.put(fileOf(siteId, p.release, 'marked'), marked);
  const list = [p, ...(await picturesOf(siteId)).filter((x) => x.release !== p.release)].sort((a, b) => b.at - a.at);
  for (const gone of list.slice(KEEP)) {
    await store.remove(fileOf(siteId, gone.release, 'after'));
    await store.remove(fileOf(siteId, gone.release, 'marked'));
  }
  await kvSet(listKey(siteId), list.slice(0, KEEP));
}

export interface Camera {
  shoot(url: string): Promise<Uint8Array>;
  compare(before: Uint8Array, after: Uint8Array): Promise<{ boxes: Box[]; share: number; marked: Uint8Array }>;
}

/** One release's picture: taken, compared with the newest earlier release's, kept. */
export async function pictureRelease(siteId: string, release: string, at: number, camera: Camera): Promise<Picture> {
  const site = getSite(siteId);
  if (!site) throw new Error('The site is gone.');
  const store = pictureStore();
  if (!store) throw new Error('No bucket for pictures: set BACKUP_S3_URL, BACKUP_S3_KEY and BACKUP_S3_SECRET in .env.');
  const after = await camera.shoot(`https://${site.domain}/`);
  // A release pictured late (a retry) is still compared with the one before it, never with a newer one.
  const earlier = (await picturesOf(siteId))
    .filter((p) => p.release !== release && p.at <= at)
    .sort((x, y) => y.at - x.at)[0];
  const was = earlier ? await store.get(fileOf(siteId, earlier.release, 'after')) : null;
  const cmp = was ? await camera.compare(was, after) : null;
  const p: Picture = {
    release,
    at,
    page: '/',
    w: SIZE.width,
    h: SIZE.height,
    boxes: cmp ? cmp.boxes : null,
    share: cmp?.share ?? 0,
    before: cmp ? earlier!.release : null,
  };
  await keepPicture(siteId, p, after, cmp?.boxes.length ? cmp.marked : null, store);
  return p;
}

// A new release asks for its picture. Registered here, so a release recorded anywhere is pictured.
onDeploy((siteId, row) => {
  if (!row) return;
  const site = getSite(siteId);
  if (site)
    void askForPicture(site, row).catch((e) =>
      console.error('[pictures] asking for a release picture failed:', siteId, (e as Error).message),
    );
});

export const pictureRoutes = new Hono<AppEnv>();
pictureRoutes.get('/:site/pictures', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  return c.json({ on: picturesOn(), size: SIZE, pictures: await picturesOf(site.id) });
});
pictureRoutes.get('/:site/pictures/:release/:which', async (c) => {
  const { site } = await siteAccess(c, c.req.param('site'), 'viewer');
  const release = c.req.param('release');
  const which =
    c.req.param('which') === 'marked.jpg' ? 'marked' : c.req.param('which') === 'after.jpg' ? 'after' : null;
  if (!which || !SAFE.test(release) || !(await picturesOf(site.id)).some((p) => p.release === release))
    throw new HttpError(404, 'No such picture');
  const bytes = await pictureStore()?.get(fileOf(site.id, release, which));
  if (!bytes) throw new HttpError(404, 'No such picture');
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'private, max-age=86400',
  });
});
