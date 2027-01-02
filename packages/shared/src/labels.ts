/**
 * The words that go into every lock and fingerprint, so a box made for one thing never opens as another.
 *
 * They can never change. A box opens only with the very words it was locked with, and a website takes its boxes along when it
 * moves from one server to another. That is why they still say what RankTape was called until December 2026.
 */

/** Recordings and identities: what every box is made with, and what a recording's box is tied to. */
export const BOX = 'omhuman recording v1';
export const RECORDING = 'omh-rec-v1';
/** A signed-in person: the box with who they are, and the fingerprint of their id. */
export const IDENTITY = 'omh-id-v1';
export const USER = 'omh-user|';
/** A person's own key from their passkey, and a website's code locked to it. */
export const PERSONAL = 'omhuman personal key v1';
export const SHARE = 'omh-share-v1';
/** A prediction about a release: the receipt handed out when it was locked. */
export const PREDICTION = 'omhuman-prediction-v1';
