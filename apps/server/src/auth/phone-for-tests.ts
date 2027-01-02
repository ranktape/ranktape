import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { config } from '../config';

/** For tests only. */
const sha = (d: Uint8Array | string) => createHash('sha256').update(d).digest();
const b64 = (d: Uint8Array) => Buffer.from(d).toString('base64url');
/** Just enough CBOR for a passkey: small whole numbers, text, bytes and maps. */
function cbor(v: unknown): Buffer {
  const head = (major: number, len: number) =>
    len < 24
      ? Buffer.from([(major << 5) | len])
      : len < 256
        ? Buffer.from([(major << 5) | 24, len])
        : Buffer.from([(major << 5) | 25, len >> 8, len & 255]);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  const m = v as Map<unknown, unknown>;
  return Buffer.concat([head(5, m.size), ...[...m].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}
/**
 * A device with a finger or a face, made of code: it signs as a real one does, so our checks are the real
 * ones.
 */
export class Phone {
  id = randomBytes(32);
  keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  count = 0;
  constructor(private o: { origin?: string; rp?: string; person?: boolean } = {}) {}
  private client = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin: this.o.origin ?? config.appOrigin, crossOrigin: false }));
  private data(attested: boolean): Buffer {
    const n = Buffer.alloc(4);
    n.writeUInt32BE(++this.count);
    const flags = 1 | (this.o.person === false ? 0 : 4) | (attested ? 64 : 0);
    const head = Buffer.concat([sha(this.o.rp ?? new URL(config.appUrl).hostname), Buffer.from([flags]), n]);
    if (!attested) return head;
    const jwk = this.keys.publicKey.export({ format: 'jwk' });
    const cose = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, 'base64url')],
        [-3, Buffer.from(jwk.y!, 'base64url')],
      ]),
    );
    return Buffer.concat([head, Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]);
  }
  make(o: { challenge: string }) {
    const obj = cbor(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', this.data(true)],
      ]),
    );
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(this.client('webauthn.create', o.challenge)),
        attestationObject: b64(obj),
        transports: ['internal'],
      },
    };
  }
  answer(o: { challenge: string }, key: KeyObject = this.keys.privateKey) {
    const auth = this.data(false);
    const client = this.client('webauthn.get', o.challenge);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: b64(client),
        authenticatorData: b64(auth),
        signature: b64(sign('sha256', Buffer.concat([auth, sha(client)]), key)),
      },
    };
  }
}
