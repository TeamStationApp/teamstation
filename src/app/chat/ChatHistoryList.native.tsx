import {
  KeyboardAwareLegendList,
  useKeyboardChatComposerInset,
  useKeyboardScrollToEnd
} from '@legendapp/list/keyboard'
import type { LegendListRef } from '@legendapp/list/react-native'
import React, {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { Platform, type View } from 'react-native'
import {
  KeyboardEvents,
  KeyboardProvider
} from 'react-native-keyboard-controller'
import {
  scrollTo,
  type SharedValue,
  useAnimatedRef,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

// A phone-only module, so it takes the phone's owner by name.
import { useKeyboardControllerOwner } from '../components/keyboardControllerOwner.native'
import { useMotionPreference } from '../components/useMotionPreference'
import type {
  ChatHistoryHandle,
  ChatHistoryKeyboard,
  ChatHistoryKeyboardOptions,
  ChatHistoryListProps
} from './chatHistoryListTypes'
import { eased } from './chatMotion'
import { say, useSendTrace } from './SendTrace'

export type { ChatHistoryHandle } from './chatHistoryListTypes'

interface NativeKeyboardProps {
  contentInsetEndAdjustment: SharedValue<number>
  freeze: SharedValue<boolean>
  keyboardOffset: number
}

interface NativeScroll {
  getNativeScrollRef?: () => React.ComponentRef<typeof View> | null
  scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => void
  scrollToEnd: (options?: { animated?: boolean }) => void
  getInnerViewRef?: () => unknown
}

/**
 * The phone's history: Legend List in react-native-keyboard-controller's
 * chat scroll view, which pads the end for the floating composer and lifts
 * the latest rows with the keyboard only when the reader is at the end.
 */
export function ChatHistoryList<T>(
  props: ChatHistoryListProps<T>
): React.ReactElement {
  const list = useRef<LegendListRef>(null)
  const pinned = useRef({ keys: '', version: 0 })
  const pinnedVersion = (keys: string[] | undefined): number => {
    const joined = (keys ?? []).join('\n')
    if (joined !== pinned.current.keys)
      pinned.current = { keys: joined, version: pinned.current.version + 1 }
    return pinned.current.version
  }
  const scroll = (): NativeScroll | undefined =>
    list.current?.getNativeScrollRef() ?? undefined
  useImperativeHandle(
    props.listRef,
    (): ChatHistoryHandle => ({
      scrollTo: options => {
        scroll()?.scrollTo({ x: 0, y: options.y, animated: options.animated })
      },
      // Legend List keeps the end target it opened with and scrolls back to
      // it on data changes until a scroll of its own supersedes it. The end
      // target prop stays set: Legend moves the scroll view to the top when
      // that prop changes on a mounted list.
      scrollToJump: async options => {
        await list.current
          ?.scrollToOffset({ offset: options.y, animated: options.animated })
          .catch(() => undefined)
      },
      scrollToEnd: options => {
        list.current?.scrollToEnd(options).catch(() => undefined)
      },
      // The native list measures each container in the same layout pass.
      reportRowHeight: () => {},
      getNativeScrollRef: () => {
        const view = scroll()
        return view?.getNativeScrollRef?.() ?? (view as never)
      },
      getInnerViewRef: () => scroll()?.getInnerViewRef?.() as never,
      getScrollableNode: () => list.current?.getScrollableNode(),
      state: () => list.current?.getState()
    }),
    []
  )
  // On Android the scroll view's raw content height includes the floating
  // composer's inset. Legend knows when the last row is already at the end.
  const [atInsetAdjustedEnd, setAtInsetAdjustedEnd] = useState(false)
  useLayoutEffect(() => {
    if (Platform.OS !== 'android') return
    const state = list.current?.getState()
    if (state == null) return
    setAtInsetAdjustedEnd(state.isAtEnd)
    return state.listen('isAtEnd', setAtInsetAdjustedEnd)
  }, [])
  const positions = useRef(props.onPositions)
  positions.current = props.onPositions
  useEffect(
    () =>
      list.current?.getState().listen('lastPositionUpdate', () => {
        positions.current?.()
      }),
    []
  )
  const {
    listRef: _listRef,
    renderItem,
    keyOf,
    alwaysRender,
    initialScroll,
    header,
    footer,
    onPositions: _onPositions,
    onExtent: _onExtent,
    onPlaced: _onPlaced,
    keyboard,
    ...rest
  } = props
  const keys = keyboard as NativeKeyboardProps | undefined
  useSendTrace(
    () => scroll(),
    () => scroll()?.getInnerViewRef?.(),
    keys?.contentInsetEndAdjustment,
    keys?.freeze
  )
  return (
    <KeyboardAwareLegendList
      {...rest}
      ref={list}
      keyExtractor={(item: T) => keyOf(item)}
      renderItem={({ item, index }: { item: T; index: number }) =>
        renderItem(item, index)
      }
      alwaysRender={alwaysRender == null ? undefined : { keys: alwaysRender }}
      // Legend List lays out a newly pinned row with its next pass; a new
      // version makes that pass now, before the row is measured.
      dataVersion={pinnedVersion(alwaysRender)}
      {...(initialScroll === 'end' ? { initialScrollAtEnd: true } : {})}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      maintainVisibleContentPosition={{ size: true, data: false }}
      recycleItems={false}
      keyboardLiftBehavior={atInsetAdjustedEnd ? 'always' : 'whenAtEnd'}
      // The list itself reads every frame; the reader's bookkeeping keeps the
      // pace the history's ScrollView had before virtualization.
      scrollEventThrottle={100}
      {...(keys == null
        ? {}
        : {
            contentInsetEndAdjustment: keys.contentInsetEndAdjustment,
            freeze: keys.freeze,
            keyboardOffset: keys.keyboardOffset
          })}
    />
  )
}

/** How long the end takes to a step of the composer band, and the most one is. */
const STEP_MS = 180
const STEP_MOST = 160

/** Past any history's end: the list goes as far as it can. */
const PAST_THE_END = 1e6

/** The scroll view's inset already holds the composer and the keyboard. */
const noEndPadding = (): number => 0

/**
 * The composer floats over the end of the history. Its measured height plus
 * the clearance below it is the list's end inset; the keyboard adds only what
 * it covers beyond that clearance (`keyboardOffset`).
 *
 * Android resizes the window for the keyboard unless keyboard-controller is
 * enabled, and every other screen relies on that resize, so the controller
 * is enabled only while a conversation shows without an overlay scene.
 */
export function useChatHistoryKeyboard(
  options: ChatHistoryKeyboardOptions
): ChatHistoryKeyboard {
  const composerRef = useRef<React.ComponentRef<typeof View>>(null)
  const listRef = useRef<{
    reportContentInset: (inset?: object | null) => void
  } | null>(null)
  const { contentInsetEndAdjustment, onComposerLayout } =
    useKeyboardChatComposerInset(listRef, composerRef, 0)
  const clearance = useSharedValue(options.closedClearance)
  useEffect(() => {
    clearance.value = options.closedClearance
  }, [clearance, options.closedClearance])
  const onKeyboardReturnSettled = options.onKeyboardReturnSettled
  useEffect(() => {
    if (
      Platform.OS !== 'android' ||
      options.attachmentHandoff !== true ||
      onKeyboardReturnSettled == null
    )
      return
    let frame: number | undefined
    const ended = KeyboardEvents.addListener('keyboardDidShow', () => {
      // The controller emits this notification immediately before dispatching
      // the final keyboard frame to the list. Keep its scroll frozen for both.
      if (frame != null) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(onKeyboardReturnSettled)
    })
    return () => {
      ended.remove()
      if (frame != null) cancelAnimationFrame(frame)
    }
  }, [options.attachmentHandoff, onKeyboardReturnSettled])
  const heldInset = useSharedValue<number | null>(null)
  const holdingInset = useRef(false)
  useLayoutEffect(() => {
    if (options.attachmentHandoff !== true) {
      holdingInset.current = false
      heldInset.value = null
    }
  }, [options.attachmentHandoff, heldInset])
  // Each step of the band's height comes through JS, and the first of them
  // late, with the render that made it: the end goes to each on the UI thread.
  const reduced = useMotionPreference(true)
  const band = useSharedValue<number | null>(null)
  const last = useRef<number | undefined>(undefined)
  const endInset = useDerivedValue(
    () =>
      heldInset.value ??
      (band.value ?? contentInsetEndAdjustment.value) + clearance.value
  )
  const scrollTarget = useRef<ChatHistoryHandle | null>(null)
  const { freeze, scrollMessageToEnd } = useKeyboardScrollToEnd({
    listRef: {
      get current() {
        const target = scrollTarget.current
        return target == null
          ? null
          : {
              scrollToEnd: async (params?: { animated?: boolean }) => {
                target.scrollToEnd(params)
              }
            }
      }
    }
  })
  // The room of a sent draft, as tall as the band was, and whether the list is
  // to take a change of its inset without scrolling by it.
  const roomHeld = useRef<number | undefined>(undefined)
  const quietly = useSharedValue(false)
  // Whether the list is held at its end: it scrolls by no step of its inset
  // then, only as far as it goes, in each frame.
  const holds = useSharedValue(false)
  const held = useAnimatedRef<View>()
  const frames = useFrameCallback(() => {
    'worklet'
    if (holds.value) scrollTo(held, 0, PAST_THE_END, false)
  }, false)
  const freezeInset = useDerivedValue(
    () =>
      heldInset.value != null || freeze.value || quietly.value || holds.value
  )
  useKeyboardControllerOwner(options.active)
  return {
    composerRef,
    holdKeyboardInset: () => {
      holdingInset.current = true
      heldInset.value = contentInsetEndAdjustment.value + clearance.value
    },
    onComposerLayout: event => {
      // The drawer replaces the keyboard inset already held by the scroll view.
      if (holdingInset.current) return
      const { height } = event.nativeEvent.layout
      const from = last.current
      last.current = height
      // The drawer's own height takes the keyboard's place, at once.
      const steps =
        !reduced && from != null && Math.abs(height - from) <= STEP_MOST
      if (height === from) return
      say('band', height)
      if (roomHeld.current != null && height <= roomHeld.current) {
        onComposerLayout(event)
        return
      }
      roomHeld.current = undefined
      band.value = steps ? withTiming(height, eased(STEP_MS)) : height
      onComposerLayout(event)
    },
    holdRoom: () => {
      if (!reduced && !holdingInset.current) roomHeld.current ??= last.current
    },
    giveUpRoom: () => {
      const to = last.current
      if (roomHeld.current == null || to == null) return
      roomHeld.current = undefined
      scheduleOnUI(() => {
        'worklet'
        quietly.value = true
        requestAnimationFrame(() => {
          band.value = to
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              quietly.value = false
            })
          })
        })
      })
    },
    holdAtEnd: list => {
      if (Platform.OS !== 'android' || holdingInset.current) return
      held(list)
      holds.value = true
      frames.setActive(true)
    },
    letGoOfEnd: () => {
      if (!frames.isActive) return
      holds.value = false
      frames.setActive(false)
    },
    listProps: {
      // Read only by the scroll view's worklets.
      contentInsetEndAdjustment: endInset,
      freeze: freezeInset,
      keyboardOffset: options.keyboardOffset
    } satisfies NativeKeyboardProps,
    managesEndInset: true,
    endPadding: noEndPadding,
    scrollToEnd: (list, animated) => {
      scrollTarget.current = list
      scrollMessageToEnd({ animated, closeKeyboard: false }).catch(
        () => undefined
      )
    }
  }
}

/**
 * The chat history's keyboard coordination for the whole app. Android starts
 * disabled, and a conversation enables it (`useChatHistoryKeyboard`), because
 * an enabled controller stops the window resizing for other screens' fields.
 */
export function ChatKeyboardProvider(props: {
  children: React.ReactNode
}): React.ReactElement {
  return (
    <KeyboardProvider enabled={Platform.OS !== 'android'}>
      {props.children}
    </KeyboardProvider>
  )
}

/** The whole app, with the keyboard coordination its chat history uses. */
export function withChatKeyboard(app: React.ReactElement): React.ReactElement {
  return <ChatKeyboardProvider>{app}</ChatKeyboardProvider>
}
