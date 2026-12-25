const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/**
 * The one order of names, wherever divisions are listed by name: natural and
 * without case ("8U" before "10U" before "Majors"), then code points, so two
 * names compare equal only when they are the same.
 */
export function compareNames(a: string, b: string): number {
  const order = natural.compare(a, b)
  if (order !== 0) return order
  return a === b ? 0 : a < b ? -1 : 1
}

const text = new Intl.Collator()

/** The order of `localeCompare`, which makes a collator for every call. */
export const compareText = (a: string, b: string): number => text.compare(a, b)

/** Any one order, for what must only always come out the same, as ids do. */
export const compareIds = (a: string, b: string): number =>
  a === b ? 0 : a < b ? -1 : 1
