const NOT_SHOWN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/;

export function pageName(page: string): string {
  if (page === '/') return 'Home page';
  try {
    const plain = decodeURIComponent(page);
    return NOT_SHOWN.test(plain) ? page : plain;
  } catch {
    return page;
  }
}
