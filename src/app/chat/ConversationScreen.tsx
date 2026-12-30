import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  AppState,
  Keyboard,
  Linking,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated from 'react-native-reanimated'

import { Button, Icon, Screen } from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { Card } from '../components/Card'
import { GlassView } from '../components/GlassView'
import { useHeaderHandoff } from '../components/headerSlot'
import { Reveal } from '../components/Reveal'
import { type SuccessNotice, SuccessToast } from '../components/SuccessToast'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, sprintf } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import {
  clearOnRead,
  inForeground,
  useActiveConversation,
  watchForeground
} from '../push/activeConversation'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { ChatFileOps, TileNode } from './AttachmentView'
import { bubbleSides } from './BubbleFrame'
import { ChatAttentionControl } from './ChatAttentionControl'
import {
  AttentionCancelled,
  ChatHistoryCoordinator,
  discoverAttentionHistory
} from './chatAttentionHistory'
import {
  attentionBodyBelow,
  type AttentionBodyBounds,
  attentionBodyViewed,
  attentionMessages,
  attentionReferences,
  type ChatAttentionSession,
  projectAttentionHistory,
  recordAttentionPage,
  revealAttentionEarlier,
  revealAttentionTarget
} from './chatAttentionModel'
import {
  ChatBlockConfirmation,
  type ChatSafetyAction
} from './ChatBlockConfirmation'
import { chatLinkOrigins } from './chatBrowser'
import { chatBrowserVisible, watchChatBrowser } from './chatBrowserVisibility'
import { copyChatText } from './chatClipboard'
import { sendAllowed } from './chatComposeModel'
import { ChatConversationIdentity } from './ChatConversationIdentity'
import { ChatCrossfade } from './ChatCrossfade'
import { ChatDropTarget } from './ChatDropTarget'
import * as platformFiles from './chatFiles'
import type { PickedFile, PickSource, StagedFile } from './chatFileTypes'
import {
  closesTiles,
  type DrawnHistory,
  type HistoryChange,
  historyChange,
  SENT_MS
} from './chatHistoryChange'
import {
  type ChatHistoryHandle,
  ChatHistoryList,
  useChatHistoryKeyboard
} from './ChatHistoryList'
import { chatHold, holdShows } from './chatHold'
import type { ChatBounds } from './chatInteractionModel'
import { anchorAfterChromeChange, topRow } from './chatLayoutModel'
import { ChatLinkPreviewCard } from './ChatLinkPreviewCard'
import { ChatMediaViewer } from './ChatMediaViewer'
import {
  type ComposerChange,
  type ComposerSelection,
  insertMention,
  mentionIds,
  type MentionRequest,
  mentionRequest,
  type MentionToken,
  reconcileMentions
} from './chatMentionsModel'
import { endsIncomingRun } from './chatMessageRuns'
import type { MessageSource } from './chatMessageSource'
import { captureMessageBounds } from './chatMessageSource'
import {
  actionsFor,
  approvalsIn,
  type MessageAction,
  typingNames
} from './chatModel'
import { useDrawn } from './chatMotion'
import { tellInChat, tellsNotices } from './chatNotices'
import type { PhotoSaving } from './chatPhotos'
import * as platformPhotos from './chatPhotos'
import { ChatScale } from './ChatScale'
import { getChatStyles } from './chatStyles'
import { told } from './chatTold'
import { primeChatVideo } from './chatVideoPrime'
import { ChatViewport, useChatViewport } from './ChatViewport'
import {
  bindUserScroll,
  drawView,
  focusWithin,
  isFinePointer,
  isRestoringPopupFocus,
  readDocumentActive,
  readMessageScrollPosition,
  watchReadDocumentActive
} from './chatWebInteractions'
import {
  type ChatDraft,
  ChatDraftOwner,
  emptyChatDraft,
  newChatWorkspaceState
} from './chatWorkspaceModel'
import {
  canAttachFiles,
  Composer,
  type ComposerPicker,
  isPreparing
} from './Composer'
import { FadedHistory, LiftedView, useComposerLift } from './ComposerLift'
import { FOLLOW_THRESHOLD } from './composerLiftModel'
import { EmojiPicker } from './EmojiPicker'
import { type MessageView, reactionKey } from './engine/apply'
import { ChatPostStands } from './engine/context'
import type { ConversationView, GrantApproval } from './engine/engine'
import { findOriginal, replyExcerpt } from './engine/reply'
import { HeldContent, HeldRowsProvider, useHeldRows } from './HeldContent'
import { HistoryBubble } from './HistoryBubble'
import {
  HeaderPiece,
  HistoryItems,
  HistoryRow,
  RestingRow
} from './HistoryPieces'
import { historyStatusText, sendStatusText } from './historyStatus'
import {
  mediaAvailable,
  type MediaRoom,
  mediaTileSide
} from './mediaTileLayout'
import { MentionPicker } from './MentionPicker'
import { besideBubble, MessageBubble } from './MessageBubble'
import { MessageMenu } from './MessageMenu'
import { isPhoto } from './openedMedia'
import { PinnedMessages } from './PinnedMessages'
import { PinnedMessageSummary } from './PinnedMessageSummary'
import type { ChatScreenEngine } from './screenEngine'
import { useChatLinkPreview } from './useChatLinkPreview'
import { useHistoryMotion } from './useHistoryMotion'
import { FAILURE_MS, photoWords, usePhotoActions } from './usePhotoActions'
import { usePreparations } from './usePreparations'

/** What the screen needs of the platform's file twin. */
export interface ConversationFiles extends ChatFileOps {
  PICK_SOURCES: PickSource[]
  pickFiles: (
    source: PickSource,
    remaining?: number,
    signal?: AbortSignal
  ) => Promise<PickedFile[]>
}

export interface ConversationScreenProps {
  apiBaseUrl?: string
  onOpenLink?: (address: string) => Promise<void>
  engine: ChatScreenEngine
  conversationId: string
  /** The signed-in person, who is never asked to approve their own reset. */
  userId: string
  /** Conversation information and member security, from the identity. */
  onMembers: () => void
  /** The chat's title once it is known, for the header. */
  onTitle?: (title: string) => void
  /** The platform's attachments; `chatFiles` by default. */
  files?: ConversationFiles
  /** Swipe a message right to reply; on phones by default. */
  swipe?: boolean
  /**
   * Test-only: the history's keyboard coordination in place of the platform's.
   * It is a hook, so the screen reads it once, when it mounts.
   */
  historyKeyboard?: typeof useChatHistoryKeyboard
  /** Test-only: the composer's lift in place of the platform's, a hook too. */
  composerLift?: typeof useComposerLift
  embedded?: boolean
  /** Wide workspaces keep their identity inside the conversation pane. */
  paneHeader?: boolean
  active?: boolean
  readingSession?: number
  draft?: ChatDraft
  draftOwner?: ChatDraftOwner
  onDraftChange?: (draft: ChatDraft) => void
  /** The app's own toast, which outlives the screen. */
  onNotice?: (message: string, tone?: 'error') => void
  /** The platform's work with photos; `chatPhotos` by default. */
  saving?: PhotoSaving
}

/**
 * Whether what is on screen can be read now: a visible page in a browser,
 * and an app in the foreground on a phone.
 */
function readableNow(): boolean {
  return readDocumentActive() && inForeground() && !chatBrowserVisible()
}

/**
 * How often a chat not open yet is tried again on a timer, and how many
 * times: past them, only the engine's notices try it.
 */
export const OPEN_RETRY_MS = 2000
export const OPEN_TRIES = 8

/**
 * How long a pass that counts attention waits for each measure. One that lost
 * a measure to its limit is made again with the next, longer because a busy
 * phone can take the same time for each; after the last it is let be. A new
 * pass starts from the first again: a measure is seldom late twice.
 */
const MEASURE_LIMITS_MS = [150, 300, 600, 1200, 2400]

/**
 * How long an explicit jump's animated scroll may go without a scroll event
 * before it counts as landed. A throttled Android stream need not report the
 * final offset.
 */
const JUMP_LANDING_QUIET_MS = 400

/**
 * How long after a jump's request a phone's history list may still be holding
 * the jump's scroll. Legend List 3.6.0 holds an imperative scroll while it
 * settles after a data change and runs it after at most 800 ms plus two
 * stable frames (IMPERATIVE_SCROLL_SETTLE_MAX_WAIT_MS in runWhenReady,
 * react-native.mjs:7013 and :7044). Recheck this on a Legend List upgrade.
 */
export const JUMP_SCROLL_START_MAX_MS = 900

/**
 * How many times a phone's list may answer a restore short of its target
 * before the screen stops checking the row (each check is 150 ms later).
 */
const CUT_SHORT_ANSWERS = 8

/**
 * How long the end of the history must keep its place before a reader held
 * there is taken by where they are again: longer than a phone's list waits
 * between two scroll events (100 ms), so the last of them has arrived.
 */
export const GROWTH_QUIET_MS = 250
/** An iPhone's rows this far from the end, in points, are seen to jump there. */
const FOLLOW_STEP = 8
/** How often a row is looked for, at least, before it counts as not there. */
const MEASURE_LOOKS = 20
/** How long after a hold's end its rows are measured, and fade in. */
const HOLD_LAID_MS = 150
/** How long an opened history may still be measuring its first rows. */
export const OPENING_MS = 500

/** How often, and how many times, Android is asked again for an offset. */
const ASK_AGAIN_MS = 40
const ASKS = 25

/** An explicit jump's animated scroll, from its request until it lands. */
interface JumpLanding {
  target: number
  timer: ReturnType<typeof setTimeout> | undefined
  /**
   * The list may not have started the jump's scroll yet: nothing can land,
   * and a drag does not end the landing, since the list runs the jump anyway.
   */
  held: boolean
  holdTimer: ReturnType<typeof setTimeout> | undefined
}

function endJumpLanding(
  landing: React.RefObject<JumpLanding | undefined>
): void {
  clearTimeout(landing.current?.timer)
  clearTimeout(landing.current?.holdTimer)
  landing.current = undefined
}

const keyOfMessage = (message: MessageView): string => message.id
const keyOfNotice = (notice: Notice): string => notice.key
const keyOfApproval = (approval: GrantApproval): string =>
  String(approval.requestId)
const NO_NOTICES: Notice[] = []

/** Rows that change out of sight, or all of them, which are faded out. */
type Resting = ReadonlySet<string> | 'all'
const NONE_REST: Resting = new Set<string>()

/** The photo or video shown over the whole app. */
interface Viewing {
  conversationId: string
  /** Its message, and which of that one's it was opened on. */
  id: string
  attachmentId: string
  closing?: 'return'
  element?: HTMLVideoElement
}

/** How long the chat may be read again before a line says so. */
const HOLD_WORDS_MS = 1000

/** How long a view that ends a hold may take to be drawn. */
const HOLD_DRAWN_MS = 2200

/** How long the rows a view changes out of sight take to be drawn again. */
const RESTING_MS = 100

/** How long an arriving row may take to be drawn by the list, to grow in. */
const ARRIVAL_MS = 1000

/** The number of the view, if what it holds may be shown at all. */
const numberOf = (view: ConversationView): number | undefined =>
  view.rereading === true ? undefined : view.doubt

/** Names what a row draws that can change its size. */
function rowContent(
  view: ConversationView,
  message: MessageView,
  notices: Notice[] | undefined
): string {
  return JSON.stringify([
    message.status,
    message.body,
    message.edited,
    message.senderName,
    message.attachments.length,
    message.preview == null
      ? undefined
      : [
          message.preview.url,
          message.preview.title,
          message.preview.description
        ],
    message.quote == null
      ? undefined
      : [message.quote.status, message.quote.authorName, message.quote.snippet],
    message.sentBeforeSafetyNumberChange,
    // Drawn on the person's own only.
    message.mine ? message.readBy.length : 0,
    view.pins?.some(pin => pin.messageId === message.id),
    notices?.map(keyOfNotice)
  ])
}

/** How long after the banner has gone the composer has its whole height. */
const SWAP_REST_MS = 50

/** The room above and below the pinned band, in rem. */
const PIN_BAND_PADDING_REM = 0.25

/** A notice in the stream: a safety number change, or where history ends. */
type Notice =
  | { kind: 'lost'; key: string }
  | { kind: 'safety'; key: string; name: string | undefined }

/**
 * Where notices fall among the messages: a safety number change by its time,
 * and the end of what can be opened after the last lost message.
 */
function noticesIn(view: ConversationView | undefined): Map<number, Notice[]> {
  const notices = new Map<number, Notice[]>()
  if (view == null) return notices
  const addNotice = (index: number, notice: Notice): void => {
    notices.set(index, [...(notices.get(index) ?? []), notice])
  }
  if (view.earlierLost) {
    let lastLost = -1
    view.messages.forEach((message, index) => {
      if (message.status === 'lost') lastLost = index
    })
    addNotice(lastLost + 1, { kind: 'lost', key: 'lost' })
  }
  for (const change of view.safetyChanges) {
    let index = view.messages.findIndex(
      message => Date.parse(message.sentAt) > change.at
    )
    if (index === -1) index = view.messages.length
    addNotice(index, {
      kind: 'safety',
      key: `safety-${change.seq}`,
      name: change.name
    })
  }
  return notices
}

/**
 * One chat. Messages in bubbles with who sent them and, on the person's
 * own, who has read them; a typing line; banners for locked history, a
 * chain break and an unverified membership record; a long-press menu
 * (reply, react, edit, delete, and Delete for everyone for moderators);
 * swipe-to-reply on phones; and the composer, which shows only where the
 * person may post and is held off while history is locked.
 */
export function ConversationScreen(
  props: ConversationScreenProps
): React.ReactElement {
  const { engine, conversationId, userId, onMembers, onTitle } = props
  const files = props.files ?? platformFiles
  const saving = props.saving ?? platformPhotos
  const savesPhotos = saving.photoActions()
  const swipe = props.swipe ?? Platform.OS !== 'web'
  const theme = useTheme()
  const styles = getStyles(theme)
  const shared = getChatStyles(theme)
  const window = useWindowDimensions()
  const bubbleWidth = Math.min(window.width * 0.7, theme.rem(22))
  const insets = useInsets()
  const breakpoint = useBreakpoint()
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  // The history is as wide as the window until it says otherwise, in a pane.
  const [paneWidth, setPaneWidth] = useState<number>()
  const rowWidth =
    Math.min(paneWidth ?? window.width, window.width) -
    Math.max(margin, insets.left) -
    Math.max(margin, insets.right)
  const tileSide = mediaTileSide({
    windowWidth: window.width,
    finePointer: isFinePointer()
  })
  const [sentRoom, receivedRoom] = [true, false].map(mine =>
    mediaAvailable({
      maxWidth: bubbleWidth,
      rowWidth,
      beside: besideBubble(theme, mine, window.fontScale),
      inset: bubbleSides(theme, mine)
    })
  )
  const mediaRoom = useMemo(
    (): MediaRoom => ({
      side: tileSide,
      sent: sentRoom,
      received: receivedRoom
    }),
    [tileSide, sentRoom, receivedRoom]
  )
  const [paneHeaderHeight, setPaneHeaderHeight] = useState(theme.rem(3.5))
  const [composerSize, setComposerSize] = useState({
    height: theme.rem(3.25),
    drawer: 0
  })
  const composerMeasured = useRef(composerSize)
  // Eased by the notice, and followed by the controls over it alone.
  const [noticeHeight] = useState(() => told(0))
  const [pinHeight, setPinHeight] = useState(0)
  const [composerPicker, setComposerPicker] = useState<ComposerPicker>()
  const attachmentPanel = composerPicker === 'attachments'
  const composerOverlay = composerPicker != null
  const [handoffWidth, setHandoffWidth] = useState<number>()
  const viewport = useChatViewport({
    // Covered or sliding, the conversation keeps the open panel's room.
    attachmentPanel,
    handoffWidth,
    paneHeader: props.paneHeader === true ? paneHeaderHeight : 0,
    composer: composerSize.height,
    measuredDrawer: composerSize.drawer,
    pins: pinHeight
  })
  const readableTop = useRef(viewport.readableTop)
  readableTop.current = viewport.readableTop
  const contentTop = useRef(viewport.contentTop)
  contentTop.current = viewport.contentTop
  const focusComposer = useRef<(selection?: ComposerSelection) => void>(
    () => {}
  )
  const registerComposerFocus = useCallback(
    (focus: (selection?: ComposerSelection) => void): (() => void) => {
      focusComposer.current = focus
      return () => {
        if (focusComposer.current === focus) focusComposer.current = () => {}
      }
    },
    []
  )
  const identityPress = useRef(onMembers)
  const reducedMotion = useMotionPreference(true)
  const historyMotion = useHistoryMotion()
  const reducedNow = useRef(reducedMotion)
  reducedNow.current = reducedMotion
  const slideHistory = useRef(historyMotion.slide)
  slideHistory.current = historyMotion.slide
  const crossfadeHistory = useRef(historyMotion.crossfade)
  crossfadeHistory.current = historyMotion.crossfade

  const [localDraftOwner] = useState(() => {
    const state = newChatWorkspaceState()
    state.drafts.set(conversationId, props.draft ?? emptyChatDraft())
    return new ChatDraftOwner(state)
  })
  const draftOwner = props.draftOwner ?? localDraftOwner
  const attentionSession = useRef<ChatAttentionSession | undefined>(
    draftOwner.attention(conversationId)
  )
  const historyCoordinator = useRef(new ChatHistoryCoordinator())
  const historyGeneration = useRef(0)
  const readingVisit = useRef<object>({})
  const foregroundHistory = useRef<
    { conversationId: string; visit: object } | undefined
  >(undefined)
  const backgroundReading = useRef<
    | {
        anchor: { id: string; relativeY: number } | undefined
        offset: number
        following: boolean
        generation: number
      }
    | undefined
  >(undefined)
  const [attentionRevision, setAttentionRevision] = useState(0)
  const [attentionLoading, setAttentionLoading] = useState(false)
  const [attentionFailed, setAttentionFailed] = useState(false)
  const [attentionCount, setAttentionCount] = useState(0)
  const attentionShown = useRef(false)
  attentionShown.current = attentionLoading || attentionFailed
  const attentionTargets = useRef<string[]>([])
  /** Where in its row the body of a message in the count was last measured. */
  const attentionPlaces = useRef(new Map<string, AttentionBodyBounds>())
  const discovering = useRef(false)
  const retryDiscovery = useRef(false)
  const discoveryPaused = useRef(false)
  const visited = useRef<string | undefined>(undefined)
  const resuming = useRef(false)
  const headerIdentity = useRef<React.ComponentRef<typeof View>>(null)
  const bodyRefs = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const refreshAttention = useRef<(manual?: boolean) => void>(() => {})
  const committed = useRef(0)
  const paneActive = useRef(props.active !== false)
  paneActive.current = props.active !== false
  // The engine is reading the conversation again: what is drawn from the last
  // view stays in its place, hidden, until a view the engine stands by is.
  const { frame } = viewport
  const hold = useMemo(
    () =>
      chatHold(
        engine,
        conversationId,
        () => paneActive.current && readDocumentActive() && inForeground(),
        () => frame.current
      ),
    [engine, conversationId, frame]
  )
  const doubt = useSyncExternalStore(hold.subscribe, hold.current, hold.current)
  /** Whether what is drawn is held back, asked of the engine now. */
  const isHeld = (): boolean => {
    const drawn = latestView.current
    return drawn != null && !holdShows(hold.current(), numberOf(drawn))
  }
  // The engine's last view that was whole, as it gave it.
  const wholeView = useRef<ConversationView | undefined>(undefined)
  /**
   * The conversation as the person knows it: the engine's own view, and while
   * that is being read again, the last whole one, if there has been one.
   */
  const heldView = (id = conversationId): ConversationView | undefined => {
    const now = engine.view(id)
    if (now?.rereading !== true) return now
    const kept = wholeView.current
    return kept?.conversation.id === id ? kept : now
  }
  /**
   * The same as it was last published: the engine builds its view anew each
   * time it is asked, from every message loaded.
   */
  const knownView = (): ConversationView | undefined => {
    const known = wholeView.current
    return known?.conversation.id === conversationId ? known : heldView()
  }
  /**
   * Work that must see the conversation whole: it waits for the end of a hold,
   * and starts again when one began as it ran, whatever came of it.
   */
  const outsideHold = async <T,>(
    work: () => Promise<T>,
    cancelled: () => boolean = () => false
  ): Promise<T> => {
    for (;;) {
      let deadline = Infinity
      while (isHeld()) {
        if (hold.current() === undefined) {
          await engine.settled?.(conversationId)
          // The view that ended it is drawn a moment later.
          deadline = Date.now() + HOLD_DRAWN_MS
        }
        if (!isHeld()) break
        if (!mounted.current || !paneActive.current || Date.now() > deadline)
          throw new AttentionCancelled()
        await new Promise<void>(resolve => setTimeout(resolve, 10))
      }
      const before = hold.current()
      const outcome = await work().then(
        value => ({ value }),
        (error: unknown) => ({ error })
      )
      if (before !== hold.current() && mounted.current && !cancelled()) continue
      if ('error' in outcome) throw outcome.error
      return outcome.value
    }
  }
  /** The pane the rows are read in, on the screen now. */
  const readerPane = (): DOMRect | undefined =>
    (Platform.OS === 'web'
      ? scroller.current?.getNativeScrollRef()
      : viewport.frame.current
    )?.getBoundingClientRect()
  const publishView = (next: ConversationView | undefined): void => {
    if (next == null) wholeView.current = undefined
    else if (next.rereading !== true) wholeView.current = next
    else {
      // What was drawn stays as it was, as one; a conversation that has shown
      // nothing yet keeps nothing. A page or a search under way is of the
      // conversation as it was.
      historyGeneration.current += 1
      if (prepend.current != null) dropPage()
      const drawn = nextView.current ?? latestView.current
      if (
        wholeView.current?.conversation.id === conversationId &&
        drawn?.conversation.id === conversationId
      )
        return
    }
    const pending = new Set(
      latestView.current?.messages
        .filter(
          message => message.status === 'locked' || message.status === 'lost'
        )
        .map(message => message.id)
    )
    const native = Platform.OS !== 'web'
    // The recovery notice changes before the decrypted rows arrive. Both
    // updates resize content above the reader and belong to one restoration.
    const recoveryNoticeChanged =
      native &&
      pending.size > 0 &&
      next != null &&
      latestView.current?.historyRecovery !== next.historyRecovery
    if (
      (recoveryNoticeChanged ||
        next?.messages.some(
          message => message.status === 'ok' && pending.has(message.id)
        ) === true) &&
      scrolled.current.hasPosition &&
      !scrolled.current.followNewest &&
      (restoreAnchor.current == null ||
        (native &&
          restoreAnchor.current !== settlingAnchor.current?.anchor &&
          prepend.current == null &&
          backgroundReading.current == null)) &&
      measuringJump.current == null &&
      menuReading.current == null
    ) {
      // Decryption can resize every mounted row in one commit. Save the reader
      // before that layout: its compensated offset can otherwise look like the
      // end of the previous, shorter history before content-size catches up.
      const physical = readMessageScrollPosition(
        scroller.current,
        messageRefs.current
      )
      const pane = readerPane()
      const offset =
        physical?.offset ??
        scroller.current?.state()?.scroll ??
        scrolled.current.offset
      // Layout can shift between the last throttled scroll event, or a row's
      // last measure in a browser, and decryption. Capture the mounted rows in
      // the same frame as the reader.
      const positions =
        pane == null || pane.height === 0
          ? messagePositions.current
          : new Map(
              [...messageRefs.current].flatMap(([id, row]) => {
                const rect = row.getBoundingClientRect()
                return rect.height > 0
                  ? [[id, rect.top - pane.top + offset] as const]
                  : []
              })
            )
      // Keep the first row the reader sees whole. A row starting under the
      // floating header grows past it when it unlocks; holding that row would
      // push every row the reader can actually read down by its growth.
      const identity = native
        ? headerIdentity.current?.getBoundingClientRect()
        : undefined
      // In the app header the identity sits inside the glass with a small
      // margin. A message immediately below it is already readable.
      const top =
        pane != null &&
        identity != null &&
        identity.height > 0 &&
        (latestView.current?.pins?.length ?? 0) === 0
          ? identity.bottom - pane.top
          : readableTop.current
      const whole = [...positions]
        .filter(
          ([, y]) => y - offset >= top && y - offset < scrolled.current.height
        )
        .sort((a, b) => a[1] - b[1])[0]
      const anchor =
        whole == null
          ? (physical?.anchor ?? scrolled.current.anchor)
          : { id: whole[0], relativeY: whole[1] - offset }
      if (anchor != null) {
        restoreAnchor.current = { ...anchor }
        scrolled.current.anchor = restoreAnchor.current
        restoreTarget.current = offset
        atBottom.current = false
        settlingAnchor.current = { anchor: restoreAnchor.current, checks: 0 }
        if (native && nativeUserScroll.current !== 'drag') {
          nativeUserScroll.current = undefined
          nativeMomentumFromDrag.current = false
        }
      }
    }
    const drawn = latestView.current
    if (next != null && drawn != null && drawn.doubt !== next.doubt)
      keepAttention(next)
    showView(
      next == null
        ? undefined
        : projectAttentionHistory(next, attentionSession.current)
    )
  }
  /**
   * On the view that ends a hold, before anything is measured: the badge
   * counts only what is still there.
   */
  const keepAttention = (next: ConversationView): void => {
    const session = attentionSession.current
    if (session == null || attentionTargets.current.length === 0) return
    const there = new Set(
      attentionMessages(next, userId, session).map(message => message.id)
    )
    attentionTargets.current = attentionTargets.current.filter(id =>
      there.has(id)
    )
    setAttentionCount(attentionTargets.current.length)
  }
  // Every message drawn since the conversation opened: one drawn before never
  // arrives again.
  const drawnHistory = useRef<DrawnHistory>({ ids: new Set(), newest: 0 })
  const settledHistory = useRef(false)
  // Messages about to come, until when each may be drawn first to do so.
  const arriving = useRef(new Map<string, number>())
  // Until when growth at the end is a message's coming, which a follower rides.
  const ridesUntil = useRef(0)
  // Until when such growth is a change further up, which takes its place at
  // once: ridden to, the rows below it would go down first and come back.
  const placesUntil = useRef(0)
  // On a phone, the newest row at the height it had, as an edit leaves it
  // shorter: until the rows have ridden down by what it lost (`less`).
  const [rowHold, setRowHold] = useState<{ id: string; height: number }>()
  const less = useRef(0)
  const releaseRow = useCallback((): void => {
    less.current = 0
    setRowHold(undefined)
  }, [])
  useEffect(() => {
    if (rowHold == null) return
    // Should its new height never be told of.
    const timer = setTimeout(releaseRow, ARRIVAL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [rowHold, releaseRow])
  /** When the history first had something to show. */
  const openedAt = useRef<number | undefined>(undefined)
  // The view the history's crossfade is about to put on show.
  const nextView = useRef<ConversationView | undefined>(undefined)
  const [resting, setResting] = useState<Resting>(NONE_REST)
  useEffect(() => {
    if (resting === NONE_REST) return
    // The list draws its rows again a render or two after this one.
    const timer = setTimeout(() => {
      setResting(NONE_REST)
    }, RESTING_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [resting])
  /** The reader is at the newest message, and nothing else holds them. */
  const followsNewest = (): boolean =>
    restoreAnchor.current == null &&
    restoreTarget.current == null &&
    measuringJump.current == null &&
    prepend.current == null &&
    readsAtEnd()
  /** How the messages of a view take the place of those on show. */
  const changeTo = (next: ConversationView): HistoryChange => {
    const current = nextView.current ?? latestView.current
    const { height, content, hasPosition } = scrolled.current
    settledHistory.current ||=
      drawnHistory.current.ids.size > 0 &&
      !initialFollow.current &&
      height > 0 &&
      content > 0 &&
      (hasPosition || Platform.OS !== 'web') &&
      restoreAnchor.current == null &&
      restoreTarget.current == null
    return historyChange({
      drawn: drawnHistory.current,
      next: next.messages,
      saysNone: current?.messages.length === 0 && !current.earlierLost,
      answered: answered.current,
      settled: settledHistory.current,
      follows: followsNewest(),
      short: height > 0 && content > 0 && content - height < 1,
      closes:
        Platform.OS === 'android' &&
        current != null &&
        closesTiles(current.messages, next.messages, id =>
          messageRefs.current.has(id)
        )
    })
  }
  /**
   * The rows that a view changes out of sight. As it changes several, which
   * unlocks a history, so are those that start above what a reader further up
   * reads: they would push it down for as long as they grew.
   */
  const outOfSight = (next: ConversationView): Resting => {
    const current = latestView.current
    const pane = viewport.frame.current?.getBoundingClientRect()
    if (current == null || pane == null || pane.height <= 0) return NONE_REST
    const before = noticesIn(current)
    const after = noticesIn(next)
    const was = new Map(
      current.messages.map((message, index) => [message.id, index] as const)
    )
    const changed: Array<{ id: string; box: DOMRect }> = []
    next.messages.forEach((message, index) => {
      const row = messageRefs.current.get(message.id)
      const old = was.get(message.id)
      if (row == null || old == null) return
      if (
        rowContent(current, current.messages[old], before.get(old)) ===
        rowContent(next, message, after.get(index))
      )
        return
      const box = row.getBoundingClientRect()
      if (box.height > 0) changed.push({ id: message.id, box })
    })
    const reads = pane.top + readableTop.current
    const above = changed.length > 1 && !readsAtEnd()
    const found = changed.filter(
      ({ box }) =>
        box.bottom <= pane.top ||
        box.top >= pane.bottom ||
        (above && box.top < reads - 0.5)
    )
    return found.length === 0 ? NONE_REST : new Set(found.map(({ id }) => id))
  }
  /**
   * Words changed under a phone's follower, or a message deleted, whose rows
   * are placed from JavaScript: they are there whole at once, and those of the
   * newest row bring the rows along by the one ride of the offset.
   */
  const rideEdit = (next: ConversationView): void => {
    const current = latestView.current
    if (Platform.OS === 'web' || current == null || !followsNewest()) return
    const newest = current.messages.at(-1)
    const was = new Map(current.messages.map(message => [message.id, message]))
    const changed = next.messages.filter(message => {
      const old = was.get(message.id)
      // A deleted photo may have had no words.
      return (
        old != null &&
        (old.body !== message.body ||
          (message.status === 'removed' && old.status !== 'removed'))
      )
    })
    if (newest == null || changed.length === 0) return
    const until = Date.now() + ARRIVAL_MS
    if (
      reducedNow.current ||
      changed.some(message => message.id !== newest.id) ||
      next.messages.at(-1)?.id !== newest.id
    ) {
      placesUntil.current = until
      return
    }
    ridesUntil.current = until
    const { height = 0 } =
      messageRefs.current.get(newest.id)?.getBoundingClientRect() ?? {}
    if (height <= 0) return
    less.current = 0
    setRowHold({ id: newest.id, height })
  }
  /**
   * The newest row's own height, as its new words are laid out, and at each
   * step after them as a card or a photo that goes too closes: the ride goes
   * on to each. Until there is something to ride to, the row waits for it.
   */
  const heldRowLaid = (height: number): void => {
    if (rowHold == null) return
    const lost = rowHold.height - height
    if (lost <= -1 || !readsAtEnd()) {
      releaseRow()
      return
    }
    if (lost <= 1 && less.current === 0) return
    less.current = Math.max(0, lost)
    holdGrowth()
    followGrowth.current(true)
  }
  const showView = (next: ConversationView | undefined): void => {
    if (next == null) {
      nextView.current = undefined
      setView(undefined)
      return
    }
    if (nextView.current != null) {
      // The rows are fading out: this is what they fade in with.
      nextView.current = next
      return
    }
    const drawn = latestView.current
    if (
      drawn?.conversation.id === next.conversation.id &&
      (drawn.rereading === true || drawn.doubt !== next.doubt)
    ) {
      // What was drawn is hidden: the new view takes its place whole, unseen,
      // and the room of a draft that was sent goes with it.
      dropRoom.current()
      setResting('all')
      setView(next)
      return
    }
    const change = changeTo(next)
    const arrive = (): void => {
      if (change.how !== 'arrive') return
      const until = Date.now() + ARRIVAL_MS
      ridesUntil.current = until
      placesUntil.current = 0
      // One's own comes a moment before its draft clears.
      if (
        draftOwner.isSending(conversationId) &&
        next.messages.some(
          message => message.mine && change.ids.includes(message.id)
        )
      )
        draftSent.current()
      for (const id of change.ids) arriving.current.set(id, until)
    }
    if (
      change.how === 'crossfade' ||
      // With Reduce Motion on, the rows an arrival moves change place unseen.
      (change.how === 'arrive' && reducedNow.current)
    ) {
      // Nobody is there to see it, and a hidden page draws no frames.
      if (readableNow()) {
        nextView.current = next
        crossfadeHistory.current(() => {
          const latest = nextView.current
          nextView.current = undefined
          if (latest == null || !mounted.current) return
          arrive()
          setHeldEnd(undefined)
          setResting('all')
          setView(latest)
        })
        return
      }
    } else arrive()
    rideEdit(next)
    // A view that comes right after one taken unseen is a part of that.
    setResting(now => (now === 'all' ? now : outOfSight(next)))
    setView(next)
  }
  const [view, setView] = useState<ConversationView | undefined>(undefined)
  useLayoutEffect(() => {
    committed.current += 1
    if (view == null) return
    const { current: drawn } = drawnHistory
    // The first of it that shows, not the first that is followed.
    if (view.messages.length > 0) openedAt.current ??= Date.now()
    for (const message of view.messages) {
      // The list gives a row it has not measured its estimated height.
      if (!drawn.ids.has(message.id) && arriving.current.has(message.id))
        scroller.current?.reportRowHeight(message.id, 0)
      drawn.ids.add(message.id)
      drawn.newest = Math.max(drawn.newest, message.seq)
    }
  }, [view])
  const latestView = useRef<ConversationView | undefined>(undefined)
  latestView.current = view
  const from = view == null ? undefined : numberOf(view)
  const held = view != null && !holdShows(doubt, from)
  const heldRows = useHeldRows(hold, doubt, from)
  // Each message by the view it came in: the list can ask for a row of the
  // last view once more after this one has been drawn.
  const [cameIn] = useState(() => new WeakMap<MessageView, number>())
  useMemo(() => {
    if (from == null) return
    for (const message of view?.messages ?? []) cameIn.set(message, from)
  }, [view, from, cameIn])
  const [heldLong, setHeldLong] = useState(false)
  useEffect(() => {
    if (!held) return
    const timer = setTimeout(() => {
      setHeldLong(true)
    }, HOLD_WORDS_MS)
    return () => {
      clearTimeout(timer)
      setHeldLong(false)
    }
  }, [held])
  const hasPins = (view?.pins?.length ?? 0) > 0
  const band = useDrawn(hasPins)
  const pinned = useRef(hasPins)
  pinned.current = hasPins
  const clearPins = useRef<(height: number) => void>(() => {})
  useEffect(() => {
    if (!hasPins) {
      clearPins.current(0)
      setPinsOpen(false)
    }
  }, [hasPins])
  // What the band and its glass need of the engine's first answer: pins that
  // come with it stand at once, and later ones come.
  const answered = useRef(false)
  const answerArrived = useRef(false)
  useEffect(() => {
    if (view != null && answerArrived.current) answered.current = true
  }, [view])
  const [failed, setFailed] = useState(false)
  const [text, setText] = useState(props.draft?.text ?? '')
  const textNow = useRef(text)
  textNow.current = text
  const [mentionTokens, setMentionTokens] = useState<
    MentionToken[] | undefined
  >(props.draft?.mentionTokens)
  const mentionTokensNow = useRef(mentionTokens)
  mentionTokensNow.current = mentionTokens
  const [mentionChoosing, setMentionChoosing] = useState<MentionRequest>()
  /** The one whose chooser is on its way out, the composer focused under it. */
  const mentionLeaving = useRef<MentionRequest>(undefined)
  const [mentionError, setMentionError] = useState<string>()
  const reportDraft = props.onDraftChange
  const onDraftChange = useCallback(
    (next: ChatDraft): void => {
      const tokens = mentionTokensNow.current
      reportDraft?.({
        ...next,
        ...(tokens == null ? {} : { mentionTokens: tokens })
      })
    },
    [reportDraft]
  )
  useEffect(() => {
    if (props.active === false || view?.composer !== 'enabled')
      setMentionChoosing(undefined)
  }, [conversationId, props.active, view?.composer])
  const [replyTo, setReplyTo] = useState<MessageView | undefined>(
    props.draft?.replyTo
  )
  const replyNow = useRef(replyTo)
  replyNow.current = replyTo
  const [editing, setEditing] = useState<MessageView | undefined>(
    props.draft?.editing
  )
  const editingNow = useRef(editing)
  editingNow.current = editing
  const [picked, setPicked] = useState<StagedFile[]>(props.draft?.picked ?? [])
  const [submissionPhase, setSubmissionPhase] = useState(() =>
    draftOwner.submissionPhase(conversationId)
  )
  const sending = submissionPhase != null
  const savingEdit = submissionPhase === 'savingEdit'
  const linkOrigin = useMemo(
    () =>
      props.apiBaseUrl == null ||
      (Platform.OS === 'web' && typeof window === 'undefined')
        ? undefined
        : chatLinkOrigins(props.apiBaseUrl),
    [props.apiBaseUrl]
  )
  const [error, setError] = useState<string | undefined>(() =>
    draftOwner.failure(conversationId)
  )
  const draftPreview = useChatLinkPreview(
    engine,
    conversationId,
    editing,
    text,
    props.active !== false && !sending && view?.composer === 'enabled',
    linkOrigin
  )
  const sendingNow = useRef(sending)
  const pickedNow = useRef(picked)
  pickedNow.current = picked
  const {
    list: preparations,
    running: preparing,
    prepare: prepareFiles,
    drop: dropPreparations,
    sent: preparationsSent
  } = usePreparations({
    conversationId,
    staged: () => pickedNow.current,
    takes: () =>
      latestView.current?.composer === 'enabled' &&
      editingNow.current == null &&
      !sendingNow.current &&
      props.active !== false,
    // A lost post that arrived meanwhile has made an edit of the draft, which
    // takes no file.
    stillTakes: () =>
      latestView.current?.composer === 'enabled' && editingNow.current == null,
    onStaged: next => {
      pickedNow.current = next
      setPicked(next)
    },
    onProblem: setError
  })
  const [reported, setReported] = useState(false)
  const [safetyAction, setSafetyAction] = useState<{
    message: MessageView
    action: ChatSafetyAction
  }>()
  useEffect(() => {
    setSafetyAction(undefined)
  }, [conversationId, engine])
  const [retryingHistory, setRetryingHistory] = useState(false)
  const [menu, setMenu] = useState<MessageView | undefined>(undefined)
  const [menuGone, setMenuGone] = useState(false)
  const menuDrawn = useRef<
    | {
        message: MessageView
        actions: MessageAction[]
        view: ConversationView
        from: number | undefined
      }
    | undefined
  >(undefined)
  const [menuAnchor, setMenuAnchor] = useState<unknown>(undefined)
  const [menuSource, setMenuSource] = useState<MessageSource>()
  useEffect(() => {
    if (props.active === false) {
      setMenu(undefined)
      setMenuSource(undefined)
      setPinsOpen(false)
      setViewing(undefined)
    }
  }, [props.active])
  // The photo or video shown over the whole app, until its exit has played.
  const [viewing, setViewing] = useState<Viewing>()
  const viewingNow = useRef(viewing)
  viewingNow.current = viewing
  const viewed = useRef<{ message: MessageView; from: number | undefined }>(
    undefined
  )
  const [viewerNotice, setViewerNotice] = useState<SuccessNotice>()
  // The squares of the photos and videos that are drawn.
  const tiles = useRef(new Map<string, TileNode>())
  const [pinsOpen, setPinsOpen] = useState(false)
  const pinList = useDrawn(pinsOpen && hasPins)
  const [jumpRetry, setJumpRetry] = useState<{
    id: string
    attention: boolean
  }>()
  const [resolvingJump, setResolvingJump] = useState(false)
  // A jump's progress and failure, and any other error, float over the
  // history above the composer.
  const refused = error === lstrings.chat_photos_refused
  // The jump under way. One that leaving the conversation cuts off keeps its
  // progress on show, and starts again once the chat is open on return.
  const jumping = useRef<{ id: string; attention: boolean } | undefined>(
    undefined
  )
  const jumpNow = useRef<(id: string, attention: boolean) => void>(() => {})
  useEffect(() => {
    jumping.current = undefined
    setResolvingJump(false)
    setJumpRetry(undefined)
  }, [conversationId])
  const [highlight, setHighlight] = useState<string | undefined>(undefined)
  const jumpGeneration = useRef(0)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  // The rows a jump's animated scroll flies past are not read: attention
  // waits until the scroll lands.
  const jumpLanding = useRef<JumpLanding | undefined>(undefined)
  const gestureGeneration = useRef(0)
  const keyboardDragStart = useRef<number | undefined>(undefined)
  const gestureOffset = useRef<{
    x: number
    y: number
    content: number
    first: string | undefined
  }>({ x: 0, y: 0, content: 0, first: undefined })
  // Android: the last offset move only kept the rows still while older rows
  // arrived above them (the first message changed and the offset moved by
  // exactly what they added), or, later in the same touch, while those rows
  // measured their real sizes. That move, and momentum after it, are the
  // list's own; every other move under a finger cancels its hold or tap.
  const listHeldRows = useRef(false)
  // Android: the first message when the finger on the list came down.
  const touchFirst = useRef<string | undefined>(undefined)
  // Android: the last offset move was the list's own, by what the content
  // changed (rows added or measured above), not the reader's.
  const listMovedItself = useRef(false)
  // Android: the last offset move went up and was not the list's own.
  const movedUp = useRef(false)
  const nativeUserScroll = useRef<'drag' | 'momentum' | undefined>(undefined)
  const nativeMomentumFromDrag = useRef(false)
  const messagePositions = useRef(new Map<string, number>())
  const messageRefs = useRef(new Map<string, React.ComponentRef<typeof View>>())
  const measuringJump = useRef<number | undefined>(undefined)
  const prepend = useRef<
    | {
        offset: number
        content: number
        conversationId: string
        firstSeq: number | undefined
        firstId: string | undefined
        firstY: number | undefined
        hasEarlier: boolean | undefined
        exhausted: boolean
        headerRemoved: boolean
        checkingHeader: boolean
        headerCheckDirty: boolean
        capturingAnchor: boolean
        positions: Map<string, number>
        anchor: { id: string; relativeY: number } | undefined
      }
    | undefined
  >(undefined)
  const [reacting, setReacting] = useState<MessageView | undefined>(undefined)
  // Scenes with their own fields (mention search, emoji search) take the
  // keyboard back.
  const useKeyboard = useRef(
    props.historyKeyboard ?? useChatHistoryKeyboard
  ).current
  const active =
    props.active !== false && mentionChoosing == null && reacting == null
  const useLift = useRef(props.composerLift ?? useComposerLift).current
  const drawerDrawn =
    Platform.OS !== 'web' &&
    (attachmentPanel || viewport.returningToKeyboard) &&
    canAttachFiles({
      enabled: view?.composer === 'enabled',
      sending,
      preparing: isPreparing({ preparations }),
      editing: editing != null
    })
  const lift = useLift({
    viewport,
    size: composerSize,
    drawn: drawerDrawn,
    active
  })
  const { contentBottom: bandEnd } = lift
  // A scene of its own with a field takes the keyboard, and on Android the
  // drawer goes with it. A conversation that is only covered keeps it.
  const paneCovered = props.active === false
  useEffect(() => {
    if (Platform.OS === 'android' && !active && !paneCovered)
      setComposerPicker(undefined)
  }, [active, paneCovered])
  const { expectKeyboard } = lift
  const { returnToKeyboard } = viewport
  const handleReturnToKeyboard = useCallback(() => {
    expectKeyboard()
    returnToKeyboard()
  }, [expectKeyboard, returnToKeyboard])
  const keyboard = useKeyboard({
    closedClearance: viewport.closedClearance,
    // The same with the drawer drawn: the list hands its padding over then.
    keyboardOffset: viewport.rideOffset,
    attachmentHandoff: viewport.attachmentHandoff,
    onKeyboardReturnSettled: viewport.keyboardReturnSettled,
    active,
    lift: lift.history
  })
  const { endPadding, managesEndInset } = keyboard
  // The room a sent draft's composer gives up stays at the end of the history
  // until its message has ridden into place, and then goes without moving a
  // row. With Reduce Motion on, that is once the rows have faded out for the
  // message, which then takes their new places with them.
  const [heldEnd, setHeldEnd] = useState<number>()
  // Where the band's own closing will leave the end; and whether the rows are
  // in the places that gives them.
  const room = useRef<
    { to: number; there: boolean; late?: boolean } | undefined
  >(undefined)
  useEffect(() => {
    if (heldEnd == null) return
    const timer = setTimeout(() => {
      if (reducedNow.current) {
        // No message came: the rows move unseen all the same.
        crossfadeHistory.current(() => {
          setHeldEnd(undefined)
        })
      } else if (room.current != null) {
        room.current.late = true
        // One who has scrolled away meanwhile is left there.
        room.current.there ||= !readsAtEnd()
        if (room.current.there) roomGoes.current()
        else followGrowth.current(true)
      }
    }, SENT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [heldEnd])
  const contentBottom = Math.max(bandEnd, heldEnd ?? 0)
  // The one whose photo is in the viewer.
  const emptied = useRef<TileNode>(undefined)
  const emptyTile = (attachmentId: string | undefined): void => {
    drawView(emptied.current, true)
    emptied.current =
      attachmentId == null
        ? undefined
        : tiles.current.get(`${viewingNow.current?.id}:${attachmentId}`)
    drawView(emptied.current, false)
  }
  const composerTop = useRef(contentBottom)
  composerTop.current = bandEnd
  // Both ends met: the band has closed as far as was foreseen, or as far as it
  // will, and the rows stand.
  const roomGoes = useRef<() => void>(() => {})
  roomGoes.current = () => {
    const held = room.current
    const off = bandEnd - (held?.to ?? 0)
    if (held?.there !== true || (off > 1 && held.late !== true)) return
    room.current = undefined
    setHeldEnd(undefined)
    keyboard.giveUpRoom?.()
    // The band did not close as was foreseen: a line somebody types, say.
    if (Math.abs(off) > 1)
      requestAnimationFrame(() => {
        if (mounted.current && readsAtEnd()) followGrowth.current(true)
      })
  }
  useEffect(() => {
    roomGoes.current()
  }, [bandEnd])
  /** Gives the room up while nothing of the history shows. */
  const dropRoom = useRef<() => void>(() => {})
  dropRoom.current = () => {
    setHeldEnd(undefined)
    if (room.current == null) return
    room.current = undefined
    stopEase.current()
    keyboard.giveUpRoom?.()
    requestAnimationFrame(() => {
      if (mounted.current && readsAtEnd()) followEnd()
    })
  }
  // The least the composer has been, which is with nothing written in it.
  const composerNode = useRef<React.ComponentRef<typeof View>>(null)
  const previewNode = useRef<React.ComponentRef<typeof View>>(null)
  const leastComposer = useRef<number | undefined>(undefined)
  const composerHeight = (): number =>
    (composerNode.current?.getBoundingClientRect().height ?? 0) -
    composerSize.drawer
  /** A follower's own message is on its way, and its draft about to clear. */
  const draftSent = useRef<() => void>(() => {})
  draftSent.current = () => {
    if (room.current != null || heldEnd != null || !followsNewest()) return
    if (reducedNow.current) {
      // The phones' list pads its own end (`ComposerLift`).
      if (!managesEndInset) setHeldEnd(contentBottom)
      return
    }
    const least =
      leastComposer.current ??
      theme.rem(Math.max(2.75, 1.25 * window.fontScale + 1.5)) +
        2 * theme.rem(theme.spaceXsRem)
    const goes =
      Math.max(0, composerHeight() - least) +
      (previewNode.current?.getBoundingClientRect().height ?? 0)
    if (goes < 1) return
    room.current = { to: contentBottom - goes, there: false }
    setHeldEnd(contentBottom)
    keyboard.holdRoom?.()
  }
  // Clearance the list keeps as a scroll inset instead of content padding.
  const insetOutsideContent = useCallback(
    (clearance: number): number => clearance - endPadding(clearance),
    [endPadding]
  )
  const readRevision = useRef<number | undefined>(undefined)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [documentActive, setDocumentActive] = useState(readableNow)
  useEffect(() => {
    const update = (): void => {
      setDocumentActive(readableNow())
    }
    const stopDocument = watchReadDocumentActive(update)
    const stopApp = watchForeground(update)
    const stopBrowser = watchChatBrowser(update)
    return () => {
      stopDocument()
      stopApp()
      stopBrowser()
    }
  }, [])
  // On screen in the foreground: this device shows no notification for it.
  useActiveConversation(
    conversationId,
    props.active !== false && documentActive
  )
  const [approvals, setApprovals] = useState<GrantApproval[]>([])
  const scroller = useRef<ChatHistoryHandle>(null)
  // Rows above the virtualized history: banners and the earlier-page control.
  const historyHeader = useRef(0)
  // The gap each row and each piece of the header carries above it, the first
  // one's taken from the clearance above the history.
  const rowGap = theme.rem(theme.spaceSmRem)
  // Rows kept mounted off screen: a jump's target while it is measured.
  const [mountedTarget, setMountedTarget] = useState<string>()
  // Where the list is, to keep it on the newest message while the person
  // is there: a list read at its bottom follows what arrives, one scrolled
  // up to older messages stays put.
  const savedPosition =
    props.draft?.hasScrollPosition === true ||
    (props.draft?.scrollOffset ?? 0) > 0
  const scrolled = useRef({
    offset: props.draft?.scrollOffset ?? 0,
    hasPosition: savedPosition,
    followNewest:
      props.draft?.followNewest === true ||
      (Platform.OS === 'web' && !savedPosition),
    anchor: props.draft?.scrollAnchor,
    width: 0,
    contentWidth: 0,
    height: 0,
    content: 0
  })
  // A reader saved partly under the top chrome remembers the clearance it
  // was read under; one restored from a draft keeps that until the overlays
  // have been measured again. Only such a reader could look newly covered.
  const stampAnchor = (
    anchor: ChatDraft['scrollAnchor']
  ): ChatDraft['scrollAnchor'] =>
    anchor == null ||
    anchor.readableTop != null ||
    anchor.relativeY + (anchor.bodyInset ?? 0) >= readableTop.current
      ? anchor
      : { ...anchor, readableTop: readableTop.current }
  const unstampAnchor = (): void => {
    const anchor = scrolled.current.anchor
    if (anchor?.readableTop == null) return
    const { readableTop: _saved, ...live } = anchor
    scrolled.current.anchor = live
  }
  // Without pins, nothing measured later can cover the saved reader again.
  const pinless = view != null && !hasPins
  useEffect(() => {
    if (pinless) unstampAnchor()
  }, [pinless])
  /** The draft as the screen holds it now, with what a caller just changed. */
  const currentDraft = useCallback(
    (changed: Partial<ChatDraft> = {}): ChatDraft => {
      const { mentionTokens, ...draft } = {
        text: textNow.current,
        mentionTokens: mentionTokensNow.current,
        replyTo: replyNow.current,
        editing: editingNow.current,
        picked: pickedNow.current,
        scrollOffset: scrolled.current.offset,
        hasScrollPosition: scrolled.current.hasPosition,
        followNewest: scrolled.current.followNewest,
        // A reader held short of its saved place keeps that place for its
        // return until the hold ends.
        scrollAnchor: stampAnchor(heldShort.current ?? scrolled.current.anchor),
        ...changed
      }
      return { ...draft, ...(mentionTokens == null ? {} : { mentionTokens }) }
    },
    []
  )
  const awaitingWidthLayout = useRef(false)
  const widthRevision = useRef(0)
  // A reflowed row must not be clamped against the previous width's content.
  const widthLayoutReady = (): boolean => {
    if (Platform.OS !== 'web') return true
    const viewport = scroller.current?.getNativeScrollRef()
    const width =
      viewport != null &&
      'clientWidth' in viewport &&
      typeof viewport.clientWidth === 'number' &&
      Number.isFinite(viewport.clientWidth) &&
      viewport.clientWidth > 0
        ? viewport.clientWidth
        : scrolled.current.width
    return (
      !awaitingWidthLayout.current &&
      (width <= 0 ||
        scrolled.current.contentWidth <= 0 ||
        Math.abs(width - scrolled.current.contentWidth) <= 1)
    )
  }
  useEffect(
    () =>
      draftOwner.attach(
        conversationId,
        () => currentDraft(),
        () => {
          if (!mounted.current) return
          const next = draftOwner.draft(conversationId)
          textNow.current = next.text
          mentionTokensNow.current = next.mentionTokens
          setMentionTokens(next.mentionTokens)
          setMentionChoosing(undefined)
          replyNow.current = next.replyTo
          editingNow.current = next.editing
          pickedNow.current = next.picked
          setText(next.text)
          setReplyTo(next.replyTo)
          setEditing(next.editing)
          setPicked(next.picked)
          const phase = draftOwner.submissionPhase(conversationId)
          sendingNow.current = phase != null
          setSubmissionPhase(phase)
          setError(draftOwner.failure(conversationId))
        }
      ),
    [draftOwner, conversationId, currentDraft]
  )
  const restoreTarget = useRef<number | undefined>(
    scrolled.current.hasPosition && !scrolled.current.followNewest
      ? scrolled.current.offset
      : undefined
  )
  const restoreAnchor = useRef(
    scrolled.current.hasPosition && !scrolled.current.followNewest
      ? scrolled.current.anchor
      : undefined
  )
  const historyRestorations = useRef(0)
  // Where the virtualized list first renders its window: the latest rows for a
  // follower. A saved reader is restored by its row's measured place instead:
  // an index chosen from the first view moves to another row when the opened
  // view adds rows above it, and the list keeps scrolling to that index.
  const initialScroll = useRef<'end' | undefined>(undefined)
  const initialScrollChosen = useRef(false)
  const restoringAnchor = useRef(false)
  const restoreAnchorDirty = useRef(false)
  // A phone's list keeps its first visible row in place on its own when rows
  // resize, sometimes after a restoration has already landed. The reader
  // restored across history recovery is checked on screen until it settles.
  const settlingAnchor = useRef<
    { anchor: { id: string; relativeY: number }; checks: number } | undefined
  >(undefined)
  // The saved reader a restoration left short of its place, until it lands.
  const heldShort = useRef<{ id: string; relativeY: number } | undefined>(
    undefined
  )
  // A restore the list itself cut short, and how often it answered short.
  const cutShort = useRef<
    { anchor: { id: string; relativeY: number }; answers: number } | undefined
  >(undefined)
  const lastScrollOffset = useRef(0)
  // The reader being eased clear of a band that newly covers them.
  const readerEase = useRef<
    { at: number; to?: number; dirty: boolean } | undefined
  >(undefined)
  const stopEase = useRef<() => void>(() => {})
  stopEase.current = () => {
    if (readerEase.current == null) return
    scrolled.current.offset = readerEase.current.at
    readerEase.current = undefined
    historyMotion.stop()
    if (room.current != null) room.current.there = true
    roomGoes.current()
    if (less.current > 0) releaseRow()
  }
  // Android cuts a scroll that its content has not grown for yet, and says
  // nothing of it: the offset a clearance moved to is asked for again until
  // the list reports it, or something else moves the reader.
  const asking = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const askAgain = useRef<(offset: number) => void>(() => {})
  askAgain.current = offset => {
    clearTimeout(asking.current)
    if (Platform.OS !== 'android') return
    const gesture = gestureGeneration.current
    const ask = (left: number): void => {
      asking.current = setTimeout(() => {
        if (
          !mounted.current ||
          readerEase.current != null ||
          gestureGeneration.current !== gesture ||
          Math.abs(scrolled.current.offset - offset) >= 1 ||
          Math.abs(lastScrollOffset.current - offset) < 1
        )
          return
        scroller.current?.scrollTo({ y: offset, animated: false })
        if (left > 1) ask(left - 1)
      }, ASK_AGAIN_MS)
    }
    ask(ASKS)
  }
  useEffect(
    () => () => {
      clearTimeout(asking.current)
    },
    []
  )
  const exhaustedPageRestorer = useRef<() => void>(() => {})
  const atBottom = useRef(
    !scrolled.current.hasPosition || scrolled.current.followNewest
  )
  // Initial content can arrive before the first scroll-to-end acknowledgement.
  const initialFollow = useRef(Platform.OS === 'web' && !savedPosition)
  const menuReading = useRef<
    | {
        offset: number
        anchor: { id: string; relativeY: number } | undefined
        top: number
      }
    | undefined
  >(undefined)
  // The app is taking the reader to the newest message (opening a follower,
  // Go to latest) and the reader has not moved away since. Holds the live edge
  // while an animated scroll to the end is still on its way there.
  const headingToLatest = useRef(atBottom.current)
  // The reader is at the live edge: the history, which always ends at the
  // newest message the chat holds, is scrolled to its end, and no jump or
  // restoration has put the reader elsewhere. Go to latest is hidden there.
  // Rendered only when it changes, not on every scroll event.
  const liveEdge = useRef(atBottom.current)
  const [atLiveEdge, setAtLiveEdge] = useState(atBottom.current)
  // Something at the end of the history is growing or shrinking, a step a
  // frame, and the reader was following when it began. A phone reports its
  // scroll only every 100 ms, so for as long as it lasts, where the reader was
  // last seen says nothing about whether they follow. Theirs to end: a drag, a
  // wheel, a key or a jump clears it at once.
  const growing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const endGrowth = useCallback((): void => {
    clearTimeout(growing.current)
    growing.current = undefined
  }, [])
  useEffect(() => endGrowth, [conversationId, endGrowth])
  /** Holds a following reader at the end of the history: its one owner. */
  const followEnd = useCallback((): void => {
    scroller.current?.scrollToEnd({ animated: false })
  }, [])
  /**
   * Takes a following reader to the end the content has just grown to: the one
   * thing that moves the rows for a message that comes, by one eased offset
   * (`rideOffset`). The row is laid out whole below the end first, which moves
   * nothing, so neither its height nor the room of its draft has a clock of its
   * own; one already on its way goes on to the new end. An iPhone rides to any
   * step a person would see. What the opening still measures, what a hold hides
   * or its end has just brought back, more than a screen, and Reduce Motion go
   * there at once; so does other growth on Android and the web, whose own
   * scrolling already keeps up. `late` rides whatever is left of the way.
   */
  const followGrowth = useRef<(late?: boolean) => void>(() => {})
  // Where a follower was last taken, until the list hears of that scroll.
  const taken = useRef<{ heard: number | undefined; at: number } | undefined>(
    undefined
  )
  followGrowth.current = (late = false) => {
    const web = Platform.OS === 'web'
    // A browser lays the end out before it says so.
    const live = web
      ? readMessageScrollPosition(scroller.current, new Map())
      : undefined
    const { content, height } = live?.geometry ?? scrolled.current
    // Less what a sent draft's room is about to give back: told from the
    // first, no row goes further than its place.
    const held = room.current
    const to = Math.max(
      0,
      content -
        height -
        less.current -
        (held == null ? 0 : contentBottom - held.to)
    )
    const heard = scroller.current?.state()?.scroll
    const from =
      readerEase.current?.at ??
      live?.offset ??
      (taken.current != null && taken.current.heard === heard
        ? taken.current.at
        : (heard ?? scrolled.current.offset))
    const land = (): void => {
      // Ending the ease lets the row go too.
      const heldRow = less.current > 0
      if (readerEase.current != null) {
        stopEase.current()
        scrolled.current.offset = to
      }
      taken.current = { heard: scroller.current?.state()?.scroll, at: to }
      if (room.current != null) room.current.there = true
      roomGoes.current()
      if (heldRow) {
        releaseRow()
        // The list tells of its shorter content only after this: until then
        // its end is still the old one, which nobody is to be taken to.
        holdGrowth()
      }
    }
    const rides =
      late ||
      held != null ||
      readerEase.current != null ||
      Date.now() < ridesUntil.current
    if (
      (Platform.OS !== 'ios' && !rides) ||
      reducedNow.current ||
      !paneActive.current ||
      menuReading.current != null ||
      height <= 0 ||
      Date.now() - (openedAt.current ?? Infinity) < OPENING_MS ||
      isHeld() ||
      Date.now() - heldRows.endedAt.current < HOLD_LAID_MS ||
      Math.abs(to - from) > height ||
      Date.now() < placesUntil.current ||
      (readerEase.current == null && Math.abs(to - from) <= 1) ||
      (!rides && to - from <= FOLLOW_STEP) ||
      (held == null && less.current === 0 && to <= from)
    ) {
      if (held == null && less.current === 0) followEnd()
      else scroller.current?.scrollTo({ y: to, animated: false })
      land()
      return
    }
    if (readerEase.current?.to === to) return
    readerEase.current = {
      at: from,
      to,
      dirty: readerEase.current?.dirty === true
    }
    const [list, inner] = [
      scroller.current?.getNativeScrollRef(),
      scroller.current?.getInnerViewRef()
    ]
    historyMotion.rideOffset(
      web || list == null || inner == null
        ? undefined
        : { list, content: inner },
      from,
      to,
      y => {
        if (readerEase.current == null) return
        readerEase.current.at = y
        if (web || list == null || inner == null)
          scroller.current?.scrollTo({ y, animated: false })
      },
      () => {
        const dirty = readerEase.current?.dirty === true
        // Not to the end: the content may have grown again, untold as yet.
        land()
        if (dirty) restoreForGeometry.current()
      }
    )
  }
  const syncLiveEdge = useCallback((): void => {
    // Message actions lift the reader without moving it.
    if (menuReading.current != null) return
    // atBottom keeps a following reader at the live edge while a grown end's
    // scroll is still on its way; the reader's own scrolling clears it. A
    // jump or restoration that settles at the end is there too, though it
    // does not follow new messages until the reader comes back to the end.
    const { offset, height, content, hasPosition } = scrolled.current
    const next =
      growing.current != null ||
      headingToLatest.current ||
      scrolled.current.followNewest ||
      atBottom.current ||
      (hasPosition &&
        height > 0 &&
        content > 0 &&
        offset + height >= content - FOLLOW_THRESHOLD)
    if (next === liveEdge.current) return
    liveEdge.current = next
    setAtLiveEdge(next)
  }, [])
  useLayoutEffect(syncLiveEdge)
  const readsAtEndNow = useRef<() => boolean>(() => false)
  // Steps that come while another app, such as the photo picker, is over this
  // one can be lost all the same: whom they have left short is taken the rest
  // of the way once they are over.
  const landFollower = useRef<() => void>(() => {})
  landFollower.current = () => {
    if (
      Platform.OS !== 'android' ||
      !paneActive.current ||
      menuReading.current != null ||
      readerEase.current != null ||
      room.current != null
    )
      return
    followGrowth.current(true)
  }
  /**
   * A step of the end's growth, for a reader who follows. A menu, a jump, a
   * restoration or an older page landing keeps its own hold instead; growth
   * already under way as the pane stops being active is held to its end.
   */
  const holdGrowth = useCallback((): void => {
    if (
      growing.current == null &&
      (!paneActive.current ||
        menuReading.current != null ||
        restoreAnchor.current != null ||
        restoreTarget.current != null ||
        measuringJump.current != null ||
        prepend.current != null)
    )
      return
    clearTimeout(growing.current)
    growing.current = setTimeout(() => {
      growing.current = undefined
      if (!mounted.current) return
      landFollower.current()
      syncLiveEdge()
    }, GROWTH_QUIET_MS)
  }, [syncLiveEdge])
  useEffect(() => {
    if (Platform.OS !== 'android') return
    let followed = false
    const listening = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        followed ||= readsAtEndNow.current()
        return
      }
      if (followed) holdGrowth()
      followed = false
    })
    return () => {
      listening.remove()
    }
  }, [holdGrowth])
  const acknowledgeInitialFollow = (): boolean => {
    if (!initialFollow.current || !widthLayoutReady()) return false
    const current = latestView.current
    const actual = readMessageScrollPosition(
      scroller.current,
      messageRefs.current
    )
    const geometry = actual?.geometry
    const populated =
      current != null &&
      (current.messages.length > 0
        ? actual?.anchor != null
        : current.conversation.lastSeq === 0)
    if (actual != null) scrolled.current.offset = actual.offset
    if (
      !populated ||
      actual == null ||
      geometry == null ||
      actual.offset + geometry.height < geometry.content - 48
    )
      return false
    initialFollow.current = false
    scrolled.current.hasPosition = true
    scrolled.current.followNewest = true
    scrolled.current.anchor = actual.anchor
    scrolled.current.height = geometry.height
    scrolled.current.content = geometry.content
    atBottom.current = true
    syncLiveEdge()
    refreshAttention.current()
    return true
  }
  identityPress.current = () => {
    if (!mounted.current || !paneActive.current) return
    const physical =
      widthLayoutReady() &&
      !restoringAnchor.current &&
      measuringJump.current == null &&
      menuReading.current == null
        ? readMessageScrollPosition(scroller.current, messageRefs.current)
        : undefined
    if (physical != null) {
      scrolled.current.offset = physical.offset
      scrolled.current.hasPosition = true
      scrolled.current.anchor = physical.anchor
      if (!scrolled.current.followNewest && !atBottom.current) {
        // A deferred navigation can receive another layout before unmounting.
        restoreTarget.current = physical.offset
        restoreAnchor.current = physical.anchor
      }
    }
    const leave = (): void => {
      const next = currentDraft({
        followNewest: scrolled.current.followNewest || atBottom.current
      })
      draftOwner.write(conversationId, next)
      onDraftChange(next)
      onMembers()
    }
    // A phone's content can move without a scroll event (the keyboard
    // leaving moves it by the composer's change), which leaves the remembered
    // reader where it was before. The row is measured where it is on screen
    // now, so Back restores what the person last saw.
    const anchor = scrolled.current.anchor
    if (
      Platform.OS !== 'web' &&
      anchor != null &&
      !restoringAnchor.current &&
      measuringJump.current == null &&
      menuReading.current == null &&
      !scrolled.current.followNewest &&
      !atBottom.current
    ) {
      const started = Date.now()
      measurePosition(
        anchor.id,
        () => !mounted.current || Date.now() - started > 300,
        true
      )
        .then(y => {
          if (y != null && scrolled.current.anchor?.id === anchor.id)
            scrolled.current.anchor = { ...anchor, relativeY: y }
        })
        .catch(() => undefined)
        .finally(leave)
      return
    }
    leave()
  }
  /**
   * A row's top in scroll content, where the virtualized list places it.
   * Mounted rows sit exactly there; an unmounted row's place is the list's
   * estimate until its neighbours are measured.
   */
  const contentYOf = (id: string): number | undefined => {
    const position = scroller.current?.state()?.positionByKey(id) ?? Number.NaN
    return Number.isFinite(position)
      ? contentTop.current + historyHeader.current + position
      : undefined
  }
  const readingAnchor = useCallback(
    (
      positions: Map<string, number>
    ): { id: string; relativeY: number } | undefined => {
      const offset = scrolled.current.offset
      const ordered = [...positions].sort((a, b) => a[1] - b[1])
      const visible = ordered.find(
        ([, y]) => y >= offset && y < offset + scrolled.current.height
      )
      const chosen = visible ?? ordered.filter(([, y]) => y <= offset).at(-1)
      return chosen == null
        ? undefined
        : { id: chosen[0], relativeY: chosen[1] - offset }
    },
    []
  )
  // Something over the history hides it: what comes meanwhile is not read, and
  // no key reaches the composer.
  const covered =
    menu != null ||
    mentionChoosing != null ||
    reacting != null ||
    pinsOpen ||
    viewing != null
  const explicitRead = useCallback(() => {
    const current = latestView.current
    if (
      current == null ||
      attentionSession.current == null ||
      props.active === false ||
      isHeld() ||
      !readableNow() ||
      covered ||
      isRestoringPopupFocus()
    )
      return
    readRevision.current =
      current.conversation.preferences?.manualUnreadRevision ?? 0
    engine
      .markRead(conversationId, readRevision.current)
      .then(clearOnRead(conversationId))
      .catch(() => undefined)
  }, [engine, conversationId, props.active, covered])
  /** Where a tile is, unless less than half of it can be seen. */
  const measureTile = useCallback(
    (
      attachmentId: string,
      accept: (bounds: ChatBounds | undefined) => void
    ): (() => void) => {
      const id = viewingNow.current?.id
      return captureMessageBounds(
        tiles.current.get(`${id}:${attachmentId}`) ?? null,
        () => mounted.current,
        bounds => {
          const pane = viewport.frame.current?.getBoundingClientRect()
          const middle = bounds == null ? 0 : bounds.y + bounds.height / 2
          accept(
            pane != null &&
              (middle < pane.top + readableTop.current ||
                middle > pane.bottom - composerTop.current)
              ? undefined
              : bounds
          )
        }
      )
    },
    []
  )
  const hasView = view != null
  const userScrolled = useCallback(() => {
    if (!mounted.current || !paneActive.current) return
    endGrowth()
    stopEase.current()
    jumping.current = undefined
    heldShort.current = undefined
    // A phone's list runs a jump it may still be holding whatever the reader
    // does meanwhile (Legend List has no cancel), so its landing waits for it.
    if (jumpLanding.current?.held !== true) endJumpLanding(jumpLanding)
    initialFollow.current = false
    settlingAnchor.current = undefined
    historyGeneration.current += 1
    discoveryPaused.current = true
    setAttentionLoading(false)
    if (attentionSession.current?.complete === false) setAttentionFailed(true)
    const generation = ++jumpGeneration.current
    measuringJump.current = undefined
    const visible = readMessageScrollPosition(
      scroller.current,
      messageRefs.current
    )
    let following = false
    if (visible != null) {
      scrolled.current.offset = visible.offset
      if (visible.geometry != null) {
        scrolled.current.height = visible.geometry.height
        scrolled.current.content = visible.geometry.content
        following =
          visible.offset + visible.geometry.height >=
          visible.geometry.content - 48
        scrolled.current.followNewest = following
      }
    }
    // Cancel the jump, not the older page's position compensation. The
    // response still adds rows above the position the person now chose.
    const pending = prepend.current
    if (
      pending != null &&
      latestView.current?.messages[0]?.seq !== pending.firstSeq
    )
      // The page has landed and the person moved on: no late correction.
      prepend.current = undefined
    else if (
      pending != null &&
      latestView.current?.messages[0]?.seq === pending.firstSeq
    ) {
      pending.offset = scrolled.current.offset
      pending.positions = new Map([
        ...pending.positions,
        ...messagePositions.current
      ])
      const anchor =
        visible == null ? readingAnchor(pending.positions) : visible.anchor
      pending.anchor = anchor
      pending.capturingAnchor = false
      if (visible == null && anchor != null) {
        pending.capturingAnchor = true
        const cancelled = (): boolean =>
          generation !== jumpGeneration.current ||
          prepend.current !== pending ||
          !mounted.current ||
          !paneActive.current
        // A position-only web layout need not emit a row onLayout event.
        // Capture the position the person chose from the mounted row.
        measurePosition(anchor.id, cancelled, true)
          .then(relativeY => {
            if (cancelled()) return
            pending.anchor =
              relativeY == null ? undefined : { id: anchor.id, relativeY }
          })
          .catch(() => {
            if (!cancelled()) pending.anchor = undefined
          })
          .finally(() => {
            if (cancelled()) return
            pending.capturingAnchor = false
            exhaustedPageRestorer.current()
          })
      }
    }
    setResolvingJump(false)
    if (measuringJump.current == null) setMountedTarget(undefined)
    atBottom.current = following
    headingToLatest.current = false
    syncLiveEdge()
    restoreTarget.current = undefined
    restoreAnchor.current = undefined
    restoringAnchor.current = false
    restoreAnchorDirty.current = false
    scrolled.current.hasPosition = true
    scrolled.current.anchor =
      visible == null ? readingAnchor(messagePositions.current) : visible.anchor
    onDraftChange?.(currentDraft())
    explicitRead()
    refreshAttention.current(true)
  }, [
    onDraftChange,
    currentDraft,
    explicitRead,
    readingAnchor,
    syncLiveEdge,
    endGrowth
  ])
  useEffect(
    () =>
      bindUserScroll(
        scroller.current,
        userScrolled,
        offset => {
          scrolled.current.offset = offset
          userScrolled()
        },
        Platform.OS === 'web'
          ? () => {
              gestureGeneration.current += 1
            }
          : undefined
      ),
    [userScrolled, hasView]
  )
  useEffect(
    () => () => {
      historyGeneration.current += 1
      jumpGeneration.current += 1
      measuringJump.current = undefined
      prepend.current = undefined
      nativeUserScroll.current = undefined
      nativeMomentumFromDrag.current = false
      restoringAnchor.current = false
      restoreAnchorDirty.current = false
      stopEase.current()
      endJumpLanding(jumpLanding)
    },
    [conversationId, props.active]
  )
  // A highlight ends on time while the conversation is covered too.
  useEffect(
    () => () => {
      clearTimeout(highlightTimer.current)
    },
    [conversationId]
  )

  /** The page a hold overtook is never drawn: the rows keep their places. */
  const dropPage = (): void => {
    for (const [id, y] of prepend.current?.positions ?? [])
      if (!messagePositions.current.has(id)) messagePositions.current.set(id, y)
    prepend.current = undefined
  }
  const loadOlderPage = async (
    cancelled: () => boolean = () => false
  ): Promise<ConversationView> => {
    const before = latestView.current
    if (before == null) throw new Error('Conversation unavailable')
    if (cancelled()) return before
    const owner = { conversationId, visit: readingVisit.current }
    const pending = {
      offset: scrolled.current.offset,
      content: scrolled.current.content,
      conversationId,
      firstSeq: before?.messages[0]?.seq,
      firstId: before?.messages[0]?.id,
      firstY:
        before?.messages[0] == null
          ? undefined
          : messagePositions.current.get(before.messages[0].id),
      hasEarlier: before?.hasEarlier,
      exhausted: false,
      headerRemoved: false,
      checkingHeader: false,
      headerCheckDirty: false,
      capturingAnchor: false,
      positions: new Map(messagePositions.current),
      // The browser's mounted rows say where the reader is now; a row's
      // recorded place can predate the list moving it.
      anchor:
        readMessageScrollPosition(scroller.current, messageRefs.current)
          ?.anchor ?? readingAnchor(messagePositions.current)
    }
    prepend.current = pending
    messagePositions.current.clear()
    atBottom.current = false
    try {
      if (
        pending.anchor != null &&
        pending.firstId != null &&
        pending.firstY == null
      )
        pending.firstY = await measurePosition(
          pending.firstId,
          () =>
            prepend.current !== pending ||
            !mounted.current ||
            !paneActive.current
        )
      if (cancelled() || owner.visit !== readingVisit.current) {
        if (prepend.current === pending) prepend.current = undefined
        return before
      }
      foregroundHistory.current = owner
      const raw = await engine.loadEarlier(conversationId)
      if (raw.rereading === true) {
        publishView(raw)
        return raw
      }
      const session = attentionSession.current
      const liveOwner =
        foregroundHistory.current === owner &&
        owner.visit === readingVisit.current &&
        mounted.current &&
        paneActive.current
      if (session != null && liveOwner) {
        recordAttentionPage(session, raw)
        revealAttentionEarlier(session, raw)
      }
      const next = projectAttentionHistory(raw, session)
      if (liveOwner) publishView(raw)
      // A cancelled jump must still preserve the reader when this response
      // removes the paging header or changes existing row geometry.
      const firstSeq = next.messages[0]?.seq
      if (
        firstSeq == null ||
        (before?.messages[0] != null && firstSeq >= before.messages[0].seq)
      ) {
        // Edit/reaction-only pages can advance the raw cursor without new
        // rows. Keep known geometry for a following page's reading anchor.
        if (prepend.current === pending) {
          const present = new Set(next.messages.map(message => message.id))
          for (const [id, y] of pending.positions)
            if (present.has(id) && !messagePositions.current.has(id))
              messagePositions.current.set(id, y)
          if (
            before.hasEarlier &&
            !next.hasEarlier &&
            mounted.current &&
            paneActive.current &&
            latestView.current?.conversation.id === conversationId
          ) {
            // Keep ownership through delayed header layout, so a user scroll
            // after page resolution can still replace the reading anchor.
            pending.exhausted = true
            restoreExhaustedPage()
          } else prepend.current = undefined
        }
      }
      return next
    } catch (error) {
      if (prepend.current === pending) prepend.current = undefined
      if (owner.visit !== readingVisit.current) throw new AttentionCancelled()
      throw error
    } finally {
      if (foregroundHistory.current === owner)
        foregroundHistory.current = undefined
    }
  }
  const restoreExhaustedPage = (): void => {
    const pending = prepend.current
    if (pending?.exhausted !== true) return
    if (
      pending.anchor == null ||
      pending.firstId == null ||
      pending.firstY == null
    ) {
      // Without a measured reading anchor there is nothing to compensate.
      // Retire ownership so later layouts can capture a new reading anchor.
      prepend.current = undefined
      return
    }
    if (!pending.headerRemoved) {
      if (pending.checkingHeader) {
        pending.headerCheckDirty = true
        return
      }
      pending.checkingHeader = true
      pending.headerCheckDirty = false
      const firstY = pending.firstY
      const cancelled = (): boolean =>
        prepend.current !== pending ||
        !mounted.current ||
        !paneActive.current ||
        latestView.current?.conversation.id !== pending.conversationId
      // Content can also grow below the reader. Only a measured move of the
      // first row establishes that the paging header's layout has settled.
      measurePosition(pending.firstId, cancelled)
        .then(y => {
          if (!cancelled() && y != null && y < firstY)
            pending.headerRemoved = true
        })
        .catch(() => undefined)
        .finally(() => {
          pending.checkingHeader = false
          if (cancelled()) {
            pending.headerCheckDirty = false
            if (prepend.current === pending) prepend.current = undefined
            return
          }
          if (pending.headerRemoved || pending.headerCheckDirty)
            restoreExhaustedPage()
        })
      return
    }
    if (pending.capturingAnchor) return
    prepend.current = undefined
    if (
      pending.anchor != null &&
      mounted.current &&
      paneActive.current &&
      latestView.current?.conversation.id === pending.conversationId
    ) {
      restoreAnchor.current = pending.anchor
      restoreReadingAnchor()
    }
  }
  exhaustedPageRestorer.current = restoreExhaustedPage
  const measurePosition = async (
    id: string,
    cancelled: () => boolean,
    relativeToViewport = false,
    body = false,
    requireMount = false
  ): Promise<number | undefined> => {
    const deadline = Date.now() + 2000
    // Time alone says nothing of a row while the app is busy drawing it.
    for (
      let looks = 0;
      !cancelled() && (looks < MEASURE_LOOKS || Date.now() < deadline);
      looks++
    ) {
      const row = (body ? bodyRefs : messageRefs).current.get(id)
      // A row the window has unmounted is placed where the list lays it out.
      // Only a mounted row can say where its body or the viewport is.
      if (row == null && !requireMount && !relativeToViewport && !body) {
        // contentYOf's placement, read from refs alone so the callbacks that
        // measure through here keep their identity.
        const placed =
          scroller.current?.state()?.positionByKey(id) ?? Number.NaN
        if (Number.isFinite(placed))
          return contentTop.current + historyHeader.current + placed
      }
      const content = relativeToViewport
        ? scroller.current?.getNativeScrollRef()
        : scroller.current?.getInnerViewRef()
      const y = await new Promise<number | undefined>(resolve => {
        const timer = setTimeout(() => {
          resolve(undefined)
        }, 100)
        if (row == null || content == null) {
          clearTimeout(timer)
          resolve(undefined)
          return
        }
        if (relativeToViewport) {
          let rowY: number | undefined
          let viewportY: number | undefined
          const finish = (): void => {
            if (rowY == null || viewportY == null) return
            clearTimeout(timer)
            resolve(rowY - viewportY)
          }
          // Native measureLayout excludes the ScrollView content transform.
          // Window measurements include the actual visible scroll position.
          row.measureInWindow((_x, top, width, height) => {
            if (Number.isFinite(top) && width > 0 && height > 0) rowY = top
            finish()
          })
          content.measureInWindow((_x, top, width, height) => {
            if (Number.isFinite(top) && width > 0 && height > 0) viewportY = top
            finish()
          })
          return
        }
        if (Platform.OS !== 'web') {
          // The same measure a row's placement records (rowPlaced): both tops
          // in the window. A transform on the list's content (the keyboard-
          // aware list's) then counts alike when a reader is saved and when
          // it is restored; measureLayout leaves it out, which put a reopened
          // reader that far from where it was left.
          let rowTop: number | undefined
          let contentTopInWindow: number | undefined
          const finish = (): void => {
            if (rowTop == null || contentTopInWindow == null) return
            clearTimeout(timer)
            resolve(rowTop - contentTopInWindow)
          }
          row.measureInWindow((_x, top, width, height) => {
            if (Number.isFinite(top) && width > 0 && height > 0) rowTop = top
            finish()
          })
          content.measureInWindow((_x, top, width, height) => {
            if (Number.isFinite(top) && width > 0 && height > 0)
              contentTopInWindow = top
            finish()
          })
          return
        }
        row.measureLayout(
          content,
          (_x, top, width, height) => {
            clearTimeout(timer)
            resolve(
              Number.isFinite(top) && width > 0 && height > 0 ? top : undefined
            )
          },
          () => {
            clearTimeout(timer)
            resolve(body ? undefined : messagePositions.current.get(id))
          }
        )
      })
      if (cancelled()) return undefined
      if (y != null) return y
      await new Promise<void>(resolve => setTimeout(resolve, 25))
    }
    return undefined
  }
  const reachableOffset = (target: number): number => {
    // RNW content-size notifications can lag a padding-only layout change.
    const physical =
      Platform.OS === 'web'
        ? readMessageScrollPosition(scroller.current, new Map())
        : undefined
    const { content, height } = physical?.geometry ?? scrolled.current
    return content > 0 && height > 0
      ? Math.min(Math.max(0, target), Math.max(0, content - height))
      : Math.max(0, target)
  }
  const rememberPosition = (
    requestedOffset: number,
    anchor = scrolled.current.anchor,
    saved = false
  ): number => {
    const target = reachableOffset(requestedOffset)
    // A place for another row replaces the held reader's saved place.
    if (saved || (anchor != null && heldShort.current?.id !== anchor.id))
      heldShort.current = undefined
    if (anchor != null && target !== requestedOffset) {
      // A phone's list adds the end clearance (composer, tab bar) as its own
      // inset, which can reach the recorded range after the rows. A saved
      // reader cut short is held aside until that clearance lands; until
      // then the reader is where the list put it.
      if (saved && managesEndInset) heldShort.current = anchor
      anchor = {
        ...anchor,
        relativeY: anchor.relativeY + requestedOffset - target
      }
    }
    restoreTarget.current = target
    scrolled.current.offset = target
    scrolled.current.hasPosition = true
    scrolled.current.followNewest = false
    headingToLatest.current = false
    syncLiveEdge()
    scrolled.current.anchor = anchor
    restoreAnchor.current = anchor
    onDraftChange?.(currentDraft())
    return target
  }
  /**
   * Eases the history until the anchor's row is `by` points lower, clear of
   * what newly covers it. Where it ends is worked out once, and is the
   * reading position saved meanwhile.
   */
  const easeReader = (
    anchor: NonNullable<ChatDraft['scrollAnchor']>,
    by: number
  ): void => {
    const from = scrolled.current.offset
    const to = rememberPosition(from - by, {
      ...anchor,
      relativeY: anchor.relativeY + by
    })
    if (to === from) return
    const place = (y: number): void => {
      if (readerEase.current == null) return
      readerEase.current.at = y
      scroller.current?.scrollTo({ y, animated: false })
    }
    const settle = (): void => {
      const dirty = readerEase.current?.dirty === true
      readerEase.current = undefined
      if (dirty) restoreForGeometry.current()
    }
    readerEase.current = { at: from, dirty: false }
    if (reducedMotion)
      historyMotion.crossfade(() => {
        place(to)
        settle()
      })
    else historyMotion.easeOffset(from, to, place, settle)
  }
  const recaptureLiveAnchor = (): void => {
    const current = latestView.current
    if (
      !mounted.current ||
      !paneActive.current ||
      current?.conversation.id !== conversationId ||
      !scrolled.current.hasPosition ||
      menuReading.current != null ||
      backgroundReading.current != null ||
      !widthLayoutReady() ||
      scrolled.current.followNewest ||
      restoreTarget.current != null ||
      restoreAnchor.current != null ||
      prepend.current != null ||
      measuringJump.current != null
    )
      return
    const present = new Set(current.messages.map(message => message.id))
    const physical =
      Platform.OS === 'web'
        ? readMessageScrollPosition(
            scroller.current,
            new Map([...messageRefs.current].filter(([id]) => present.has(id)))
          )
        : undefined
    const next =
      physical == null
        ? readingAnchor(
            new Map(
              [...messagePositions.current].filter(([id]) => present.has(id))
            )
          )
        : physical.anchor
    if (physical != null) scrolled.current.offset = physical.offset
    const previous = scrolled.current.anchor
    if (
      next == null ||
      (next.id === previous?.id && next.relativeY === previous.relativeY)
    )
      return
    scrolled.current.anchor = next
    onDraftChange?.(currentDraft())
  }
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  // The native list can compensate for a resized row before its throttled
  // scroll event reaches JS. Read the current host offset and both rectangles
  // together, in the same coordinate system used to capture the reader.
  const correctNativeRecovery = (): boolean => {
    const saved = settlingAnchor.current
    if (
      Platform.OS === 'web' ||
      saved == null ||
      restoreAnchor.current !== saved.anchor
    )
      return false
    const row = messageRefs.current
      .get(saved.anchor.id)
      ?.getBoundingClientRect()
    const pane = viewport.frame.current?.getBoundingClientRect()
    const host = scroller.current?.getNativeScrollRef()
    if (
      row == null ||
      pane == null ||
      host == null ||
      row.height <= 0 ||
      pane.height <= 0 ||
      !Number.isFinite(host.scrollTop)
    )
      return false
    scrolled.current.offset = host.scrollTop
    const drift = row.top - pane.top - saved.anchor.relativeY
    if (Math.abs(drift) > 0.5) {
      const target = Math.max(0, host.scrollTop + drift)
      // Native clamps against its live content. The previous JS content height
      // can still describe the locked rows and must not replace the saved goal.
      restoreTarget.current = target
      scrolled.current.offset = target
      scroller.current?.scrollTo({ y: target, animated: false })
    }
    return true
  }
  /**
   * On the web, keeps the reader of an unlocked history on their row before the
   * frame that moved it is painted. The list holds the first row in its view,
   * which runs up behind the header: the rows there grow as they unlock, and
   * would push down all that shows until the restoration has measured them.
   */
  const holdRecovered = (): void => {
    const saved = settlingAnchor.current?.anchor
    const anchor = restoreAnchor.current
    if (
      Platform.OS !== 'web' ||
      saved == null ||
      anchor?.id !== saved.id ||
      !mounted.current ||
      !paneActive.current ||
      !widthLayoutReady() ||
      readerEase.current != null ||
      menuReading.current != null ||
      measuringJump.current != null
    )
      return
    const row = messageRefs.current.get(anchor.id)?.getBoundingClientRect()
    const pane = readerPane()
    const at = scroller.current?.getNativeScrollRef()?.scrollTop
    if (row == null || pane == null || at == null || row.height <= 0) return
    const drift = row.top - pane.top - anchor.relativeY
    if (Math.abs(drift) <= 0.5) return
    const target = Math.max(0, at + drift)
    restoreTarget.current = target
    scrolled.current.offset = target
    scroller.current?.scrollTo({ y: target, animated: false })
  }
  const settleRestoredAnchor = (): void => {
    if (settleTimer.current != null) return
    settleTimer.current = setTimeout(() => {
      settleTimer.current = undefined
      const settling = settlingAnchor.current
      const anchor = restoreAnchor.current
      if (
        settling == null ||
        anchor?.id !== settling.anchor.id ||
        // A row held short has nothing to settle until its end inset lands.
        heldShort.current?.id === anchor.id ||
        !mounted.current ||
        !paneActive.current ||
        restoringAnchor.current ||
        measuringJump.current != null
      )
        return
      if (correctNativeRecovery()) {
        settling.checks += 1
        if (settling.checks < 3) settleRestoredAnchor()
        return
      }
      const cancelled = (): boolean =>
        !mounted.current ||
        !paneActive.current ||
        restoreAnchor.current !== anchor
      measurePosition(anchor.id, cancelled, true)
        .then(y => {
          if (y == null || cancelled()) return
          settling.checks += 1
          // Where the row actually is: the list's own correction may have
          // moved it after the restoration's scroll was acknowledged.
          const drift = y - anchor.relativeY
          if (Math.abs(drift) > 1) {
            const target = rememberPosition(
              lastScrollOffset.current + drift,
              anchor,
              true
            )
            scroller.current?.scrollTo({ y: target, animated: false })
          }
          if (settling.checks < 3) settleRestoredAnchor()
        })
        .catch(() => undefined)
    }, 150)
  }
  const restoreReadingAnchor = (): void => {
    // The ease is on its way to the anchor's place already.
    if (readerEase.current != null) {
      readerEase.current.dirty = true
      return
    }
    const anchor = restoreAnchor.current
    if (
      anchor == null ||
      measuringJump.current != null ||
      !widthLayoutReady() ||
      !mounted.current ||
      !paneActive.current
    )
      return
    if (correctNativeRecovery()) {
      if (settlingAnchor.current!.checks < 3) settleRestoredAnchor()
      return
    }
    if (restoringAnchor.current) {
      restoreAnchorDirty.current = true
      return
    }
    const generation = jumpGeneration.current
    const width = widthRevision.current
    restoringAnchor.current = true
    restoreAnchorDirty.current = false
    const cancelled = (): boolean =>
      !mounted.current ||
      !paneActive.current ||
      generation !== jumpGeneration.current ||
      width !== widthRevision.current ||
      !widthLayoutReady() ||
      restoreAnchor.current !== anchor
    measurePosition(anchor.id, cancelled)
      .then(y => {
        if (y == null || cancelled() || restoreAnchorDirty.current) return
        // Every restore of a row held short aims for its saved place: still
        // short, it stays held; reaching it ends the hold.
        const held = heldShort.current
        const place = held?.id === anchor.id ? held : anchor
        const target = rememberPosition(
          Math.max(0, y - place.relativeY),
          place,
          true
        )
        scroller.current?.scrollTo({ y: target, animated: false })
      })
      .catch(() => undefined)
      .finally(() => {
        if (generation === jumpGeneration.current) {
          restoringAnchor.current = false
          // A replacement anchor cancels this measurement, but still needs
          // its own measurement after the old one retires.
          if (restoreAnchorDirty.current) restoreReadingAnchor()
        }
      })
  }
  const waitForReading = async (): Promise<void> => {
    const deadline = Date.now() + 2200
    while (
      prepend.current != null ||
      restoringAnchor.current ||
      historyRestorations.current > 0
    ) {
      if (!mounted.current || !paneActive.current)
        throw new AttentionCancelled()
      if (Date.now() >= deadline) throw new Error('History layout is not ready')
      await new Promise<void>(resolve => setTimeout(resolve, 20))
    }
  }
  const waitForCommit = async (previous: number): Promise<void> => {
    const deadline = Date.now() + 2200
    while (committed.current <= previous) {
      if (!mounted.current || !paneActive.current)
        throw new AttentionCancelled()
      if (Date.now() >= deadline) throw new Error('History layout is not ready')
      await new Promise<void>(resolve => setTimeout(resolve, 10))
    }
  }
  /**
   * The next older rows: the ones attention discovery already holds back,
   * when there are any, or else a page. A search that compares the engine's
   * own view between steps, as a jump's does, asks for a page every time:
   * revealed rows do not change that view, so they would read as no progress.
   */
  const loadOlder = async (
    cancelled: () => boolean = () => false,
    page = false,
    onPage?: (loaded: ConversationView) => void
  ): Promise<ConversationView> => {
    endGrowth()
    initialFollow.current = false
    const visit = readingVisit.current
    const stopped = (): boolean =>
      cancelled() ||
      visit !== readingVisit.current ||
      !mounted.current ||
      !paneActive.current
    return await historyCoordinator.current.run(stopped, async () => {
      await waitForReading()
      if (stopped()) throw new AttentionCancelled()
      const raw = heldView()
      const session = attentionSession.current
      if (raw == null) throw new Error('Conversation unavailable')
      if (session != null && revealAttentionEarlier(session, raw)) {
        const revision = committed.current
        const anchor = scrolled.current.anchor
        publishView(raw)
        await waitForCommit(revision)
        if (stopped()) throw new AttentionCancelled()
        if (anchor != null) {
          restoreAnchor.current = anchor
          restoreReadingAnchor()
        }
        await waitForReading()
        if (!page) return heldView() ?? raw
        if (stopped()) throw new AttentionCancelled()
      }
      const next = await loadOlderPage(stopped)
      if (stopped()) throw new AttentionCancelled()
      onPage?.(next)
      await waitForReading()
      return next
    })
  }
  const discoverPage = async (
    cancelled: () => boolean
  ): Promise<ConversationView> =>
    await historyCoordinator.current.run(cancelled, async () => {
      await waitForReading()
      if (cancelled()) throw new AttentionCancelled()
      const before = heldView()
      if (before == null) throw new Error('Conversation unavailable')
      const physical = readMessageScrollPosition(
        scroller.current,
        messageRefs.current
      )
      const anchor =
        physical?.anchor ??
        scrolled.current.anchor ??
        readingAnchor(messagePositions.current)
      const offset = physical?.offset ?? scrolled.current.offset
      const held = {
        anchor,
        offset,
        following:
          initialFollow.current ||
          scrolled.current.followNewest ||
          atBottom.current,
        generation: historyGeneration.current
      }
      backgroundReading.current = held
      try {
        const next = await engine.loadEarlier(conversationId)
        if (next.rereading === true) throw new AttentionCancelled()
        const session = attentionSession.current
        if (session != null) recordAttentionPage(session, next)
        const revision = committed.current
        publishView(next)
        await waitForCommit(revision)
        // A newer user position or follow intent owns the reader after cancellation.
        const chosen = cancelled() ? scrolled.current.anchor : held.anchor
        const following = cancelled()
          ? scrolled.current.followNewest
          : held.following
        if (menuReading.current == null && !following && chosen != null) {
          const y = await measurePosition(
            chosen.id,
            () => !mounted.current || !paneActive.current
          )
          if (y == null) throw new Error('History layout is not ready')
          const currentAnchor = cancelled() ? scrolled.current.anchor : chosen
          if (currentAnchor?.id === chosen.id) {
            const target = rememberPosition(
              Math.max(0, y - currentAnchor.relativeY),
              currentAnchor
            )
            scroller.current?.scrollTo({ y: target, animated: false })
          }
        }
        return next
      } finally {
        if (backgroundReading.current === held)
          backgroundReading.current = undefined
      }
    })
  /** Count the jump landed once its scroll stops reporting new offsets. */
  const awaitJumpLanding = (): void => {
    const landing = jumpLanding.current
    if (landing == null || landing.held) return
    clearTimeout(landing.timer)
    landing.timer = setTimeout(() => {
      if (jumpLanding.current !== landing) return
      jumpLanding.current = undefined
      if (mounted.current) refreshAttention.current()
    }, JUMP_LANDING_QUIET_MS)
  }
  const jumpTo = (id: string, attention = false): void => {
    endGrowth()
    stopEase.current()
    initialFollow.current = false
    heldShort.current = undefined
    historyGeneration.current += 1
    discoveryPaused.current = true
    setAttentionLoading(false)
    if (!mounted.current || !paneActive.current || heldView() == null) return
    jumping.current = { id, attention }
    setJumpRetry(undefined)
    setResolvingJump(true)
    endJumpLanding(jumpLanding)
    nativeUserScroll.current = undefined
    nativeMomentumFromDrag.current = false
    restoreTarget.current = undefined
    restoreAnchor.current = undefined
    restoringAnchor.current = false
    restoreAnchorDirty.current = false
    const generation = ++jumpGeneration.current
    measuringJump.current = generation
    setPinsOpen(false)
    setError(undefined)
    // Explicit navigation owns the reader even if its target cannot be loaded.
    scrolled.current.followNewest = false
    atBottom.current = false
    headingToLatest.current = false
    syncLiveEdge()
    const overtaken = (): boolean => generation !== jumpGeneration.current
    const cancelled = (): boolean =>
      overtaken() ||
      !mounted.current ||
      !paneActive.current ||
      heldView() == null
    const find = async (): Promise<
      { requested: number; rowY: number; y: number } | 'missing' | undefined
    > => {
      const original = await findOriginal(
        {
          view: heldView,
          loadEarlier: async () =>
            await loadOlder(
              () => overtaken() || !mounted.current || !paneActive.current,
              true
            )
        },
        conversationId,
        id,
        () => overtaken() || props.active === false
      )
      if (overtaken()) return undefined
      if (original?.status !== 'ok') return 'missing'
      const session = attentionSession.current
      if (session != null && original.seq < session.floor) {
        revealAttentionTarget(session, original)
        const revision = committed.current
        publishView(heldView())
        await waitForCommit(revision)
      }
      // Measure the mounted row relative to scroll content. Paging resolves
      // before native/DOM layout, so wait for actual geometry, not a guessed delay.
      // The virtualized window keeps the target mounted wherever it is.
      prepend.current = undefined
      if (mounted.current) setMountedTarget(id)
      const y = await measurePosition(id, cancelled, false, attention, true)
      if (cancelled()) {
        if (measuringJump.current === generation)
          measuringJump.current = undefined
        return undefined
      }
      const readable = (): boolean =>
        heldView()?.messages.find(message => message.id === id)?.status === 'ok'
      if (y == null || !readable()) throw new Error('Message unavailable')
      const requested = Math.max(0, y - readableTop.current - theme.rem(0.5))
      const rowY = attention
        ? await measurePosition(id, cancelled, false, false, true)
        : y
      if (cancelled()) return undefined
      if (rowY == null || !readable()) throw new Error('Message unavailable')
      return { requested, rowY, y }
    }
    outsideHold(find, cancelled)
      .then(found => {
        if (found == null || cancelled()) return
        if (found === 'missing') {
          jumping.current = undefined
          measuringJump.current = undefined
          setResolvingJump(false)
          setJumpRetry({ id, attention })
          setError(lstrings.chat_message_unavailable)
          restoreReadingAnchor()
          return
        }
        const { requested, rowY, y } = found
        jumping.current = undefined
        measuringJump.current = undefined
        setResolvingJump(false)
        const target = rememberPosition(requested, {
          id,
          relativeY: rowY - requested,
          ...(attention ? { bodyInset: y - rowY } : {})
        })
        // The landing's quiet starts once the list has started the scroll:
        // until then the reader has not moved, and attention must not count
        // the rows the scroll is about to pass. The list settles the scroll's
        // promise when the scroll ends; by JUMP_SCROLL_START_MAX_MS it has
        // started, and the landing follows the scroll's own frames from there.
        const landing: JumpLanding = {
          target,
          timer: undefined,
          held: true,
          holdTimer: undefined
        }
        jumpLanding.current = landing
        const release = (): void => {
          if (!landing.held) return
          landing.held = false
          clearTimeout(landing.holdTimer)
          if (jumpLanding.current === landing && mounted.current)
            awaitJumpLanding()
        }
        landing.holdTimer = setTimeout(release, JUMP_SCROLL_START_MAX_MS)
        const scrolled = scroller.current?.scrollToJump({
          y: target,
          animated: true
        })
        if (scrolled == null) release()
        else scrolled.then(release, release)
        setHighlight(id)
        clearTimeout(highlightTimer.current)
        highlightTimer.current = setTimeout(() => {
          setHighlight(undefined)
          setMountedTarget(current => (current === id ? undefined : current))
        }, 1500)
      })
      .catch(() => {
        if (generation === jumpGeneration.current) {
          jumping.current = undefined
          measuringJump.current = undefined
          setMountedTarget(undefined)
          setResolvingJump(false)
          setJumpRetry({ id, attention })
          setError(lstrings.chat_message_unavailable)
          restoreReadingAnchor()
        }
      })
  }
  jumpNow.current = jumpTo

  useEffect(() => {
    const next = currentDraft({ text, mentionTokens, replyTo, editing, picked })
    draftOwner.write(conversationId, next)
    onDraftChange?.(next)
  }, [
    text,
    mentionTokens,
    replyTo,
    editing,
    picked,
    currentDraft,
    onDraftChange,
    draftOwner,
    conversationId
  ])

  const restoreForGeometry = useRef(restoreReadingAnchor)
  restoreForGeometry.current = restoreReadingAnchor
  const easeReaderNow = useRef(easeReader)
  easeReaderNow.current = easeReader
  const previousWindowWidth = useRef(window.width)
  useLayoutEffect(() => {
    if (previousWindowWidth.current === window.width) return
    previousWindowWidth.current = window.width
    if (Platform.OS !== 'web' || !mounted.current || !paneActive.current) return
    awaitingWidthLayout.current = true
    widthRevision.current += 1
    if (restoringAnchor.current) restoreAnchorDirty.current = true
    if (
      menuReading.current == null &&
      measuringJump.current == null &&
      !scrolled.current.followNewest &&
      !atBottom.current &&
      scrolled.current.anchor != null
    )
      restoreAnchor.current = { ...scrolled.current.anchor }
  }, [window.width])
  useEffect(() => {
    const listed =
      menu != null &&
      view?.messages.some(message => message.id === menu.id) === true
    // Its message has gone: the menu goes, empty, and is not to open again if
    // it comes back.
    if (menu != null && view != null && !held && !listed) {
      if (menuDrawn.current?.view.conversation.id === conversationId)
        setMenuGone(true)
      else setMenu(undefined)
    }
    if (menuReading.current == null || (listed && props.active !== false))
      return
    const lifted = menuReading.current
    menuReading.current = undefined
    restoreTarget.current = undefined
    restoreAnchor.current = undefined
    restoringAnchor.current = false
    restoreAnchorDirty.current = false
    // Dismissal resumes following only if the reader still occupies the end.
    const atEnd =
      scrolled.current.offset + scrolled.current.height >=
      scrolled.current.content - 48
    // One at the end stays there, whatever the band covers further up.
    const under =
      lifted.anchor == null || atEnd
        ? undefined
        : newlyCovered.current(
            lifted.top,
            readableTop.current,
            undrawn.current()
          )
    if (under != null) {
      // Chrome that arrived during the lift only uncovers the row after exit.
      atBottom.current = false
      easeReaderNow.current(under.anchor, under.by)
      return
    }
    askAgain.current(lifted.offset)
    // Arrivals while the actions were open must remain below that reader.
    scrolled.current.followNewest = atEnd
    atBottom.current = scrolled.current.followNewest
    syncLiveEdge()
  }, [menu, view, held, props.active, theme, syncLiveEdge])
  const previousClearances = useRef({
    top: viewport.readableTop,
    bottom: contentBottom,
    keyboard: viewport.softwareKeyboardOpen,
    drawer: composerOverlay
  })
  // The first measure of a band the conversation opened with belongs to the
  // reader's first position, which the effect below restores.
  const pinsSettled = useRef(false)
  useEffect(() => {
    if (answered.current && (!hasPins || pinHeight > 0))
      pinsSettled.current = true
  })
  /**
   * Whether a change of the band's clearance alone can hold the reader in the
   * commit that makes it. What owns the position otherwise keeps it.
   */
  const holdsForPins = (): boolean =>
    pinsSettled.current &&
    mounted.current &&
    paneActive.current &&
    scrolled.current.hasPosition &&
    scrolled.current.height > 0 &&
    scrolled.current.content > 0 &&
    scrolled.current.anchor?.readableTop == null &&
    !initialFollow.current &&
    !restoringAnchor.current &&
    heldShort.current == null &&
    measuringJump.current == null &&
    prepend.current == null &&
    backgroundReading.current == null
  const readsAtEnd = (): boolean =>
    menuReading.current == null &&
    (growing.current != null ||
      scrolled.current.followNewest ||
      atBottom.current)
  readsAtEndNow.current = readsAtEnd
  /** Where the rows are drawn now, from the top of the pane. */
  const rowsNow = (): Array<{ id: string; relativeY: number }> => {
    const pane = viewport.frame.current?.getBoundingClientRect()
    if (pane == null || pane.height <= 0) return []
    return [...messageRefs.current].flatMap(([id, row]) => {
      const box = row.getBoundingClientRect()
      return box.height > 0 ? [{ id, relativeY: box.top - pane.top }] : []
    })
  }
  /**
   * The row a band newly covers, and how far it must ease to clear it: the
   * first one read under the overlays as they were, each `lower` points below
   * where it is drawn. Rows behind the header are not read.
   */
  const newlyCovered = useRef<
    (
      top: number,
      next: number,
      lower?: number
    ) => { anchor: { id: string; relativeY: number }; by: number } | undefined
  >(() => undefined)
  newlyCovered.current = (top, next, lower = 0) => {
    const saved = scrolled.current.anchor
    const rows =
      saved?.bodyInset != null
        ? []
        : rowsNow().map(({ id, relativeY }) => ({
            id,
            relativeY: relativeY + lower
          }))
    const read = rows
      .filter(row => row.relativeY >= top - 0.5)
      .sort((one, two) => one.relativeY - two.relativeY)[0]
    const anchor =
      rows.length > 0
        ? read
        : saved == null
          ? undefined
          : { ...saved, relativeY: saved.relativeY + lower }
    if (anchor == null) return undefined
    const at = Math.max(top, anchor.relativeY) + (saved?.bodyInset ?? 0)
    const place =
      rows.length > 0 ? at : anchor.relativeY + (saved?.bodyInset ?? 0)
    const by = anchorAfterChromeChange(place, top, next, theme.rem(0.5)) - place
    return by === 0 ? undefined : { anchor, by }
  }
  /**
   * How far a phone has still to draw the rows from where its list was last
   * told to scroll: a band's room is laid out a moment before the offset that
   * makes up for it.
   */
  const undrawn = useRef<() => number>(() => 0)
  undrawn.current = () => {
    if (Platform.OS === 'web') return 0
    const topOf = (view: unknown): number | undefined =>
      (view as HTMLElement | null | undefined)?.getBoundingClientRect().top
    const pane = topOf(scroller.current?.getNativeScrollRef())
    const rows = topOf(scroller.current?.getInnerViewRef())
    return pane == null || rows == null
      ? 0
      : pane - rows - scrolled.current.offset
  }
  const pinTarget = useRef(0)
  clearPins.current = height => {
    if (pinTarget.current === height) return
    pinTarget.current = height
    const apply = (): void => {
      setPinHeight(pinTarget.current)
    }
    const delta = height - pinHeight
    const { offset, content, height: pane } = scrolled.current
    // What the offset cannot take of the change moves the rows.
    const room = Math.max(0, content + delta - pane)
    const rest = delta - (Math.min(Math.max(0, offset + delta), room) - offset)
    if (
      reducedMotion &&
      holdsForPins() &&
      (Math.abs(rest) > 0.5 ||
        (!readsAtEnd() &&
          menuReading.current == null &&
          newlyCovered.current(
            viewport.readableTop,
            viewport.readableTop + delta,
            rest
          ) != null))
    )
      historyMotion.crossfade(apply)
    else apply()
  }
  const previousPins = useRef(pinHeight)
  const holdForPins = useRef<(delta: number) => void>(() => {})
  holdForPins.current = delta => {
    if (delta === 0 || !holdsForPins()) return
    // The rows keep their place on the screen: the offset takes the change of
    // the padding above them in the commit that makes it.
    const top = previousClearances.current.top
    previousClearances.current = {
      ...previousClearances.current,
      top: top + delta
    }
    stopEase.current()
    const web = Platform.OS === 'web'
    const read = (): number =>
      web
        ? (readMessageScrollPosition(scroller.current, new Map())?.offset ??
          scrolled.current.offset)
        : scrolled.current.offset
    // A browser has already cut an offset its shorter content cannot reach.
    const before =
      delta > 0 ? read() : Math.max(read(), scrolled.current.offset)
    scrolled.current.content += delta
    let after = reachableOffset(before + delta)
    if (readsAtEnd()) {
      if (Platform.OS !== 'ios') followEnd()
      after = web ? read() : reachableOffset(Infinity)
    } else if (Platform.OS !== 'ios')
      // On iOS the list moves the offset with its own top padding.
      scroller.current?.scrollTo({ y: after, animated: false })
    scrolled.current.offset = after
    askAgain.current(after)
    if (restoreTarget.current != null) restoreTarget.current += after - before
    for (const [id, y] of messagePositions.current)
      messagePositions.current.set(id, y + delta)
    const rest = delta - (after - before)
    if (Math.abs(rest) > 0.5) {
      // A history too short, or too near its top, moves by what is left.
      const lower = <T extends { relativeY: number }>(
        anchor: T | undefined
      ): T | undefined =>
        anchor == null
          ? undefined
          : { ...anchor, relativeY: anchor.relativeY + rest }
      scrolled.current.anchor = lower(scrolled.current.anchor)
      restoreAnchor.current = lower(restoreAnchor.current)
      if (menuReading.current != null)
        menuReading.current.anchor = lower(menuReading.current.anchor)
      if (!reducedMotion) historyMotion.slide(-rest)
    }
    if (menuReading.current != null) {
      menuReading.current.offset = after
      return
    }
    if (readsAtEnd()) return
    // Where the rows come to rest, from where they read now: a slide has just
    // put a browser's back where they were, and a phone moves its offset only
    // after this commit.
    const slid = !reducedMotion && Math.abs(rest) > 0.5 ? rest : 0
    const under = newlyCovered.current(
      top,
      top + delta,
      web ? slid : before - after
    )
    if (under == null) return
    const { anchor, by } = under
    if (reducedMotion) {
      // The rows are already out of sight.
      const to = rememberPosition(after - by, {
        ...anchor,
        relativeY: anchor.relativeY + by
      })
      scroller.current?.scrollTo({ y: to, animated: false })
    } else easeReaderNow.current(anchor, by)
  }
  useLayoutEffect(() => {
    const delta = pinHeight - previousPins.current
    previousPins.current = pinHeight
    holdForPins.current(delta)
  }, [pinHeight])
  const clearancesChanged = useRef<() => void>(() => {})
  clearancesChanged.current = () => {
    const previous = previousClearances.current
    previousClearances.current = {
      top: viewport.readableTop,
      bottom: contentBottom,
      keyboard: viewport.softwareKeyboardOpen,
      drawer: composerOverlay
    }
    // On Android the end eases up after this, and each scroll event on the way
    // reads as short of it: a follower stays one until they scroll away.
    if (
      Platform.OS === 'android' &&
      contentBottom > previous.bottom &&
      scrolled.current.followNewest
    )
      atBottom.current = true
    // An end inset outside the scroll content (native) still ends the history.
    if (scrolled.current.content > 0)
      scrolled.current.content +=
        insetOutsideContent(contentBottom) -
        insetOutsideContent(previous.bottom)
    // An iPhone's list takes its one step last as a drawer opens. Until it has
    // reached the new end a follower's mark is kept, as on Android, and goes
    // as it lands there or as the end comes back.
    if (Platform.OS === 'ios' && scrolled.current.content > 0) {
      const { offset, height, content } = scrolled.current
      const short = offset + height < content - FOLLOW_THRESHOLD
      if (short && contentBottom > previous.bottom) {
        if (scrolled.current.followNewest) atBottom.current = true
      } else if (!short && atBottom.current) {
        atBottom.current = false
        scrolled.current.followNewest = true
      }
    }
    // A follower may read a little short of the end, by the threshold at most:
    // taken to it as the band first moves, the rows ease there.
    const actual =
      Platform.OS === 'web' &&
      growing.current == null &&
      previous.bottom !== contentBottom &&
      previous.top === viewport.readableTop &&
      readsAtEnd()
        ? readMessageScrollPosition(scroller.current, new Map())
        : undefined
    const short =
      actual?.geometry == null
        ? 0
        : actual.geometry.content -
          // A browser has already cut an offset its shorter content cannot reach.
          Math.max(0, contentBottom - previous.bottom) -
          actual.geometry.height -
          actual.offset
    if (previous.bottom !== contentBottom && readsAtEnd()) holdGrowth()
    if (
      previous.top === viewport.readableTop &&
      (previous.bottom === contentBottom || managesEndInset)
    ) {
      // The list's own end inset grew: a saved reader held short of its place
      // can reach it now. A keyboard or drawer lifts the end on its own, also
      // in the render where it closes.
      const kept = heldShort.current
      if (
        contentBottom > previous.bottom &&
        kept != null &&
        restoreAnchor.current?.id === kept.id &&
        !viewport.softwareKeyboardOpen &&
        !composerOverlay &&
        previous.keyboard === viewport.softwareKeyboardOpen &&
        previous.drawer === composerOverlay &&
        mounted.current &&
        paneActive.current &&
        menuReading.current == null &&
        !scrolled.current.followNewest &&
        !atBottom.current
      ) {
        heldShort.current = undefined
        restoreAnchor.current = kept
        restoreForGeometry.current()
      }
      return
    }
    if (!mounted.current) return
    if (!paneActive.current) {
      // Growth that began before the pane was covered is held to its end.
      if (growing.current != null) followEnd()
      return
    }
    if (!scrolled.current.hasPosition) {
      // RNW observes only the content box, so this padding-only change never
      // reaches onContentSizeChange. A cold web reader still owed its first end
      // position (e.g. the pinned band measured after that scroll) follows here.
      if (initialFollow.current && menuReading.current == null) followEnd()
      return
    }
    if (menuReading.current != null) {
      restoreAnchor.current = menuReading.current.anchor
      restoreForGeometry.current()
      return
    }
    if (readsAtEnd()) {
      followEnd()
      if (!reducedNow.current && short > 1 && short <= FOLLOW_THRESHOLD)
        slideHistory.current(short)
      return
    }
    const anchor = scrolled.current.anchor
    if (anchor != null) {
      // Chrome that already covered a reader saved under it (the pin band,
      // measured again from zero after a reopen) does not newly cover it.
      const coveredFrom = Math.max(
        previous.top,
        anchor.readableTop ?? previous.top
      )
      // Once measured back to that clearance, ordinary chrome rules resume.
      const settled =
        anchor.readableTop != null && viewport.readableTop >= anchor.readableTop
      if (settled) unstampAnchor()
      const { readableTop: _saved, ...live } = anchor
      // The saved place of a row held short moves with the chrome too.
      const held = heldShort.current
      if (held?.id === anchor.id)
        heldShort.current = {
          ...held,
          relativeY: anchorAfterChromeChange(
            held.relativeY,
            coveredFrom,
            viewport.readableTop,
            theme.rem(0.5)
          )
        }
      restoreAnchor.current = {
        ...(settled ? live : anchor),
        relativeY:
          anchorAfterChromeChange(
            anchor.relativeY + (anchor.bodyInset ?? 0),
            coveredFrom,
            viewport.readableTop,
            theme.rem(0.5)
          ) - (anchor.bodyInset ?? 0)
      }
      restoreForGeometry.current()
    }
  }
  // A browser may tell of an earlier scroll as soon as the page has grown, and
  // a follower not yet taken to the new end would read as one who has left it.
  useLayoutEffect(() => {
    if (Platform.OS === 'web') clearancesChanged.current()
  }, [
    viewport.readableTop,
    contentBottom,
    viewport.softwareKeyboardOpen,
    composerOverlay
  ])
  useEffect(() => {
    if (Platform.OS !== 'web') clearancesChanged.current()
  }, [
    viewport.readableTop,
    contentBottom,
    viewport.softwareKeyboardOpen,
    composerOverlay
  ])

  // Open the chat, and keep its view current from the engine's events. A
  // chat the list does not hold yet (a newcomer, a moment before the server
  // has added them) is opened again as soon as the list brings it, and
  // every few seconds until then.
  useEffect(() => {
    if (!mounted.current || !paneActive.current) return
    const visit = {}
    readingVisit.current = visit
    restoreTarget.current =
      scrolled.current.hasPosition && !scrolled.current.followNewest
        ? scrolled.current.offset
        : undefined
    restoreAnchor.current =
      scrolled.current.hasPosition && !scrolled.current.followNewest
        ? scrolled.current.anchor
        : undefined
    restoringAnchor.current = false
    restoreAnchorDirty.current = false
    atBottom.current = restoreTarget.current == null
    headingToLatest.current = atBottom.current
    syncLiveEdge()
    attentionSession.current = draftOwner.attention(conversationId)
    discoveryPaused.current = false
    if (visited.current === conversationId)
      // The strips stand as they were until this visit's search has answered.
      resuming.current = true
    else {
      visited.current = conversationId
      setAttentionFailed(false)
    }
    let live = true
    let opened = false
    let opening = false
    let gone = false
    let tries = 0
    // On a return the conversation stands as it was until it is read again.
    if (engine.view(conversationId) == null) showView(undefined)
    setFailed(false)
    const waiting = (): GrantApproval[] =>
      approvalsIn(engine.approvals(), conversationId, userId)
    setApprovals(waiting())
    // Until it is open, the chat as the list last described it: its title,
    // and whether this device holds its key (History is locked) or not.
    const listed = (): void => {
      const known = engine.view(conversationId)
      if (known != null && live) {
        readRevision.current ??=
          known.conversation.preferences?.manualUnreadRevision ?? 0
        publishView(known)
      }
    }
    // Attention begins from a view that is whole: the first one the engine
    // gives once it is open.
    let begun = false
    const begin = (next: ConversationView): void => {
      if (begun || next.rereading === true) return
      begun = true
      attentionSession.current = draftOwner.beginAttention(conversationId, next)
      setAttentionRevision(value => value + 1)
      answerArrived.current = true
      readRevision.current ??=
        next.conversation.preferences?.manualUnreadRevision ?? 0
    }
    const tryOpen = (): void => {
      if (opened || opening || !live) return
      if (gone && engine.view(conversationId) == null) return
      listed()
      opening = true
      tries += 1
      engine
        .open(conversationId, visit)
        .then(next => {
          opened = true
          if (live) {
            begin(next)
            publishView(next)
            setFailed(false)
            const cut = jumping.current
            if (cut != null) jumpNow.current(cut.id, cut.attention)
          }
        })
        .catch(() => {
          if (live && tries >= OPEN_TRIES) setFailed(true)
        })
        .finally(() => {
          opening = false
        })
    }
    const unsubscribe = engine.subscribe(event => {
      if (!live) return
      if (event.type === 'approvals') setApprovals(waiting())
      if (
        (event.type === 'conversation' &&
          event.conversationId === conversationId) ||
        event.type === 'conversations'
      ) {
        const next = engine.view(conversationId)
        if (!opened) {
          // A hold can begin, and end, before the chat has answered its opening.
          const drawn = latestView.current
          if (
            next != null &&
            (next.rereading === true ||
              (drawn != null && (next.doubt ?? 0) > (drawn.doubt ?? 0)))
          )
            publishView(next)
          tryOpen()
          return
        }
        if (next?.rereading === true) publishView(next)
        else if (next != null) {
          begin(next)
          const session = attentionSession.current
          if (
            foregroundHistory.current?.conversationId === conversationId &&
            foregroundHistory.current.visit === readingVisit.current &&
            session != null
          ) {
            // An explicit page may publish verified rows before its promise settles.
            recordAttentionPage(session, next)
            revealAttentionEarlier(session, next)
          }
          publishView(next)
        } else {
          draftOwner.forgetAttention(conversationId)
          attentionSession.current = undefined
          publishView(undefined)
          setFailed(true)
          setMenu(undefined)
          // Neither opens again by itself, should the person be added again.
          setViewing(undefined)
          // Nothing reads it now. It is opened anew if the list brings it back.
          opened = false
          begun = false
          gone = true
        }
      }
    })
    tryOpen()
    // The timed tries stop after `OPEN_TRIES`; the engine's own word that
    // the chat or the list changed always tries again.
    const timer = setInterval(() => {
      if (tries >= OPEN_TRIES) clearInterval(timer)
      else tryOpen()
    }, OPEN_RETRY_MS)
    return () => {
      live = false
      if (readingVisit.current === visit) readingVisit.current = {}
      if (foregroundHistory.current?.visit === visit)
        foregroundHistory.current = undefined
      clearInterval(timer)
      unsubscribe()
      engine.close(conversationId, visit)
    }
  }, [engine, conversationId, userId, props.active, draftOwner, syncLiveEdge])

  const title = view?.conversation.title
  useEffect(() => {
    if (title != null && title !== '') onTitle?.(title)
  }, [onTitle, title])
  const headerConversation = view?.conversation
  useHeaderHandoff(
    useMemo(
      () =>
        headerConversation != null &&
        props.active !== false &&
        props.paneHeader !== true ? (
          <ChatConversationIdentity
            identityRef={headerIdentity}
            conversation={headerConversation}
            onPress={() => {
              identityPress.current()
            }}
          />
        ) : null,
      [headerConversation, props.active, props.paneHeader]
    ),
    props.active !== false && props.paneHeader !== true
      ? Math.max(theme.rem(3), theme.rem(2.25) * window.fontScale)
      : 0
  )

  // What is on the screen has been read.
  const newest = view?.messages.at(-1)?.seq ?? 0
  const unread = view?.conversation.unread ?? 0
  const manualUnread = view?.conversation.preferences?.manualUnread === true
  useEffect(() => {
    if (
      attentionSession.current == null ||
      // What was missed is in the engine before its rows are on show.
      held ||
      isHeld() ||
      props.active === false ||
      !documentActive ||
      !readableNow() ||
      covered
    )
      return
    if (newest === 0 && unread === 0 && !manualUnread) return
    engine
      .markRead(conversationId, readRevision.current)
      .then(clearOnRead(conversationId))
      .catch(() => undefined)
  }, [
    engine,
    conversationId,
    newest,
    unread,
    manualUnread,
    props.active,
    documentActive,
    covered,
    held,
    attentionRevision
  ])
  useEffect(() => {
    readRevision.current = undefined
    const current = heldView()
    if (current == null) return
    readRevision.current =
      current.conversation.preferences?.manualUnreadRevision ?? 0
    if (
      attentionSession.current == null ||
      isHeld() ||
      !paneActive.current ||
      !readableNow()
    )
      return
    engine
      .markRead(conversationId, readRevision.current)
      .then(clearOnRead(conversationId))
      .catch(() => undefined)
  }, [props.readingSession, engine, conversationId])

  const lastAttentionOffset = useRef(scrolled.current.offset)
  const pendingManualPass = useRef({
    offset: scrolled.current.offset,
    past: false
  })
  const visibilityGeneration = useRef(0)
  refreshAttention.current = (manual = false): void => {
    const offset = scrolled.current.offset
    const passed = manual && offset > lastAttentionOffset.current + 1
    lastAttentionOffset.current = offset
    const generation = ++visibilityGeneration.current
    const session = attentionSession.current
    // Asked at each step of what eases under the rows.
    const raw = knownView()
    if (
      session == null ||
      raw == null ||
      isHeld() ||
      !session.complete ||
      props.active === false ||
      !documentActive ||
      menuReading.current != null ||
      covered ||
      composerOverlay ||
      initialFollow.current ||
      discovering.current ||
      resolvingJump ||
      jumpLanding.current != null
    ) {
      pendingManualPass.current = { offset, past: false }
      return
    }
    if (pendingManualPass.current.offset !== offset)
      pendingManualPass.current = { offset, past: passed }
    else if (passed) pendingManualPass.current.past = true
    // Capturing input and the bubbling ScrollView callback share one observation.
    const manualPast = pendingManualPass.current.past
    const superseded = (): boolean =>
      generation !== visibilityGeneration.current ||
      !mounted.current ||
      !paneActive.current ||
      session !== attentionSession.current ||
      !session.complete ||
      initialFollow.current ||
      discovering.current ||
      isHeld() ||
      menuReading.current != null
    const measure = async (
      node: React.ComponentRef<typeof View> | null | undefined,
      limit: number
    ): Promise<{ top: number; height: number } | 'late' | undefined> =>
      await new Promise(resolve => {
        if (node == null) {
          resolve(undefined)
          return
        }
        const timer = setTimeout(() => {
          resolve('late')
        }, limit)
        node.measureInWindow((_x, top, width, height) => {
          clearTimeout(timer)
          resolve(
            Number.isFinite(top) && width > 0 && height > 0
              ? { top, height }
              : undefined
          )
        })
      })
    /** One pass; whether a measure came too late and it is to be made again. */
    const pass = async (limit: number): Promise<boolean> => {
      const frame = await measure(viewport.frame.current, limit)
      if (frame === 'late') return !superseded()
      if (frame == null) return false
      const targets = attentionMessages(raw, userId, session)
      const area = {
        top: frame.top + viewport.readableTop,
        bottom: frame.top + frame.height - contentBottom
      }
      const measured = await Promise.all(
        targets.map(async target => ({
          target,
          body: await measure(bodyRefs.current.get(target.id), limit)
        }))
      )
      if (superseded()) return false
      const late = measured.some(({ body }) => body === 'late')
      const below: string[] = []
      const readingBottom =
        scrolled.current.offset + frame.height - contentBottom
      // Read once, now that the measures are in: one may be gone meanwhile.
      const current = measured.some(
        ({ body }) => body != null && body !== 'late'
      )
        ? heldView()
        : undefined
      const waiting = new Set(
        current == null
          ? []
          : attentionMessages(current, userId, session).map(({ id }) => id)
      )
      for (const { target, body } of measured) {
        const y = contentYOf(target.id)
        // A body not measured yet starts no higher than its row.
        const place = attentionPlaces.current.get(target.id) ?? {
          top: 0,
          height: 24
        }
        // A count that shows holds while a body in it is late: the next pass
        // measures it again, and a badge that left and came back would blink.
        // One the reader has reached is let go: the badge would lead to it
        // again.
        if (
          body === 'late' &&
          limit !== MEASURE_LIMITS_MS.at(-1) &&
          attentionTargets.current.includes(target.id) &&
          (y == null ||
            attentionBodyBelow(
              { ...place, top: y + place.top },
              { top: scrolled.current.offset, bottom: readingBottom }
            ))
        ) {
          below.push(target.id)
          continue
        }
        // A row the virtualized window has not mounted is never viewed. One
        // laid out below the reading band still waits there; cached rows
        // before the visible history frontier are not laid out at all.
        if (body == null || body === 'late') {
          if (
            y != null &&
            y > readingBottom &&
            !messageRefs.current.has(target.id)
          )
            below.push(target.id)
          continue
        }
        if (!waiting.has(target.id)) continue
        if (attentionBodyViewed(body, area, manualPast))
          session.seen.add(target.id)
        else if (attentionBodyBelow(body, area)) {
          below.push(target.id)
          if (y != null)
            attentionPlaces.current.set(target.id, {
              top: body.top - frame.top + scrolled.current.offset - y,
              height: body.height
            })
        }
      }
      // A body late to the last leaves the reader's pass to a later refresh.
      if (!late && pendingManualPass.current.offset === offset)
        pendingManualPass.current.past = false
      attentionTargets.current = below
      setAttentionCount(below.length)
      return late
    }
    ;(async () => {
      for (const limit of MEASURE_LIMITS_MS) if (!(await pass(limit))) return
    })().catch(() => undefined)
  }
  useEffect(() => {
    refreshAttention.current()
    return () => {
      visibilityGeneration.current += 1
    }
  }, [
    view,
    documentActive,
    covered,
    composerOverlay,
    resolvingJump,
    viewport.readableTop,
    contentBottom,
    attentionRevision
  ])
  const discoverPageNow = useRef(discoverPage)
  discoverPageNow.current = discoverPage
  useEffect(() => {
    const session = attentionSession.current
    const raw = heldView()
    if (
      session == null ||
      raw == null ||
      view == null ||
      held ||
      isHeld() ||
      props.active === false ||
      discovering.current
    )
      return
    const needsPages =
      raw.conversation.lastSeq > session.boundary &&
      raw.hasEarlier &&
      (raw.historyBefore == null || raw.historyBefore > session.boundary + 1)
    const missing = attentionReferences(
      raw,
      userId,
      session.boundary,
      session.seen
    ).some(id => !raw.messages.some(message => message.id === id))
    if (!raw.unverified && !needsPages && (!missing || !raw.hasEarlier)) {
      session.complete = true
      resuming.current = false
      setAttentionLoading(false)
      setAttentionFailed(false)
      refreshAttention.current()
      return
    }
    session.complete = false
    attentionTargets.current = []
    setAttentionCount(0)
    if (discoveryPaused.current) {
      setAttentionLoading(false)
      setAttentionFailed(true)
      return
    }
    const generation = ++historyGeneration.current
    const cancelled = (): boolean =>
      generation !== historyGeneration.current ||
      !mounted.current ||
      !paneActive.current ||
      heldView() == null
    discovering.current = true
    const resumed = resuming.current && attentionShown.current
    resuming.current = false
    if (!resumed) {
      setAttentionLoading(true)
      setAttentionFailed(false)
    }
    // A batch that spent its page budget with the cursor moving is progress:
    // the next batch starts once this one lets go, still loading.
    let more = false
    discoverAttentionHistory({
      conversationId,
      userId,
      session,
      view: heldView,
      loadEarlier: async () => await discoverPageNow.current(cancelled),
      cancelled
    })
      .then(result => {
        if (cancelled()) return
        if (result === 'more') more = true
        else {
          session.complete = true
          setAttentionFailed(false)
        }
      })
      .catch((error: unknown) => {
        if (!cancelled() && !(error instanceof AttentionCancelled)) {
          discoveryPaused.current = true
          setAttentionFailed(true)
        }
      })
      .finally(() => {
        discovering.current = false
        // Cut off by a hold, it starts again at its end, the strip as it was.
        if (isHeld()) {
          resuming.current = true
          setAttentionRevision(value => value + 1)
          return
        }
        if (mounted.current && paneActive.current) {
          if (!more) setAttentionLoading(false)
          refreshAttention.current()
          if (more || retryDiscovery.current || cancelled()) {
            retryDiscovery.current = false
            setAttentionRevision(value => value + 1)
          }
        }
      })
  }, [
    view,
    held,
    engine,
    conversationId,
    userId,
    props.active,
    attentionRevision
  ])
  const run = useCallback(
    (work: () => Promise<unknown>, failure = lstrings.chat_send_failed) => {
      setError(undefined)
      setReported(false)
      work().catch((error: unknown) => {
        if (!(error instanceof AttentionCancelled)) setError(failure)
      })
    },
    []
  )

  /** What a photo action has done, told over the composer. */
  const [done, setDone] = useState<SuccessNotice>()
  /** The words of a photo action's failure, while they are in the notice. */
  const photoFailure = useRef<string>(undefined)
  const photoWork = usePhotoActions({
    engine,
    files,
    hold,
    conversationId,
    saving,
    onEnd: ended => {
      const words = photoWords(ended)
      const tone = ended.result === 'done' ? undefined : 'error'
      const here =
        mounted.current &&
        paneActive.current &&
        ended.conversationId === conversationId
      const over = here && viewingNow.current != null
      if (over) setViewerNotice({ id: Date.now(), tone, message: words })
      else if (!here) {
        if (!tellInChat(words, tone)) props.onNotice?.(words, tone)
      } else if (tone == null) setDone({ id: Date.now(), message: words })
      // A failure is told by the viewer or here; a refusal's button waits here
      // for the way back.
      if (!here || tone == null || (over && ended.result !== 'refused')) return
      photoFailure.current = words
      setJumpRetry(undefined)
      setError(words)
    }
  })
  // Another chat's photo action, or this one's from before it was left.
  useEffect(() => {
    if (props.active === false) return
    return tellsNotices((message, tone) => {
      const told = { id: Date.now(), tone, message }
      if (viewingNow.current == null) setDone(told)
      else setViewerNotice(told)
    })
  }, [props.active])
  // It covers the newest message's own actions, where its next try begins, so
  // it goes by itself. A refusal waits: its button is the way on.
  useEffect(() => {
    if (error == null || refused || error !== photoFailure.current) return
    const timer = setTimeout(() => {
      setError(now => (now === error ? undefined : now))
    }, FAILURE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [error, refused])
  const notice =
    error != null || jumpRetry != null || resolvingJump || photoWork.slow

  const sendNow = useRef(() => {})
  const shortcutRevision = useRef(0)
  const shortcutsActive =
    props.active !== false &&
    documentActive &&
    !composerOverlay &&
    !covered &&
    safetyAction == null
  const keysAvailable = useRef(shortcutsActive)
  keysAvailable.current = shortcutsActive
  useEffect(() => {
    shortcutRevision.current++
  }, [shortcutsActive, conversationId, view?.composer])
  const { discardEdit } = draftPreview
  const cancelEditing = useCallback((): boolean => {
    const target = editingNow.current
    if (target == null) return true
    if (!draftOwner.cancelEdit(conversationId)) return false
    shortcutRevision.current++
    discardEdit(target.id)
    return true
  }, [conversationId, discardEdit, draftOwner])
  useEffect(() => {
    if (editing == null || view == null || props.active === false) return
    // An edit is judged by the whole conversation, once that is on show.
    if (held || isHeld()) return
    const raw = heldView()
    if (raw == null) return
    const target = raw.messages.find(message => message.id === editing.id)
    // An older original may still be outside the loaded page on reopening.
    if (
      (target != null && !actionsFor(target, raw).includes('edit')) ||
      raw.composer === 'closed' ||
      raw.composer === 'readOnly' ||
      (target == null &&
        (!raw.hasEarlier ||
          (raw.historyBefore != null && editing.seq >= raw.historyBefore)))
    ) {
      cancelEditing()
    }
  }, [
    view,
    held,
    editing,
    conversationId,
    engine,
    props.active,
    cancelEditing,
    savingEdit
  ])
  // A post that nobody heard the end of has arrived: its draft is done.
  // With `pressed`, Send was pressed for it and met that post: what it says
  // now is sent, as an edit of that post or apart from it, unless the draft
  // has changed since.
  const arrived = useRef(
    (_known: ConversationView | undefined, _pressed: boolean): boolean => false
  )
  arrived.current = (known, pressed) => {
    const sends = pressed && draftOwner.stands(conversationId)
    const how = draftOwner.arrived(
      conversationId,
      known?.messages ?? [],
      known?.members
    )
    if (how === 'sent') draftPreview.sent()
    if (how != null && props.draftOwner == null)
      props.onDraftChange?.(draftOwner.draft(conversationId))
    if (sends && (how === 'edits' || how === 'apart')) sendNow.current()
    return how != null
  }
  // The chat for which Send was pressed during a hold, and met a post that
  // the last whole view has not: it is sent at the end, or its failure stays.
  const sendsAfterHold = useRef<string | undefined>(undefined)
  useEffect(() => {
    // With its row, not before it.
    if (view == null || held || isHeld()) return
    const pressed = sendsAfterHold.current === conversationId
    sendsAfterHold.current = undefined
    arrived.current(knownView(), pressed)
  }, [view, held, error, submissionPhase])
  const banner =
    // Once a drawer that was open has gone.
    lift.drawerLeaving
      ? undefined
      : view?.composer === 'closed'
        ? lstrings.chat_closed_notice
        : view?.composer === 'readOnly'
          ? lstrings.chat_read_only
          : undefined
  // The composer only fades at rest, so a new line in the draft has its whole
  // height at once, uncut. It moves from the render that swaps it for the
  // banner, or back, until the swap is over.
  const bannered = useRef(banner != null)
  const [swapping, setSwapping] = useState(banner != null)
  if (view != null && banner != null && !swapping) setSwapping(true)
  bannered.current = banner != null
  const standTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  useEffect(
    () => () => {
      clearTimeout(standTimer.current)
    },
    []
  )
  const composerStands = useCallback(() => {
    clearTimeout(standTimer.current)
    // The composer began to grow as the banner began to go, or a frame later.
    standTimer.current = setTimeout(() => {
      if (!bannered.current) setSwapping(false)
    }, SWAP_REST_MS)
  }, [])
  const notices = useMemo(() => noticesIn(view), [view])
  // Everything a row draws besides its message: mounted rows render again
  // with it, and with nothing else. What a row does goes through `rows`, so a
  // step of the composer band's height, a frame long, renders none.
  const rowContext = useMemo(
    () => ({
      view,
      notices,
      highlight,
      resting,
      rowHold,
      bubbleWidth,
      mediaRoom,
      swipe,
      savingEdit,
      userId,
      engine,
      files,
      theme
    }),
    [
      view,
      notices,
      highlight,
      resting,
      rowHold,
      bubbleWidth,
      mediaRoom,
      swipe,
      savingEdit,
      userId,
      engine,
      files,
      theme
    ]
  )
  const rows = useRef<
    (message: MessageView, index: number) => React.ReactElement
  >(() => <></>)
  const renderRow = useCallback(
    (message: MessageView, index: number) => rows.current(message, index),
    []
  )
  const acts = useRef<{
    openMedia: (message: MessageView, attachmentId: string) => void
    jumpTo: (id: string) => void
    reply: (message: MessageView) => void
    react: (message: MessageView, emoji: string, remove: boolean) => void
    rowPlaced: (id: string) => void
    openLink: (address: string) => void
  }>(undefined)
  if (view == null) initialScrollChosen.current = false
  /**
   * The conversation, whole from its first frame since its glass would never
   * draw under a fading parent, with the line that stood in for it fading out
   * over it. One lost while it shows fades out under the line that says so.
   */
  const screen = (
    conversation: React.ReactElement | null
  ): React.ReactElement => (
    <View style={styles.whole}>
      <ChatScale
        shown={conversation != null}
        from={1}
        fadesIn={false}
        style={styles.whole}
      >
        {conversation}
      </ChatScale>
      <ChatScale
        shown={conversation == null && !failed}
        from={1}
        fadesIn
        style={styles.over}
      >
        <Screen>
          <Text style={shared.muted}>{lstrings.common_loading}</Text>
        </Screen>
      </ChatScale>
      <ChatScale
        shown={conversation == null && failed}
        from={1}
        fadesIn
        style={styles.over}
      >
        <Screen>
          <Text style={shared.error}>{lstrings.chat_cannot_load}</Text>
        </Screen>
      </ChatScale>
    </View>
  )
  if (view == null) return screen(null)

  const send = (): void => {
    const current = heldView()
    if (current?.composer !== 'enabled') return
    if (
      !sendAllowed({
        enabled: view.composer === 'enabled' && props.active !== false,
        sending: draftOwner.isSending(conversationId),
        preparing: preparing(),
        text: textNow.current,
        attachments: pickedNow.current,
        editingCaption: (editingNow.current?.attachments.length ?? 0) > 0
      })
    )
      return
    const submission = draftOwner.begin(conversationId)
    if (submission == null) return
    sendsAfterHold.current = undefined
    const submitted = submission.draft
    const body = submitted.text.trim()
    const preview = draftPreview.submit(body)
    const work = async (): Promise<unknown> => {
      let members = current.members
      if (submitted.editing != null) {
        const targetId = submitted.editing.id
        const look = (): MessageView | undefined =>
          heldView()?.messages.find(message => message.id === targetId)
        const cancelled = (): boolean =>
          !mounted.current ||
          !paneActive.current ||
          !draftOwner.ownsSubmission(conversationId, submission) ||
          heldView()?.composer !== 'enabled'
        // Found in the whole conversation, whatever a hold cuts short.
        if (isHeld() || look() == null)
          await outsideHold(async () => {
            if (look() != null) return
            await findOriginal(
              {
                view: heldView,
                loadEarlier: async () => await discoverPage(cancelled)
              },
              conversationId,
              targetId,
              cancelled
            )
            if (cancelled()) throw new AttentionCancelled()
          }, cancelled)
        const latest = heldView()
        const original = look()
        if (
          latest == null ||
          original == null ||
          !actionsFor(original, latest).includes('edit')
        )
          throw new Error('Message unavailable')
        members = latest.members
        if (!draftOwner.dispatchEdit(conversationId, submission))
          throw new AttentionCancelled()
      }
      if (submission.retry != null) return await submission.retry()
      const mentions = mentionIds(
        submitted.text,
        submitted.mentionTokens,
        members,
        submitted.editing
      )
      if (submitted.editing != null) {
        if (preview != null)
          await engine.edit(
            conversationId,
            submitted.editing.id,
            body,
            mentions,
            preview
          )
        else if (mentions.length > 0)
          await engine.edit(
            conversationId,
            submitted.editing.id,
            body,
            mentions
          )
        else await engine.edit(conversationId, submitted.editing.id, body)
        return
      }
      const quote = {
        ...(submission.postId == null ? {} : { replaces: submission.postId }),
        ...(preview == null ? {} : { preview }),
        ...(submitted.replyTo == null ? {} : { quoteId: submitted.replyTo.id }),
        ...(mentions.length === 0 ? {} : { mentions })
      }
      if (submitted.picked.length > 0) {
        return await engine.attach(
          conversationId,
          submitted.picked,
          body,
          quote
        )
      }
      return await engine.sendText(conversationId, body, quote)
    }
    const finish = (success: boolean, error?: unknown): void => {
      if (success && submitted.editing == null) {
        draftSent.current()
        preparationsSent()
      }
      const next = draftOwner.finish(conversationId, submission, success, error)
      if (
        success &&
        next != null &&
        (submitted.editing == null
          ? next.text === ''
          : next.editing?.id !== submitted.editing.id)
      )
        draftPreview.sent()
      // Standalone consumers retain their external draft callback; workspaces
      // reconcile directly in their persistent owner, never the old screen.
      if (props.draftOwner == null && next != null) props.onDraftChange?.(next)
    }
    work().then(
      () => {
        finish(true)
      },
      (error: unknown) => {
        finish(false, error)
        // The post it was to take the place of is in the chat: the new words
        // are an edit of it, and are saved as one, as they were sent. With
        // other files or another reply they are posted, now in no one's place.
        if (!(error instanceof ChatPostStands) || !mounted.current) return
        if (!arrived.current(heldView(), true) && isHeld())
          sendsAfterHold.current = conversationId
      }
    )
  }
  sendNow.current = send

  const onText = (next: string, change?: ComposerChange): void => {
    const before = textNow.current
    // iOS can report the same text again once a send has cleared the draft;
    // that is no edit, and must not close a chooser the at-sign just opened.
    if (next === before) return
    // A key pressed as the chooser leaves would end it, and lose the choice.
    if (mentionChoosing != null && mentionChoosing === mentionLeaving.current)
      return
    shortcutRevision.current++
    const reconciled = reconcileMentions(
      before,
      next,
      mentionTokensNow.current,
      change
    )
    const tokens =
      mentionTokensNow.current == null && reconciled.length === 0
        ? undefined
        : reconciled
    mentionTokensNow.current = tokens
    setMentionTokens(tokens)
    const choosing =
      view.composer === 'enabled' &&
      props.active !== false &&
      heldView()?.composer === 'enabled'
        ? mentionRequest(before, next, change)
        : undefined
    setMentionChoosing(choosing)
    setMentionError(undefined)
    textNow.current = next
    draftOwner.write(conversationId, {
      ...draftOwner.draft(conversationId),
      text: next,
      ...(tokens == null ? {} : { mentionTokens: tokens })
    })
    setText(next)
    readRevision.current =
      view.conversation.preferences?.manualUnreadRevision ?? 0
    if (attentionSession.current != null && !isHeld() && readableNow())
      engine
        .markRead(conversationId, readRevision.current)
        .then(clearOnRead(conversationId))
        .catch(() => undefined)
    if (next !== '' && view.composer === 'enabled') {
      engine.typing(conversationId)
    }
  }

  const chooseMention = (userId: string): void => {
    mentionLeaving.current = undefined
    const current = heldView()
    const member = current?.members.find(member => member.userId === userId)
    if (
      props.active === false ||
      current?.composer !== 'enabled' ||
      member == null ||
      mentionChoosing == null
    ) {
      setMentionChoosing(undefined)
      return
    }
    const next = insertMention(
      mentionChoosing,
      textNow.current,
      mentionTokensNow.current,
      member
    )
    if (next == null) {
      setMentionError(lstrings.chat_mention_too_long)
      return
    }
    textNow.current = next.text
    mentionTokensNow.current = next.tokens
    setText(next.text)
    setMentionTokens(next.tokens)
    draftOwner.write(conversationId, {
      ...draftOwner.draft(conversationId),
      text: next.text,
      mentionTokens: next.tokens
    })
    setMentionChoosing(undefined)
    setMentionError(undefined)
    focusComposer.current(next.selection)
  }

  const edit = (id: string): void => {
    const current = heldView()
    const target = current?.messages.find(message => message.id === id)
    if (
      !mounted.current ||
      !paneActive.current ||
      target == null ||
      current == null ||
      !actionsFor(target, current).includes('edit') ||
      draftOwner.isSending(conversationId)
    )
      return
    const previous = editingNow.current
    if (previous?.id !== id) {
      if (previous != null) draftPreview.discardEdit(previous.id)
      dropPreparations()
      sendsAfterHold.current = undefined
      draftOwner.startEdit(conversationId, target)
    }
    shortcutRevision.current++
    const end = textNow.current.length
    focusComposer.current({ start: end, end })
  }

  const editLatest = (): void => {
    const revision = ++shortcutRevision.current
    const visit = readingVisit.current
    const cancelled = (): boolean =>
      revision !== shortcutRevision.current ||
      visit !== readingVisit.current ||
      !mounted.current ||
      !paneActive.current ||
      !keysAvailable.current ||
      textNow.current !== '' ||
      pickedNow.current.length !== 0 ||
      editingNow.current != null ||
      replyNow.current != null ||
      sendingNow.current ||
      preparing() ||
      heldView()?.composer !== 'enabled'
    const select = (page: ConversationView): boolean => {
      if (cancelled()) return false
      const target = page.messages.findLast(message =>
        actionsFor(message, page).includes('edit')
      )
      if (target == null) return false
      edit(target.id)
      return true
    }
    const search = async (): Promise<void> => {
      let current = heldView()
      if (current == null || select(current)) return
      while (current.hasEarlier && !cancelled()) {
        const before = current
        try {
          current = await loadOlder(cancelled, true, select)
        } catch (error) {
          if (!cancelled()) throw error
          return
        }
        if (
          current.historyBefore === before.historyBefore &&
          current.messages[0]?.id === before.messages[0]?.id
        )
          return
      }
    }
    run(async () => {
      await outsideHold(search, cancelled)
    }, lstrings.chat_message_unavailable)
  }

  const reply = (pressed: MessageView): void => {
    const current = heldView()
    const original = current?.messages.find(
      message => message.id === pressed.id
    )
    if (
      props.active === false ||
      current?.conversation.id !== conversationId ||
      original == null ||
      !actionsFor(original, current).includes('reply')
    )
      return
    if (!cancelEditing()) return
    replyNow.current = original
    setReplyTo(original)
    // Keep trusted mobile-web activation and repeated Reply actions synchronous.
    focusComposer.current()
  }

  const react = (message: MessageView, emoji: string, remove = false): void => {
    const current = heldView()
    const target = current?.messages.find(item => item.id === message.id)
    if (
      target == null ||
      current == null ||
      !actionsFor(target, current).includes('react')
    )
      return
    run(async () => {
      await engine.react(conversationId, target.id, emoji, remove)
    })
  }

  const nameOf = (message: MessageView): string =>
    message.mine
      ? lstrings.chat_you
      : (message.senderName ?? lstrings.chat_former_member)

  const renderNotice = (notice: Notice): React.ReactElement => (
    <View style={styles.notice}>
      <Text style={styles.noticeText}>
        {notice.kind === 'lost'
          ? lstrings.chat_earlier_lost
          : sprintf(
              lstrings.chat_safety_changed,
              notice.name ?? lstrings.chat_former_member
            )}
      </Text>
    </View>
  )

  const typing = typingNames(view.typing, lstrings.chat_someone)
  const typingWords =
    typing.length === 1
      ? sprintf(lstrings.chat_typing_one, typing[0])
      : sprintf(lstrings.chat_typing_many, typing.join(', '))
  const currentMenu =
    menu == null || props.active === false
      ? undefined
      : view.messages.find(message => message.id === menu.id)
  if (currentMenu != null && !menuGone)
    menuDrawn.current = {
      message: currentMenu,
      actions: actionsFor(currentMenu, view, savesPhotos),
      view,
      from
    }
  // Without its message, the menu is drawn as it last was, on its way out.
  const drawnMenu =
    menu == null ||
    props.active === false ||
    menuDrawn.current?.view.conversation.id !== conversationId
      ? undefined
      : menuDrawn.current
  const selectedFor = (action: MessageAction): MessageView | undefined => {
    const current = heldView()
    const selected = current?.messages.find(message => message.id === menu?.id)
    if (
      props.active === false ||
      current == null ||
      selected == null ||
      !actionsFor(selected, current, savesPhotos).includes(action)
    ) {
      setError(lstrings.chat_message_unavailable)
      setMenu(undefined)
      return undefined
    }
    return selected
  }

  const withPhotos = (action: 'savePhotos' | 'downloadPhotos'): void => {
    const selected = selectedFor(action)
    if (selected == null) return
    // What was said of the last try is no longer so.
    setError(now => (now === photoFailure.current ? undefined : now))
    // How it ended is told by `usePhotoActions`.
    photoWork.start(action, selected).catch(() => undefined)
  }

  const rememberScroll = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
    userOwned = false
  ): void => {
    if (!mounted.current || !paneActive.current) return
    // A queued programmatic acknowledgement cannot replace an active jump's reader.
    // Actual native drag/momentum still records its position and cancels the jump.
    if (!userOwned && measuringJump.current != null) return
    const { contentOffset, layoutMeasurement } = event.nativeEvent
    lastScrollOffset.current = Math.max(0, contentOffset.y)
    if (readerEase.current != null && !userOwned) return
    if (
      restoreAnchor.current != null &&
      (!widthLayoutReady() || restoringAnchor.current)
    )
      return
    if (restoreTarget.current != null) {
      if (!widthLayoutReady() || restoringAnchor.current) return
      // A native acknowledgement may belong to an earlier list layout. Keep
      // the exact recovery anchor until the reader chooses a new position.
      if (!userOwned && correctNativeRecovery()) {
        if (settlingAnchor.current!.checks < 3) settleRestoredAnchor()
        return
      }
      const actual = Math.max(0, contentOffset.y)
      const target = reachableOffset(restoreTarget.current)
      // A phone's list applies its end inset on its own thread, after the
      // screen has counted it. A restore into that inset is cut short at the
      // rows' end, and nothing says when the inset lands: the row is checked
      // on screen until it reaches its saved place, a bounded number of times.
      const restoring = restoreAnchor.current
      if (
        managesEndInset &&
        !userOwned &&
        restoring != null &&
        actual < target - 1
      ) {
        if (cutShort.current?.anchor !== restoring)
          cutShort.current = { anchor: restoring, answers: 0 }
        cutShort.current.answers += 1
        if (cutShort.current.answers > CUT_SHORT_ANSWERS) {
          if (settlingAnchor.current?.anchor === restoring)
            settlingAnchor.current = undefined
          return
        }
        if (settlingAnchor.current?.anchor.id !== restoring.id)
          settlingAnchor.current = { anchor: restoring, checks: 0 }
      }
      // The list moved the restored reader on its own, after its checks ran
      // out: check it on screen again.
      const settling = settlingAnchor.current
      if (
        Math.abs(actual - target) > 1 &&
        !userOwned &&
        settling != null &&
        settling.anchor.id === restoreAnchor.current?.id
      ) {
        settling.checks = 0
        settleRestoredAnchor()
      }
      if (Math.abs(actual - target) <= 1) {
        const anchor = scrolled.current.anchor
        rememberPosition(
          actual,
          anchor == null
            ? undefined
            : {
                id: anchor.id,
                relativeY: anchor.relativeY + scrolled.current.offset - actual,
                // The acknowledged restoration is still the saved reader.
                ...(anchor.readableTop == null
                  ? {}
                  : { readableTop: anchor.readableTop })
              }
        )
        if (settlingAnchor.current?.anchor.id === restoreAnchor.current?.id)
          settleRestoredAnchor()
      }
      return
    }
    const pending = prepend.current
    const physical =
      Platform.OS === 'web' &&
      widthLayoutReady() &&
      !restoringAnchor.current &&
      menuReading.current == null &&
      backgroundReading.current?.generation !== historyGeneration.current &&
      pending == null &&
      measuringJump.current == null
        ? readMessageScrollPosition(scroller.current, messageRefs.current)
        : undefined
    const previousOffset = scrolled.current.offset
    scrolled.current.offset = physical?.offset ?? Math.max(0, contentOffset.y)
    // Growth only ever takes the offset down the history, or up by no more
    // than an end that shrinks. A reader found further up has moved there.
    const extent = physical?.geometry ?? {
      height: scrolled.current.height,
      content: scrolled.current.content
    }
    // On Android a report can be of a step the end has already gone past, so
    // there only their own drag or wheel says so, which ends it by itself.
    if (
      growing.current != null &&
      Platform.OS !== 'android' &&
      scrolled.current.offset < previousOffset - 1 &&
      scrolled.current.offset + extent.height <
        extent.content - FOLLOW_THRESHOLD
    )
      endGrowth()
    if (
      pending != null &&
      latestView.current?.messages[0]?.seq === pending.firstSeq &&
      latestView.current?.hasEarlier === pending.hasEarlier &&
      Math.abs(scrolled.current.content - pending.content) < 1
    ) {
      pending.offset = scrolled.current.offset
      pending.anchor = readingAnchor(pending.positions)
    }
    if (initialFollow.current) {
      scrolled.current.followNewest = true
      atBottom.current = true
      if (!acknowledgeInitialFollow()) return
    }
    scrolled.current.hasPosition = true
    // Native scroll events can carry the temporary viewport geometry
    // from a hidden pane or a keyboard transition. Keep the current
    // onLayout height while still recording the actual scroll offset.
    if (scrolled.current.height <= 0)
      scrolled.current.height = layoutMeasurement.height
    // A browser's end clearance can change as padding alone (a keyboard, a
    // reply chip), which reaches no content size callback: the live extent
    // is the one the reader scrolls in.
    if (physical?.geometry != null) {
      scrolled.current.height = physical.geometry.height
      // A browser reports a scroll again once it settles, reading the live
      // extent. Rows that grew it since are the list's content size
      // callback's to record: it follows them down for a reader who was
      // following and hasn't moved up.
      const grewUnderReader =
        scrolled.current.followNewest &&
        scrolled.current.offset >= previousOffset &&
        physical.geometry.content > scrolled.current.content
      if (!grewUnderReader) scrolled.current.content = physical.geometry.content
    }
    scrolled.current.followNewest =
      growing.current != null ||
      scrolled.current.offset + scrolled.current.height >=
        scrolled.current.content - 48
    // Arrived: the scroll position itself now says where the reader is.
    if (scrolled.current.followNewest) {
      headingToLatest.current = false
      if (Platform.OS === 'ios') atBottom.current = false
    }
    // Follow-end stays set while a growing end runs ahead of the offset, not
    // once the browser reader has moved up past the threshold. A wheel is
    // read before it moves, so its own read can still say "at the edge". The
    // packet's own geometry decides: an end clearance that shrinks (a closing
    // keyboard, a cancelled reply) clamps the offset up without a content
    // size callback, so the recorded content is stale.
    if (
      Platform.OS === 'web' &&
      !scrolled.current.followNewest &&
      scrolled.current.offset < previousOffset &&
      contentOffset.y + layoutMeasurement.height <
        (event.nativeEvent.contentSize?.height ?? 0) - FOLLOW_THRESHOLD
    )
      atBottom.current = false
    scrolled.current.anchor =
      physical == null
        ? readingAnchor(messagePositions.current)
        : physical.anchor
    onDraftChange?.(currentDraft())
  }

  const rememberNativeScroll = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
    end?: 'drag' | 'momentum'
  ): void => {
    if (!mounted.current || !paneActive.current) return
    const input = nativeUserScroll.current
    const owned =
      Platform.OS !== 'web' && input != null && (end == null || end === input)
    if (
      owned &&
      input === 'drag' &&
      keyboardDragStart.current != null &&
      event.nativeEvent.contentOffset.y < keyboardDragStart.current - 2
    ) {
      keyboardDragStart.current = undefined
      Keyboard.dismiss()
    }
    // An authoritative user offset must not be discarded as an outstanding
    // programmatic restoration acknowledgement.
    if (owned) restoreTarget.current = undefined
    rememberScroll(event, owned)
    const landing = jumpLanding.current
    if (
      landing != null &&
      !owned &&
      Math.abs(
        Math.max(0, event.nativeEvent.contentOffset.y) - landing.target
      ) > 1
    )
      awaitJumpLanding()
    else if (!owned || landing?.held !== true) endJumpLanding(jumpLanding)
    if (owned) userScrolled()
    else refreshAttention.current()
    syncLiveEdge()
    if (end != null && end === input) nativeUserScroll.current = undefined
    if (end === 'momentum' && input !== 'drag')
      nativeMomentumFromDrag.current = false
  }

  // A mounted row's layout, or the list moving it: measure where it is in the
  // scroll content, as its own layout reported before virtualization.
  const rowPlaced = (id: string, onlyMoved = false): void => {
    if (!mounted.current || !paneActive.current) return
    const row = messageRefs.current.get(id)
    const content = scroller.current?.getInnerViewRef()
    if (row == null || content == null) return
    // Both tops in the window: their difference is the row's content offset
    // whatever the scroll position, and neither restoration's measureLayout.
    let rowTop: number | undefined
    let contentTopInWindow: number | undefined
    const finish = (): void => {
      if (rowTop == null || contentTopInWindow == null) return
      const y = rowTop - contentTopInWindow
      if (
        messageRefs.current.get(id) === row &&
        (!onlyMoved || messagePositions.current.get(id) !== y)
      )
        rowPlacedAt(id, y)
    }
    row.measureInWindow((_x, top, width, height) => {
      if (Number.isFinite(top) && width > 0 && height > 0) rowTop = top
      finish()
    })
    content.measureInWindow((_x, top, width, height) => {
      if (Number.isFinite(top) && width > 0 && height > 0)
        contentTopInWindow = top
      finish()
    })
  }
  const rowPlacedAt = (id: string, y: number): void => {
    if (!mounted.current || !paneActive.current) return
    messagePositions.current.set(id, y)
    if (
      view.messages[0]?.seq === prepend.current?.firstSeq &&
      view.hasEarlier === prepend.current?.hasEarlier
    )
      prepend.current?.positions.set(id, y)
    if (id === prepend.current?.firstId) restoreExhaustedPage()
    if (id === restoreAnchor.current?.id) restoreReadingAnchor()
    else recaptureLiveAnchor()
  }
  // Positions move without a row's own layout when a row above changes size
  // or the data changes. The reading anchor is chosen among mounted rows: the
  // visible band and the rows around it are always mounted.
  const syncPositions = (): void => {
    if (!mounted.current || !paneActive.current) return
    for (const id of [...messageRefs.current.keys()]) rowPlaced(id, true)
  }
  if (!initialScrollChosen.current) {
    initialScrollChosen.current = true
    initialScroll.current =
      restoreAnchor.current == null && restoreTarget.current == null
        ? 'end'
        : undefined
  }
  // Rows that must stay mounted wherever the reader is: the selected
  // message's source while its actions are open, and a jump's target.
  const recoveryRow =
    settlingAnchor.current?.anchor === restoreAnchor.current
      ? settlingAnchor.current?.anchor.id
      : undefined
  // A browser shows the jump in the frame it lands in: with the rows that fill
  // the pane there, or they would pop in below it some frames on.
  const targetAt =
    Platform.OS === 'web' && mountedTarget != null
      ? view.messages.findIndex(message => message.id === mountedTarget)
      : -1
  const { height: shows, content: extent } = scrolled.current
  // By the height its rows have here on average, none less than a line's.
  const rowsIn = (points: number): number =>
    Math.ceil(
      Math.max(0, points) /
        Math.max(theme.rem(4), extent / Math.max(1, view.messages.length))
    )
  const aroundTarget =
    targetAt < 0
      ? mountedTarget == null
        ? []
        : [mountedTarget]
      : view.messages
          .slice(
            // Those under the header and the composer show through them.
            Math.max(0, targetAt - 1 - rowsIn(viewport.readableTop)),
            targetAt + 1 + rowsIn(shows - viewport.readableTop)
          )
          .map(message => message.id)
  const alwaysRender = [
    ...new Set([
      ...(currentMenu == null ? [] : [currentMenu.id]),
      ...(mountedTarget == null || mountedTarget === currentMenu?.id
        ? []
        : aroundTarget),
      ...(recoveryRow == null || Platform.OS === 'web' ? [] : [recoveryRow])
    ])
  ]
  const lockedWords =
    view.historyRecovery == null
      ? lstrings.chat_history_locked
      : historyStatusText(view)
  const sendWords = sendStatusText(view.sendReadiness)

  // Scrolled out of sight, the header changes at once and the list holds the
  // reader.
  const headerRests =
    resting === 'all' ||
    viewport.contentTop + historyHeader.current - scrolled.current.offset <=
      viewport.readableTop
  const historyHeaderRow = (
    <RestingRow rests={headerRests}>
      <View
        testID="chat-history-header"
        // While the chat is read again it stands as it was, out of reach.
        pointerEvents={held ? 'none' : 'auto'}
        onLayout={event => {
          historyHeader.current = event.nativeEvent.layout.height
          syncPositions()
        }}
      >
        <HeaderPiece shown={view.historyLocked} gap={rowGap} resizes>
          <View style={[shared.banner, shared.bannerWarning]}>
            <Icon name="lock" color={theme.warningColor} />
            <View style={styles.bannerWords}>
              <ChatCrossfade id={lockedWords}>
                <Text style={[shared.bannerText, styles.words]}>
                  {lockedWords}
                </Text>
              </ChatCrossfade>
            </View>
            <ChatCrossfade
              id={
                view.historyRecovery === 'retryableError' ? 'retry' : undefined
              }
            >
              <Button
                label={lstrings.common_retry}
                kind="secondary"
                compact
                busy={retryingHistory}
                disabled={retryingHistory}
                onPress={() => {
                  setRetryingHistory(true)
                  engine
                    .refresh()
                    .catch(() => {
                      // The history warning remains visible; sending stays independent.
                    })
                    .finally(() => {
                      setRetryingHistory(false)
                    })
                }}
              />
            </ChatCrossfade>
          </View>
        </HeaderPiece>
        <HeaderPiece shown={sendWords != null} gap={rowGap} resizes>
          <View style={[shared.banner, shared.bannerWarning]}>
            <View style={styles.bannerWords}>
              <ChatCrossfade id={sendWords}>
                <Text style={[shared.bannerText, styles.words]}>
                  {sendWords}
                </Text>
              </ChatCrossfade>
            </View>
          </View>
        </HeaderPiece>
        <HistoryItems
          items={approvals}
          keyOf={keyOfApproval}
          gapAbove={rowGap}
          resizes
        >
          {approval => (
            <View style={shared.banner}>
              <Text style={shared.bannerText}>
                {sprintf(
                  lstrings.chat_approval_request,
                  approval.name ?? lstrings.chat_former_member
                )}
              </Text>
              <Button
                label={lstrings.chat_review}
                kind="secondary"
                compact
                onPress={() => {
                  identityPress.current()
                }}
              />
            </View>
          )}
        </HistoryItems>
        <HeaderPiece shown={view.unverified} gap={rowGap}>
          <View style={[shared.banner, shared.bannerWarning]}>
            <Text style={shared.bannerText}>{lstrings.chat_unverified}</Text>
          </View>
        </HeaderPiece>
        {/* The last page's correction keeps the reader's row where it is, as
          far as the offset can take the room this gives up; near the top the
          rows ease over the rest of it. */}
        <HeaderPiece
          shown={view.hasEarlier}
          still={scrolled.current.offset >= historyHeader.current}
          gap={rowGap}
        >
          <Button
            label={lstrings.chat_load_earlier}
            kind="text"
            onPress={() => {
              atBottom.current = false
              run(async () => {
                historyGeneration.current += 1
                discoveryPaused.current = true
                setAttentionLoading(false)
                await outsideHold(async () => await loadOlder())
              })
            }}
          />
        </HeaderPiece>
        <HeaderPiece
          shown={
            view.messages.length === 0 &&
            !view.earlierLost &&
            view.rereading !== true
          }
          gap={rowGap}
        >
          <Text style={[shared.muted, styles.empty]}>
            {lstrings.chat_no_messages}
          </Text>
        </HeaderPiece>
      </View>
    </RestingRow>
  )
  const historyFooterRow = (
    <RestingRow rests={resting === 'all'}>
      <HeldContent hold={hold} from={from}>
        <HistoryItems
          items={notices.get(view.messages.length) ?? NO_NOTICES}
          keyOf={keyOfNotice}
          gapAbove={rowGap}
        >
          {renderNotice}
        </HistoryItems>
      </HeldContent>
    </RestingRow>
  )
  // What the viewer shows is the message as it is now, and as it last was once
  // it has gone, on its way out.
  const viewedNow =
    viewing == null
      ? undefined
      : view.messages.find(message => message.id === viewing.id)
  if (viewing == null) viewed.current = undefined
  else if (viewedNow?.status === 'ok')
    viewed.current = { message: viewedNow, from: cameIn.get(viewedNow) }
  const openMedia = (message: MessageView, attachmentId: string): void => {
    if (viewing != null || props.active === false || isHeld()) return
    if (message.status !== 'ok') return
    const attachment = message.attachments.find(({ id }) => id === attachmentId)
    if (attachment == null) return
    setViewerNotice(undefined)
    setViewing({
      conversationId,
      id: message.id,
      attachmentId,
      // In the tap itself: a browser lets it play with its sound later.
      element: isPhoto(attachment) ? undefined : primeChatVideo()
    })
  }
  acts.current = {
    openMedia,
    jumpTo,
    reply,
    react,
    rowPlaced,
    openLink: address => {
      // A key reaches a hidden row on Android.
      if (isHeld()) return
      props.onOpenLink?.(address).catch(() => {
        if (viewed.current == null) setError(lstrings.chat_link_failed)
        else
          setViewerNotice({
            id: Date.now(),
            tone: 'error',
            message: lstrings.chat_link_failed
          })
      })
    }
  }
  rows.current = (message, index) => (
    <RestingRow
      key={message.id}
      rests={resting === 'all' || resting.has(message.id)}
    >
      <HistoryRow
        gap={rowGap}
        least={rowHold?.id === message.id ? rowHold.height + rowGap : undefined}
        from={cameIn.get(message)}
        arrives={() => {
          const until = arriving.current.get(message.id)
          arriving.current.delete(message.id)
          return until != null && Date.now() < until
        }}
      >
        {hides => (
          <View
            testID={`chat-message-row-${message.id}`}
            style={hides}
            ref={node => {
              if (node == null) messageRefs.current.delete(message.id)
              else messageRefs.current.set(message.id, node)
            }}
            collapsable={false}
            onLayout={event => {
              const { height } = event.nativeEvent.layout
              const least = rowHold?.id === message.id ? rowHold.height : 0
              if (height > 0)
                scroller.current?.reportRowHeight(
                  message.id,
                  Math.max(least, height) + rowGap
                )
              if (least > 0) heldRowLaid(height)
              acts.current?.rowPlaced(message.id)
            }}
          >
            <HistoryItems
              items={notices.get(index) ?? NO_NOTICES}
              keyOf={keyOfNotice}
            >
              {renderNotice}
            </HistoryItems>
            <HistoryBubble
              onOpenLink={address => {
                acts.current?.openLink(address)
              }}
              onOpenMedia={(pressed, attachmentId) => {
                acts.current?.openMedia(pressed, attachmentId)
              }}
              onTile={(messageId, attachmentId, node) => {
                const key = `${messageId}:${attachmentId}`
                if (node == null) tiles.current.delete(key)
                else tiles.current.set(key, node)
              }}
              bodyRef={node => {
                if (node == null) bodyRefs.current.delete(message.id)
                else bodyRefs.current.set(message.id, node)
              }}
              onBodyLayout={() => {
                refreshAttention.current()
              }}
              message={message}
              conversation={view.conversation}
              members={view.members}
              engine={engine}
              files={files}
              maxWidth={bubbleWidth}
              media={mediaRoom}
              swipes={swipe}
              swipe={swipe && !savingEdit && view.composer === 'enabled'}
              actions={actionsFor(message, view, savesPhotos).filter(
                action => !savingEdit || action !== 'reply'
              )}
              pinned={view.pins?.some(pin => pin.messageId === message.id)}
              userId={userId}
              onJump={id => {
                acts.current?.jumpTo(id)
              }}
              highlighted={highlight === message.id}
              gestureGeneration={gestureGeneration}
              showSenderAvatar={endsIncomingRun(
                view.messages,
                index,
                notices.has(index + 1)
              )}
              onLongPress={(pressed, anchor, source) => {
                const current = latestView.current
                if (
                  current != null &&
                  actionsFor(pressed, current).length > 0
                ) {
                  initialFollow.current = false
                  endGrowth()
                  stopEase.current()
                  const visible = readMessageScrollPosition(
                    scroller.current,
                    messageRefs.current
                  )
                  menuReading.current = {
                    offset: visible?.offset ?? scrolled.current.offset,
                    top: readableTop.current,
                    // A phone's list can still be guessing where rows are: the
                    // reader is held by one as it is drawn.
                    anchor:
                      visible?.anchor ??
                      topRow(rowsNow(), scrolled.current.height) ??
                      readingAnchor(messagePositions.current)
                  }
                  scrolled.current.offset = menuReading.current.offset
                  scrolled.current.anchor = menuReading.current.anchor
                  scrolled.current.hasPosition = true
                  scrolled.current.followNewest = false
                  atBottom.current = false
                  menuDrawn.current = undefined
                  setMenuGone(false)
                  setMenu(pressed)
                  setMenuAnchor(anchor)
                  setMenuSource(source)
                }
              }}
              onReact={pressed => {
                setReacting(pressed)
              }}
              onReply={pressed => {
                acts.current?.reply(pressed)
              }}
              onToggleReaction={(pressed, emoji, mine) => {
                acts.current?.react(pressed, emoji, mine)
              }}
            />
          </View>
        )}
      </HistoryRow>
    </RestingRow>
  )
  const content = (
    <>
      <ChatViewport viewport={viewport}>
        {props.paneHeader === true && (
          <GlassView
            onLayout={event => {
              setPaneHeaderHeight(event.nativeEvent.layout.height)
            }}
            style={{
              position: 'absolute',
              top: viewport.header,
              left: 0,
              right: 0,
              zIndex: 3,
              minHeight: Math.max(
                theme.rem(3.5),
                theme.rem(2.25) * window.fontScale + theme.rem(0.5)
              ),
              paddingHorizontal: margin,
              paddingVertical: theme.rem(0.25),
              borderBottomWidth: 1,
              borderBottomColor: theme.glassBorderColor
            }}
          >
            <ChatConversationIdentity
              identityRef={headerIdentity}
              conversation={view.conversation}
              onPress={() => {
                identityPress.current()
              }}
            />
          </GlassView>
        )}
        {band.drawn && (
          <View
            // Covered or sliding, it stands as it was and takes no touches.
            pointerEvents={props.active === false ? 'none' : 'box-none'}
            testID="chat-pinned-band"
            style={{
              position: 'absolute',
              top:
                viewport.header +
                (props.paneHeader === true ? paneHeaderHeight : 0),
              left: Math.max(margin, insets.left),
              right: Math.max(margin, insets.right),
              paddingVertical: theme.rem(PIN_BAND_PADDING_REM),
              zIndex: 3
            }}
          >
            <PinnedMessageSummary
              pins={view.pins ?? []}
              messages={view.messages}
              hold={hold}
              from={from}
              appear={answered.current}
              onHeight={height => {
                // Its whole height, known before it has grown to it. A
                // leaving band's says nothing.
                if (pinned.current)
                  clearPins.current(
                    height + 2 * theme.rem(PIN_BAND_PADDING_REM)
                  )
              }}
              onGone={() => {
                if (!pinned.current) band.gone()
              }}
              onJump={jumpTo}
              onOpenList={() => {
                setPinsOpen(true)
              }}
            />
          </View>
        )}
        <FadedHistory fade={lift.fade}>
          <Animated.View
            ref={historyMotion.ref}
            testID="chat-history-frame"
            style={[styles.history, historyMotion.style]}
          >
            <HeldRowsProvider value={heldRows}>
              <ChatHistoryList
                testID="chat-message-history"
                listRef={scroller}
                data={view.messages}
                keyOf={keyOfMessage}
                renderItem={renderRow}
                extraData={rowContext}
                header={historyHeaderRow}
                footer={historyFooterRow}
                alwaysRender={alwaysRender}
                initialScroll={initialScroll.current}
                estimatedItemSize={theme.rem(4)}
                // The history fills the window behind its overlays.
                estimatedListSize={window}
                drawDistance={theme.rem(24)}
                onPositions={syncPositions}
                onPlaced={holdRecovered}
                onExtent={by => {
                  // A step of what grows at the end, before the frame is painted:
                  // the content's own size is only told a frame later.
                  if (
                    Platform.OS === 'web' &&
                    mounted.current &&
                    paneActive.current &&
                    !initialFollow.current &&
                    followsNewest()
                  ) {
                    // Only one who was at the end until this step is taken along.
                    const at = readMessageScrollPosition(
                      scroller.current,
                      new Map()
                    )
                    if (at?.geometry == null) return
                    const { content, height } = at.geometry
                    const short = content - height - at.offset - by
                    if (short > FOLLOW_THRESHOLD) return
                    if (
                      readerEase.current != null ||
                      Date.now() < ridesUntil.current
                    ) {
                      holdGrowth()
                      followGrowth.current()
                      return
                    }
                    followEnd()
                    // One a little short of the end is eased there as well.
                    if (
                      growing.current == null &&
                      !reducedNow.current &&
                      short > 1
                    )
                      slideHistory.current(short)
                  }
                }}
                keyboard={keyboard.listProps}
                style={styles.fill}
                contentContainerStyle={[
                  styles.messages,
                  {
                    paddingTop: viewport.contentTop - rowGap,
                    paddingBottom: keyboard.endPadding(contentBottom),
                    paddingLeft: Math.max(margin, insets.left),
                    paddingRight: Math.max(margin, insets.right)
                  }
                ]}
                keyboardShouldPersistTaps="handled"
                // Back of a full-screen photo lies in an iPad's top strip, where
                // a tap would take the history behind it to its first message.
                scrollsToTop={viewing == null}
                onTouchStart={() => {
                  if (Platform.OS === 'android')
                    touchFirst.current = latestView.current?.messages[0]?.id
                }}
                onTouchEnd={() => {
                  touchFirst.current = undefined
                  if (Platform.OS !== 'web' && attachmentPanel)
                    setComposerPicker(undefined)
                }}
                onTouchCancel={() => {
                  touchFirst.current = undefined
                }}
                onScroll={event => {
                  const { x = 0, y } = event.nativeEvent.contentOffset
                  const content = event.nativeEvent.contentSize?.height ?? 0
                  const first = latestView.current?.messages[0]?.id
                  const previous = gestureOffset.current
                  const moved = x !== previous.x || y !== previous.y
                  if (Platform.OS === 'android' && moved) {
                    // A page that landed during this touch moves the list again as
                    // its rows measure; a following reader's end scroll grows the
                    // content by as much, but below the rows, so it never counts.
                    const following =
                      initialFollow.current ||
                      headingToLatest.current ||
                      scrolled.current.followNewest ||
                      atBottom.current
                    listMovedItself.current =
                      content !== previous.content &&
                      Math.abs(y - previous.y - (content - previous.content)) <=
                        1
                    movedUp.current = y < previous.y && !listMovedItself.current
                    listHeldRows.current =
                      listMovedItself.current &&
                      (first !== previous.first ||
                        (touchFirst.current !== undefined &&
                          first !== touchFirst.current &&
                          !following))
                  }
                  // Web motion is observed before RNW throttles notifications.
                  // Native packets cancel on actual motion or uncertain coordinates,
                  // except Android's list holding the rows still for an older page.
                  if (
                    Platform.OS !== 'web' &&
                    (!Number.isFinite(x) ||
                      !Number.isFinite(y) ||
                      (moved &&
                        !(Platform.OS === 'android' && listHeldRows.current)))
                  )
                    gestureGeneration.current += 1
                  gestureOffset.current = { x, y, content, first }
                  rememberNativeScroll(event)
                }}
                // A throttled Android stream need not send its last edge offset.
                // End events carry the authoritative settled position.
                onScrollEndDrag={event => {
                  rememberNativeScroll(event, 'drag')
                  keyboardDragStart.current = undefined
                }}
                onMomentumScrollEnd={event => {
                  rememberNativeScroll(event, 'momentum')
                }}
                onMomentumScrollBegin={() => {
                  // A wheel starts no drag on Android, only this momentum. The list's
                  // own momentum, after it held the rows still for an older page,
                  // is not the reader.
                  if (
                    Platform.OS === 'android' &&
                    (nativeMomentumFromDrag.current || !listHeldRows.current)
                  )
                    gestureGeneration.current += 1
                  // Its offset first, then this: a wheel or trackpad moving up away
                  // from the end is the reader leaving it. The list's own moves (a
                  // closing keyboard's frames, rows held still) start no momentum.
                  if (
                    Platform.OS === 'android' &&
                    !nativeMomentumFromDrag.current &&
                    movedUp.current &&
                    scrolled.current.offset + scrolled.current.height <
                      scrolled.current.content - FOLLOW_THRESHOLD
                  ) {
                    endGrowth()
                    scrolled.current.followNewest = false
                    atBottom.current = false
                    onDraftChange?.(currentDraft())
                    syncLiveEdge()
                  }
                  if (
                    Platform.OS !== 'web' &&
                    mounted.current &&
                    paneActive.current &&
                    nativeMomentumFromDrag.current &&
                    nativeUserScroll.current !== 'drag'
                  ) {
                    nativeUserScroll.current = 'momentum'
                    userScrolled()
                  }
                }}
                onScrollBeginDrag={event => {
                  gestureGeneration.current += 1
                  if (
                    Platform.OS !== 'web' &&
                    mounted.current &&
                    paneActive.current
                  ) {
                    keyboardDragStart.current = viewport.softwareKeyboardOpen
                      ? (event?.nativeEvent.contentOffset.y ??
                        gestureOffset.current.y)
                      : undefined
                    nativeUserScroll.current = 'drag'
                    nativeMomentumFromDrag.current = true
                    userScrolled()
                  }
                }}
                onLayout={event => {
                  const { width } = event.nativeEvent.layout
                  if (width > 0) setPaneWidth(width)
                  if (!mounted.current || !paneActive.current) return
                  if (
                    scrolled.current.width !== event.nativeEvent.layout.width
                  ) {
                    widthRevision.current += 1
                    if (restoringAnchor.current)
                      restoreAnchorDirty.current = true
                  }
                  scrolled.current.width = event.nativeEvent.layout.width
                  scrolled.current.height = event.nativeEvent.layout.height
                  awaitingWidthLayout.current = false
                  acknowledgeInitialFollow()
                  if (
                    restoreTarget.current != null &&
                    restoreAnchor.current == null &&
                    widthLayoutReady()
                  )
                    scroller.current?.scrollTo({
                      y: restoreTarget.current,
                      animated: false
                    })
                  restoreReadingAnchor()
                }}
                onContentSizeChange={(width, contentHeight) => {
                  if (!mounted.current) return
                  if (!paneActive.current && growing.current == null) return
                  // The reader's extent includes the end clearance wherever the
                  // platform keeps it: content padding, or the scroll view's inset.
                  const height =
                    contentHeight + insetOutsideContent(contentBottom)
                  // The content changed: a reader held for the end inset stays
                  // where the list put it.
                  if (height !== scrolled.current.content)
                    heldShort.current = undefined
                  if (scrolled.current.contentWidth !== width) {
                    widthRevision.current += 1
                    if (restoringAnchor.current)
                      restoreAnchorDirty.current = true
                  }
                  scrolled.current.contentWidth = width
                  if (growing.current != null) {
                    scrolled.current.content = height
                    holdGrowth()
                    followGrowth.current()
                    return
                  }
                  acknowledgeInitialFollow()
                  const background = backgroundReading.current
                  if (background != null) {
                    scrolled.current.content = height
                    if (
                      (initialFollow.current ||
                        scrolled.current.followNewest ||
                        atBottom.current) &&
                      menuReading.current == null
                    )
                      followEnd()
                    return
                  }
                  if (prepend.current != null) {
                    const previous = prepend.current
                    const firstSeq = view.messages[0]?.seq
                    if (
                      firstSeq != null &&
                      (previous.firstSeq == null ||
                        firstSeq < previous.firstSeq)
                    ) {
                      prepend.current = undefined
                      scrolled.current.content = height
                      // The list holds the first visible row in the commit that
                      // added the page (the browser's list itself, a phone's scroll
                      // view natively), before this later notification; an offset
                      // from it would move that reader again. Only a reader with no
                      // row in view is placed by the content's growth.
                      if (
                        previous.anchor == null ||
                        measuringJump.current != null
                      ) {
                        const target = rememberPosition(
                          Math.max(
                            0,
                            previous.offset + height - previous.content
                          )
                        )
                        scroller.current?.scrollTo({
                          y: target,
                          animated: false
                        })
                      }
                      if (
                        previous.anchor != null &&
                        measuringJump.current == null
                      ) {
                        const anchor = previous.anchor
                        const generation = jumpGeneration.current
                        const cancelled = (): boolean =>
                          generation !== jumpGeneration.current ||
                          !mounted.current ||
                          !paneActive.current ||
                          heldView() == null
                        historyRestorations.current += 1
                        // Total height also includes quote/image changes below the
                        // reader. Preserve the same existing row's viewport position.
                        measurePosition(anchor.id, cancelled)
                          .then(y => {
                            if (y == null || cancelled()) return
                            const measured = rememberPosition(
                              Math.max(0, y - anchor.relativeY),
                              anchor
                            )
                            scroller.current?.scrollTo({
                              y: measured,
                              animated: false
                            })
                          })
                          .catch(() => undefined)
                          .finally(() => {
                            historyRestorations.current -= 1
                          })
                      }
                      return
                    }
                    // An appended post or a layout pass is not an older page.
                    // Exclude its height from the eventual prepend compensation.
                    restoreExhaustedPage()
                    previous.content = height
                  }
                  const held = menuReading.current
                  if (held != null) {
                    // The room a band has just taken, or given up, is counted
                    // already, and the offset with it: the rows stand. Where a
                    // phone's list says they are can still be an estimate.
                    if (Math.abs(height - scrolled.current.content) < 1) return
                    scrolled.current.content = height
                    if (held.anchor != null) {
                      restoreAnchor.current = held.anchor
                      restoreReadingAnchor()
                    } else
                      scroller.current?.scrollTo({
                        y: held.offset,
                        animated: false
                      })
                    return
                  }
                  if (
                    restoreTarget.current != null ||
                    restoreAnchor.current != null
                  ) {
                    scrolled.current.content = height
                    if (
                      restoreTarget.current != null &&
                      restoreAnchor.current == null &&
                      widthLayoutReady()
                    )
                      scroller.current?.scrollTo({
                        y: restoreTarget.current,
                        animated: false
                      })
                    restoreReadingAnchor()
                    return
                  }
                  if (measuringJump.current != null) {
                    scrolled.current.content = height
                    return
                  }
                  const { offset, content } = scrolled.current
                  // At the bottom of what was there before it grew (or asked to
                  // go there by a send): follow it down.
                  const following =
                    initialFollow.current ||
                    atBottom.current ||
                    // A phone's end inset grows ahead of the scroll that follows it.
                    (managesEndInset && scrolled.current.followNewest) ||
                    content === 0 ||
                    offset + scrolled.current.height >= content - 48
                  // An iPhone's follower whose list has yet to reach a new end.
                  const onTheWay =
                    atBottom.current &&
                    content > 0 &&
                    offset + scrolled.current.height <
                      content - FOLLOW_THRESHOLD
                  scrolled.current.content = height
                  // Keep following on web and Android when a card grows again before
                  // the previous end scroll arrives. User scrolling clears this flag.
                  atBottom.current =
                    following &&
                    (Platform.OS === 'web' ||
                      Platform.OS === 'android' ||
                      onTheWay ||
                      initialFollow.current)
                  if (following) {
                    if (content !== 0 && height !== content) holdGrowth()
                    followGrowth.current()
                  } else recaptureLiveAnchor()
                }}
              />
            </HeldRowsProvider>
            <ChatScale
              shown={heldLong}
              from={1}
              fadesIn
              style={[
                styles.reading,
                { top: viewport.readableTop + theme.rem(theme.spaceLgRem) }
              ]}
            >
              <Text
                testID="chat-history-reading"
                style={[shared.muted, styles.readingWords]}
                accessibilityLiveRegion="polite"
              >
                {lstrings.common_loading}
              </Text>
            </ChatScale>
          </Animated.View>
        </FadedHistory>
        <ChatAttentionControl
          latest={!atLiveEdge}
          count={attentionCount}
          hold={hold}
          from={from}
          loading={attentionLoading}
          failed={attentionFailed}
          disabled={resolvingJump}
          bottom={lift.controlsBottom}
          over={noticeHeight}
          lift={lift.raised}
          right={Math.max(margin, insets.right)}
          onLatest={() => {
            stopEase.current()
            jumping.current = undefined
            heldShort.current = undefined
            historyGeneration.current += 1
            discoveryPaused.current = true
            setAttentionLoading(false)
            jumpGeneration.current += 1
            measuringJump.current = undefined
            setResolvingJump(false)
            restoreTarget.current = undefined
            restoreAnchor.current = undefined
            atBottom.current = true
            scrolled.current.followNewest = true
            headingToLatest.current = true
            syncLiveEdge()
            keyboard.scrollToEnd(scroller.current, true)
          }}
          onNext={() => {
            const next = attentionTargets.current[0]
            if (next != null && !resolvingJump) jumpTo(next, true)
          }}
          onRetry={() => {
            discoveryPaused.current = false
            retryDiscovery.current = discovering.current
            setAttentionFailed(false)
            setAttentionRevision(value => value + 1)
          }}
        />
        {/* Floating above the composer band, not in it: the band's height is
            the history's bottom inset, and a notice must not move the reader.
            Its glass is always there, as tall as the notice in it: made as the
            notice fades in, iOS would never draw it. */}
        <LiftedView
          lift={lift.raised}
          pointerEvents="box-none"
          style={{
            position: 'absolute',
            left: Math.max(margin, insets.left),
            right: Math.max(margin, insets.right),
            bottom: lift.controlsBottom - theme.rem(0.5),
            zIndex: 4
          }}
        >
          <GlassView
            testID="chat-history-notice-glass"
            pointerEvents="box-none"
            radius={theme.rem(1.5)}
            onLayout={event => {
              noticeHeight.tell(event.nativeEvent.layout.height)
            }}
            style={{
              borderRadius: theme.rem(1.5),
              // With Reduce Motion on the glass goes at once, and the words
              // fade out where it was.
              overflow: reducedMotion ? 'visible' : 'hidden'
            }}
          >
            <Reveal brisk shown={notice} resizes>
              <View
                testID="chat-history-notice"
                style={{
                  gap: theme.rem(0.25),
                  paddingHorizontal: theme.rem(theme.spaceMdRem),
                  paddingVertical: theme.rem(theme.spaceXsRem),
                  borderWidth: 1,
                  borderColor: theme.glassBorderColor,
                  borderRadius: theme.rem(1.5)
                }}
              >
                <ChatCrossfade id={error}>
                  <Text style={shared.error}>{error}</Text>
                </ChatCrossfade>
                <ChatCrossfade id={refused ? 'settings' : undefined}>
                  <Button
                    testID="chat-photos-settings"
                    label={lstrings.walkup_open_settings}
                    kind="text"
                    onPress={() => {
                      Linking.openSettings().catch(() => undefined)
                    }}
                  />
                </ChatCrossfade>
                <ChatCrossfade
                  id={jumpRetry != null && !resolvingJump ? 'retry' : undefined}
                >
                  <Button
                    testID="chat-history-jump-retry"
                    label={lstrings.common_retry}
                    kind="text"
                    onPress={() => {
                      if (jumpRetry != null)
                        jumpTo(jumpRetry.id, jumpRetry.attention)
                    }}
                  />
                </ChatCrossfade>
                <ChatCrossfade
                  id={photoWork.slow && !resolvingJump ? 'photos' : undefined}
                >
                  <Text
                    testID="chat-photos-loading"
                    style={shared.small}
                    accessibilityLiveRegion="polite"
                  >
                    {lstrings.common_loading}
                  </Text>
                </ChatCrossfade>
                <ChatCrossfade id={resolvingJump ? 'loading' : undefined}>
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: theme.rem(0.5)
                    }}
                  >
                    <Text style={shared.small} accessibilityLiveRegion="polite">
                      {lstrings.common_loading}
                    </Text>
                    <Button
                      testID="chat-history-jump-cancel"
                      label={lstrings.chat_cancel}
                      kind="text"
                      textColor={theme.dangerColor}
                      onPress={() => {
                        jumping.current = undefined
                        jumpGeneration.current += 1
                        measuringJump.current = undefined
                        setMountedTarget(undefined)
                        setResolvingJump(false)
                        restoreReadingAnchor()
                      }}
                    />
                  </View>
                </ChatCrossfade>
              </View>
            </Reveal>
          </GlassView>
        </LiftedView>
        <LiftedView
          ref={lift.bandRef}
          testID="chat-composer-band"
          pointerEvents="box-none"
          onLayout={event => {
            // The band includes the visible drawer. Record both dimensions from
            // this layout so its next height calculation reserves the controls once.
            const height = event.nativeEvent.layout.height
            const drawer =
              drawerDrawn || lift.drawerLeaving
                ? lift.drawerHeight + theme.rem(theme.spaceXsRem)
                : 0
            // Only what is left without the drawer is read of the two, so a
            // drawer that comes or goes need not render the screen again.
            // Not by an update that answers the state it was given: React may
            // render the screen once to find that out.
            const previous = composerMeasured.current
            const same =
              previous.drawer === drawer
                ? previous.height === height
                : Math.abs(
                    height - drawer - (previous.height - previous.drawer)
                  ) < 0.5
            if (!same) {
              composerMeasured.current = { height, drawer }
              setComposerSize(composerMeasured.current)
            }
            lift.onBandLayout(event, drawer)
            const written =
              text !== '' ||
              picked.length > 0 ||
              replyTo != null ||
              editing != null
            const composer = composerNode.current?.getBoundingClientRect()
            if (!written && drawer === 0 && (composer?.height ?? 0) > 0)
              leastComposer.current = Math.min(
                leastComposer.current ?? Infinity,
                composer!.height
              )
          }}
          lift={lift.raised}
          style={{
            position: 'absolute',
            left: Math.max(margin, insets.left),
            right: Math.max(margin, insets.right),
            bottom: lift.bandBottom,
            zIndex: 4
          }}
        >
          <Reveal
            brisk
            key={`${conversationId}:preview`}
            shown={draftPreview.preview != null}
            resizes
          >
            <View ref={previewNode}>
              <Card flush>
                <CardThemeScope>
                  <ChatCrossfade
                    inTurn
                    id={
                      draftPreview.preview == null
                        ? undefined
                        : JSON.stringify([
                            draftPreview.preview.url,
                            draftPreview.preview.siteName,
                            draftPreview.preview.title,
                            draftPreview.preview.description
                          ])
                    }
                  >
                    {draftPreview.preview != null && (
                      <ChatLinkPreviewCard
                        preview={draftPreview.preview}
                        onDismiss={() => {
                          draftOwner.discardRetry(conversationId)
                          draftPreview.handleDismiss()
                        }}
                        loadThumbnail={engine.openPreviewThumbnail}
                      />
                    )}
                  </ChatCrossfade>
                </CardThemeScope>
              </Card>
            </View>
          </Reveal>
          <Reveal
            brisk
            key={`${conversationId}:typing`}
            shown={typing.length > 0}
            resizes
          >
            <ChatCrossfade id={typing.length > 0 ? typingWords : undefined}>
              <HeldContent hold={hold} from={from}>
                <Text style={shared.small} accessibilityLiveRegion="polite">
                  {typingWords}
                </Text>
              </HeldContent>
            </ChatCrossfade>
          </Reveal>
          <Reveal
            brisk
            key={`${conversationId}:reported`}
            shown={reported}
            resizes
          >
            <Text style={shared.muted} accessibilityLiveRegion="polite">
              {lstrings.chat_reported}
            </Text>
          </Reveal>
          {/* The composer and the banner that takes its place, each drawn as
              it last was while it goes. */}
          <Reveal
            brisk
            key={`${conversationId}:composer`}
            shown={banner == null}
            still={!swapping}
            letsThrough
          >
            <View
              ref={composerNode}
              collapsable={false}
              pointerEvents="box-none"
            >
              <Composer
                key={conversationId}
                files={files}
                onOpenAttachments={() => {
                  if (viewport.attachmentHandoff) return
                  setHandoffWidth(viewport.dockedKeyboardWidth)
                  if (viewport.dockedKeyboardWidth != null)
                    keyboard.holdKeyboardInset?.()
                }}
                picker={composerPicker}
                onPickerChange={setComposerPicker}
                attachmentPanelHeight={lift.drawerHeight}
                drawerLeaving={lift.drawerLeaving}
                panelLift={lift.panel}
                expectKeyboard={lift.expectKeyboard}
                beforeKeyboard={lift.beforeKeyboard}
                returnToKeyboard={handleReturnToKeyboard}
                returningToKeyboard={viewport.returningToKeyboard}
                registerFocus={registerComposerFocus}
                onRead={() => {
                  if (
                    attentionSession.current == null ||
                    isHeld() ||
                    props.active === false ||
                    !readableNow() ||
                    isRestoringPopupFocus()
                  )
                    return
                  readRevision.current =
                    view.conversation.preferences?.manualUnreadRevision ?? 0
                  engine
                    .markRead(conversationId, readRevision.current)
                    .then(clearOnRead(conversationId))
                    .catch(() => undefined)
                }}
                text={text}
                onText={onText}
                enabled={view.composer === 'enabled'}
                asleep={props.active === false}
                sending={sending}
                preparations={preparations}
                onPrepare={prepareFiles}
                context={
                  editing != null
                    ? {
                        kind: 'edit',
                        saving: savingEdit,
                        hasAttachments: editing.attachments.length > 0
                      }
                    : replyTo != null
                      ? {
                          kind: 'reply',
                          name: nameOf(
                            view.messages.find(
                              message => message.id === replyTo.id
                            ) ?? { ...replyTo, senderName: undefined }
                          ),
                          snippet: replyExcerpt(
                            view.messages.find(
                              message => message.id === replyTo.id
                            )
                          ),
                          hold,
                          from
                        }
                      : undefined
                }
                shortcutsActive={shortcutsActive}
                onEditLatest={editLatest}
                onInterruptShortcut={() => {
                  shortcutRevision.current++
                }}
                onCancelContext={() => {
                  if (editingNow.current != null) cancelEditing()
                  else {
                    replyNow.current = undefined
                    setReplyTo(undefined)
                  }
                }}
                attachments={picked}
                onRemoveAttachment={index => {
                  if (editingNow.current != null) return
                  const next = pickedNow.current.filter((_, at) => at !== index)
                  pickedNow.current = next
                  setPicked(next)
                }}
                sources={files.PICK_SOURCES}
                onAttach={source => {
                  prepareFiles(
                    async (remaining, signal) =>
                      await files.pickFiles(source, remaining, signal),
                    { picker: true }
                  )
                }}
                onSend={send}
              />
            </View>
          </Reveal>
          <Reveal
            brisk
            key={`${conversationId}:banner`}
            shown={banner != null}
            resizes
            onGone={composerStands}
          >
            <View style={shared.banner}>
              <View style={{ flex: 1 }}>
                <ChatCrossfade id={banner}>
                  <Text style={[shared.bannerText, { flex: undefined }]}>
                    {banner}
                  </Text>
                </ChatCrossfade>
              </View>
            </View>
          </Reveal>
        </LiftedView>
        {/* In the chat rather than over the window, so that it stands in the
            middle of it, clear of the draft; it goes up with the composer. */}
        <LiftedView
          testID="chat-done"
          lift={lift.raised}
          pointerEvents="none"
          style={styles.done}
        >
          <SuccessToast
            carried
            notice={done}
            clear={lift.bandBottom + composerSize.height - insets.bottom}
          />
        </LiftedView>
      </ChatViewport>
      {mentionChoosing?.text === text &&
        view.composer === 'enabled' &&
        props.active !== false && (
          <MentionPicker
            members={view.members}
            error={mentionError}
            onLeaving={() => {
              mentionLeaving.current = mentionChoosing
              focusComposer.current()
            }}
            onSelect={chooseMention}
            onClose={() => {
              setMentionChoosing(undefined)
              setMentionError(undefined)
              focusComposer.current()
            }}
          />
        )}
      {drawnMenu != null && (
        <MessageMenu
          key={drawnMenu.message.id}
          message={drawnMenu.message}
          onSafetyAction={action => {
            setSafetyAction({ message: drawnMenu.message, action })
          }}
          actions={drawnMenu.actions}
          desktop={isFinePointer() && menuAnchor != null}
          anchor={menuAnchor}
          source={menuSource}
          held={held}
          gone={menuGone || currentMenu == null}
          selected={
            <HeldContent hold={hold} from={drawnMenu.from}>
              <MessageBubble
                message={drawnMenu.message}
                conversation={drawnMenu.view.conversation}
                members={drawnMenu.view.members}
                engine={engine}
                files={files}
                media={mediaRoom}
                maxWidth={Math.min(
                  bubbleWidth,
                  menuSource?.bounds.width ?? bubbleWidth
                )}
                swipe={false}
                selected
                pictures={menuSource?.pictures?.()}
                actions={[]}
                userId={userId}
                pinned={drawnMenu.view.pins?.some(
                  pin => pin.messageId === drawnMenu.message.id
                )}
                onLongPress={() => {}}
                onReply={() => {}}
                onToggleReaction={() => {}}
              />
            </HeldContent>
          }
          onClose={() => {
            setMenu(undefined)
            setMenuSource(undefined)
          }}
          onReply={
            savingEdit
              ? undefined
              : () => {
                  const selected = selectedFor('reply')
                  if (selected == null) return
                  reply(selected)
                }
          }
          onEdit={
            sending
              ? undefined
              : () => {
                  const selected = selectedFor('edit')
                  if (selected != null) edit(selected.id)
                }
          }
          onReact={emoji => {
            const selected = selectedFor('react')
            if (selected == null) return
            react(
              selected,
              emoji,
              selected.reactions.some(
                reaction =>
                  reactionKey(reaction.emoji) === reactionKey(emoji) &&
                  reaction.mine
              )
            )
          }}
          onMoreEmoji={() => {
            const selected = selectedFor('react')
            if (selected != null) setReacting(selected)
          }}
          onCopy={async () => {
            const selected = selectedFor('copy')
            if (selected == null) throw new Error('Message unavailable')
            const from = hold.current()
            await copyChatText(
              selected.body,
              () => mounted.current && !isHeld() && hold.current() === from
            )
          }}
          onSavePhotos={() => {
            withPhotos('savePhotos')
          }}
          onDownloadPhotos={() => {
            withPhotos('downloadPhotos')
          }}
          onCopyPhoto={async () => {
            const selected = selectedFor('copyPhoto')
            if (selected == null) throw new Error('Message unavailable')
            await photoWork.start('copyPhoto', selected)
          }}
          onPin={pinned => {
            const selected = selectedFor(pinned ? 'pin' : 'unpin')
            if (selected == null) return
            run(async () => {
              if (engine.pinMessage == null) throw new Error('Pins unavailable')
              await engine.pinMessage(conversationId, selected.id, pinned)
            }, lstrings.chat_pin_failed)
          }}
          onDelete={() => {
            const selected = selectedFor('delete')
            if (selected == null) return
            run(async () => {
              await engine.deleteMessage(conversationId, selected.id)
            })
          }}
          onDeleteForEveryone={() => {
            const selected = selectedFor('deleteForEveryone')
            if (selected == null) return
            run(async () => {
              await engine.moderatorDelete(conversationId, selected.id)
            })
          }}
        />
      )}
      {safetyAction != null && (
        <ChatBlockConfirmation
          key={`${conversationId}:${safetyAction.message.id}:${safetyAction.action}`}
          name={
            // The engine never withholds who is in the chat.
            view.members.find(
              member => member.userId === safetyAction.message.senderUserId
            )?.shortName ?? lstrings.chat_former_member
          }
          action={safetyAction.action}
          onClose={() => {
            setSafetyAction(undefined)
          }}
          onConfirm={async () => {
            if (safetyAction.action === 'block') {
              if (engine.setBlocked == null)
                throw new Error('Blocking unavailable')
              await engine.setBlocked(safetyAction.message.senderUserId, true)
            } else {
              await engine.report(
                conversationId,
                safetyAction.message.id,
                safetyAction.action === 'reportAndBlock'
              )
            }
          }}
          onSuccess={() => {
            if (safetyAction.action !== 'block') setReported(true)
          }}
        />
      )}
      {viewing?.conversationId === conversationId &&
        viewed.current != null &&
        props.active !== false && (
          <ChatMediaViewer
            key={viewing.id}
            message={viewed.current.message}
            from={viewed.current.from}
            attachmentId={viewing.attachmentId}
            element={viewing.element}
            closing={
              // In a hold nobody knows yet whether it is still there.
              !held && viewedNow?.status !== 'ok' ? 'fade' : viewing.closing
            }
            engine={engine}
            files={files}
            hold={hold}
            notice={viewerNotice}
            measure={measureTile}
            onAway={emptyTile}
            onOpenLink={address => {
              acts.current?.openLink(address)
            }}
            onClose={() => {
              setViewing(now =>
                now == null ? now : { ...now, closing: 'return' }
              )
            }}
            onClosed={attachmentId => {
              const tile = tiles.current.get(`${viewing.id}:${attachmentId}`)
              setViewing(undefined)
              // On the web the focus goes back to where it came from; to the
              // field only beside a real keyboard.
              if (!focusWithin(tile) && isFinePointer()) focusComposer.current()
            }}
          />
        )}
      {pinList.drawn && props.active !== false && (
        <PinnedMessages
          pins={view.pins ?? []}
          messages={view.messages}
          hold={hold}
          from={from}
          onJump={jumpTo}
          onClose={() => {
            setPinsOpen(false)
          }}
          closing={!(pinsOpen && hasPins)}
          onClosed={() => {
            pinList.gone()
          }}
        />
      )}
      {reacting != null && (
        <View
          testID="chat-reaction-picker"
          style={[styles.reactPicker, { bottom: viewport.composerBottom }]}
        >
          <EmojiPicker
            onPick={emoji => {
              react(reacting, emoji)
              setReacting(undefined)
            }}
            onClose={() => {
              setReacting(undefined)
            }}
          />
        </View>
      )}
    </>
  )
  const pane =
    props.embedded === true ? (
      <View style={[styles.column, { flex: 1 }]}>{content}</View>
    ) : (
      <Screen overlayContent wide scroll={false} contentStyle={styles.column}>
        {content}
      </Screen>
    )
  return screen(
    <ChatDropTarget
      disabledReason={
        view.composer !== 'enabled' || editing != null || sending
          ? lstrings.chat_attachment_blocked
          : undefined
      }
      onPrepare={prepareFiles}
      onReject={setError}
    >
      {pane}
    </ChatDropTarget>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  whole: { flex: 1, minHeight: 0 },
  over: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  bannerWords: { flex: 1 },
  words: { flex: undefined },
  done: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 5
  },
  // The full pane owns its measured content clearances.
  column: {
    flex: 1,
    // Centred in a wide window, as every other chat screen is.
    alignSelf: 'stretch',
    minHeight: 0
  },
  history: {
    flex: 1,
    minHeight: 0
  },
  reading: { position: 'absolute', left: 0, right: 0, pointerEvents: 'none' },
  readingWords: { textAlign: 'center' },
  fill: {
    flex: 1,
    gap: theme.rem(theme.spaceSmRem)
  },
  messages: {
    paddingVertical: theme.rem(theme.spaceSmRem)
  },
  empty: {
    textAlign: 'center',
    paddingVertical: theme.rem(theme.spaceLgRem)
  },
  notice: {
    alignSelf: 'center',
    borderRadius: theme.rem(1),
    backgroundColor: theme.containerBackgroundColor,
    paddingHorizontal: theme.rem(0.75),
    paddingVertical: theme.rem(0.25)
  },
  noticeText: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.secondaryTextColor,
    textAlign: 'center'
  },
  // Its bottom is the composer's, clear of the floating tab bar and keyboard.
  reactPicker: {
    position: 'absolute',
    left: 0,
    right: 0
  }
}))
