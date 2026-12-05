import { asMaybe } from 'cleaners'

import {
  asChatMessage,
  type ChatMessage,
  type ChatMessagePage
} from '../../common/api'
import { sha256Hex, utf8 } from '../walkup/localFileId'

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

export function chatListIds(rows: unknown): Set<string> {
  return new Set(
    Array.isArray(rows) ? rows.map(rowId).filter(id => id !== '') : []
  )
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
    ids: Set<string>
  }

  private globalRefusal?: { at: number; denied: boolean }

  private readonly pages = new Map<string, number>()

  start(): number {
    return ++this.turn
  }

  refuse(id: string): void {
    if (this.refused.get(id)?.denied === true) return
    this.refused.set(id, { at: this.start(), denied: true })
    this.pageChanged(id)
  }

  /** A later successful membership list can reauthorize chat for this account. */
  refuseAll(started: number): boolean {
    if (this.latestList != null && started < this.latestList.at) return false
    const at = this.start()
    this.globalRefusal = { at, denied: true }
    this.latestList = { at, rows: [], ids: new Set() }
    return true
  }

  allows(id: string, started = this.turn): boolean {
    if (
      this.globalRefusal != null &&
      (this.globalRefusal.denied || started <= this.globalRefusal.at)
    )
      return false
    if (
      this.latestList != null &&
      started <= this.latestList.at &&
      !this.latestList.ids.has(id)
    )
      return false
    const refusal = this.refused.get(id)
    return refusal == null || (!refusal.denied && started > refusal.at)
  }

  /** A cached result can hide a room but cannot grant membership. */
  visible(raw: unknown, started = this.turn): unknown {
    if (this.globalRefusal?.denied === true) return []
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
    if (this.globalRefusal != null) this.globalRefusal.denied = false
    const ids = chatListIds(raw)
    for (const id of this.latestList?.ids ?? []) {
      if (ids.has(id) || this.refused.get(id)?.denied === true) continue
      this.refused.set(id, { at: started, denied: true })
      this.pageChanged(id)
    }
    for (const id of ids) {
      const refusal = this.refused.get(id)
      if (refusal != null && started > refusal.at) refusal.denied = false
    }
    this.latestList = { at: started, rows: raw, ids }
    return this.visible(raw)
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
  rows: ChatMessage[],
  visibility?: string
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
    revision: JSON.stringify([
      after,
      through,
      visibility == null ? null : sha256Hex(utf8(visibility))
    ]),
    rows: changes
  }
}

/** Read the encrypted retained rows and the latest sequence through which every page is checked. */
export function retainedChatRows(
  room: string,
  documents: Array<{ body: string; revision: string; changes: boolean }>,
  observed?: (through: number) => void,
  visibility?: string
): ChatMessage[] {
  const messages = new Map<number, ChatMessage>()
  const ranges: Array<{ after: number; through: number }> = []
  let first = Infinity
  const scope = visibility == null ? undefined : sha256Hex(utf8(visibility))
  for (const doc of documents) {
    let page: unknown
    try {
      page = JSON.parse(doc.body)
    } catch {
      continue
    }
    if (!Array.isArray(page)) continue
    let valid = true
    for (const row of page) {
      const message = cachedChatMessage(row)
      if (message?.conversationId !== room) {
        valid = false
        continue
      }
      if (!doc.changes) first = Math.min(first, message.seq)
      if (
        !messages.has(message.seq) ||
        message.clearedAt != null ||
        message.ciphertext === ''
      )
        messages.set(message.seq, message)
    }
    // Only an authoritative change scan under the same membership and block
    // policy proves that no visible edit or deletion occupied a gap.
    if (doc.changes && valid && scope != null && doc.revision.startsWith('[')) {
      try {
        const range: unknown = JSON.parse(doc.revision)
        if (
          Array.isArray(range) &&
          range[2] === scope &&
          Number.isSafeInteger(range[0]) &&
          Number.isSafeInteger(range[1])
        ) {
          ranges.push({ after: Number(range[0]), through: Number(range[1]) })
        }
      } catch {
        // Older or damaged metadata proves no interval.
      }
    }
  }
  const sorted = [...messages.values()].sort((a, b) => a.seq - b.seq)
  if (observed != null && Number.isFinite(first)) {
    // Ordinary pages prove the sequence numbers actually retained. A summary
    // can advertise a much later head without having supplied the intervening edits.
    let contiguous: { after: number; through: number } | undefined
    for (const row of sorted) {
      if (contiguous == null || row.seq > contiguous.through + 1) {
        contiguous = { after: row.seq - 1, through: row.seq }
        ranges.push(contiguous)
      } else contiguous.through = row.seq
    }
    let through = first
    for (const range of ranges.sort((a, b) => a.after - b.after)) {
      if (range.after > through) break
      through = Math.max(through, range.through)
    }
    observed(through)
  }
  return sorted
}
