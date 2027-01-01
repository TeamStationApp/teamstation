/** The divisions and leagues a team is in, on one line, each name once. */
export function affiliationLine(names: readonly string[]): string {
  return [...new Set(names)].filter(name => name !== '').join(' · ')
}
