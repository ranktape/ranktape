/**
 * A page's name on the screen, the way people read it: "/caf%C3%A9" is shown as "/café", "/a%20b" as "/a b".
 *
 * Only for the screen. A request handed to an AI and a command line always carry the address the way a link
 * holds it: anybody can send our script a visit to any address, and read back it could hold whole sentences.
 */
const NOT_SHOWN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/;

export function pageName(page: string): string {
  if (page === '/') return 'Home page';
  try {
    const plain = decodeURIComponent(page);
    // A line end, or a sign that turns the reading direction around, is never shown: the address stays as
    // written.
    return NOT_SHOWN.test(plain) ? page : plain;
  } catch {
    return page;
  }
}
