/** The person closed the question, or another took its place. That is an answer, not a failure. */
export const waved = (e: unknown): boolean =>
  ['NotAllowedError', 'AbortError', 'ERROR_CEREMONY_ABORTED'].includes(
    (e as { name?: string; code?: string }).name ?? '',
  ) || (e as { code?: string }).code === 'ERROR_CEREMONY_ABORTED';
