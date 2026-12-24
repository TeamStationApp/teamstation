import {
  createContext,
  useContext,
  useEffect,
  useSyncExternalStore
} from 'react'

import { type ChatCards, type ChatWords, isLive } from './tessChats'
import type { TessChange } from './tessTypes'

/**
 * What the cards and steps of the open chat with Tess read the person's
 * chats through. None where this app cannot read them.
 */
export const ChatCardsContext = createContext<ChatCards | undefined>(undefined)

const never = (): (() => void) => () => {}

/**
 * The title of each of these chats, where the app knows it already. Drawn
 * again only when one of them changes, and following nothing when no chat is
 * named: most replies read none, and there may be hundreds of them.
 */
export function useChatTitles(
  conversationIds: ReadonlyArray<string | undefined>
): Array<string | undefined> {
  const cards = useContext(ChatCardsContext)
  const named = conversationIds.some(id => id != null) ? cards : undefined
  const titles = (): Array<string | undefined> =>
    conversationIds.map(id => (id == null ? undefined : named?.title(id)))
  const snapshot = (): string => (named == null ? '' : JSON.stringify(titles()))
  useSyncExternalStore(named?.subscribe ?? never, snapshot, snapshot)
  return titles()
}

/**
 * What one card shows of the chats its changes are about, reading what a
 * change still waiting needs for as long as the card is drawn. Drawn again
 * only when words of its own change, and following nothing when it is about
 * no chat.
 */
export function useChatWords(
  changes: readonly TessChange[]
): (change: TessChange) => ChatWords {
  const cards = useContext(ChatCardsContext)
  const mine = changes.filter(change => change.chat != null)
  const about = mine.length > 0 ? cards : undefined
  const snapshot = (): string =>
    about == null ? '' : JSON.stringify(mine.map(change => about.of(change)))
  useSyncExternalStore(about?.subscribe ?? never, snapshot, snapshot)
  const live = mine.filter(isLive)
  const key = live.map(change => change.id).join()
  useEffect(
    () => (key === '' ? undefined : cards?.read(live)),
    // The changes themselves are drawn again as their statuses change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cards, key]
  )
  return change =>
    cards?.of(change) ?? { state: isLive(change) ? 'missing' : 'ended' }
}
