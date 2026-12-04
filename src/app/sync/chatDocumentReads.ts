import { asMaybe } from 'cleaners'

import {
  asChatMessage,
  type ChatMessage,
  type ChatMessagePage
} from '../../common/api'

const cachedChatMessage = asMaybe(asChatMessage)

/** Unknown rows still belong to the API cleaner, which handles their shape. */
function rowId(row: unknown): string {
  return row != null &&
    typeof row === 'object' &&
    'id' in row &&
    typeof row.id === 'string'
    ? row.id
    : ''
}

/** Membership and the last sequence returned by the conversation collection. */
export function chatListSequences(rows: unknown): Map<string, number> {
  const sequences = new Map<string, number>()
  if (!Array.isArray(rows)) return sequences
  for (const row of rows as unknown[]) {
    const id = rowId(row)
    if (id === '') continue
    const seq =
      row != null && typeof row === 'object' && 'lastSeq' in row
        ? row.lastSeq
        : undefined
    sequences.set(
      id,
      typeof seq === 'number' && Number.isSafeInteger(seq) ? seq : 0
    )
  }
  return sequences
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
  private latestList?: {
    at: number
    rows: unknown[]
    sequences: Map<string, number>
  }

  private readonly pages = new Map<string, number>()

  start(): number {
    return ++this.turn
  }

  refuse(id: string): void {
    if (this.refused.get(id)?.denied === true) return
    this.refused.set(id, { at: this.start(), denied: true })
    this.pageChanged(id)
  }

  allows(id: string, started = this.turn): boolean {
    if (
      this.latestList != null &&
      started <= this.latestList.at &&
      !this.latestList.sequences.has(id)
    )
      return false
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
    if (!Array.isArray(raw)) return raw
    if (this.latestList != null && started < this.latestList.at)
      return this.visible(raw, started)
    const sequences = chatListSequences(raw)
    for (const id of this.latestList?.sequences.keys() ?? []) {
      if (sequences.has(id) || this.refused.get(id)?.denied === true) continue
      this.refused.set(id, { at: started, denied: true })
      this.pageChanged(id)
    }
    for (const id of sequences.keys()) {
      const refusal = this.refused.get(id)
      if (refusal != null && started > refusal.at) refusal.denied = false
    }
    this.latestList = { at: started, rows: raw, sequences }
    return this.visible(raw)
  }

  lastSequence(id: string): number {
    return this.latestList?.sequences.get(id) ?? 0
  }

  pageChanged(id: string): void {
    this.pages.set(id, this.pageRevision(id) + 1)
  }

  pageRevision(id: string): number {
    return this.pages.get(id) ?? 0
  }
}

/** Reconciliation keeps changes without putting unrelated posts into ordinary history pages. */
export function chatChangeDocument(
  room: string,
  page: ChatMessagePage,
  rows: ChatMessage[]
): { key: string; revision: string; rows: ChatMessage[] } {
  const after = page.after ?? 0
  const last = rows.at(-1)?.seq ?? after
  const through =
    page.before != null && page.limit != null && rows.length < page.limit
      ? page.before - 1
      : last
  const changes = rows.filter(
    row =>
      row.kind === 'edit' ||
      row.kind === 'delete' ||
      row.kind === 'moderatorDelete' ||
      row.clearedAt != null ||
      (row.kind === 'post' && row.ciphertext === '')
  )
  return {
    key:
      '/chat/conversations/' +
      encodeURIComponent(room) +
      '/messages/changes?after=' +
      after +
      '&through=' +
      through,
    revision: after + ':' + through,
    rows: changes
  }
}

export function observedChatSequence(revision: string): number {
  const seq = Number(revision)
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : 0
}

/** Read the encrypted retained rows and the latest sequence through which every page is checked. */
export function retainedChatRows(
  room: string,
  documents: Array<{ body: string; revision: string }>,
  observed?: (through: number) => void
): ChatMessage[] {
  const messages = new Map<number, ChatMessage>()
  const ranges: Array<{ after: number; through: number }> = []
  let through = Infinity
  for (const doc of documents) {
    let page: unknown
    try {
      page = JSON.parse(doc.body)
    } catch {
      continue
    }
    if (!Array.isArray(page)) continue
    let last = 0
    for (const row of page) {
      const message = cachedChatMessage(row)
      if (message?.conversationId !== room) continue
      last = Math.max(last, message.seq)
      if (
        !messages.has(message.seq) ||
        message.clearedAt != null ||
        message.ciphertext === ''
      )
        messages.set(message.seq, message)
    }
    const range = /^(\d+):(\d+)$/.exec(doc.revision)
    if (range != null)
      ranges.push({ after: Number(range[1]), through: Number(range[2]) })
    else if (last > 0)
      through = Math.min(
        through,
        Math.max(last, observedChatSequence(doc.revision))
      )
  }
  if (Number.isFinite(through)) {
    for (const range of ranges.sort((a, b) => a.after - b.after)) {
      if (range.after > through) break
      through = Math.max(through, range.through)
    }
    observed?.(through)
  }
  return [...messages.values()].sort((a, b) => a.seq - b.seq)
}
