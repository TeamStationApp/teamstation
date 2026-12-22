/**
 * The viewer's own outgoing note and one peer reply quoting it, right after
 * it. A native message-actions run reaches the note through that reply
 * (`Scenarios.nativeOutgoingQuoteAnchor`), so the history must hold exactly
 * one. The reply stays unread, as a real peer reply would be. A post that
 * answers the reply with the note's own id stored no reply of its own, and
 * the history would hold no quote to reach the note through: that fails here.
 */
import assert from 'node:assert'

import { NEUTRAL_CHAT2_TEXT } from '../../../fixtures/chat2Fixture'

export async function postOwnNoteWithReply<P, M extends { id: string }>(
  post: (who: P, body: string, options?: { quoteId?: string }) => Promise<M>,
  { viewer, peer, body }: { viewer: P; peer: P; body: string }
): Promise<{ outgoing: M; reply: M }> {
  const outgoing = await post(viewer, body)
  const reply = await post(peer, NEUTRAL_CHAT2_TEXT.reply, {
    quoteId: outgoing.id
  })
  assert(
    reply.id !== outgoing.id,
    `the peer reply came back as the note itself (${outgoing.id}), not a message of its own`
  )
  return { outgoing, reply }
}
