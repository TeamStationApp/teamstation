/** What the `streaming` fixture world made, as its manifest names it. */
export interface StreamingFixture {
  accounts: Record<string, { email: string; userId: string }>
  ids: Record<string, string>
}
