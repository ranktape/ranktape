import { Hono } from 'hono';
import type { Box } from '@ranktape/shared';
import { siteAccess, type AppEnv } from '../auth/middleware';
import { config } from '../config';
import { getSite, kvGet, kvSet, type Site } from '../db/app';
import { onDeploy, type Deploy } from '../grow/deploys';
import { HttpError } from '../lib/http';
import { openBucket } from '../ops/backup';
import { enqueue } from '../ops/queue';

export const PICTURE_KIND = 'release-picture';
export const KEEP = 20;
export const SIZE = { width: 1280, height: 800 } as const;
const SETTLE_MS = 3 * 60_000;

export interface Picture {
  release: string;
  at: number;
  page: string;
  w: number;
  h: number;
  boxes: Box[] | null;
  share: number;
  before: string | null;
}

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

export async function keepPicture(
  siteId: string,
  p: Picture,
  after: Uint8Array,
  marked: Uint8Array | null,
  store = pictureStore(),
): Promise<void> {
  if (!store) throw new Error('No bucket for pictures: set the backup bucket on the Launch page.');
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

export async function pictureRelease(siteId: string, release: string, at: number, camera: Camera): Promise<Picture> {
  const site = getSite(siteId);
  if (!site) throw new Error('The site is gone.');
  const store = pictureStore();
  if (!store) throw new Error('No bucket for pictures: set the backup bucket on the Launch page.');
  const after = await camera.shoot(`https://${site.domain}/`);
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
