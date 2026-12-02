/** Drizzle wraps libSQL errors. The unique-constraint text is often on `cause`, not `message`. */
export function isUniqueViolation(err: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const record = current as { message?: unknown; code?: unknown; cause?: unknown };
    const text = `${String(record.message ?? '')} ${String(record.code ?? '')}`;
    if (/unique|constraint|SQLITE_CONSTRAINT/i.test(text)) return true;
    current = record.cause;
  }
  return /unique|constraint/i.test(String(err));
}
