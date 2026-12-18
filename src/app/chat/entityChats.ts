import { loadChatCore } from '../../common/chatCrypto/core'
import type { GroupRef } from '../../common/groupCreation'
import type { ChatEngine, ConversationListItem } from './engine/engine'
import type { ChatKeyStore } from './keyRecord'

/** An accessible conversation linked from its owning group. */
export interface ChatLink {
  id: string
  title: string
  label?: string
  preview?: string
}

const GROUP_LABELS: Record<ConversationListItem['kind'], string> = {
  leagueOrg: 'Org',
  leagueUmpires: 'Umpires',
  divisionStaff: 'Staff',
  divisionAllStaff: 'All Staff',
  divisionAnnouncements: 'Announcements',
  teamStaff: 'Staff',
  teamMembers: 'Members',
  teamFans: 'Fans',
  dm: ''
}

/** Membership is decided by the server's list, not the page's management role. */
export function entityChats(
  conversations: ConversationListItem[],
  group: GroupRef
): ChatLink[] {
  return conversations
    .filter(
      chat =>
        chat.kind !== 'dm' &&
        chat.scope?.type === group.kind &&
        chat.scope.id === group.id
    )
    .map(chat => ({
      id: chat.id,
      title: chat.title,
      label: GROUP_LABELS[chat.kind],
      preview:
        chat.previewReadable === true &&
        !chat.locked &&
        !chat.unverified &&
        chat.previewFailed !== true &&
        chat.preview?.trim() !== ''
          ? chat.preview
          : undefined
    }))
}

/**
 * The league's umpire chat in the reader's list, which holds it only while
 * they are one of its members, under the server's title ("QPLL Umpires").
 */
export function umpireChatOf(
  conversations: ConversationListItem[],
  leagueId: string
): { id: string; title: string } | undefined {
  const chat = conversations.find(
    item =>
      item.kind === 'leagueUmpires' &&
      item.scope?.type === 'league' &&
      item.scope.id === leagueId
  )
  return chat == null ? undefined : { id: chat.id, title: chat.title }
}

/**
 * Starts chat on a device that already holds the person's keys, and never
 * enrols one. `unlinked`: it holds none. `notLoaded`: the encryption could
 * not be loaded, and the next call tries again.
 */
export type LinkedStart = () => Promise<'ready' | 'unlinked' | 'notLoaded'>

/**
 * The one start every reader of the engine that may not enrol shares: calls
 * made while it runs join it, and once chat is ready none starts it again. A
 * start that failed rejects for the calls waiting on it, and the next tries
 * again. A device found unlinked is not read again: nothing changes until it
 * is linked, and linking starts the engine itself.
 */
export function linkedStart(
  engine: Pick<ChatEngine, 'status' | 'start' | 'refresh'>,
  store: Pick<ChatKeyStore, 'load'>,
  userId: string,
  loadCore: typeof loadChatCore = loadChatCore
): LinkedStart {
  let starting: ReturnType<LinkedStart> | undefined
  let unlinked = false
  // The engine says `ready` before it has read who is blocked, so a start
  // that failed after that has more to read.
  let unread = false
  const start: LinkedStart = async () => {
    if (engine.status === 'ready') {
      await engine.refresh()
      unread = false
      return 'ready'
    }
    if (!(await loadCore()).ready) return 'notLoaded'
    const record = await store.load(userId)
    if (
      record?.userId !== userId ||
      record.identity == null ||
      record.puks.length === 0
    ) {
      unlinked = true
      return 'unlinked'
    }
    unread = true
    const state = await engine.start(true)
    unread = false
    return state === 'ready' ? 'ready' : 'unlinked'
  }
  return async () => {
    if (starting != null) return await starting
    if (engine.status === 'ready' && !unread) return 'ready'
    if (engine.status !== 'ready' && (unlinked || engine.status !== 'idle'))
      return 'unlinked'
    const mine = start()
    starting = mine
    try {
      return await mine
    } finally {
      starting = undefined
    }
  }
}

/** Restore an already-linked device for previews; never enrol from a group page. */
export function entityPreviewLoader(
  engine: Pick<ChatEngine, 'loadPreview'> | undefined,
  start: LinkedStart | undefined
): (ids: string[]) => Promise<void> {
  return async ids => {
    if (engine == null || start == null || ids.length === 0) return
    // One that failed is tried again on the next call.
    if ((await start().catch(() => undefined)) !== 'ready') return
    await Promise.all(
      ids.map(async id => {
        await engine.loadPreview(id, false).catch(() => undefined)
      })
    )
  }
}
