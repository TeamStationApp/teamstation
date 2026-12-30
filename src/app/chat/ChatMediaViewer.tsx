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
  ActivityIndicator,
  AppState,
  Image,
  Keyboard,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  ReduceMotion,
  scrollTo,
  type SharedValue,
  useAnimatedProps,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import type { AttachmentRef } from '../../common/chatContent'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { GlassView } from '../components/GlassView'
import { useBackOverride } from '../components/headerSlot'
import { PlayDisc } from '../components/PlayDisc'
import { afterDrawn } from '../components/presenceMotion'
import { type SuccessNotice, SuccessToast } from '../components/SuccessToast'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { useHardwareBack } from '../hooks/useHardwareBack'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, sprintf } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { type ChatFileOps, useVideoPoster } from './AttachmentView'
import { ChatCrossfade } from './ChatCrossfade'
import {
  ChatGlass,
  ChatGlassButton,
  GLASS_BUTTON_SIDE,
  GlassLayer
} from './ChatGlassButton'
import { type ChatHold, holdShows } from './chatHold'
import type { ChatBounds } from './chatInteractionModel'
import { ChatMessageText } from './ChatMessageText'
import { isMedia, sentLabel } from './chatModel'
import { eased } from './chatMotion'
import { ChatOverlayPortal } from './ChatOverlayHost'
import type { MediaSharing } from './chatPhotos'
import * as platformSharing from './chatPhotos'
import { ChatScale } from './ChatScale'
import { watchReducedTransparency } from './chatTransparency'
import { ChatVideo } from './ChatVideo'
import { primeChatVideo } from './chatVideoPrime'
import type { ChatPlayer } from './chatVideoProps'
import {
  bindPageTouches,
  bindViewerKeys,
  focusView,
  isFinePointer
} from './chatWebInteractions'
import type { MessageView } from './engine/apply'
import { HeldContent, useMayHandOver } from './HeldContent'
import { fitted, mediaAspect, viewerRoom } from './mediaTileLayout'
import { isPhoto, openedMediaOf } from './openedMedia'
import type { ChatScreenEngine } from './screenEngine'
import {
  type GripContext,
  type PhotoGrip,
  type PhotoRest,
  useViewerGestures
} from './useViewerGestures'
import { useViewerMedia } from './useViewerMedia'
import { dragged, sharpScale, shrunk } from './viewerGestureModel'

type HostView = React.ComponentRef<typeof View>

/** How long the opening waits for its picture before it opens without it. */
export const PICTURE_WAIT_MS = 200
const OPEN_MS = 280
const CLOSE_MS = 200
/** Back, the title, the words and Share come this long after the photo starts. */
const CHROME_AFTER_MS = 120
const CHROME_GOES_MS = 100
/** The whole page's fade, with Reduce Motion on. */
const PLAIN_MS = 150
/** How long a close waits for a keyboard that is still leaving. */
const KEYBOARD_MS = 300
/** The size a page fades to when it has no tile to go back to. */
const AWAY = 0.96
/** What a phone's player needs for its controls. */
const LEAST_PLAYER = { width: 240, height: 180 }
/** At each side of the title in its pill, in rem. */
const TITLE_PADDING = 1.375
/** The mark over a video that no tile's size gives. */
const DISC = 56

export type ViewerEngine = Pick<
  ChatScreenEngine,
  | 'openAttachment'
  | 'openPoster'
  | 'blockRevision'
  | 'localPoster'
  | 'rememberLocalPoster'
>

export interface ChatMediaViewerProps {
  /** The message as it is now, or as it last was once it has gone. */
  message: MessageView
  /** The photo or video that was tapped. */
  attachmentId: string
  /** On the web, the element that the tap on a video made. */
  element?: HTMLVideoElement
  /**
   * It leaves: back to the tile of what is on show, or by a fade where its
   * message may not be drawn any more.
   */
  closing?: 'return' | 'fade'
  /** The person closes it. */
  onClose: () => void
  /** Its exit has played. */
  onClosed: (attachmentId: string) => void
  engine: ViewerEngine
  files: ChatFileOps
  /** The platform's own, unless a test gives another. */
  sharing?: MediaSharing
  hold: ChatHold
  /** The number of the view the message came in. */
  from: number | undefined
  /** Where the tile of a photo or video is on the screen, if it can be seen. */
  measure: (
    attachmentId: string,
    accept: (bounds: ChatBounds | undefined) => void
  ) => () => void
  /**
   * The photo or video that has left its tile, which stands empty meanwhile;
   * none once it is about to be back.
   */
  onAway?: (attachmentId: string | undefined) => void
  onOpenLink?: (address: string) => void
  /** What went wrong meanwhile, for its own notice. */
  notice?: SuccessNotice
  /** A video goes into the platform's own full screen, or leaves it. */
  onFullscreen?: (full: boolean) => void
  /**
   * Its screen has gone, and only the player's own full screen is still to
   * close: nothing of it is drawn.
   */
  gone?: boolean
}

/**
 * A message's photos and videos, one at a time over the whole app: the photo
 * grows from its tile until all of it shows, under who sent it and when, and
 * over the message's words. The conversation owns it, and goes on underneath
 * as it was.
 */
export function ChatMediaViewer(
  props: ChatMediaViewerProps
): React.ReactElement {
  const latest = useRef(props)
  latest.current = props
  const back = useCallback(() => {
    if (latest.current.closing == null) latest.current.onClose()
  }, [])
  useBackOverride(true, back)
  const full = useRef(false)
  // Android's full screen of a player is a window of its own, which goes only
  // once the player has closed it.
  const lingers = useCallback(
    (drop: () => void): React.ReactNode =>
      Platform.OS !== 'android' || !full.current ? undefined : (
        <Viewer
          {...latest.current}
          gone
          closing="fade"
          onClose={nothing}
          onClosed={nothing}
          onFullscreen={now => {
            if (!now) drop()
          }}
        />
      ),
    []
  )
  return (
    <ChatOverlayPortal lingers={lingers}>
      <Viewer
        {...props}
        onClose={back}
        onFullscreen={now => {
          full.current = now
        }}
      />
    </ChatOverlayPortal>
  )
}

const nothing = (): void => {}

/** Runs once this many frames have been drawn. */
function afterFrames(count: number, run: () => void): void {
  if (count === 0) run()
  else
    requestAnimationFrame(() => {
      afterFrames(count - 1, run)
    })
}

/** Where a tile is: its centre and its side. */
interface TilePlace {
  x: number
  y: number
  side: number
}

/** What the whole viewer moves by, on the UI thread. */
interface ViewerMotion {
  /** 0 at the tile, 1 in its own place. */
  open: SharedValue<number>
  tile: SharedValue<TilePlace | null>
  /** The page behind the photo, before a swipe fades it. */
  page: SharedValue<number>
  /** What stands on the page. */
  chrome: SharedValue<number>
  /** The photo or video, unseen until it has something to show. */
  media: SharedValue<number>
  /** Its size as it leaves with no tile to go to. */
  away: SharedValue<number>
}

function Viewer(props: ChatMediaViewerProps): React.ReactElement {
  const { message, closing, engine, files, hold, from } = props
  const { canShareMedia, shareMedia, shareClosed, allowCopy }: MediaSharing =
    props.sharing ?? platformSharing
  const theme = useTheme()
  const styles = getStyles(theme)
  const window = useWindowDimensions()
  const insets = useInsets()
  const breakpoint = useBreakpoint()
  const margin = theme.rem(edgeMarginRem(theme, breakpoint))
  const reduced = useMotionPreference(true)
  const [touch] = useState(() => !isFinePointer())
  const [solidGlass, setSolidGlass] = useState(false)
  useEffect(() => watchReducedTransparency(setSolidGlass), [])
  const layer = solidGlass ? 'whole' : 'part'
  const items = useMemo(
    () => message.attachments.filter(isMedia),
    [message.attachments]
  )
  const latest = useRef(props)
  latest.current = props
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const doubt = useSyncExternalStore(hold.subscribe, hold.current, hold.current)
  const shows = holdShows(doubt, from)

  // --- Pages ------------------------------------------------------------
  const [first] = useState(() =>
    Math.max(
      0,
      items.findIndex(item => item.id === props.attachmentId)
    )
  )
  const [current, setCurrent] = useState(first)
  const item: AttachmentRef | undefined =
    items[Math.min(current, items.length - 1)]
  const shownNow = useRef(item)
  shownNow.current = item

  // --- Motion -----------------------------------------------------------
  const motion: ViewerMotion = {
    open: useSharedValue(0),
    tile: useSharedValue<TilePlace | null>(null),
    page: useSharedValue(0),
    chrome: useSharedValue(1),
    media: useSharedValue(0),
    away: useSharedValue(1)
  }
  const grip: PhotoGrip = {
    zoom: useSharedValue(1),
    panX: useSharedValue(0),
    panY: useSharedValue(0),
    aim: useSharedValue(1),
    dragX: useSharedValue(0),
    dragY: useSharedValue(0),
    seen: useSharedValue(1),
    paging: useSharedValue(true),
    start: useSharedValue<PhotoGrip['start']['value']>({
      zoom: 1,
      centre: { x: 0, y: 0 },
      focal: { x: 0, y: 0 },
      pinching: false
    })
  }
  const [zoom, setZoom] = useState(1)
  // Waiting for its picture, it draws nothing and has moved nothing.
  const [stage, setStage] = useState<'waits' | 'opens' | 'open'>('waits')
  const [chrome, setChrome] = useState(false)
  const pageHeight = window.height
  const { page, open, tile, media, away } = motion
  const { dragY } = grip
  const fades = useAnimatedStyle(
    () => ({ opacity: page.value * (1 - dragged(dragY.value, pageHeight)) }),
    [pageHeight]
  )
  const chromeOpacity = motion.chrome
  const chromeFades = useAnimatedStyle(
    () => ({
      opacity: chromeOpacity.value * (1 - dragged(dragY.value, pageHeight))
    }),
    [pageHeight]
  )

  // --- Opening ----------------------------------------------------------
  const backButton = useRef<HostView>(null)
  const surface = useRef<HostView>(null)
  const [disc, setDisc] = useState(DISC)
  const toTile = useCallback(
    (bounds: ChatBounds | undefined): void => {
      if (bounds != null)
        setDisc(Math.round(Math.min(bounds.width, bounds.height) * 0.4))
      tile.value =
        bounds == null
          ? null
          : {
              x: bounds.x + bounds.width / 2,
              y: bounds.y + bounds.height / 2,
              side: Math.min(bounds.width, bounds.height)
            }
    },
    [tile]
  )
  const begun = useRef(false)
  const opened = useCallback((): void => {
    if (live.current) setStage('open')
  }, [])
  /** The picture is there, or has been waited for long enough. */
  const begin = useCallback((): void => {
    if (begun.current || latest.current.closing != null) return
    begun.current = true
    // Whatever moved the tile meanwhile, it starts from where that is now.
    latest.current.measure(latest.current.attachmentId, bounds => {
      if (!live.current || latest.current.closing != null) {
        begun.current = false
        return
      }
      toTile(bounds)
      const plain = reduced || bounds == null
      setStage('opens')
      Keyboard.dismiss()
      afterDrawn(
        () => {
          'worklet'
          return true
        },
        () => {
          'worklet'
          media.value = 1
          if (plain) {
            open.value = 1
            media.value = 0
            media.value = withTiming(1, eased(PLAIN_MS))
            page.value = withTiming(1, eased(PLAIN_MS), done => {
              if (done === true) scheduleOnRN(opened)
            })
            return
          }
          page.value = withTiming(1, eased(OPEN_MS))
          open.value = withTiming(1, eased(OPEN_MS), done => {
            if (done === true) scheduleOnRN(opened)
          })
        }
      )
    })
  }, [toTile, reduced, media, open, page, opened])
  useEffect(() => {
    const timer = setTimeout(begin, PICTURE_WAIT_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [begin])
  const waits = stage === 'waits'
  useEffect(() => {
    if (waits) return
    const timer = setTimeout(
      () => {
        setChrome(true)
      },
      reduced ? 0 : CHROME_AFTER_MS
    )
    return () => {
      clearTimeout(timer)
    }
  }, [waits, reduced])
  useEffect(() => {
    if (chrome) focusView(backButton.current)
  }, [chrome])
  // By then it has left its tile. A fade leaves it for good.
  const shownId = item?.id
  const empties = chrome && !reduced && closing !== 'fade'
  useEffect(() => {
    if (!empties) return
    latest.current.onAway?.(shownId)
    return () => {
      latest.current.onAway?.(undefined)
    }
  }, [empties, shownId])

  // --- Closing ----------------------------------------------------------
  const keyboardUp = useRef(Keyboard.isVisible())
  const keyboardGone = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    const listening = Keyboard.addListener('keyboardDidHide', () => {
      keyboardUp.current = false
      keyboardGone.current?.()
    })
    return () => {
      listening.remove()
    }
  }, [])
  const leaves = closing != null
  useEffect(() => {
    if (closing == null) return
    let over = false
    const done = (): void => {
      if (over) return
      over = true
      // Its tile shows it again under it, and only then does it go.
      latest.current.onAway?.(undefined)
      afterFrames(2, () => {
        if (!live.current) return
        latest.current.onClosed(
          shownNow.current?.id ?? latest.current.attachmentId
        )
      })
    }
    if (!begun.current || stage === 'waits') {
      done()
      return
    }
    const fade = (duration: number): void => {
      latest.current.onAway?.(undefined)
      cancelAnimation(open)
      if (!reduced && closing === 'return')
        away.value = withTiming(AWAY, eased(duration))
      media.value = withTiming(0, eased(duration))
      page.value = withTiming(0, eased(duration), finished => {
        if (finished === true) scheduleOnRN(done)
      })
    }
    chromeOpacity.value = withTiming(
      0,
      eased(closing === 'fade' ? CLOSE_MS : reduced ? PLAIN_MS : CHROME_GOES_MS)
    )
    if (closing === 'fade' || reduced) {
      fade(reduced ? PLAIN_MS : CLOSE_MS)
      return
    }
    let cancel: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const measure = (): void => {
      clearTimeout(timer)
      keyboardGone.current = undefined
      if (over || !live.current) return
      const { id } = shownNow.current ?? { id: latest.current.attachmentId }
      cancel = latest.current.measure(id, bounds => {
        if (over || !live.current) return
        if (bounds == null) {
          fade(CLOSE_MS)
          return
        }
        toTile(bounds)
        page.value = withTiming(0, eased(CLOSE_MS))
        open.value = withTiming(0, eased(CLOSE_MS), finished => {
          if (finished === true) scheduleOnRN(done)
        })
      })
    }
    if (keyboardUp.current && Keyboard.isVisible()) {
      keyboardGone.current = measure
      timer = setTimeout(measure, KEYBOARD_MS)
    } else measure()
    return () => {
      over = true
      cancel?.()
      clearTimeout(timer)
    }
  }, [closing])
  const back = useCallback(() => {
    latest.current.onClose()
    return true
  }, [])
  useHardwareBack(true, back)

  // --- Layout -----------------------------------------------------------
  const titleRoom =
    window.width - 2 * (margin + GLASS_BUTTON_SIDE + theme.rem(0.5))
  const [pill, setPill] = useState(0)
  const header = Math.max(GLASS_BUTTON_SIDE, pill)
  const wide = Math.min(window.width - 2 * margin, theme.rem(40))
  const wordsPadding = {
    paddingHorizontal: theme.rem(1.25),
    paddingVertical: theme.rem(0.9375)
  }
  const [words, setWords] = useState(0)
  const lineHeight = theme.rem(1.375) * window.fontScale
  const top = Math.max(insets.top + theme.rem(0.25), theme.rem(0.75))
  const bottom = Math.max(insets.bottom, theme.rem(1))
  const footerGap = theme.rem(1)
  const share = canShareMedia ? GLASS_BUTTON_SIDE : 0
  const body = message.status === 'ok' || leaves ? message.body : ''
  const layout = {
    window,
    top,
    side: Math.max(insets.left, insets.right),
    bottom,
    header,
    line: lineHeight + 2 * wordsPadding.paddingVertical,
    share,
    gap: theme.rem(0.5),
    footerGap
  }
  const { room, bubble } = viewerRoom({
    ...layout,
    words: body === '' ? 0 : words + 2 * wordsPadding.paddingVertical
  })
  // What a photo is laid out for: the most room it can have. The words of an
  // edit then only move it, and it is decoded once.
  const { room: most } = viewerRoom({ ...layout, words: 0 })
  const footerHeight =
    share + (bubble > 0 ? bubble + (share > 0 ? footerGap : 0) : 0)

  // --- The list of pages ------------------------------------------------
  const list = useAnimatedRef<Animated.ScrollView>()
  const width = window.width
  // Not Android's, which goes there again with any later render that sends the
  // list its props, as one that enlarges a photo does: it is scrolled there.
  const [startsAt] = useState(() =>
    Platform.OS === 'android' ? undefined : { x: first * width, y: 0 }
  )
  const listAt = useSharedValue(first * width)
  const pull = useSharedValue(-1)
  const pageNow = useSharedValue(first)
  const turn = useCallback((to: number): void => {
    setCurrent(to)
  }, [])
  const count = items.length
  const onScroll = useAnimatedScrollHandler(
    {
      onScroll: event => {
        const at = event.contentOffset.x
        listAt.value = at
        const to = Math.round(at / width)
        if (Math.abs(at - to * width) > 1 || to === pageNow.value) return
        if (to < 0 || to >= count) return
        pageNow.value = to
        scheduleOnRN(turn, to)
      }
    },
    [width, count]
  )
  useAnimatedReaction(
    () => pull.value,
    (at, before) => {
      if (before == null || at === before || at < 0) return
      scrollTo(list, at, 0, false)
    }
  )
  const settle = useCallback((): void => {
    'worklet'
    const to = pageNow.value * width
    if (Math.abs(listAt.value - to) < 1) return
    if (reduced) {
      scrollTo(list, to, 0, false)
      return
    }
    pull.value = listAt.value
    pull.value = withTiming(to, eased(200))
  }, [width, reduced, list, listAt, pageNow, pull])
  const { paging } = grip
  const listProps = useAnimatedProps(() => ({ scrollEnabled: paging.value }))
  const place = useRef(first)
  place.current = current
  const toPlace = useCallback((): void => {
    const node = list.current as unknown as {
      scrollTo?: (to: { x: number; animated: boolean }) => void
    } | null
    node?.scrollTo?.({ x: place.current * width, animated: false })
  }, [width, list])
  // A window of another width keeps its page.
  const laidWidth = useRef(width)
  useLayoutEffect(() => {
    if (Platform.OS !== 'ios' || laidWidth.current !== width) toPlace()
    laidWidth.current = width
  }, [width, toPlace])
  const paged = useSharedValue(1)
  const pageFades = useAnimatedStyle(() => ({ opacity: paged.value }))
  const jump = useCallback(
    (to: number): void => {
      if (!live.current) return
      list.current?.scrollTo({ x: to * width, animated: false })
      paged.value = withTiming(1, eased(75))
    },
    [list, width, paged]
  )
  const goBy = useCallback(
    (by: 1 | -1): void => {
      const to = place.current + by
      if (latest.current.closing != null || to < 0 || to >= count) return
      if (!reduced) {
        list.current?.scrollTo({ x: to * width, animated: true })
        return
      }
      paged.value = withTiming(0, eased(75), done => {
        if (done === true) scheduleOnRN(jump, to)
      })
    },
    [count, reduced, list, width, paged, jump]
  )
  useEffect(
    () => bindViewerKeys(surface.current, { close: back, page: goBy }),
    [back, goBy]
  )
  const pages = useRef<HostView>(null)
  const enlarged = zoom > 1
  useEffect(() => bindPageTouches(pages.current, enlarged), [enlarged])

  // --- Rest: another page, another window, a hold or a close --------------
  const rests = useCallback((): void => {
    for (const value of [grip.zoom, grip.panX, grip.panY, grip.dragX, dragY])
      cancelAnimation(value)
    grip.zoom.value = 1
    grip.aim.value = 1
    grip.panX.value = 0
    grip.panY.value = 0
    grip.dragX.value = 0
    dragY.value = 0
    grip.seen.value = 1
    grip.paging.value = true
    setZoom(1)
  }, [])
  useLayoutEffect(() => {
    rests()
  }, [current, width, window.height, rests])
  useLayoutEffect(() => {
    if (!shows) rests()
  }, [shows, rests])

  // --- Share ------------------------------------------------------------
  const player = useRef<ChatPlayer>(null)
  const may = useRef<() => boolean>(() => false)
  const [notice, setNotice] = useState<SuccessNotice>()
  const [preparing, setPreparing] = useState(false)
  const shareButton = useRef<HostView>(null)
  // The share under way: dropped, it opens no sheet and says nothing.
  const sharing = useRef<{ stop: AbortController } | undefined>(undefined)
  const sheet = useRef(false)
  const full = useRef(false)
  const drop = useCallback((): void => {
    sharing.current?.stop.abort()
    sharing.current = undefined
    if (live.current) setPreparing(false)
  }, [])
  const ok = message.status === 'ok' && item != null
  useEffect(() => drop, [current, leaves, shows, ok, drop])
  useEffect(() => {
    if (!canShareMedia) return
    const listening = AppState.addEventListener('change', state => {
      if (state === 'background') drop()
    })
    return () => {
      listening.remove()
    }
  }, [drop])
  // The sheet is the system's, and stays; the app's own Copy in it obeys.
  const copies = shows && ok && closing !== 'fade'
  useEffect(() => {
    if (!copies) allowCopy(false)
    else if (sheet.current) allowCopy(true)
  }, [copies])
  useEffect(
    () => () => {
      allowCopy(false)
    },
    []
  )
  const mayPlay = useRef<() => boolean>(() => false)
  mayPlay.current = () => live.current && !leaves
  const shareNow = (): void => {
    const shared = item
    if (shared == null || sharing.current != null || sheet.current) return
    const own = { stop: new AbortController() }
    sharing.current = own
    setPreparing(true)
    // What was said of the last try is no longer so.
    setNotice(undefined)
    const at = place.current
    const store = openedMediaOf(engine, files)
    let paused = false
    const playsOn = (): void => {
      if (paused)
        player.current?.sheetClosed(mayPlay.current() && place.current === at)
      paused = false
    }
    const run = async (): Promise<void> => {
      const held = await store.acquire(shared, own.stop.signal)
      try {
        const anchor = shareButton.current?.getBoundingClientRect()
        const went = await shareMedia({
          attachment: shared,
          uri: held.file.uri,
          anchor: {
            x: anchor?.x ?? 0,
            y: anchor?.y ?? 0,
            width: anchor?.width ?? 0,
            height: anchor?.height ?? 0
          },
          may: () =>
            sharing.current === own &&
            live.current &&
            may.current() &&
            !full.current &&
            AppState.currentState === 'active',
          onOpens: () => {
            sheet.current = true
            paused = true
            player.current?.pauseForSheet()
          }
        })
        if (!went) return
      } finally {
        held.release()
      }
      if (sharing.current === own) sharing.current = undefined
      if (live.current) setPreparing(false)
      await shareClosed()
      sheet.current = false
      playsOn()
    }
    run().catch(() => {
      sheet.current = false
      playsOn()
      if (sharing.current !== own || !live.current) return
      sharing.current = undefined
      setPreparing(false)
      setNotice({
        id: Date.now(),
        tone: 'error',
        message: isPhoto(shared)
          ? lstrings.chat_photo_share_failed
          : lstrings.chat_video_share_failed
      })
    })
  }
  const told =
    props.notice != null && props.notice.id > (notice?.id ?? 0)
      ? props.notice
      : notice

  const sender = message.mine
    ? lstrings.chat_you
    : (message.senderName ?? lstrings.chat_former_member)
  const when = sentLabel(message.sentAt)
  const title = (
    <View style={[styles.title, { maxWidth: titleRoom }]}>
      <ChatCrossfade id={sender}>
        <Text
          style={[
            styles.name,
            // A long one ends in an ellipsis before it reaches Back.
            { maxWidth: titleRoom - 2 * theme.rem(TITLE_PADDING) }
          ]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {sender}
        </Text>
      </ChatCrossfade>
      <Text style={styles.when}>{when}</Text>
    </View>
  )
  const readPill = (event: {
    nativeEvent: { layout: { height: number } }
  }): void => {
    setPill(event.nativeEvent.layout.height)
  }
  return (
    <View
      ref={surface}
      testID="chat-media-viewer"
      style={[
        StyleSheet.absoluteFill,
        styles.surface,
        props.gone === true && styles.gone
      ]}
      accessibilityViewIsModal={!leaves}
      pointerEvents={leaves ? 'none' : 'auto'}
      onAccessibilityEscape={back}
    >
      {/* The clock and the icons over it are read against its own page. */}
      {!waits && !leaves && (
        <StatusBar
          animated
          barStyle={theme.isDark ? 'light-content' : 'dark-content'}
        />
      )}
      <Animated.View
        testID="chat-viewer-page"
        style={[StyleSheet.absoluteFill, styles.page, fades]}
      />
      <View ref={pages} collapsable={false} style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, pageFades]}>
          <Animated.ScrollView
            ref={list}
            testID="chat-viewer-pages"
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            // It turns at an edge only where there is another page.
            bounces={items.length > 1}
            overScrollMode="never"
            {...(startsAt == null
              ? // Once more, now that there are pages to scroll to.
                { onContentSizeChange: toPlace }
              : { contentOffset: startsAt })}
            keyboardShouldPersistTaps="always"
            scrollEventThrottle={16}
            onScroll={onScroll}
            // A web list hears of no animated prop: `bindPageTouches` there.
            {...(Platform.OS === 'web' ? {} : { animatedProps: listProps })}
          >
            {items.map((one, index) => {
              // The tapped page alone until it is open, then its neighbours.
              const drawn =
                index === current ||
                (stage === 'open' && Math.abs(index - current) <= 1)
              return (
                <View
                  key={one.id}
                  style={{ width, height: window.height }}
                  aria-hidden={index !== current || undefined}
                  accessibilityElementsHidden={index !== current}
                  importantForAccessibility={
                    index === current ? 'auto' : 'no-hide-descendants'
                  }
                >
                  {drawn && (
                    <HeldContent
                      hold={hold}
                      from={from}
                      style={{ width, height: window.height }}
                    >
                      <MediaPage
                        attachment={one}
                        engine={engine}
                        files={files}
                        label={
                          items.length > 1
                            ? message.mine
                              ? sprintf(
                                  lstrings.chat_photo_yours_of,
                                  index + 1,
                                  items.length
                                )
                              : sprintf(
                                  lstrings.chat_photo_from_of,
                                  index + 1,
                                  items.length,
                                  sender
                                )
                            : message.mine
                              ? lstrings.chat_photo_yours
                              : sprintf(lstrings.chat_photo_from, sender)
                        }
                        current={index === current}
                        tapped={index === first}
                        element={index === first ? props.element : undefined}
                        stage={stage}
                        closing={closing}
                        room={room}
                        most={most}
                        window={window}
                        motion={motion}
                        disc={disc}
                        grip={grip}
                        reduced={reduced}
                        touch={touch}
                        zoom={index === current ? zoom : 1}
                        onZoom={setZoom}
                        onReady={begin}
                        onClose={back}
                        settle={settle}
                        player={index === current ? player : undefined}
                        onFullscreen={now => {
                          full.current = now
                          if (now) drop()
                          props.onFullscreen?.(now)
                        }}
                      />
                    </HeldContent>
                  )}
                </View>
              )
            })}
          </Animated.ScrollView>
        </Animated.View>
      </View>

      <HeldContent hold={hold} from={from}>
        <MayProbe into={may} />
      </HeldContent>
      {/* What stands on the page is unseen, and read for its height, until it
          comes. */}
      {!chrome && (
        <View
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          pointerEvents="none"
          style={styles.unseen}
        >
          <View onLayout={readPill}>{title}</View>
        </View>
      )}
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.header,
          { top, minHeight: header, paddingHorizontal: margin },
          chromeFades
        ]}
      >
        <ChatGlassButton
          shown={chrome}
          testID="chat-viewer-back"
          label={lstrings.chat_viewer_back}
          layer={layer}
          pressRef={backButton}
          onPress={back}
        >
          <ButtonIcon
            name="chevron_left"
            size={1.75}
            color={theme.primaryTextColor}
          />
        </ChatGlassButton>
        <View pointerEvents="box-none" style={styles.titlePlace}>
          <ChatGlass
            shown={chrome}
            radius={header / 2}
            layer={layer}
            surfaceTestID="chat-viewer-title"
            onLayout={readPill}
          >
            <HeldContent hold={hold} from={from}>
              <View accessible accessibilityLabel={`${sender}, ${when}`}>
                {title}
              </View>
            </HeldContent>
          </ChatGlass>
        </View>
      </Animated.View>

      <Animated.View
        pointerEvents="box-none"
        style={[styles.footer, { bottom, width: wide }, chromeFades]}
      >
        <WordsPanel
          body={body}
          height={chrome ? bubble : 0}
          full={bubble}
          reduced={reduced}
          whole={solidGlass}
          hold={hold}
          from={from}
          padding={wordsPadding}
          lineHeight={theme.rem(1.375)}
          onHeight={setWords}
          onOpenLink={props.onOpenLink}
          scrolls={
            words + 2 * wordsPadding.paddingVertical > bubble + 0.5 &&
            bubble > 0
          }
        />
        {canShareMedia && (
          <View
            pointerEvents="box-none"
            style={{
              marginTop: bubble > 0 ? footerGap : 0,
              paddingLeft: theme.rem(0.75),
              alignItems: 'flex-start'
            }}
          >
            <ChatGlassButton
              shown={chrome}
              testID="chat-viewer-share"
              label={
                !shows
                  ? lstrings.common_loading
                  : item == null || isPhoto(item)
                    ? lstrings.chat_share_photo
                    : lstrings.chat_share_video
              }
              layer={layer}
              pressRef={shareButton}
              busy={preparing}
              disabled={!shows || !ok}
              onPress={shareNow}
            >
              <ShareGlyph busy={preparing} />
            </ChatGlassButton>
          </View>
        )}
      </Animated.View>
      <SuccessToast notice={told} clear={footerHeight} />
    </View>
  )
}

/** Hands out the question whether what is on show may be handed over now. */
function MayProbe(props: {
  into: React.RefObject<() => boolean>
}): React.ReactElement | null {
  props.into.current = useMayHandOver()
  return null
}

function ShareGlyph(props: { busy: boolean }): React.ReactElement {
  const theme = useTheme()
  const side = theme.rem(1.5)
  return (
    <View
      style={{
        width: side,
        height: side,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      {[false, true].map(spins => (
        <ChatScale
          key={String(spins)}
          shown={props.busy === spins}
          from={1}
          fadesIn
          style={{ position: 'absolute' }}
        >
          {spins ? (
            <ActivityIndicator color={theme.primaryTextColor} />
          ) : (
            <ButtonIcon
              name="shareOut"
              size={1.5}
              color={theme.primaryTextColor}
            />
          )}
        </ChatScale>
      ))}
    </View>
  )
}

/**
 * The message's words on glass, which grows up from its foot as they come and
 * eases to another height as they change. Too long, they scroll in it.
 */
function WordsPanel(props: {
  body: string
  /** The panel's height now, and what it is once it stands. */
  height: number
  full: number
  scrolls: boolean
  reduced: boolean
  whole: boolean
  hold: ChatHold
  from: number | undefined
  padding: { paddingHorizontal: number; paddingVertical: number }
  lineHeight: number
  /** The words' own height, without the padding. */
  onHeight: (height: number) => void
  onOpenLink?: (address: string) => void
}): React.ReactElement {
  const { body, height, full, reduced, onHeight, padding } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const tall = useSharedValue(0)
  const seen = useSharedValue(0)
  const last = useRef(0)
  // What goes is drawn as it was.
  const kept = useRef({ body, full })
  if (body !== '') kept.current = { body, full }
  useLayoutEffect(() => {
    const before = last.current
    if (before === height) return
    last.current = height
    const timing = eased(reduced ? 160 : 220)
    if (!reduced) tall.value = withTiming(height, timing)
    else if (height > 0) tall.value = height
    else
      tall.value = withDelay(120, withTiming(0, eased(1)), ReduceMotion.Never)
    if (height === 0) seen.value = withTiming(0, eased(120))
    else if (before === 0) seen.value = withTiming(1, eased(160))
  }, [height, reduced, tall, seen])
  const grows = useAnimatedStyle(() => ({ height: tall.value }))
  const fades = useAnimatedStyle(() => ({ opacity: seen.value }))
  const node = useRef<HostView>(null)
  // Read in the commit that draws them: the media has its room from the first.
  useLayoutEffect(() => {
    const own = (node.current as unknown as { offsetHeight?: number } | null)
      ?.offsetHeight
    if (own != null && own > 0) onHeight(own)
  }, [body, onHeight])
  const radius = theme.rem(1.75)
  return (
    <Animated.View style={[styles.panel, { borderRadius: radius }, grows]}>
      <GlassView
        testID="chat-viewer-words"
        radius={radius}
        androidBlur
        style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
      >
        <GlassLayer radius={radius} whole={props.whole} />
      </GlassView>
      <Animated.View
        style={[styles.words, { height: kept.current.full }, fades]}
        aria-hidden={body === '' || undefined}
      >
        <HeldContent
          hold={props.hold}
          from={props.from}
          style={{ height: kept.current.full }}
        >
          <ScrollView
            testID="chat-viewer-words-scroll"
            scrollEnabled={props.scrolls}
            {...(Platform.OS === 'web' && props.scrolls
              ? { tabIndex: 0 as const }
              : {})}
            contentContainerStyle={padding}
          >
            <View
              ref={node}
              collapsable={false}
              onLayout={event => {
                if (body !== '') onHeight(event.nativeEvent.layout.height)
              }}
            >
              <ChatCrossfade id={kept.current.body}>
                <ChatMessageText
                  body={kept.current.body}
                  selectable
                  style={{
                    fontFamily: theme.regularTextFont,
                    fontSize: theme.rem(1.0625),
                    lineHeight: props.lineHeight,
                    color: theme.primaryTextColor
                  }}
                  onOpen={props.onOpenLink}
                />
              </ChatCrossfade>
            </View>
          </ScrollView>
        </HeldContent>
      </Animated.View>
    </Animated.View>
  )
}

type FrameValue =
  | 'open'
  | 'away'
  | 'zoom'
  | 'panX'
  | 'panY'
  | 'dragX'
  | 'dragY'
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'scale'
type FrameValues = Record<FrameValue, SharedValue<number>> & {
  tile: SharedValue<TilePlace | null>
}

/**
 * Where a page's media is drawn now: the centre and size of what is seen of
 * it, and the size of the picture in there. Between its tile and its own place
 * all of them go by one value, so the first frame is the tile's own crop and
 * the picture always fills what is seen.
 */
function frameOf(
  by: FrameValues,
  current: boolean,
  /** The shorter side of the picture as it is laid out. */
  short: number,
  windowHeight: number
): {
  x: number
  y: number
  width: number
  height: number
  scale: number
  at: number
} {
  'worklet'
  const part = current ? dragged(by.dragY.value, windowHeight) : 0
  const size = shrunk(part) * (current ? by.zoom.value : 1) * by.away.value
  const now = {
    x: by.x.value + (current ? by.panX.value + by.dragX.value : 0),
    y: by.y.value + (current ? by.panY.value + by.dragY.value : 0),
    width: by.width.value * size,
    height: by.height.value * size,
    scale: by.scale.value * size,
    at: 1
  }
  const place = by.tile.value
  const at = by.open.value
  if (!current || place == null || at === 1) return now
  const mix = (one: number, other: number): number => one + (other - one) * at
  return {
    x: mix(place.x, now.x),
    y: mix(place.y, now.y),
    width: mix(place.side, now.width),
    height: mix(place.side, now.height),
    scale: mix(place.side / short, now.scale),
    at
  }
}

interface MediaPageProps {
  attachment: AttachmentRef
  engine: ViewerEngine
  files: ChatFileOps
  label: string
  /** It is the page on show. */
  current: boolean
  /** It is the one that was tapped. */
  tapped: boolean
  element: HTMLVideoElement | undefined
  stage: 'waits' | 'opens' | 'open'
  closing: 'return' | 'fade' | undefined
  room: { x: number; y: number; width: number; height: number }
  /** The room there would be with no words. */
  most: { width: number; height: number }
  window: { width: number; height: number }
  motion: ViewerMotion
  /** The side of the mark over a video. */
  disc: number
  grip: PhotoGrip
  reduced: boolean
  touch: boolean
  zoom: number
  onZoom: (zoom: number) => void
  /** It has a picture, or never will. */
  onReady: () => void
  onClose: () => void
  settle: () => void
  player: React.RefObject<ChatPlayer | null> | undefined
  onFullscreen: (full: boolean) => void
}

/** One photo or video, in the room between the header and the footer. */
function MediaPage(props: MediaPageProps): React.ReactElement {
  const { attachment, engine, files, current, closing, room, most } = props
  const { window, motion, grip, reduced, stage, onReady, player } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const photo = isPhoto(attachment)

  // --- What it shows ----------------------------------------------------
  // A video is opened only once somebody has asked for it to play.
  const [asked, setAsked] = useState(!photo && props.tapped)
  const element = useRef(props.element)
  const media = useViewerMedia(attachment, photo || asked, engine, files)
  const poster = useVideoPoster(attachment, engine, files)
  const uri = photo ? media.file?.uri : poster
  const [drawn, setDrawn] = useState<string>()
  const [undrawable, setUndrawable] = useState<string>()
  // A player has a frame of its own to show.
  const [plays, setPlays] = useState(false)
  const [refused, setRefused] = useState(false)
  // Each asks a player of its own: one that failed never plays again.
  const [attempt, setAttempt] = useState(0)
  const leaves = closing != null
  const failure = photo
    ? media.failed
      ? ('failed' as const)
      : uri != null && undrawable === uri
        ? ('undrawable' as const)
        : undefined
    : asked && media.failed
      ? ('failed' as const)
      : refused
        ? ('refused' as const)
        : undefined
  const pictured = uri != null && drawn === uri

  // The opening waits for this page's picture: for nothing where none comes.
  const awaits = props.tapped && stage === 'waits'
  const none = !photo && attachment.poster == null && poster == null
  useEffect(() => {
    if (awaits && (pictured || none || failure != null)) onReady()
  }, [awaits, pictured, none, failure, onReady])
  // One that was there as it opened is there whole from the first frame; one
  // that comes later fades in over the grey.
  const pictureIn = useSharedValue(0)
  useLayoutEffect(() => {
    if (!pictured) pictureIn.value = 0
    else pictureIn.value = stage === 'waits' ? 1 : withTiming(1, eased(180))
  }, [pictured, pictureIn])

  // The grey goes from under it once it covers that.
  const [bare, setBare] = useState(false)
  useLayoutEffect(() => {
    if (!pictured || stage === 'waits') {
      setBare(pictured)
      return
    }
    const timer = setTimeout(() => {
      setBare(true)
    }, 200)
    return () => {
      clearTimeout(timer)
    }
  }, [pictured])

  // Another page is on show: it stops, and what has not come is not waited for.
  const fileHere = media.file != null
  useEffect(() => {
    if (!photo && !current && !fileHere) setAsked(false)
  }, [photo, current, fileHere])
  const own = useRef<ChatPlayer>(null)
  const wasCurrent = useRef(current)
  useLayoutEffect(() => {
    if (wasCurrent.current === current) return
    wasCurrent.current = current
    if (!current) own.current?.pause()
  }, [current])
  useLayoutEffect(() => {
    if (leaves) own.current?.pause()
  }, [leaves])
  useLayoutEffect(() => {
    if (player == null) return
    player.current = {
      pause: () => own.current?.pause(),
      pauseForSheet: () => own.current?.pauseForSheet(),
      sheetClosed: on => own.current?.sheetClosed(on)
    }
    return () => {
      player.current = null
    }
  }, [player])
  const play = (): void => {
    if (!current || leaves) return
    // In the person's own tap, which a browser asks for.
    element.current = primeChatVideo() ?? element.current
    setRefused(false)
    setPlays(false)
    setAttempt(count => count + 1)
    setAsked(true)
    if (media.failed) media.retry()
  }
  // A video sent without a poster gives its tile one, once it is here.
  const file = media.file?.uri
  const { framePoster } = files
  useEffect(() => {
    if (photo || file == null || attachment.poster != null) return
    if (framePoster == null || engine.localPoster?.(attachment) != null) return
    framePoster(file).then(
      bytes => {
        if (bytes == null) return
        engine.rememberLocalPoster?.(attachment, bytes)
        openedMediaOf(engine, files).posterMade()
      },
      () => undefined
    )
  }, [photo, file, attachment, framePoster, engine, files])

  // --- Where it is ------------------------------------------------------
  const [told, setTold] = useState<{ width: number; height: number }>()
  const aspect = mediaAspect(attachment, photo ? media.file : told)
  // A photo is laid out once, for the most room there is, and a player for the
  // room it has: its controls are drawn at their own size.
  const size = fitted(aspect, photo ? most : room)
  // A browser's player shows the page beside its picture. A phone's is black
  // there, so it is as large as the picture, or as its controls need.
  const box = photo
    ? size
    : Platform.OS === 'web'
      ? { width: room.width, height: room.height }
      : {
          width: Math.max(size.width, Math.min(LEAST_PLAYER.width, room.width)),
          height: Math.max(
            size.height,
            Math.min(LEAST_PLAYER.height, room.height)
          )
        }
  const restSize = photo ? fitted(aspect, room) : box
  const to = {
    x: room.x + room.width / 2,
    y: room.y + room.height / 2,
    width: restSize.width,
    height: restSize.height,
    scale: photo ? restSize.width / size.width : 1
  }
  const rest: PhotoRest & { scale: SharedValue<number> } = {
    x: useSharedValue(to.x),
    y: useSharedValue(to.y),
    width: useSharedValue(to.width),
    height: useSharedValue(to.height),
    scale: useSharedValue(to.scale)
  }
  const laid = useRef({ to, across: size.width, window })
  useLayoutEffect(() => {
    const before = laid.current
    laid.current = { to, across: size.width, window }
    const same = (['x', 'y', 'width', 'height', 'scale'] as const).every(
      key => Math.abs(before.to[key] - to[key]) < 0.01
    )
    if (same) return
    // Another window, or nothing seen yet: it is there at once.
    const eases =
      stage !== 'waits' &&
      !reduced &&
      before.window.width === window.width &&
      before.window.height === window.height
    for (const key of ['x', 'y', 'width', 'height'] as const)
      rest[key].value = eases ? withTiming(to[key], eased(220)) : to[key]
    if (eases) {
      rest.scale.value = (before.to.scale * before.across) / size.width
      rest.scale.value = withTiming(to.scale, eased(220))
    } else rest.scale.value = to.scale
  })
  const { media: shown } = motion
  const { seen } = grip
  const [width, height] = [size.width, size.height]
  const [boxWidth, boxHeight] = [box.width, box.height]
  const radius = theme.rem(theme.radiusRem)
  // In each style's own reach, so that each hears of every one of them.
  const by: FrameValues = {
    open: motion.open,
    tile: motion.tile,
    away: motion.away,
    zoom: grip.zoom,
    panX: grip.panX,
    panY: grip.panY,
    dragX: grip.dragX,
    dragY: grip.dragY,
    x: rest.x,
    y: rest.y,
    width: rest.width,
    height: rest.height,
    scale: rest.scale
  }
  const short = Math.min(width, height)
  const windowHeight = window.height
  // Everything about its place is a transform, so what it is laid out at, and
  // decoded at, never changes on the way.
  const deps = [current, short, boxWidth, boxHeight, windowHeight]
  const outer = useAnimatedStyle(() => {
    const now = frameOf(by, current, short, windowHeight)
    const [across, down] = [now.width / boxWidth, now.height / boxHeight]
    return {
      opacity: shown.value * (current ? seen.value : 1),
      borderRadius:
        now.at === 1
          ? 0
          : (radius * (1 - now.at)) / Math.max(0.01, Math.sqrt(across * down)),
      transform: [
        { translateX: now.x - boxWidth / 2 },
        { translateY: now.y - boxHeight / 2 },
        { scaleX: across },
        { scaleY: down }
      ]
    }
  }, deps)
  const inner = useAnimatedStyle(() => {
    const now = frameOf(by, current, short, windowHeight)
    return {
      transform: [
        { scaleX: (now.scale * boxWidth) / now.width },
        { scaleY: (now.scale * boxHeight) / now.height }
      ]
    }
  }, deps)
  // What lies over the media at its own size: its mark, its spinner, words.
  const over = useAnimatedStyle(() => {
    const now = frameOf(by, current, short, windowHeight)
    return {
      opacity: shown.value * (current ? seen.value : 1),
      transform: [
        { translateX: now.x - boxWidth / 2 },
        { translateY: now.y - boxHeight / 2 }
      ]
    }
  }, deps)
  const picture = useAnimatedStyle(() => ({ opacity: pictureIn.value }))

  // --- A poster over its player -----------------------------------------
  // Opacity does not reach an Android player: there the poster covers it.
  const covers = useSharedValue(1)
  const showsPlayer = plays && !leaves
  useLayoutEffect(() => {
    covers.value = showsPlayer
      ? withTiming(0, eased(180))
      : closing === 'return' && Platform.OS !== 'android'
        ? withTiming(1, eased(120))
        : 1
  }, [showsPlayer, closing, covers])
  const cover = useAnimatedStyle(() => ({ opacity: covers.value }))
  const discSide = props.disc
  const loading = photo
    ? uri == null && failure == null
    : asked && !plays && failure == null && stage !== 'waits'
  const marked =
    !photo &&
    failure == null &&
    (leaves || (stage === 'waits' ? props.tapped : !asked))

  // --- Gestures ---------------------------------------------------------
  const on: GripContext = { grip, rest, window, reduced }
  const mounted = file != null && !photo && asked
  const gestures = useViewerGestures({
    on,
    enabled: current && !leaves && stage !== 'waits',
    photo: photo && pictured,
    zoomed: props.zoom > 1,
    solid: mounted && Platform.OS === 'android',
    onZoom: props.onZoom,
    onClose: props.onClose,
    settle: props.settle
  })

  // --- The sharp copy ---------------------------------------------------
  const pixels = {
    width: attachment.width ?? media.file?.width ?? 0,
    height: attachment.height ?? media.file?.height ?? 0
  }
  const sharp =
    Platform.OS === 'web' || !photo || props.zoom <= 1 || leaves || !current
      ? undefined
      : sharpScale({ ...pixels, fitted: size, density: PixelRatio.get() })
  const [sharpDrawn, setSharpDrawn] = useState(false)
  const blurred = sharp == null
  useEffect(() => {
    if (blurred) setSharpDrawn(false)
  }, [blurred])

  const image = uri != null && (
    <Image
      key={uri}
      testID={photo ? 'chat-viewer-photo' : 'chat-viewer-poster'}
      source={{ uri }}
      resizeMode="contain"
      fadeDuration={0}
      onLoad={() => {
        setDrawn(uri)
      }}
      onError={() => {
        if (photo) setUndrawable(uri)
      }}
      style={{ width, height }}
    />
  )
  const page = (
    <View style={{ width: window.width, height: window.height }}>
      <Animated.View
        testID={current ? 'chat-viewer-frame' : undefined}
        accessible={photo}
        accessibilityRole={photo ? 'image' : undefined}
        accessibilityLabel={photo ? props.label : undefined}
        style={[
          styles.frame,
          { width: boxWidth, height: boxHeight },
          // A player's own controls may reach past the picture.
          (photo || stage !== 'open' || leaves) && styles.cuts,
          outer
        ]}
      >
        <Animated.View style={[styles.inner, inner]}>
          {mounted && (
            <View style={StyleSheet.absoluteFill}>
              <ChatVideo
                key={attempt}
                uri={file}
                width={boxWidth}
                height={boxHeight}
                label={attachment.fileName}
                player={own}
                element={element.current}
                stopped={
                  closing === 'fade' || (leaves && Platform.OS === 'android')
                }
                onShows={() => {
                  setPlays(true)
                }}
                onSize={setTold}
                onError={() => {
                  setPlays(false)
                  setRefused(true)
                }}
                onFullscreen={props.onFullscreen}
              />
            </View>
          )}
          <Animated.View
            pointerEvents="none"
            style={[{ width, height }, !bare && styles.grey, !photo && cover]}
          >
            <Animated.View style={picture}>{image}</Animated.View>
            {sharp != null && uri != null && (
              <Image
                testID="chat-viewer-sharp"
                source={{ uri }}
                resizeMode="contain"
                fadeDuration={0}
                onLoad={() => {
                  setSharpDrawn(true)
                }}
                style={{
                  position: 'absolute',
                  left: (width - width * sharp) / 2,
                  top: (height - height * sharp) / 2,
                  width: width * sharp,
                  height: height * sharp,
                  opacity: sharpDrawn ? 1 : 0,
                  transform: [{ scale: 1 / sharp }]
                }}
              />
            )}
          </Animated.View>
        </Animated.View>
      </Animated.View>
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.frame,
          styles.middle,
          { width: boxWidth, height: boxHeight },
          over
        ]}
      >
        {!photo && !asked && !leaves && stage !== 'waits' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sprintf(
              lstrings.chat_open_attachment,
              attachment.fileName
            )}
            accessibilityHint={lstrings.chat_video_hint}
            onPress={play}
            style={StyleSheet.absoluteFill}
          />
        )}
        <ChatScale
          shown={marked}
          from={1}
          fadesIn
          style={[StyleSheet.absoluteFill, styles.middle, styles.passes]}
        >
          <PlayDisc size={discSide} />
        </ChatScale>
        <ChatScale
          shown={loading}
          from={1}
          fadesIn
          style={[StyleSheet.absoluteFill, styles.middle, styles.passes]}
        >
          <View
            accessible
            accessibilityLabel={
              photo ? lstrings.common_loading : lstrings.chat_video_loading
            }
            style={
              !photo && [
                styles.disc,
                { width: discSide, height: discSide, borderRadius: discSide }
              ]
            }
          >
            <ActivityIndicator
              color={photo ? theme.primaryTextColor : '#ffffff'}
            />
          </View>
        </ChatScale>
        <ChatScale
          shown={failure != null && !leaves}
          from={1}
          fadesIn
          style={[
            StyleSheet.absoluteFill,
            styles.middle,
            failure == null && styles.passes
          ]}
        >
          <View style={styles.failure}>
            <Text style={styles.failed}>
              {failure === 'undrawable'
                ? lstrings.chat_photo_undrawable
                : failure === 'refused'
                  ? lstrings.chat_video_failed
                  : lstrings.chat_attachment_failed}
            </Text>
            {failure !== 'undrawable' && (
              <Button
                label={
                  failure === 'refused'
                    ? lstrings.chat_play_again
                    : lstrings.common_retry
                }
                kind="text"
                textColor={theme.primaryTextColor}
                onPress={photo ? media.retry : play}
              />
            )}
          </View>
        </ChatScale>
      </Animated.View>
    </View>
  )
  // Beside a mouse there is nothing to pinch, and a detector would take each
  // press from the player's own controls.
  if (!props.touch) return page
  return (
    // What a browser keeps for itself is `bindPageTouches`'s to say.
    <GestureDetector gesture={gestures}>{page}</GestureDetector>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  surface: { zIndex: 1000, overflow: 'hidden' },
  gone: { opacity: 0 },
  page: { backgroundColor: theme.backgroundColor },
  header: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center'
  },
  // In the middle of the window, whatever stands at its left.
  titlePlace: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  title: {
    alignItems: 'center',
    paddingHorizontal: theme.rem(TITLE_PADDING),
    paddingVertical: theme.rem(0.25)
  },
  name: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.0625),
    lineHeight: theme.rem(1.375),
    fontWeight: '600',
    textAlign: 'center',
    color: theme.primaryTextColor
  },
  when: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    lineHeight: theme.rem(1.0625),
    textAlign: 'center',
    color: theme.primaryTextColor
  },
  unseen: { position: 'absolute', top: 0, left: 0, opacity: 0 },
  footer: { position: 'absolute', alignSelf: 'center' },
  panel: { overflow: 'hidden' },
  // Its foot stands, so it is shown from there up as the panel grows.
  words: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  frame: { position: 'absolute', left: 0, top: 0 },
  cuts: { overflow: 'hidden' },
  inner: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center'
  },
  grey: { backgroundColor: theme.inactiveBackgroundColor },
  middle: { alignItems: 'center', justifyContent: 'center' },
  passes: { pointerEvents: 'none' },
  disc: {
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center'
  },
  failure: {
    alignItems: 'center',
    maxWidth: theme.rem(20),
    paddingHorizontal: theme.rem(1)
  },
  failed: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    lineHeight: theme.rem(1.375),
    textAlign: 'center',
    color: theme.primaryTextColor
  }
}))
