import { act } from 'react'

import { userIdOfGumbo } from '../../common/userId'
import type { MessageView } from './engine/apply'
import type {
  ConversationListItem,
  ConversationView,
  MemberView
} from './engine/engine'
import type { MediaRoom } from './mediaTileLayout'

/** Views as the engine hands them to the chat screens, for their tests. */

/** A phone's room for tiles, 390 points wide. */
export const PHONE_ROOM: MediaRoom = { side: 130, sent: 249, received: 247 }

/** Wait for rendered geometry and public animation opacity, with a fixed bound. */
export async function settleChatMessageActions(
  phase?: 'open' | 'closed'
): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const overlay = document.querySelector<HTMLElement>(
      '[data-testid="chat-message-spotlight"]'
    )
    if (overlay == null) return
    const opacity = Number(getComputedStyle(overlay.firstElementChild!).opacity)
    const controls = overlay.querySelector<HTMLElement>(
      '[data-testid="chat-message-spotlight-controls"]'
    )
    const desired =
      phase ??
      (getComputedStyle(overlay).pointerEvents === 'none' ? 'closed' : 'open')
    if (
      desired === 'closed'
        ? opacity === 0
        : opacity === 1 &&
          controls != null &&
          parseFloat(getComputedStyle(controls).height) > 0
    )
      return
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
  throw new Error(`Message actions did not finish their ${phase} transition`)
}

/**
 * Waits for what an exit motion takes away to be gone from the page: a second
 * at most, so one that stays still fails.
 */
export async function untilGone(
  find: () => unknown,
  what = 'it'
): Promise<void> {
  const deadline = Date.now() + 1000
  for (;;) {
    const found = find()
    if (found == null || found === false) return
    if (Date.now() > deadline) throw new Error(`${what} stayed`)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

/**
 * Ends the slide of a `Modal` that has been hidden, as a browser does; jsdom
 * plays no animation.
 */
export async function endModalSlide(): Promise<void> {
  await act(async () => {
    let node = document.querySelector<HTMLElement>('[aria-modal="true"]')
    while (node != null && node !== document.body) {
      const parent: HTMLElement | null = node.parentElement
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
      node = parent
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  })
}

export function chat(
  over: Partial<ConversationListItem> = {}
): ConversationListItem {
  return {
    id: 'cnv_1',
    kind: 'teamMembers',
    title: 'Hawks Members',
    scope: { type: 'team', id: 'tem_hawks' },
    scopeName: 'Hawks',
    lastSeq: 0,
    lastMessageAt: null,
    unread: 0,
    canPost: true,
    canModerate: false,
    locked: false,
    noHolder: false,
    closed: false,
    memberCount: 5,
    unverified: false,
    ...over
  }
}

export function message(over: Partial<MessageView> = {}): MessageView {
  return {
    id: 'msg_1',
    seq: 1,
    epoch: 1,
    senderUserId: userIdOfGumbo(2),
    senderName: 'Hank C',
    mine: false,
    sentAt: '2027-04-01T17:00:00.000Z',
    status: 'ok',
    removedBy: undefined,
    body: 'Game day',
    mentions: [],
    quote: undefined,
    attachments: [],
    edited: false,
    editIds: [],
    reactions: [],
    readBy: [],
    sentBeforeSafetyNumberChange: false,
    ...over
  }
}

export function member(
  userId: string,
  shortName: string,
  over: Partial<MemberView> = {}
): MemberView {
  return {
    userId,
    shortName,
    avatarUrl: null,
    label: 'Member',
    affiliations: '',
    isModerator: false,
    isApprover: false,
    eligible: true,
    hasIdentity: true,
    identityKey: null,
    generation: 1,
    safetyNumberChanged: false,
    ...over
  }
}

export function view(over: Partial<ConversationView> = {}): ConversationView {
  return {
    conversation: chat(),
    messages: [],
    members: [
      member(userIdOfGumbo(1), 'Blair B'),
      member(userIdOfGumbo(2), 'Hank C')
    ],
    typing: [],
    historyLocked: false,
    earlierLost: false,
    unverified: false,
    composer: 'enabled',
    hasEarlier: false,
    readsReady: true,
    ownReadSeq: over.conversation?.lastSeq ?? chat().lastSeq,
    safetyChanges: [],
    ...over
  }
}
