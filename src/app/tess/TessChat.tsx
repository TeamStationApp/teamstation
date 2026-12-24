import React, {
  type ReactNode,
  type Ref,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View
} from 'react-native'
import {
  cancelAnimation,
  ReduceMotion,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { ButtonIcon } from '../components/ButtonIcon'
import { Icon } from '../components/Icon'
import { EASE_OUT } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import {
  SharedMotionPreference,
  useMotionPreference
} from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { changeBatches } from './changeTable'
import { Composer, type ComposerHandle } from './Composer'
import {
  QUEUE_MAX_REM,
  QueuedMessages,
  type QueuedMessagesProps
} from './QueuedMessages'
import { ControlListContext } from './RichViewer'
import { TessReply, TessUserMessage } from './TessMessage'
import { useTessOverlay } from './TessOverlay'
import type { TessChange, TessMessage } from './tessTypes'
import type { TessChatState, TessLive } from './useTess'
import type { LevelSource } from './useTessMicrophone'

export interface TessChatProps {
  tess: TessChatState
  onClose: () => void
  /** An app path from a link or a way bubble. */
  onNavigate: (path: string) => void
  /** The microphone, right of Send. */
  mic?: ReactNode
  /** While the microphone records, its loudness, for the field's waveform. */
  dictating?: LevelSource
  /** Why the microphone heard nothing, under the field when Tess has no error. */
  micMessage?: string | null
  /** Where the microphone's words go into the composer. */
  composer?: Ref<ComposerHandle>
  /** Asked once on opening: whether her field should take the focus. */
  takesFocus?: () => boolean
}

/**
 * The chat with Tess: a title bar, her icon and "Ask Tess" on the left and
 * the close X on the right, the conversation, which follows its newest
 * message, and the composer. While she answers, the reply she is working on
 * shows under the last message as it comes, or "Tess is thinking…" until
 * she has told anything of it. The changes her replies to one message
 * propose show together under the last of them, held once (`changeBatches`).
 * Messages sent while she answers wait between the conversation and the
 * composer (`QueuedMessages`), and one pressed to edit goes into the field.
 * The conversation and what waits share the height the composer leaves, so a
 * long queue never pushes the composer under the keyboard.
 *
 * The conversation follows its newest message (`useFollowing`): frame by frame
 * with what eases into it, and in one eased travel from further away. A person
 * who has scrolled up is left where they are, until they are back at its end
 * or send something, a message that waits included.
 *
 * A conversation read from the server stands at once, in the place of its
 * spinner; what comes or goes in it after that grows in and shrinks away.
 */
export function TessChat({
  tess,
  onClose,
  onNavigate,
  mic,
  dictating,
  micMessage,
  composer,
  takesFocus
}: TessChatProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const overlay = useTessOverlay()
  const { upload, showError } = tess
  // The composer's handle, which the queue edits through, shared with the
  // microphone's.
  const field = useRef<ComposerHandle>(null)
  useImperativeHandle(composer, () => ({
    insertDictation: text => {
      field.current?.insertDictation(text)
    },
    edit: draft => {
      field.current?.edit(draft)
    },
    draft: () => field.current?.draft() ?? { text: '', attachments: [] }
  }))
  // Stable, so that a reply drawn as it grows draws nothing else anew.
  const latest = useRef({ overlay, onNavigate, tess })
  latest.current = { overlay, onNavigate, tess }
  // A table or chart open over the pane would hide the page a link goes to,
  // so the link closes it first.
  const navigate = useCallback((path: string): void => {
    latest.current.overlay?.dismiss()
    latest.current.onNavigate(path)
  }, [])
  const confirmAll = useCallback((changeIds: string[]): void => {
    latest.current.tess.confirmAll(changeIds).catch(() => undefined)
  }, [])
  const { attach, scroll, follow, ...follows } = useFollowing()
  const send = useCallback(
    async (...sent: Parameters<TessChatState['send']>): Promise<boolean> => {
      follow()
      return await latest.current.tess.send(...sent)
    },
    [follow]
  )
  const stop = useCallback((): void => {
    latest.current.tess.stop().catch(() => undefined)
  }, [])
  const sendNow = useCallback(
    (id: string): void => {
      follow()
      latest.current.tess.sendNow(id).catch(() => undefined)
    },
    [follow]
  )
  const unqueue = useCallback((id: string): void => {
    latest.current.tess.unqueue(id)
  }, [])
  const editQueued = useCallback((id: string): void => {
    // The one out for editing, if any, goes back as the field has it.
    const draft = latest.current.tess.editQueued(id, field.current?.draft())
    if (draft != null) field.current?.edit(draft)
  }, [])
  return (
    <KeyboardAvoidingView
      testID="Tess chat"
      // Android draws the app edge to edge, and its window does not shrink
      // for the keyboard, so the chat shrinks itself (`height`), as
      // `PickerDialog` does; iOS pads by the keyboard's height.
      behavior={
        Platform.OS === 'ios'
          ? 'padding'
          : Platform.OS === 'android'
            ? 'height'
            : undefined
      }
      // The bottom inset is the composer's (`bottomInset`): iOS's keyboard
      // avoidance sets this view's own bottom padding, and would drop it.
      style={[styles.chat, { paddingTop: insets.top }]}
    >
      <View style={styles.titleBar}>
        <View style={styles.heading}>
          <Icon name="auto_awesome" size={1.5} />
          <Text accessibilityRole="header" style={styles.title}>
            {lstrings.tess_heading}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={lstrings.tess_close}
          onPress={onClose}
          style={({ pressed }) => [styles.close, pressed && styles.pressed]}
        >
          <ButtonIcon name="close" size={1.5} />
        </Pressable>
      </View>
      <OverQueue
        queued={tess.queued}
        onSendNow={sendNow}
        onRemove={unqueue}
        onEdit={editQueued}
      >
        <ScrollView
          ref={attach}
          style={styles.list}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          {...follows}
          // Each frame: a scroll up has to be heard before what grows next.
          scrollEventThrottle={16}
        >
          <Reveal still shown={tess.loading}>
            <ActivityIndicator />
          </Reveal>
          {(!tess.loading || tess.thinking || tess.messages.length > 0) && (
            <ControlListContext.Provider value={scroll}>
              <Conversation
                // Drawn anew once it has been read, so that all of it stands.
                key={tess.loading ? 'sent' : 'read'}
                tess={tess}
                onNavigate={navigate}
                onConfirmAll={confirmAll}
              />
            </ControlListContext.Provider>
          )}
        </ScrollView>
      </OverQueue>
      <Composer
        handle={field}
        takesFocus={takesFocus}
        bottomInset={insets.bottom}
        busy={tess.thinking}
        error={
          tess.error != null && tess.error !== '' ? tess.error : micMessage
        }
        mic={mic}
        dictating={dictating}
        onSend={send}
        onStop={stop}
        onUpload={upload}
        onError={showError}
      />
    </KeyboardAvoidingView>
  )
}

/** How near its end, in pixels, a list stands at it: a scroll rounds. */
const AT_END = 2

// `useMotionPreference` chose the motion, so Reanimated's own reading of the
// setting must not skip it.
const TRAVEL = {
  duration: 220,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}

/**
 * Keeps a list at its end as what is in it grows, until the person scrolls
 * up, and again once they are back at its end or `follow` says so. Only a
 * scroll up lets go: a scroll heard late, after the list has grown, is not at
 * its end either.
 *
 * Standing at its end, it goes with each frame's growth, with no motion of
 * its own. A longer way there, as `follow` finds it further up or the list
 * itself is made shorter (a keyboard, a taller field, a longer queue), is one
 * eased travel on the UI thread. That goes to the end as it is in each frame,
 * so what grows meanwhile neither starts it again nor leaves it short. With
 * Reduce Motion on there is none: the list is at its end at once.
 */
function useFollowing(): {
  /** The list, for its `ref`. */
  attach: (list: React.ComponentRef<typeof ScrollView> | null) => void
  scroll: React.RefObject<React.ComponentRef<typeof ScrollView> | null>
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onScrollBeginDrag: () => void
  onLayout: (event: LayoutChangeEvent) => void
  onContentSizeChange: (width: number, height: number) => void
  follow: () => void
} {
  const reduced = useMotionPreference(true)
  const still = useRef(reduced)
  still.current = reduced
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  // The same list, as the UI thread scrolls it.
  const drawn = useAnimatedRef<typeof ScrollView>()
  const following = useRef(true)
  // Where the last scroll heard was.
  const was = useRef(0)
  const size = useRef({ content: 0, view: 0 })
  // Whether a travel is on its way: here, and on the UI thread.
  const travels = useRef(false)
  const travelling = useSharedValue(false)
  const from = useSharedValue(0)
  const end = useSharedValue(0)
  /** The part of the way from `from` to `end`, 0 to 1. */
  const part = useSharedValue(1)
  /** Where the travel last drew the list. */
  const at = useSharedValue(0)
  useAnimatedReaction(
    () =>
      travelling.value
        ? from.value + (end.value - from.value) * part.value
        : null,
    to => {
      if (to == null) return
      // Never back up: only the person scrolls up.
      at.value = Math.min(end.value, Math.max(at.value, to))
      scrollTo(drawn, 0, at.value, false)
    }
  )
  return useMemo(() => {
    const endNow = (): number =>
      Math.max(0, size.current.content - size.current.view)
    const stand = (): void => {
      scroll.current?.scrollToEnd({ animated: false })
    }
    const arrived = (): void => {
      travels.current = false
      travelling.value = false
      if (following.current) stand()
    }
    const travel = (start: number): void => {
      travels.current = true
      from.value = start
      at.value = start
      end.value = endNow()
      part.value = 0
      travelling.value = true
      part.value = withTiming(1, TRAVEL, done => {
        if (done === true) scheduleOnRN(arrived)
      })
    }
    const letGo = (): void => {
      following.current = false
      if (!travels.current) return
      travels.current = false
      travelling.value = false
      cancelAnimation(part)
    }
    return {
      scroll,
      attach: list => {
        scroll.current = list
        drawn(list)
      },
      onScroll: ({
        nativeEvent: { contentOffset, contentSize, layoutMeasurement }
      }) => {
        const { y } = contentOffset
        // A browser tells of a travel's scroll and the person's as one, so
        // there theirs is what is above where the travel drew the list.
        const above =
          travels.current && Platform.OS === 'web'
            ? y < at.value - 1
            : y < was.current
        if (contentSize.height - layoutMeasurement.height - y <= AT_END)
          following.current = true
        else if (above) letGo()
        was.current = y
      },
      // A finger that drags the list has it, whichever way it goes.
      onScrollBeginDrag: () => {
        if (travels.current) letGo()
      },
      onLayout: event => {
        const before = endNow()
        const first = size.current.view === 0
        size.current.view = event.nativeEvent.layout.height
        if (travels.current) {
          end.value = endNow()
          return
        }
        if (!following.current) return
        if (!first && !still.current && endNow() - before > AT_END)
          travel(before)
        else stand()
      },
      onContentSizeChange: (_width, height) => {
        size.current.content = height
        if (travels.current) end.value = endNow()
        else if (following.current) stand()
      },
      follow: () => {
        if (following.current) return
        following.current = true
        if (endNow() - was.current <= AT_END) return
        if (still.current) stand()
        else travel(was.current)
      }
    }
  }, [drawn, travelling, from, end, part, at])
}

/**
 * What is above the composer: the conversation (`children`), and the queue
 * under it, which takes no more of their height than there is. A new height
 * draws the queue alone, and nothing while nothing is queued.
 */
function OverQueue({
  children,
  ...queue
}: Omit<QueuedMessagesProps, 'room'> & {
  children: ReactNode
}): React.ReactElement {
  const theme = useTheme()
  // No more of it than the queue ever takes: on most screens it never changes.
  const most = theme.rem(QUEUE_MAX_REM)
  const height = useRef(most)
  const [room, setRoom] = useState(most)
  const waits = queue.queued.length > 0
  if (waits && room !== height.current) setRoom(height.current)
  return (
    <View
      testID="Tess conversation"
      style={getStyles(theme).middle}
      onLayout={event => {
        height.current = Math.min(most, event.nativeEvent.layout.height)
        if (waits) setRoom(height.current)
      }}
    >
      {children}
      <QueuedMessages {...queue} room={room} />
    </View>
  )
}

/**
 * One row of the conversation: a message, the reply she is working on, or,
 * with neither, "Tess is thinking…".
 */
interface ChatRow {
  key: string
  message?: TessMessage
  live?: TessLive
}

const rowKey = (row: ChatRow): string => row.key

/** Whether she has told anything of a reply. */
function hasWords(live: TessLive | null): live is TessLive {
  return (
    live != null &&
    (live.thinking !== '' || live.steps.length > 0 || live.text !== '')
  )
}

/**
 * The conversation's rows, each under a key it keeps: a message of the
 * person's has one from before the server stored it, and her stored reply
 * has the one it was drawn under as she told it, whose place it takes.
 */
function useChatRows({ messages, thinking, live }: TessChatState): ChatRow[] {
  // Her replies this chat drew live, by the id they were stored under.
  const drawnAs = useRef(new Map<string, string>())
  // The reply drawn live last, and the replies there were before it.
  const telling = useRef<{ key: string; before: Set<string> } | null>(null)
  const count = useRef(0)
  return useMemo(() => {
    const replies = messages.filter(message => message.role === 'assistant')
    const words = thinking && hasWords(live) ? live : undefined
    if (words != null)
      telling.current ??= {
        key: `live ${(count.current += 1)}`,
        before: new Set(replies.map(reply => reply.id))
      }
    const told = telling.current
    const stored =
      told != null && words == null
        ? replies.find(reply => !told.before.has(reply.id))
        : undefined
    if (told != null && stored != null) {
      drawnAs.current.set(stored.id, told.key)
      telling.current = null
    }
    const rows: ChatRow[] = messages.map(message => ({
      key:
        drawnAs.current.get(message.id) ??
        (message.role === 'user' ? message.clientId : undefined) ??
        message.id,
      message
    }))
    if (words != null) rows.push({ key: telling.current!.key, live: words })
    else if (thinking) rows.push({ key: 'thinking' })
    return rows
  }, [messages, thinking, live])
}

/**
 * Each turn's changes, under its last reply (`changeBatches`): the same list
 * for as long as they are the same changes, so that only a reply whose own
 * changed is drawn again.
 */
function useBatches(
  messages: readonly TessMessage[]
): Map<string, TessChange[]> {
  const last = useRef(new Map<string, TessChange[]>())
  return useMemo(() => {
    const batches = changeBatches(messages)
    for (const [id, changes] of batches) {
      const was = last.current.get(id)
      if (
        was?.length === changes.length &&
        was.every((change, at) => change === changes[at])
      )
        batches.set(id, was)
    }
    last.current = batches
    return batches
  }, [messages])
}

/** The empty chat's sentence, or the messages and what she is at. */
function Conversation({
  tess,
  onNavigate,
  onConfirmAll
}: {
  tess: TessChatState
  onNavigate: (path: string) => void
  onConfirmAll: (changeIds: string[]) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { messages, thinking, retryAt, thoughtSeconds } = tess
  const batches = useBatches(messages)
  const { entries, gone } = useLeaving(useChatRows(tess), rowKey)
  // A reply holds several views that follow the setting, and there may be
  // hundreds of replies.
  const reduced = useMotionPreference(true)
  return (
    <SharedMotionPreference.Provider value={reduced}>
      <Reveal
        shown={messages.length === 0 && !thinking}
        gapAfter={theme.rem(theme.spaceMdRem)}
      >
        <Text style={styles.empty}>{lstrings.tess_empty}</Text>
      </Reveal>
      {entries.map(({ key, item: { message, live }, shown, fresh }) => {
        const changes = message == null ? undefined : batches.get(message.id)
        // Only a card still to be confirmed has a use for what changes with
        // every message; the rows of the others stay as they are.
        const holds = changes?.some(change => change.status === 'pending')
        return (
          <Row
            key={key}
            name={key}
            message={message}
            live={live}
            shown={shown}
            fresh={fresh}
            onGone={gone}
            changes={changes}
            onNavigate={onNavigate}
            retryAt={holds === true ? retryAt : undefined}
            onConfirmAll={onConfirmAll}
            holdDisabled={holds === true ? thinking : undefined}
            thoughtSeconds={
              message == null ? undefined : thoughtSeconds[message.id]
            }
          />
        )
      })}
    </SharedMotionPreference.Provider>
  )
}

/** One row, which grows in when it is `fresh`, and shrinks away as it goes. */
const Row = React.memo(function Row({
  name,
  message,
  live,
  shown,
  fresh,
  onGone,
  ...reply
}: {
  name: string
  message?: TessMessage
  live?: TessLive
  shown: boolean
  fresh: boolean
  onGone: (name: string) => void
  changes?: TessChange[]
  retryAt?: ReadonlyMap<string, number>
  onNavigate: (path: string) => void
  onConfirmAll: (changeIds: string[]) => void
  holdDisabled?: boolean
  thoughtSeconds?: number
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Reveal
      testID={message == null ? 'Tess thinking' : undefined}
      shown={shown}
      appear={fresh}
      gapBefore={theme.rem(theme.spaceMdRem)}
      onGone={() => {
        onGone(name)
      }}
    >
      {message?.role === 'user' ? (
        <TessUserMessage message={message} />
      ) : message != null || live != null ? (
        <TessReply message={message} live={live} {...reply} />
      ) : (
        <View style={styles.thinking}>
          <ActivityIndicator size="small" />
          <Text style={styles.thinkingText}>{lstrings.tess_thinking}</Text>
        </View>
      )}
    </Reveal>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  chat: { flex: 1, backgroundColor: theme.backgroundColor },
  titleBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: theme.rem(3.5),
    paddingLeft: theme.rem(theme.spaceLgRem),
    paddingRight: theme.rem(theme.spaceSmRem),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.25),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  close: {
    width: theme.rem(3),
    height: theme.rem(3),
    alignItems: 'center',
    justifyContent: 'center'
  },
  pressed: { opacity: 0.6 },
  middle: { flex: 1, overflow: 'hidden' },
  list: { flex: 1 },
  messages: {
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.spaceMdRem)
  },
  empty: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor,
    textAlign: 'center',
    marginTop: theme.rem(theme.spaceXlRem)
  },
  thinking: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  thinkingText: {
    fontFamily: theme.regularTextFont,
    fontStyle: 'italic',
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
