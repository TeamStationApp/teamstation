import React, { memo, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'

import { RevealLife, type RowLife, useRevealAtRest } from '../components/Reveal'
import type { MessageView } from './engine/apply'
import { MessageBubble, type MessageBubbleProps } from './MessageBubble'

const written = new WeakMap<object, string>()
/** An object the engine made, as words: made anew with each view it gives. */
function wordsOf(value: object, drawn = value): string {
  const known = written.get(value)
  if (known != null) return known
  const words = JSON.stringify(drawn)
  written.set(value, words)
  return words
}

/** What a bubble draws of its message: who read it, on the person's own only. */
const messageWords = (message: MessageView): string =>
  wordsOf(message, message.mine ? message : { ...message, readBy: undefined })

/** The same of the members: its sender, or those who may have read it. */
function memberWords({ message, members }: MessageBubbleProps): string {
  if (message.mine) return wordsOf(members)
  const sender = members.find(({ userId }) => userId === message.senderUserId)
  return JSON.stringify([sender?.userId, sender?.shortName, sender?.avatarUrl])
}

/** Whether two renders of a row's bubble would say the same, whatever it does. */
function saysTheSame(
  one: MessageBubbleProps,
  other: MessageBubbleProps
): boolean {
  return (
    one.pinned === other.pinned &&
    one.showSenderAvatar === other.showSenderAvatar &&
    messageWords(one.message) === messageWords(other.message) &&
    // Only the line of who read it, on the person's own, draws the chat's.
    (!one.message.mine ||
      (one.conversation.kind === other.conversation.kind &&
        one.conversation.memberCount === other.conversation.memberCount)) &&
    memberWords(one) === memberWords(other)
  )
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
    'media',
    'swipe',
    'swipes',
    'userId',
    'highlighted'
  ] as const)
    if (one[key] !== other[key]) return false
  return (
    one.actions?.join() === other.actions?.join() && saysTheSame(one, other)
  )
}

/**
 * A bubble that a phone draws of plain views until what it says first
 * changes: most rows of a history are only scrolled past. It is then drawn as
 * it was by the views that ease, and changes once those stand, two frames on.
 * One with a picture has them from the start, so as not to load it again.
 */
function RowBubble(props: MessageBubbleProps): React.ReactElement {
  const rest = useRevealAtRest()
  const [life, setLife] = useState<RowLife>(() =>
    Platform.OS === 'web' ||
    props.message.attachments.length > 0 ||
    props.message.preview != null
      ? undefined
      : 'still'
  )
  const [waking, setWaking] = useState(false)
  const last = useRef(props)
  const wakes = life === 'still' && !rest && !saysTheSame(last.current, props)
  if (wakes) {
    setLife('woken')
    setWaking(true)
  }
  // Out of sight, as while the chat is held back, no old words wait past the
  // render that hid them, whose pieces are told to play no exit: the view that
  // comes with the end of a hold is the only one that may be seen.
  const rested = useRef(false)
  const drawn = (wakes || waking) && !rested.current ? last.current : props
  useEffect(() => {
    last.current = drawn
    rested.current = rest
  })
  useEffect(() => {
    if (!waking) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        setWaking(false)
      })
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [waking])
  return (
    <RevealLife.Provider value={life}>
      <MessageBubble {...drawn} />
    </RevealLife.Provider>
  )
}

/**
 * A bubble in the history, drawn again only when what it shows has changed:
 * each view of the engine's renders every mounted row. So what its callbacks
 * do must not depend on the render that made them.
 */
export const HistoryBubble = memo(RowBubble, sameBubble)
