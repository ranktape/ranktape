import { identityLabel } from '@ranktape/shared/src/identity';
import { lockBox, toB64 } from '@ranktape/shared/src/seal';

(function () {
  const w = window as unknown as { __omhSeal?: (key: string, uk: string, plain: string) => Promise<string> };
  w.__omhSeal ??= async (key, uk, plain) =>
    toB64(await lockBox(key, new TextEncoder().encode(plain), identityLabel(uk)));
})();
