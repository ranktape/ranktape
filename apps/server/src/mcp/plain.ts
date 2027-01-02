/** The schema library's words for a wrong argument, in words an AI (and the person reading along) can act on. */
function plainIssue(message: string): string {
  const oneOf = /^Invalid option: expected one of (.+)$/.exec(message);
  if (oneOf) return `use one of ${oneOf[1]!.replaceAll('|', ', ')}`;
  if (/^Invalid input: expected \w+, received undefined$/.test(message)) return 'this is required';
  const type = /^Invalid input: expected (\w+), received \w+$/.exec(message);
  if (type) return `this should be ${/^[aeiou]/.test(type[1]!) ? 'an' : 'a'} ${type[1]}`;
  const size = /^Too (small|big): expected \w+ to (?:be|have) ([<>]=?)(\S+)(?: (\w+))?$/.exec(message);
  if (size) {
    const limit = `${size[3]}${size[4] ? ` ${size[4]}` : ''}`;
    if (size[2] === '>=') return `at least ${limit}`;
    if (size[2] === '<=') return `at most ${limit}`;
    return `${size[2] === '>' ? 'more' : 'less'} than ${limit}`;
  }
  return message;
}

/**
 * "get_visit needs different arguments. session_id: this is required." From the schema library's own list of
 * problems.
 */
export function plainArgs(
  tool: string,
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): string {
  const lines = issues.map((i) =>
    (i.path.length ? `${i.path.map(String).join('.')}: ${plainIssue(i.message)}` : plainIssue(i.message)).replace(
      /\.+$/,
      '',
    ),
  );
  return `${tool} needs different arguments. ${lines.length ? `${lines.join('; ')}.` : "Check the tool's description and try again."}`;
}
