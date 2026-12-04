import { fold } from '../../common/search/match'
import { lstrings } from '../locales/strings'
import { conversationPill, conversationTitle } from './chatModel'
import type { MessageView } from './engine/apply'
import type { ConversationListItem } from './engine/engine'

/** A read-only snapshot from authorized local chat state. */
export interface SearchConversation {
  chat: ConversationListItem
  memberNames: readonly string[]
  rosterKnown?: boolean
  messages: readonly MessageView[]
}

export interface HighlightedExcerpt {
  before: string
  match: string
  after: string
}

interface Hit {
  chat: ConversationListItem
  at: string | null
}
export type ChatSearchHit =
  | (Hit & { kind: 'chat' })
  | (Hit & {
      kind: 'message'
      messageId: string
      senderName: string
      excerpt: HighlightedExcerpt
    })

export function chatSearchTitle(chat: ConversationListItem): string {
  return [conversationTitle(chat), conversationPill(chat)]
    .filter(Boolean)
    .join(' · ')
}

// Keep combining sequences, flag pairs and joined emoji together on browsers
// which predate Intl.Segmenter. Match indexes are offsets into the original text.
const fallbackGlyph =
  /\r\n|\p{Regional_Indicator}{2}|.(?:[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}]|\u200d.)*/gsu

/**
 * Look up the match in the fully folded string (including context-sensitive
 * case mapping). Map offsets using folded lengths of original graphemes;
 * matches inside an expanded letter or emoji highlight the entire glyph.
 */
function excerpt(text: string, query: string): HighlightedExcerpt | undefined {
  const start = fold(text).indexOf(query)
  if (start < 0) return undefined
  const end = start + query.length
  const graphemes =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter().segment(text))
      : Array.from(text.matchAll(fallbackGlyph), match => ({
          index: match.index,
          segment: match[0]
        }))
  let offset = 0
  let first = -1
  let last = 0
  for (const [i, glyph] of graphemes.entries()) {
    const next = offset + fold(glyph.segment).length
    if (first < 0 && next > start) first = i
    if (next >= end) {
      last = i
      break
    }
    offset = next
  }
  const from = graphemes[first].index
  const to = graphemes[last].index + graphemes[last].segment.length
  const left = Math.max(0, first - 35)
  const right = Math.min(graphemes.length, last + 36)
  return {
    before: (left > 0 ? '…' : '') + text.slice(graphemes[left].index, from),
    match: text.slice(from, to),
    after:
      text.slice(to, graphemes[right]?.index ?? text.length) +
      (right < graphemes.length ? '…' : '')
  }
}

interface MatchingPost {
  post: MessageView
  snippet: HighlightedExcerpt
}

// Keep only the current query per immutable message projection. Another chat's
// incoming post can reorder these hits without scanning their text again.
const matchesByMessages = new WeakMap<
  readonly MessageView[],
  { query: string; matches: MatchingPost[] }
>()

function matchingPosts(
  messages: readonly MessageView[],
  query: string
): MatchingPost[] {
  const previous = matchesByMessages.get(messages)
  if (previous?.query === query) return previous.matches
  const matches: MatchingPost[] = []
  for (const post of messages) {
    if (post.status !== 'ok') continue
    const snippet = excerpt(post.body, query)
    if (snippet != null) matches.push({ post, snippet })
  }
  matchesByMessages.set(messages, { query, matches })
  return matches
}

export function searchCachedChats(
  source: readonly SearchConversation[],
  input: string
): ChatSearchHit[] {
  const query = fold(input.trim())
  if (query === '') return []
  const hits: ChatSearchHit[] = []
  for (const { chat, memberNames, messages, rosterKnown } of source) {
    if (
      [chatSearchTitle(chat), chat.title, ...memberNames].some(name =>
        fold(name).includes(query)
      )
    ) {
      hits.push({
        kind: 'chat',
        chat,
        at: chat.lastPostAt === undefined ? chat.lastMessageAt : chat.lastPostAt
      })
    }
    for (const { post, snippet } of matchingPosts(messages, query)) {
      hits.push({
        kind: 'message',
        chat,
        messageId: post.id,
        at: post.sentAt,
        senderName: post.mine
          ? lstrings.chat_you
          : (post.senderName ??
            (rosterKnown === true
              ? lstrings.chat_former_member
              : lstrings.chat_search_sender_unavailable)),
        excerpt: snippet
      })
    }
  }
  // The chat engine supplies ISO UTC timestamps with consistent precision.
  const id = (hit: ChatSearchHit): string =>
    hit.kind === 'message' ? hit.messageId : ''
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  return hits.sort((a, b) => {
    const byTime = cmp(b.at ?? '', a.at ?? '')
    if (byTime !== 0) return byTime
    const byChat = cmp(a.chat.id, b.chat.id)
    return byChat !== 0 ? byChat : cmp(id(a), id(b))
  })
}
