/**
 * A query shaped like React Native's URLSearchParams: its pairs in an own
 * field and a `toString`. Copied as an object rather than by its string, that
 * field becomes a stray query key.
 */
export function nativeQuery(query: string): URLSearchParams {
  const native = {
    _searchParams: [...new URLSearchParams(query)],
    toString: () => query
  }
  return native as unknown as URLSearchParams
}
