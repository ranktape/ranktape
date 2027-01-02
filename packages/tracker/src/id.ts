/**
 * Locking a signed-in user in the visitor's own browser (packages/shared/src/identity.ts says what is locked
 * and why).
 *
 * rt.js loads this only when the site calls rt.identify() and its owner has a key, once per tab. Kept apart
 * from rt.js because the lock is most of its size.
 */
import { identityLabel } from '@ranktape/shared/src/identity';
import { lockBox, toB64 } from '@ranktape/shared/src/seal';

(function () {
  const w = window as unknown as { __rtSeal?: (key: string, uk: string, plain: string) => Promise<string> };
  w.__rtSeal ??= async (key, uk, plain) =>
    toB64(await lockBox(key, new TextEncoder().encode(plain), identityLabel(uk)));
})();
