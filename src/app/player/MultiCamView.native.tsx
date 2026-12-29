import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type GestureResponderEvent,
  NativeModules,
  PanResponder,
  Platform,
  StatusBar,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import {
  GestureDetector,
  GestureHandlerRootView,
  type GestureTouchEvent,
  useManualGesture
} from 'react-native-gesture-handler'
import Reanimated, {
  cancelAnimation,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets'

import type { LogoPlacement } from '../../common/nodeSettings'
import type { GameSponsorLogo } from '../../common/sponsors/types'
import { Modal } from '../components/Modal'
import { EASE_OUT, FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { lstrings, sprintf } from '../locales/strings'
import { useVideoAnalytics } from '../observability/useVideoAnalytics'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { attachHls } from './attachHls'
import { SeekFlashView, SlowMoBadge } from './GestureFeedback'
import type { ParkReason } from './multiCam/align'
import { ExitButton, exitClearance, gridControls } from './multiCam/barParts'
import { TILE_BUFFER } from './multiCam/buffering'
import { GridRelease } from './multiCam/gridRelease'
import { dragSlots, edgeToEdge, gridShape, type Rect } from './multiCam/layout'
import {
  gridRotation,
  type NativeOrientation
} from './multiCam/orientationLock'
import { ParkedNotice } from './multiCam/ParkedNotice'
import { probe, probeText } from './multiCam/scrubProbe'
import {
  type PlayerLayout,
  playerLayout,
  type PlayerLayoutInput,
  reelHasPlace,
  topOfAngles
} from './multiCam/playerLayout'
import { claimsSwipe, commitsSwipe, followOf } from './multiCam/sheetSwipe'
import { tileNotice } from './multiCam/tileNotice'
import { TILE_SLIDE_MS, type TileMove, tileMove } from './multiCam/tileSlide'
import {
  type MultiCamProps,
  type TileHandle,
  useMultiCam
} from './multiCam/useMultiCam'
import { MultiCamBar } from './MultiCamBar'
import {
  GridScoreboard,
  useGridBoard
} from './scoreboardOverlay/GridScoreboard'
import type { Size } from './scoreboardOverlay/overlayLayout'
import { reelAspect } from './sponsors/reelTimeline'
import { SponsorLogoOverlay } from './sponsors/SponsorLogoOverlay'
import { SponsorReel } from './sponsors/SponsorReel'
import { type GameAudio, useGameVolume } from './sponsors/useGameVolume'
import { useReelNow } from './sponsors/useReelNow'
import { useScreenInsets } from './useScreenInsets'
import type { VideoHandle } from './videoHandle'
import { VideoView } from './VideoView'
import type { WallMapping } from './wallMapping'
import { ZoneIcons } from './ZoneIcons'
import { beyondSlop } from './zones'

export type MultiCamViewProps = MultiCamProps

/** One finger on the grid, from down to up, as the phone sees it. */
interface Touch {
  id: number
  /** Where it came down, in the grid's own box. */
  x: number
  y: number
  /** Where it came down on the screen, which moves are measured from. */
  pageX: number
  pageY: number
  /** The tile it came down on, which a held finger can pick up. */
  tile: number | null
  /** It has moved its tile while carrying it. */
  carried: boolean
  /** The slot the carried tile would land in, as the grid was last told. */
  target: number | null
}

/** `TSOrientation`, which lets the sheet turn with the phone on both. */
const rotation = gridRotation(
  NativeModules.TSOrientation as NativeOrientation | undefined
)

/**
 * The viewer's Reduce Motion setting, as Reanimated read it when the app
 * started; a test stands in for it here.
 */
export const tileMotion = { reduced: useReducedMotion }

/** Every move here eases to a stop, whatever Reanimated reads of the setting. */
const SLIDE = {
  duration: TILE_SLIDE_MS,
  easing: EASE_OUT,
  reduceMotion: ReduceMotion.Never
}
/** With Reduce Motion on, what moves fades out where it is drawn… */
const DIP_MS = 120
const DIP = { duration: DIP_MS, reduceMotion: ReduceMotion.Never }
/** …and back in where it goes. */
const RISE = { duration: 160, reduceMotion: ReduceMotion.Never }
/** A value taken at once, at the bottom of the dip. */
const atDip = (to: number): number => {
  'worklet'
  return withDelay(
    DIP_MS,
    withTiming(to, { duration: 0, reduceMotion: ReduceMotion.Never }),
    ReduceMotion.Never
  )
}

/** The tile a held finger carries, and how far it has carried it. */
interface HeldTile {
  /** Its index, or -1 with none held. */
  index: SharedValue<number>
  x: SharedValue<number>
  y: SharedValue<number>
}

/** Where a phone tile is drawn: its slot, the slide to it and its layer. */
interface TileMotion {
  left: SharedValue<number>
  top: SharedValue<number>
  width: SharedValue<number>
  height: SharedValue<number>
  slideX: SharedValue<number>
  slideY: SharedValue<number>
  /** 2 while it settles, over its neighbours; else 1. */
  raised: SharedValue<number>
  opacity: SharedValue<number>
}

/**
 * On the UI thread: takes a tile from where it is drawn to `slot` by `move`
 * (`tileMove`). A slide eases from where it is drawn, so a second one
 * replaces one in flight; a settle eases from under the finger, the held
 * translate folded into the slide in the same frame; a jump puts it there.
 * With Reduce Motion on, a slide or a settle fades out where the tile is
 * drawn and in at its slot.
 */
function moveTileTo(
  motion: TileMotion,
  held: HeldTile,
  move: TileMove,
  slot: Rect,
  reduced: boolean
): void {
  'worklet'
  const { left, top, width, height, slideX, slideY, raised, opacity } = motion
  if (move === 'none') return
  if (move === 'jump') {
    cancelAnimation(opacity)
    left.value = slot.x
    top.value = slot.y
    width.value = slot.w
    height.value = slot.h
    slideX.value = 0
    slideY.value = 0
    opacity.value = 1
    raised.value = 1
    return
  }
  const settling = move === 'settle'
  // Only the tile let go settles, and the held translate is its own.
  const carried = settling && held.index.value >= 0
  const drawnX = left.value + slideX.value + (carried ? held.x.value : 0)
  const drawnY = top.value + slideY.value + (carried ? held.y.value : 0)
  if (settling) {
    held.index.value = -1
    held.x.value = 0
    held.y.value = 0
    raised.value = 2
  }
  const lower = (finished?: boolean): void => {
    'worklet'
    if (settling && finished === true) raised.value = 1
  }
  if (reduced) {
    left.value = drawnX
    top.value = drawnY
    slideX.value = 0
    slideY.value = 0
    left.value = atDip(slot.x)
    top.value = atDip(slot.y)
    width.value = atDip(slot.w)
    height.value = atDip(slot.h)
    opacity.value = withSequence(
      ReduceMotion.Never,
      withTiming(0, DIP),
      withTiming(1, RISE, lower)
    )
    return
  }
  cancelAnimation(opacity)
  opacity.value = 1
  left.value = slot.x
  top.value = slot.y
  width.value = slot.w
  height.value = slot.h
  slideX.value = drawnX - slot.x
  slideY.value = drawnY - slot.y
  slideX.value = withTiming(0, SLIDE)
  slideY.value = withTiming(0, SLIDE, lower)
}

/** The modal's own root for Gesture Handler: Android draws it in a window of its own. */
const GESTURE_ROOT = { flex: 1 }

/** Which tile, if any, a point in the grid's box is on. */
function tileAt(rects: Rect[], x: number, y: number): number | null {
  const index = rects.findIndex(
    rect =>
      x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
  )
  return index < 0 ? null : index
}

/**
 * Four angles of one game, playing together, on a phone.
 *
 * Everything the grid decides is `useMultiCam`, the same as in a browser;
 * this file draws it with the phone's own players. Full screen as a sheet: a
 * transparent `Modal`, which a phone draws over everything — the header, the
 * tabs and the status bar included — sliding up from the bottom. A downward
 * swipe anywhere on it, on the pictures, the controls or the scrub line,
 * pulls it down with the finger, and one that goes far enough, or fast
 * enough, closes it; one that does not lets it ease back up. A grabber in the
 * top inset says so. The ✕ and Android's Back close it the same way. It
 * turns with the phone,
 * the one screen of the app that does: upright the angles are stacked one
 * above another, sideways they are a two-by-two grid, laid out for the
 * screen inside its safe area either way.
 *
 * One layer over the tiles takes every touch: a tap is one of the nine
 * squares, a press held on the +10 s square crawls, and a press held a second
 * on a tile picks the tile up: in a column the others slide out of its way
 * and it is put where it is let go, in a grid it swaps with the one it is
 * dropped on — the browser's rules, through the same calls. The tile follows
 * the finger, and every tile eases to its slot, on the UI thread.
 *
 * The game's board is drawn as the browser draws it (`GridScoreboard`): in a
 * band above the column upright, over the top-left angle sideways, at the
 * wall time of the master tile's frame.
 */
export function MultiCamView(props: MultiCamViewProps): React.ReactElement {
  // The grid's way out, for Android's Back, which the modal hears rather
  // than the grid inside it.
  const closeRef = useRef<(ended?: boolean) => void>(() => undefined)
  // With Reduce Motion on, it fades in, as it fades out (`close`).
  const reduced = tileMotion.reduced()
  return (
    <Modal
      visible
      transparent
      animationType={reduced ? 'fade' : 'slide'}
      supportedOrientations={['portrait', 'landscape']}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        closeRef.current()
      }}
    >
      <StatusBar hidden />
      <GestureHandlerRootView style={GESTURE_ROOT}>
        {/* Its own safe area, measured in the modal's window: right through
            the turn on iOS, where the root turns with the sheet a beat behind
            it, and on Android, where the modal is a dialog of its own. */}
        <SafeAreaProvider>
          <MultiCamGrid {...props} closeRef={closeRef} />
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  )
}

/** The grid itself, the sheet inside the modal and its safe area. */
function MultiCamGrid(
  props: MultiCamViewProps & {
    closeRef: React.RefObject<(ended?: boolean) => void>
  }
): React.ReactElement {
  const { onClose, closeRef } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // Sideways the pictures have the whole screen; upright, all of it below the
  // top of the safe area. The controls and the board keep to the safe area.
  const { width, height } = useWindowDimensions()
  const insets = useScreenInsets()
  const landscape = width > height
  // The board, the box score and the angles around them, the board and the
  // box inside the safe area (`playerLayout`).
  const board = useGridBoard(props)
  // The game's sponsor logo on every tile: upright by the portrait
  // placement, sideways by the grid's, or the single camera's for one
  // picture alone.
  const sponsors = props.sponsors ?? null
  const { safe } = edgeToEdge({ width, height }, insets, 0, landscape)
  const zoomedIndex =
    props.zoomedId == null ? null : props.order.indexOf(props.zoomedId)
  const logoPlacement =
    sponsors == null
      ? null
      : !landscape
        ? sponsors.overlay.logo.portrait
        : (zoomedIndex != null && zoomedIndex >= 0) || props.order.length === 1
          ? sponsors.overlay.logo.single
          : sponsors.overlay.logo.grid
  // The game's sponsor reels, on the clock of the pictures: the one playing
  // takes its layout's space, and the board and box make way where it says.
  const reels = sponsors?.reels ?? null
  const wallRef = useRef<() => number | null>(() => null)
  const wallNow = useCallback((): number | null => wallRef.current(), [])
  const reelNow = useReelNow({ reels, wallNow })
  const layoutInput = (natural: Size): PlayerLayoutInput => ({
    screen: { width, height },
    safe,
    count: board.count,
    aspect: board.aspect,
    landscape,
    settings: board.settings,
    board: board.hasBoard ? natural : null,
    line: board.hasLine,
    zoomed: zoomedIndex != null && zoomedIndex >= 0 ? zoomedIndex : null,
    singleHiddenTopInset:
      Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0,
    reel:
      sponsors == null || sponsors.reels.length === 0
        ? null
        : {
            active: reelNow != null,
            aspect: reelAspect(reelNow ?? sponsors.reels[0]),
            placements: sponsors.overlay.reel,
            any: true
          }
  })
  const layoutFor = (natural: Size): PlayerLayout =>
    playerLayout(layoutInput(natural))
  const layout = layoutFor(board.natural)
  // No reel is drawn where the layout has no place for one: the game is not
  // turned down for it either.
  const heardReels = reelHasPlace(layoutInput(board.natural)) ? reels : null
  // The controls go on the block of videos, kept inside the safe area: the
  // press grid over it (`pressGrid.ts`), the icons and the way out at its
  // top, the scrub line on its bottom.
  const { block, gap, icons, exitTop, blockRight } = gridControls(
    theme,
    layout,
    safe,
    width,
    zoomedIndex
  )

  // Read once, for the sheet and every tile: with it on, what would move
  // fades out where it is and in where it goes.
  const reduced = tileMotion.reduced()
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  /**
   * The sheet's offset down the screen: 0 where it sits, following a finger
   * that pulls it, and the screen's height once it has gone. Written from
   * the finger's moves with no render; every move of its own on the UI
   * thread.
   */
  const translateY = useSharedValue(0)
  /** Its opacity, which only Reduce Motion's fades change. */
  const sheetOpacity = useSharedValue(1)
  const sheetStyle = useAnimatedStyle(() => ({
    opacity: sheetOpacity.value,
    transform: [{ translateY: translateY.value }]
  }))
  const closing = useRef(false)
  /** What the close tells the screen, read when it began. */
  const closedAt = useRef<{
    atWallMs: number | null
    playing: boolean
  } | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  /** The sheet has gone: the screen hears it once. */
  const finishClose = useCallback((): void => {
    const at = closedAt.current
    if (at == null) return
    closedAt.current = null
    onCloseRef.current(at.atWallMs, at.playing)
  }, [])
  /**
   * Slides the sheet away, then tells the screen where the grid had got to
   * and whether it was playing — or, at a highlight's end, that it stopped
   * there: the highlight is over, and the card stays where it ended.
   */
  const close = (ended = false): void => {
    if (closing.current) return
    closing.current = true
    // Read now: the tiles may be gone by the time the slide ends.
    closedAt.current = {
      atWallMs: mc.wallNow() ?? mc.atWallMs,
      playing: mc.playing && !ended
    }
    // Finished or cut short, the screen hears of it.
    const gone = (): void => {
      'worklet'
      scheduleOnRN(finishClose)
    }
    const timing = {
      duration: 200,
      easing: EASE_OUT,
      reduceMotion: ReduceMotion.Never
    }
    // Down off the edge it came in from, from wherever the finger left it;
    // with Reduce Motion on, it fades out there instead.
    if (reducedRef.current) sheetOpacity.value = withTiming(0, timing, gone)
    else translateY.value = withTiming(height, timing, gone)
  }
  closeRef.current = close
  const closeLatest = useRef(close)
  closeLatest.current = close
  const heightRef = useRef(height)
  heightRef.current = height
  // Taken in the capture phase, so a downward swipe that starts on a tile,
  // the ✕ or the scrub line is the sheet's — once the press under it has
  // let go of it (`pressYields`).
  const swipe = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_event, gesture) => {
        const claims = !closing.current && claimsSwipe(gesture.dx, gesture.dy)
        if (claims) probe('sheet capture')
        return claims
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_event, gesture) => {
        translateY.value = followOf(gesture.dy)
      },
      onPanResponderRelease: (_event, gesture) => {
        if (commitsSwipe(gesture.dy, gesture.vy, heightRef.current)) {
          closeLatest.current()
          return
        }
        settleSheet(translateY, sheetOpacity, reducedRef.current)
      },
      onPanResponderTerminate: () => {
        settleSheet(translateY, sheetOpacity, reducedRef.current)
      }
    })
  ).current
  const mc = useMultiCam(
    {
      ...props,
      // A highlight's end closes the sheet, as a swipe down would.
      onEndReached: () => {
        props.onEndReached?.()
        closeRef.current(true)
      }
    },
    {
      width,
      height,
      block,
      icons,
      onCorner: () => {
        closeRef.current()
      },
      rects: layout.tiles,
      // A phone's players read no dates: each tile is placed by its video's
      // wall timeline, where the server has one.
      fallbackMapping: board.mappingOf
    }
  )
  board.follow(mc)
  wallRef.current = mc.wallNow
  // The game's sound fades under each reel, on the heard tile.
  const { setGameVolume, gameVolumeSettable, setGameDucked } = mc
  const gameAudio = useMemo<GameAudio>(
    () => ({
      setVolume: setGameVolume,
      settable: gameVolumeSettable,
      setDucked: setGameDucked
    }),
    [setGameVolume, gameVolumeSettable, setGameDucked]
  )
  useGameVolume({ reels: heardReels, wallNow, audio: gameAudio })
  const {
    askAgain,
    attaching,
    attached,
    dropTile,
    openingSec,
    moveTile,
    pressCancel,
    pressEnd,
    pressMove,
    pressYields,
    pressStart,
    setTrackRect,
    takeElement,
    tileWaiting
  } = mc

  // Turning with the phone while it is up, and upright again after.
  useEffect(() => {
    rotation.allow()
    return rotation.restore
  }, [])

  const touch = useRef<Touch | null>(null)
  const { columns } = gridShape(width, height, mc.rects.length)

  // The tile a held finger carries follows it here, on the UI thread: the
  // press below decides what the touch means, and this only watches it.
  const heldIndex = useSharedValue(-1)
  const heldX = useSharedValue(0)
  const heldY = useSharedValue(0)
  const held = useMemo<HeldTile>(
    () => ({ index: heldIndex, x: heldX, y: heldY }),
    [heldIndex, heldX, heldY]
  )
  const downId = useSharedValue(-1)
  const downX = useSharedValue(0)
  const downY = useSharedValue(0)
  // Never active, so it takes the touch from no one: neither the press's
  // responder nor the views under it.
  const watching = useMemo(
    () => ({
      cancelsJSResponder: false,
      cancelsTouchesInView: false,
      onTouchesDown: (event: GestureTouchEvent) => {
        'worklet'
        const first = event.changedTouches[0]
        if (event.numberOfTouches !== 1 || first == null) return
        downId.value = first.id
        downX.value = first.absoluteX
        downY.value = first.absoluteY
      },
      onTouchesMove: (event: GestureTouchEvent) => {
        'worklet'
        if (heldIndex.value < 0) return
        for (const one of event.allTouches) {
          if (one.id !== downId.value) continue
          heldX.value = one.absoluteX - downX.value
          heldY.value = one.absoluteY - downY.value
        }
      }
    }),
    [downId, downX, downY, heldIndex, heldX, heldY]
  )
  const watcher = useManualGesture(watching)

  const [coalescing, setCoalescing] = useState(false)
  const [release] = useState(() => new GridRelease(setCoalescing))
  useEffect(
    () => () => {
      release.dispose()
    },
    [release]
  )
  const armed = mc.armedTile
  // The tile picked up follows the finger from its next move; put down, its
  // own settle (each tile's effect, which runs before this one) has already
  // taken where it was drawn.
  useLayoutEffect(() => {
    scheduleOnUI((index: number) => {
      'worklet'
      heldIndex.value = index
      heldX.value = 0
      heldY.value = 0
    }, armed ?? -1)
  }, [armed, heldIndex, heldX, heldY])

  // The grid's own press does the rest — a tap's square, a scrub, a crawl,
  // a tile picked up — from the same points the browser hands it.
  const onGrant = (event: GestureResponderEvent): void => {
    const { identifier, locationX, locationY, pageX, pageY } = event.nativeEvent
    const id = Number(identifier)
    probe(
      `grant id=${id} ts=${Math.round(Number(event.nativeEvent.timestamp)) % 10_000_000} y=${Math.round(locationY)}`
    )
    const tile = tileAt(mc.rects, locationX, locationY)
    if (!pressStart(id, locationX, locationY, tile)) return
    release.contact(
      locationX,
      locationY,
      block,
      mc.controlsShown ? icons : null
    )
    touch.current = {
      id,
      x: locationX,
      y: locationY,
      pageX,
      pageY,
      tile,
      carried: false,
      target: null
    }
  }

  const onMove = (event: GestureResponderEvent): void => {
    const held = touch.current
    if (held == null) return
    const x = event.nativeEvent.pageX - held.pageX
    const y = event.nativeEvent.pageY - held.pageY
    if (beyondSlop(x, y)) release.finish()
    pressMove(held.id, held.x + x, held.y + y)
    if (held.tile == null || armed !== held.tile) return
    // The tile is under the finger already (`heldX`); the grid hears only
    // of the first move and of a change of the slot it would land in.
    const { target } = dragSlots(mc.rects, columns, held.tile, { x, y })
    if (held.carried && target === held.target) return
    held.carried = true
    held.target = target
    moveTile(held.tile, x, y)
  }

  const onRelease = (event: GestureResponderEvent): void => {
    probe(
      `release ts=${Math.round(Number(event.nativeEvent.timestamp)) % 10_000_000} held=${touch.current == null ? 0 : 1}`
    )
    const held = touch.current
    if (held == null) return
    touch.current = null
    const x = event.nativeEvent.pageX - held.pageX
    const y = event.nativeEvent.pageY - held.pageY
    const mode = pressEnd(held.id, held.x + x, held.y + y)
    if (Platform.OS === 'ios' && mode === 'held') release.begin()
    else release.lifted()
    // Always: the picture goes back when the press meant nothing.
    if (held.tile != null) {
      const carried = mode === 'reorder'
      dropTile(held.tile, carried ? x : 0, carried ? y : 0)
    }
  }

  const onTerminate = (): void => {
    probe(`terminate held=${touch.current == null ? 0 : 1}`)
    const held = touch.current
    if (held == null) return
    touch.current = null
    release.finish()
    pressCancel(held.id)
    if (held.tile != null) dropTile(held.tile, 0, 0)
  }

  const notice = mc.ended
    ? lstrings.angles_all_ended
    : mc.waiting
      ? lstrings.angles_waiting
      : null

  return (
    <Reanimated.View style={[styles.screen, sheetStyle]} {...swipe.panHandlers}>
      {/* The sheet's own: it can be pulled down. In the top inset, above
          the pictures, and never one of the video controls. */}
      <View
        testID="sheet-grabber"
        accessible
        accessibilityLabel={lstrings.angles_swipe_to_close}
        style={[
          styles.grabber,
          {
            left: width / 2 - GRABBER_WIDTH / 2,
            top: Math.max(6, (safe.y - GRABBER_HEIGHT) / 2)
          }
        ]}
        pointerEvents="none"
      />
      <Text
        testID="scrubProbe"
        accessible
        accessibilityLabel={`scrubProbe ${probeText()}`}
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: 2,
          height: 2,
          opacity: 0.05,
          fontSize: 1
        }}
      >
        .
      </Text>
      <GestureDetector gesture={watcher}>
        <View style={[styles.box, { left: 0, top: 0, width, height }]}>
          {mc.chosen.map((video, index) => (
            <Tile
              key={video.id}
              index={index}
              videoId={video.id}
              url={mc.urls[video.id] ?? null}
              openAtSec={openingSec(video.id)}
              unavailable={mc.urls[video.id] === null}
              onGiveUp={askAgain}
              // Silent throughout a crawl, whichever angle is heard.
              muted={
                mc.slow !== 0 ||
                video.id !== mc.heardId ||
                mc.soundBlocked ||
                mc.soundOff ||
                mc.gameDucked
              }
              deferGridRelease={coalescing}
              onAttaching={attaching}
              onAttached={attached}
              wantsToPlay={() => mc.intents.current.get(video.id) === true}
              rect={mc.shownRects[index] ?? NO_RECT}
              dragged={mc.drag?.index === index}
              standingAside={mc.drag != null && mc.drag.index !== index}
              held={held}
              reduced={reduced}
              armed={armed === index}
              name={mc.names.get(video.id) ?? video.title}
              parked={mc.tiles[video.id]?.parked ?? null}
              waiting={tileWaiting(video.id)}
              unplaceable={video.startAt == null}
              takeRef={takeElement(video.id)}
              onWallMapping={mc.takeMapping(video.id)}
              heard={video.id === mc.heardId}
              logo={
                logoPlacement == null || sponsors?.logo == null
                  ? null
                  : { ...sponsors.logo, placement: logoPlacement }
              }
            />
          ))}

          <SponsorReel
            reels={reels ?? []}
            wallNow={wallNow}
            rect={layout.reel}
            muted={mc.soundOff || mc.soundBlocked || mc.slow !== 0}
            paused={!mc.playing}
            game={
              props.gameId == null
                ? undefined
                : {
                    id: props.gameId,
                    leagueId: sponsors?.leagueId ?? null,
                    live: props.videos.some(video => video.status === 'live')
                  }
            }
          />

          <GridScoreboard board={board} layout={layoutFor} />

          {/* Every touch on the grid, over the tiles and under the bar. */}
          <View
            testID="grid-touches"
            style={styles.touches}
            onStartShouldSetResponder={() => true}
            // A press still waiting to be something lets the sheet's swipe
            // have the finger; a scrub, a crawl or a carried tile keeps it.
            onResponderTerminationRequest={() =>
              touch.current == null || pressYields(touch.current.id)
            }
            onResponderGrant={onGrant}
            onResponderMove={onMove}
            onResponderRelease={onRelease}
            onResponderTerminate={onTerminate}
          />

          {/* The controls, over the touches, on the block of videos. */}
          <View
            style={[styles.controls, { left: 0, top: 0, width, height }]}
            pointerEvents="box-none"
          >
            <View
              style={[
                styles.flashBox,
                { left: block.x, top: block.y, width: block.w, height: block.h }
              ]}
              pointerEvents="none"
            >
              <SeekFlashView flash={mc.flash} />
            </View>
            <ZoneIcons
              icons={icons}
              visible={mc.controlsShown}
              playing={mc.playing}
              soundOff={mc.soundOff}
            />
            {/* Top right of the block, clear of the finger holding the crawl
              on the right, and stepped left of the way out while that
              shows. */}
            <SlowMoBadge
              rate={mc.slow}
              top={block.y + gap}
              right={
                blockRight + gap + (mc.controlsShown ? exitClearance(theme) : 0)
              }
            />
            <ExitButton
              onPressStateChange={mc.handleControlsPressed}
              visible={mc.controlsShown}
              onPress={() => {
                close()
              }}
              top={exitTop - gap}
              right={blockRight}
            />

            {/* On the pictures, below the board's band: over the band it would
            hide the score. Fades in and out, as the tiles' own notice does;
            keyed by its words, so a change of them cross-fades. */}
            {notice != null ? (
              <Reanimated.View
                key={notice}
                entering={FADE_IN}
                exiting={FADE_OUT}
                style={[
                  styles.notice,
                  {
                    // At the top of the highest angle, as the browser's grid puts
                    // it, so it is never over the board.
                    top: Math.max(safe.y, topOfAngles(layout)) + gap
                  }
                ]}
                pointerEvents="none"
              >
                <Text style={styles.noticeText}>{notice}</Text>
              </Reanimated.View>
            ) : null}

            {mc.take != null && mc.atWallMs != null ? (
              <MultiCamBar
                onJumpToPresent={mc.anyLive ? mc.jumpToPresent : undefined}
                onPressStateChange={mc.handleControlsPressed}
                window={mc.take}
                atMs={mc.atWallMs}
                angles={mc.barAngles(mc.take)}
                zeroMs={mc.zeroMs}
                onTrackRect={setTrackRect}
                visible={mc.scrubShown}
                frame={{
                  left: block.x,
                  width: block.w,
                  bottom: height - (block.y + block.h)
                }}
              />
            ) : null}
          </View>
        </View>
      </GestureDetector>
    </Reanimated.View>
  )
}

const NO_RECT: Rect = { x: 0, y: 0, w: 0, h: 0 }

/**
 * A pull let go short of closing, or taken away: the sheet eases back up to
 * its place, never past it; with Reduce Motion on, it dips out and back in
 * there.
 */
function settleSheet(
  translateY: SharedValue<number>,
  opacity: SharedValue<number>,
  reduced: boolean
): void {
  if (reduced) {
    opacity.value = withSequence(
      ReduceMotion.Never,
      withTiming(0, DIP),
      withTiming(1, RISE)
    )
    translateY.value = atDip(0)
    return
  }
  translateY.value = withTiming(0, SLIDE)
}

function Tile(props: {
  /** Its place in the grid's order. */
  index: number
  videoId: string
  url: string | null
  /** Where its phone player opens a new source (`VideoViewProps.openAtSec`). */
  openAtSec: number | null
  unavailable: boolean
  onGiveUp: (videoId: string) => void
  muted: boolean
  deferGridRelease: boolean
  onAttaching: (id: string) => number | null
  onAttached: (id: string, element: TileHandle, toSec: number | null) => void
  wantsToPlay: () => boolean
  /** Its slot, or the one it stands aside to while another is carried. */
  rect: Rect
  /** It is the tile carried. */
  dragged: boolean
  /** Another tile is carried. */
  standingAside: boolean
  /** The tile a held finger carries, which is drawn under it. */
  held: HeldTile
  /** Reduce Motion: it fades to a new slot rather than travelling. */
  reduced: boolean
  /** Picked up, and waiting to be dropped. */
  armed: boolean
  name: string
  parked: ParkReason | null
  waiting: boolean
  unplaceable: boolean
  takeRef: (node: TileHandle | null) => void
  /** Where its player says it has no dates of its own (`PlayIntent`). */
  onWallMapping: (mapping: WallMapping | null) => void
  heard: boolean
  /** The game's sponsor logo, drawn in the picture's upper right. */
  logo?: (GameSponsorLogo & { placement: LogoPlacement }) | null
}): React.ReactElement {
  const {
    index,
    videoId,
    url,
    rect,
    dragged,
    standingAside,
    held,
    reduced,
    armed,
    name,
    parked,
    unavailable,
    unplaceable,
    waiting,
    heard,
    muted,
    takeRef
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const notice = tileNotice({ unavailable, unplaceable, parked, waiting })
  const [handle, setHandle] = useState<TileHandle | null>(null)
  useVideoAnalytics(handle, videoId, url, heard)
  const takeHandle = useCallback((next: VideoHandle | null): void => {
    setHandle(next)
  }, [])

  useEffect(() => {
    takeRef(handle)
    return () => {
      takeRef(null)
    }
  }, [handle, takeRef])

  // Until its first picture the tile says it is loading, rather than leaving
  // a black square to explain itself.
  const [hasPicture, setHasPicture] = useState(false)
  useEffect(() => {
    setHasPicture(handle != null && handle.readyState >= 2)
    if (handle == null) return
    const drew = (): void => {
      setHasPicture(true)
    }
    handle.addEventListener('loadeddata', drew)
    return () => {
      handle.removeEventListener('loadeddata', drew)
    }
  }, [handle, url])

  // This tile's own source, attached when it has one and detached with it.
  // The play intent is the grid's, which pauses tiles itself.
  useEffect(() => {
    const { onAttaching, onAttached, onGiveUp, wantsToPlay, onWallMapping } =
      props
    if (handle == null || url == null) return
    const toSec = onAttaching(videoId)
    const detach = attachHls(
      handle,
      url,
      () => {
        onGiveUp(videoId)
      },
      { wantsToPlay, onWallMapping, surface: 'grid' }
    )
    const start = (): void => {
      onAttached(videoId, handle, toSec)
    }
    if (handle.readyState >= 1) start()
    else handle.addEventListener('loadedmetadata', start, { once: true })
    return () => {
      handle.removeEventListener('loadedmetadata', start)
      detach()
    }
    // The source and which video it is. Muting and playing are handled
    // elsewhere; including them here would reset the player on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle, url, videoId])

  useEffect(() => {
    if (handle != null) handle.muted = muted
  }, [handle, muted])

  // Where it is drawn, on the UI thread: its slot, the slide that eases it
  // there, and the finger's travel while it is the tile held.
  const left = useSharedValue(rect.x)
  const top = useSharedValue(rect.y)
  const width = useSharedValue(rect.w)
  const height = useSharedValue(rect.h)
  const slideX = useSharedValue(0)
  const slideY = useSharedValue(0)
  const raised = useSharedValue(1)
  const opacity = useSharedValue(1)
  const motion = useMemo<TileMotion>(
    () => ({ left, top, width, height, slideX, slideY, raised, opacity }),
    [left, top, width, height, slideX, slideY, raised, opacity]
  )
  const drawn = useAnimatedStyle(() => {
    const holding = held.index.value === index
    return {
      left: left.value,
      top: top.value,
      width: width.value,
      height: height.value,
      opacity: opacity.value,
      zIndex: holding ? 2 : raised.value,
      transform: [
        { translateX: slideX.value + (holding ? held.x.value : 0) },
        { translateY: slideY.value + (holding ? held.y.value : 0) }
      ]
    }
  })
  // Each change of its slot, or of the drag, is one move on the UI thread.
  const last = useRef({ rect, standingAside, dragged })
  useLayoutEffect(() => {
    const slot = { x: rect.x, y: rect.y, w: rect.w, h: rect.h }
    const next = { rect: slot, standingAside, dragged }
    const move = tileMove(last.current, next)
    last.current = next
    if (move === 'none') return
    scheduleOnUI(() => {
      'worklet'
      moveTileTo(motion, held, move, slot, reduced)
    })
  }, [
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    standingAside,
    dragged,
    motion,
    held,
    reduced
  ])

  return (
    <Reanimated.View
      // A picture, named for its angle, to assistive technology — and to the
      // end-to-end suite, which finds each tile's place on the glass by it.
      accessible
      accessibilityRole="image"
      accessibilityLabel={sprintf(lstrings.angles_tile_label, name)}
      style={[styles.tile, drawn]}
      pointerEvents="none"
    >
      <VideoView
        source={url}
        openAtSec={props.openAtSec}
        onHandle={takeHandle}
        resizeMode="contain"
        buffer={TILE_BUFFER}
        gridTransport
        deferGridRelease={props.deferGridRelease}
        // The heard tile takes the audio session, as the videos page's
        // player does: sound with the ring switch on silent.
        primary={heard}
      />
      {props.logo != null ? (
        <SponsorLogoOverlay
          logo={props.logo}
          tile={{ x: 0, y: 0, w: rect.w, h: rect.h }}
          placement={props.logo.placement}
        />
      ) : null}
      {armed ? (
        // Fades in as the hold picks it up, and out as it is put down.
        <Reanimated.View
          testID="tile-armed"
          entering={FADE_IN}
          exiting={FADE_OUT}
          style={styles.tileArmed}
        />
      ) : null}
      <ParkedNotice
        text={
          parked != null || unavailable || unplaceable || waiting || !hasPicture
            ? notice
            : null
        }
      />
    </Reanimated.View>
  )
}

/** The grabber's size, in points. */
const GRABBER_WIDTH = 36
const GRABBER_HEIGHT = 5

const getStyles = cacheStyles((theme: Theme) => ({
  screen: {
    flex: 1,
    backgroundColor: '#000000'
  },
  grabber: {
    position: 'absolute',
    width: GRABBER_WIDTH,
    height: GRABBER_HEIGHT,
    borderRadius: GRABBER_HEIGHT / 2,
    backgroundColor: 'rgba(255, 255, 255, 0.6)',
    // Over the pictures where they reach the top, under nothing.
    zIndex: 9
  },
  box: {
    position: 'absolute',
    overflow: 'hidden'
  },
  touches: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 3
  },
  controls: {
    position: 'absolute',
    zIndex: 4
  },
  flashBox: {
    position: 'absolute'
  },
  tile: {
    position: 'absolute',
    overflow: 'hidden',
    backgroundColor: '#000000'
  },
  tileArmed: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 3,
    borderColor: theme.activeColor
  },
  notice: {
    position: 'absolute',
    // Its top is the band's bottom, set where it is drawn.
    zIndex: 6,
    alignSelf: 'center',
    paddingVertical: theme.rem(theme.spaceXsRem),
    paddingHorizontal: theme.rem(theme.spaceMdRem),
    borderRadius: theme.rem(1),
    backgroundColor: 'rgba(0, 0, 0, 0.7)'
  },
  noticeText: {
    color: '#ffffff',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125)
  }
}))
