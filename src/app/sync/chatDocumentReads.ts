/** Unknown rows still belong to the API cleaner, which handles their shape. */
function rowId(row: unknown): string {
  return row != null &&
    typeof row === 'object' &&
    'id' in row &&
    typeof row.id === 'string'
    ? row.id
    : ''
}

/** Only a chat history GET uses this page-revision counter. */
export function chatPageRoom(key: string): string | undefined {
  const match = /^\/chat\/conversations\/([^/?]+)\/messages(?:\?|$)/.exec(key)
  if (match == null) return undefined
  try {
    return decodeURIComponent(match[1])
  } catch {
    return undefined
  }
}

/** The membership and page versions for one viewer's open document cache. */
export class ChatDocumentReads {
  private turn = 0
  private readonly refused = new Map<string, { at: number; denied: boolean }>()
  private latestList?: { at: number; rows: unknown[] }
  private readonly pages = new Map<string, number>()

  start(): number {
    return ++this.turn
  }

  refuse(id: string): void {
    this.refused.set(id, { at: this.start(), denied: true })
    this.pageChanged(id)
  }

  allows(id: string, started = this.turn): boolean {
    const refusal = this.refused.get(id)
    return refusal == null || (!refusal.denied && started > refusal.at)
  }

  /** A cached result can hide a room but cannot grant membership. */
  visible(raw: unknown, started = this.turn): unknown {
    if (this.latestList != null && started < this.latestList.at)
      raw = this.latestList.rows
    if (this.refused.size === 0 || !Array.isArray(raw)) return raw
    return raw.filter(row => this.refused.get(rowId(row))?.denied !== true)
  }

  /** A reply to an older list request cannot undo a later confirmation. */
  confirmed(raw: unknown, started: number): unknown {
    if (this.refused.size === 0 || !Array.isArray(raw)) return raw
    if (this.latestList != null && started < this.latestList.at)
      return this.visible(raw, started)
    for (const row of raw) {
      const refusal = this.refused.get(rowId(row))
      if (refusal != null && started > refusal.at) refusal.denied = false
    }
    this.latestList = { at: started, rows: raw }
    return this.visible(raw)
  }

  pageChanged(id: string): void {
    this.pages.set(id, this.pageRevision(id) + 1)
  }

  pageRevision(id: string): number {
    return this.pages.get(id) ?? 0
  }
}
