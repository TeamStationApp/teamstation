import type { MessageView } from './engine/apply'

/** More messages than this in one render come with the history's crossfade. */
export const MANY_AT_ONCE = 10

/** A sent draft's room closes, and its message comes, well within this. */
export const SENT_MS = 500

/** What the history has drawn of its conversation so far. */
export interface DrawnHistory {
  ids: Set<string>
  /** The newest message drawn. */
  newest: number
}

type Post = Pick<MessageView, 'id' | 'seq'>

/**
 * How a new list of messages takes the place of the one on show: `arrive`, the
 * messages named growing in at the end; `crossfade`, for a change no growth
 * can carry; or `rest`, in the render that makes it.
 */
export type HistoryChange =
  { how: 'rest' | 'crossfade' } | { how: 'arrive'; ids: string[] }

const REST: HistoryChange = { how: 'rest' }
const CROSSFADE: HistoryChange = { how: 'crossfade' }

export function historyChange(change: {
  drawn: DrawnHistory
  next: readonly Post[]
  /** "No messages yet" is on show. */
  saysNone: boolean
  /** The engine has answered with what the conversation holds. */
  answered: boolean
  /** The history has reached its first position. */
  settled: boolean
  /** The reader is at the newest message, and nothing else holds them. */
  follows: boolean
  /** The history does not fill its pane: rows above would show. */
  short: boolean
}): HistoryChange {
  const { drawn, next } = change
  if (drawn.ids.size === 0) {
    // Until something was drawn, everything belongs to the opening.
    if (next.length === 0 || !change.saysNone) return REST
    if (!change.answered || next.length > MANY_AT_ONCE) return CROSSFADE
    return { how: 'arrive', ids: next.map(message => message.id) }
  }
  if (!change.settled) return REST
  const added = next.filter(message => !drawn.ids.has(message.id))
  if (change.short && added.some(message => message.seq <= drawn.newest))
    return CROSSFADE
  const ids = added
    .filter(message => message.seq > drawn.newest)
    .map(message => message.id)
  if (!change.follows || ids.length === 0) return REST
  return ids.length > MANY_AT_ONCE ? CROSSFADE : { how: 'arrive', ids }
}
