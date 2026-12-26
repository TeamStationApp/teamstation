import {
  KeyboardAwareLegendList,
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
  type AnimatedRef,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useDerivedValue,
  useScrollOffset,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

// A phone-only module, so it takes the phone's owner by name.
import { useKeyboardControllerOwner } from '../components/keyboardControllerOwner.native'
import type {
  ChatHistoryHandle,
  ChatHistoryKeyboard,
  ChatHistoryKeyboardOptions,
  ChatHistoryListProps
} from './chatHistoryListTypes'
import type { HistoryLift } from './ComposerLift.native'
import {
  FOLLOW_THRESHOLD,
  scrollOf,
  SENT_MS,
  STILL_MS
} from './composerLiftModel'
import { type ComposerRide, NO_TAG, tagOf } from './composerRide.native'
import type { DrawerEnd } from './drawerEnd.native'

export type { ChatHistoryHandle } from './chatHistoryListTypes'

interface NativeKeyboardProps {
  contentInsetEndAdjustment: SharedValue<number>
  freeze: SharedValue<boolean>
  keyboardOffset: number
  /** Android: the list's side of an end that follows the composer's lift. */
  end?: HistoryEnd
  /** iPhone: the list's side of the attachment drawer. */
  drawer?: DrawerEnd
}

interface NativeScroll {
  getNativeScrollRef?: () => React.ComponentRef<typeof View> | null
  scrollTo: (options: { x?: number; y?: number; animated?: boolean }) => void
  scrollToEnd: (options?: { animated?: boolean }) => void
  getInnerViewRef?: () => unknown
}

/** Further down than any history goes, and still a distance Android can hold. */
const PAST_ANY_END = 10_000_000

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
  const keys = props.keyboard as NativeKeyboardProps | undefined
  const end = keys?.end
  const drawer = keys?.drawer
  useLayoutEffect(() => {
    if (end == null) return
    end.mounted()
    end.view(scroll())
    end.tag.value = tagOf(scroll())
  }, [end])
  useLayoutEffect(() => {
    if (drawer == null) return
    drawer.mounted()
    drawer.view(scroll())
  }, [drawer])
  const read = end ?? drawer
  const sent = useRef(read?.sent)
  sent.current = read?.sent
  useScrollOffset(read?.view ?? null, read?.offset)
  const opened = useRef(read?.opened)
  opened.current = read?.opened
  const jump = useRef(read?.jump)
  jump.current = read?.jump
  const placed = useRef(drawer?.placed)
  placed.current = drawer?.placed
  useImperativeHandle(
    props.listRef,
    (): ChatHistoryHandle => ({
      scrollTo: options => {
        scroll()?.scrollTo({ x: 0, y: options.y, animated: options.animated })
        placed.current?.()
      },
      // Legend List keeps the end target it opened with and scrolls back to
      // it on data changes until a scroll of its own supersedes it. The end
      // target prop stays set: Legend moves the scroll view to the top when
      // that prop changes on a mounted list.
      scrollToJump: async options => {
        const over = jump.current?.()
        await list.current
          ?.scrollToOffset({ offset: options.y, animated: options.animated })
          .catch(() => undefined)
        over?.()
      },
      scrollToEnd: options => {
        const animated = options?.animated === true
        // An animated one takes the list for as long as it runs.
        if (animated) sent.current?.(true)
        list.current?.scrollToEnd(options).catch(() => undefined)
        if (!animated) sent.current?.(false)
      },
      scrollToLatest: async () => {
        // By an offset, which Legend bounds by the end there is as it scrolls:
        // to its own end it scrolls again, at once, where it did not reach it,
        // also where a finger cut it short.
        await list.current
          ?.scrollToOffset({ offset: PAST_ANY_END, animated: true })
          .catch(() => undefined)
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
    keyboard: _keyboard,
    ...rest
  } = props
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
      // The list is about to show. One that opened where its first guess was
      // sends no scroll event for it.
      onLoad={() => {
        const at = list.current?.getState().scroll
        if (at != null) opened.current?.(at)
      }}
      keyboardLiftBehavior="whenAtEnd"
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
      {...(drawer == null ? {} : drawerEvents(props, drawer))}
      {...(end == null ? {} : readerEvents(props, end))}
    />
  )
}

/** The list's sizes, told to its end before the screen's handlers. */
function sizeEvents<T>(
  props: ChatHistoryListProps<T>,
  end: Pick<HistoryEnd, 'content' | 'viewport'>
): Pick<ChatHistoryListProps<T>, 'onContentSizeChange' | 'onLayout'> {
  return {
    onContentSizeChange: (width, height) => {
      end.content.value = height
      props.onContentSizeChange(width, height)
    },
    onLayout: event => {
      end.viewport.value = event.nativeEvent.layout.height
      props.onLayout(event)
    }
  }
}

/** What an iPhone's list tells its side of the drawer. */
function drawerEvents<T>(
  props: ChatHistoryListProps<T>,
  drawer: DrawerEnd
): Pick<
  ChatHistoryListProps<T>,
  'onContentSizeChange' | 'onLayout' | 'onScrollBeginDrag' | 'onScrollEndDrag'
> {
  return {
    ...sizeEvents(props, drawer),
    onScrollBeginDrag: event => {
      drawer.dragged()
      props.onScrollBeginDrag(event)
    },
    onScrollEndDrag: event => {
      drawer.letGo(event.nativeEvent.targetContentOffset?.y)
      props.onScrollEndDrag(event)
    }
  }
}

/** The reader's own events, told to the end before the screen's handlers. */
function readerEvents<T>(
  props: ChatHistoryListProps<T>,
  end: HistoryEnd
): Pick<
  ChatHistoryListProps<T>,
  | 'onContentSizeChange'
  | 'onLayout'
  | 'onMomentumScrollEnd'
  | 'onScrollBeginDrag'
  | 'onScrollEndDrag'
  | 'onTouchEnd'
> {
  return {
    ...sizeEvents(props, end),
    onScrollBeginDrag: event => {
      end.dragged()
      props.onScrollBeginDrag(event)
    },
    onScrollEndDrag: event => {
      end.letGo()
      props.onScrollEndDrag(event)
    },
    onMomentumScrollEnd: event => {
      end.rested()
      props.onMomentumScrollEnd(event)
    },
    onTouchEnd: () => {
      end.settled()
      props.onTouchEnd?.()
    }
  }
}

/** What the list tells the end that follows the composer's lift. */
interface HistoryEnd {
  /** The list's native scroll view, and its tag. */
  view: AnimatedRef<any>
  tag: SharedValue<number>
  offset: SharedValue<number>
  content: SharedValue<number>
  viewport: SharedValue<number>
  /** The reader began a drag. */
  dragged: () => void
  /** The finger left the list; its momentum is still the reader's. */
  letGo: () => void
  /** A momentum is over: the reader's, or that of a scroll a drag cut short. */
  rested: () => void
  /** The finger is off the glass, and stopped any momentum. */
  settled: () => void
  /** The screen sent the reader to the end. */
  sent: (animated: boolean) => void
  /** A list is there, the first or one that takes an earlier one's place. */
  mounted: () => void
  /** Where the list opened, which it need not report as a scroll. */
  opened: (offset: number) => void
  /**
   * The screen is about to take the reader to a place of its own; the result
   * says that this scroll is over, or replaced by a newer one.
   */
  jump: () => () => void
}

/** Everything the end's place depends on, read together in one frame. */
interface EndFrame {
  end: number
  running: boolean
  peak: number
  opened: number
  content: number
  viewport: number
  /** The end is taking a new place that no row is to follow. */
  quietly: boolean
}

interface EndValues {
  view: AnimatedRef<any>
  tag: SharedValue<number>
  offset: SharedValue<number>
  /** The offset the list opened at, read until its first scroll event. */
  openedAt: SharedValue<number>
  /** The end inset the list has. */
  inset: SharedValue<number>
  /** The room under the last row on screen, less than that under a finger. */
  room: SharedValue<number>
  frame: SharedValue<EndFrame | null>
  /** How far from the end a followed reader stays; null follows nobody. */
  distance: SharedValue<number | null>
  drag: SharedValue<'none' | 'finger' | 'momentum'>
  dragSince: SharedValue<number>
  lastScroll: SharedValue<number>
  /** When the screen last sent the reader to the end. */
  sentAt: SharedValue<number>
  /** The Go to latest scroll now running, or 0. */
  latest: SharedValue<number>
  /** The jump now running, or 0. */
  jumping: SharedValue<number>
}

/** The history's end on Android, all of it on the UI thread. */
function endWorklets(
  values: EndValues,
  ride: ComposerRide | undefined
): {
  step: (now: EndFrame) => void
  dragged: () => void
  letGo: () => void
  rested: () => void
  settled: () => void
  sent: () => void
  mounted: () => void
  beginLatest: (id: number) => void
  endLatest: (id: number) => void
  beginJump: (id: number) => void
  endJump: (id: number) => void
} {
  const rideScroll = ride?.scroll
  const {
    view,
    tag,
    offset,
    openedAt,
    inset,
    room,
    frame,
    distance,
    drag,
    dragSince,
    lastScroll,
    sentAt,
    latest,
    jumping
  } = values

  const offsetNow = (): number => {
    'worklet'
    return lastScroll.value === 0 ? openedAt.value : offset.value
  }

  /**
   * The room under the last row, on screen with the frame's own scroll. The
   * list itself works its rows out again for each inset it is given, so it is
   * told of `most` instead where the room can be placed without it.
   */
  const setInset = (next: number, most = next): void => {
    'worklet'
    if (next === room.value && most === inset.value) return
    room.value = next
    const placed = rideScroll?.(tag.value, next, -1) === true
    inset.value = placed ? most : next
  }

  /** A reader near enough to the end to be kept where they are from it. */
  const record = (at: EndFrame): void => {
    'worklet'
    // Sent to the end just now, by a scroll that may not have been heard yet.
    const away =
      Date.now() - sentAt.value < SENT_MS
        ? 0
        : Math.max(0, at.content - at.viewport + at.end - offsetNow())
    distance.value =
      at.content > 0 && at.viewport > 0 && away <= FOLLOW_THRESHOLD
        ? away
        : null
  }

  /**
   * The list's own scroll is on its way: to the end, or for a jump. It aims at
   * where the end was as it began, and goes no further than there is room.
   */
  const isScrolling = (): boolean => {
    'worklet'
    return latest.value !== 0 || jumping.value !== 0
  }

  const place = (): void => {
    'worklet'
    const now = frame.value
    if (now == null || now.content <= 0 || now.viewport <= 0) return
    // A jump is the list's own from start to end.
    if (jumping.value !== 0) return
    if ((view as () => unknown)() == null) return
    const followed = latest.value === 0 ? distance.value : null
    const target = scrollOf({ ...now, distance: followed ?? 0 })
    // Anyone else is only brought back from past the end: the native view
    // keeps its offset when its padding shrinks.
    if (followed == null && offsetNow() <= target + 0.5) return
    if (rideScroll?.(tag.value, room.value, target) !== true)
      scrollTo(view, 0, target, false)
  }

  /** Once more, when the new range and the list's own scroll are native. */
  const placeAgain = (): void => {
    'worklet'
    requestAnimationFrame(() => {
      'worklet'
      if (distance.value == null) return
      place()
      if (frame.value?.running !== true) distance.value = null
    })
  }

  const step = (now: EndFrame): void => {
    'worklet'
    const before = frame.value
    frame.value = now
    if (before == null) {
      setInset(now.end)
      return
    }
    if (
      now.opened !== before.opened &&
      drag.value === 'finger' &&
      Date.now() - Math.max(lastScroll.value, dragSince.value) >= STILL_MS
    ) {
      drag.value = 'none'
      record(before)
    }
    const moved = now.end !== before.end
    const began = now.running && !before.running
    const ended = !now.running && before.running
    if (
      drag.value === 'none' &&
      jumping.value === 0 &&
      distance.value == null &&
      !now.quietly &&
      (began || (moved && !now.running && !ended))
    )
      record(before)
    // The room for a motion is there from its start, and the list hears of its
    // inset at the ends of one. Only a finger and the list's own scroll, which
    // go as far as there is room, have it end with the composer on each frame.
    const most = now.running
      ? Math.max(now.end, now.peak, began ? before.end : inset.value)
      : now.end
    const moving = drag.value !== 'none' || isScrolling()
    setInset(moving ? now.end : most, most)
    if (!now.running && !ended && !moved) return
    place()
    if (!now.running || now.content !== before.content) placeAgain()
  }

  const dragged = (): void => {
    'worklet'
    drag.value = 'finger'
    dragSince.value = Date.now()
    distance.value = null
    latest.value = 0
    jumping.value = 0
    sentAt.value = 0
    if (frame.value != null) setInset(frame.value.end, inset.value)
  }

  const letGo = (): void => {
    'worklet'
    if (drag.value === 'finger') drag.value = 'momentum'
  }

  const settled = (): void => {
    'worklet'
    if (drag.value === 'none') return
    drag.value = 'none'
    const now = frame.value
    if (now?.running !== true) return
    record(now)
    setInset(Math.max(now.end, now.peak))
    place()
  }

  /**
   * Android tells of a drag and then stops the scroll that was running, whose
   * momentum ends with that: the finger is still on the list.
   */
  const rested = (): void => {
    'worklet'
    if (drag.value === 'momentum') settled()
  }

  /** What was read of an earlier list says nothing of this one. */
  const mounted = (): void => {
    'worklet'
    lastScroll.value = 0
    openedAt.value = 0
    distance.value = null
    drag.value = 'none'
    latest.value = 0
    jumping.value = 0
    sentAt.value = 0
  }

  const sent = (): void => {
    'worklet'
    if (drag.value !== 'none') return
    jumping.value = 0
    sentAt.value = Date.now()
    if (frame.value?.running !== true) return
    distance.value = 0
    place()
    placeAgain()
  }

  const beginLatest = (id: number): void => {
    'worklet'
    latest.value = id
    jumping.value = 0
    drag.value = 'none'
    distance.value = null
    if (frame.value != null) setInset(frame.value.end, inset.value)
  }

  const endLatest = (id: number): void => {
    'worklet'
    if (latest.value !== id) return
    latest.value = 0
    distance.value = 0
    place()
    placeAgain()
  }

  /** The reader leaves the end on purpose: no motion keeps them there. */
  const beginJump = (id: number): void => {
    'worklet'
    jumping.value = id
    latest.value = 0
    drag.value = 'none'
    distance.value = null
    sentAt.value = 0
    if (frame.value != null) setInset(frame.value.end, inset.value)
  }

  const endJump = (id: number): void => {
    'worklet'
    // The jump's last scroll is heard of a frame after it.
    requestAnimationFrame(() => {
      'worklet'
      if (jumping.value !== id) return
      jumping.value = 0
      const now = frame.value
      if (now?.running === true) record(now)
      place()
    })
  }

  return {
    step,
    dragged,
    letGo,
    rested,
    settled,
    sent,
    mounted,
    beginLatest,
    endLatest,
    beginJump,
    endJump
  }
}

/**
 * On Android the history ends where the composer's lift says, in the same
 * frame: this owns the list's end inset and, for a reader at the end, its
 * scroll. Without a lift (iPhone: see `useDrawerEnd`) it does nothing.
 */
function useLiftedEnd(
  lift: HistoryLift | undefined,
  closedClearance: number
): {
  inset: SharedValue<number>
  list: HistoryEnd | undefined
  toLatest: (list: ChatHistoryHandle | null) => void
} {
  const values: EndValues = {
    view: useAnimatedRef<any>(),
    tag: useSharedValue(NO_TAG),
    offset: useSharedValue(0),
    openedAt: useSharedValue(0),
    inset: useSharedValue(closedClearance),
    room: useSharedValue(closedClearance),
    frame: useSharedValue<EndFrame | null>(null),
    distance: useSharedValue<number | null>(null),
    drag: useSharedValue<'none' | 'finger' | 'momentum'>('none'),
    dragSince: useSharedValue(0),
    lastScroll: useSharedValue(0),
    sentAt: useSharedValue(0),
    latest: useSharedValue(0),
    jumping: useSharedValue(0)
  }
  const { offset, openedAt, inset, lastScroll } = values
  const content = useSharedValue(0)
  const viewport = useSharedValue(0)
  const jumps = useRef(0)
  const [ui] = useState(() => {
    const worklets = endWorklets(values, lift?.ride)
    const list: HistoryEnd = {
      view: values.view,
      tag: values.tag,
      offset,
      content,
      viewport,
      dragged: () => {
        scheduleOnUI(worklets.dragged)
      },
      letGo: () => {
        scheduleOnUI(worklets.letGo)
      },
      rested: () => {
        scheduleOnUI(worklets.rested)
      },
      settled: () => {
        scheduleOnUI(worklets.settled)
      },
      sent: () => {
        scheduleOnUI(worklets.sent)
      },
      mounted: () => {
        scheduleOnUI(worklets.mounted)
      },
      opened: at => {
        openedAt.value = at
      },
      jump: () => {
        const id = ++jumps.current
        scheduleOnUI(worklets.beginJump, id)
        return () => {
          scheduleOnUI(worklets.endJump, id)
        }
      }
    }
    const toLatest = (handle: ChatHistoryHandle | null): void => {
      const id = ++jumps.current
      scheduleOnUI(worklets.beginLatest, id)
      const over = (): void => {
        scheduleOnUI(worklets.endLatest, id)
      }
      Promise.resolve(handle?.scrollToLatest?.()).then(over, over)
    }
    return { step: worklets.step, list, toLatest }
  })
  const { step } = ui
  const end = lift?.end
  const running = lift?.running
  const peak = lift?.peak
  const opened = lift?.opened
  const quietly = lift?.quietly
  useAnimatedReaction(
    (): EndFrame | null =>
      end == null ||
      running == null ||
      peak == null ||
      opened == null ||
      quietly == null
        ? null
        : {
            end: end.value,
            running: running.value,
            peak: peak.value,
            opened: opened.value,
            content: content.value,
            viewport: viewport.value,
            quietly: quietly.value
          },
    now => {
      if (now != null) step(now)
    }
  )
  useAnimatedReaction(
    () => offset.value,
    (now, before) => {
      if (before != null && now !== before) lastScroll.value = Date.now()
    }
  )
  return {
    inset,
    list: lift == null ? undefined : ui.list,
    toLatest: ui.toLatest
  }
}

/** The scroll view's inset already holds the composer and the keyboard. */
const noEndPadding = (): number => 0

/**
 * The composer floats over the end of the history, and the list's end inset is
 * the room it takes there: on Android all of it, keyboard and drawer included
 * (`useLiftedEnd`), on iPhone all but the keyboard (`useDrawerEnd`), for which
 * the library adds what it covers beyond the clearance (`keyboardOffset`).
 *
 * Android's window does not shrink for the keyboard, and the page layouts
 * make their own room for it (`usePageKeyboard`), so keyboard-controller,
 * which changes how the window treats the keyboard, is enabled only while a
 * conversation shows without an overlay scene.
 */
export function useChatHistoryKeyboard(
  options: ChatHistoryKeyboardOptions
): ChatHistoryKeyboard {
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
  // The drawer takes the keyboard's place: the list keeps the room it has.
  const held = useSharedValue(false)
  useLayoutEffect(() => {
    if (options.attachmentHandoff !== true) held.value = false
  }, [options.attachmentHandoff, held])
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
  useKeyboardControllerOwner(options.active)
  const given = options.lift as HistoryLift | undefined
  const drawer = given?.drawer
  const drawerFreeze = useDerivedValue(
    () =>
      held.value ||
      freeze.value ||
      drawer?.frozen.value === true ||
      given?.quietly.value === true
  )
  const lift = drawer == null ? given : undefined
  const {
    inset,
    list: end,
    toLatest
  } = useLiftedEnd(lift, options.closedClearance)
  // The library then writes neither padding nor scroll of its own.
  const frozen = useSharedValue(true)
  return {
    holdKeyboardInset: () => {
      if (end == null) held.value = true
    },
    holdRoom: given?.holdRoom,
    giveUpRoom: given?.giveUpRoom,
    listProps: {
      // Read only by the scroll view's worklets.
      contentInsetEndAdjustment: drawer?.inset ?? inset,
      freeze: end == null ? drawerFreeze : frozen,
      keyboardOffset: options.keyboardOffset,
      end,
      drawer
    } satisfies NativeKeyboardProps,
    managesEndInset: true,
    endPadding: noEndPadding,
    scrollToEnd: (list, animated) => {
      if (end != null) {
        toLatest(list)
        return
      }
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
 * an enabled controller changes how the window treats the keyboard for every
 * screen, and the page layouts make room for it themselves.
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
