import { memo } from 'react'

import { MessageBubble, type MessageBubbleProps } from './MessageBubble'

const written = new WeakMap<object, string>()
/** An object the engine made, as words: made anew with each view it gives. */
function wordsOf(value: object): string {
  const known = written.get(value)
  if (known != null) return known
  const words = JSON.stringify(value)
  written.set(value, words)
  return words
}

/** Whether two renders of a row's bubble would draw the same. */
export function sameBubble(
  one: MessageBubbleProps,
  other: MessageBubbleProps
): boolean {
  for (const key of [
    'engine',
    'files',
    'maxWidth',
    'swipe',
    'swipes',
    'userId',
    'pinned',
    'highlighted',
    'showSenderAvatar'
  ] as const)
    if (one[key] !== other[key]) return false
  return (
    one.conversation.kind === other.conversation.kind &&
    one.conversation.memberCount === other.conversation.memberCount &&
    one.actions?.join() === other.actions?.join() &&
    wordsOf(one.message) === wordsOf(other.message) &&
    wordsOf(one.members) === wordsOf(other.members)
  )
}

/**
 * A bubble in the history, drawn again only when what it shows has changed:
 * each view of the engine's renders every mounted row. So what its callbacks
 * do must not depend on the render that made them.
 */
export const HistoryBubble = memo(MessageBubble, sameBubble)
