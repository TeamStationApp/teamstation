import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import { Text, View } from 'react-native'

import type { VideoSummary } from '../../common/api'
import type { LogoPlacement } from '../../common/nodeSettings'
import type { GameSponsorLogo } from '../../common/sponsors/types'
import { webStyle } from '../components/glass'
import { PaneFrameContext, usePaneFrame } from '../components/useBreakpoint'
import { lstrings, sprintf } from '../locales/strings'
import { useVideoAnalytics } from '../observability/useVideoAnalytics'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { attachHls } from './attachHls'
import { playerDebug } from './debugFlag'
import { SeekFlashView, SlowMoBadge } from './GestureFeedback'
import type { ParkReason } from './multiCam/align'
import { ExitButton, exitClearance, gridControls } from './multiCam/barParts'
import { useFullScreen } from './multiCam/fullScreen'
import { edgeToEdge, type Rect } from './multiCam/layout'
import {
  type PlayerLayout,
  playerLayout,
  type PlayerLayoutInput,
  reelHasPlace,
  topOfAngles
} from './multiCam/playerLayout'
import { tileNotice } from './multiCam/tileNotice'
import {
  type MultiCamProps,
  type PressMode,
  type TileHandle,
  useMultiCam
} from './multiCam/useMultiCam'
import { MultiCamBar } from './MultiCamBar'
import { playableHere } from './playable'
import type { PlayIntent } from './playIntent'
import {
  GridScoreboard,
  useGridBoard
} from './scoreboardOverlay/GridScoreboard'
import type { Size } from './scoreboardOverlay/overlayLayout'
import { isLanding } from './seekLanding'
import { reelAspect } from './sponsors/reelTimeline'
import { SponsorLogoOverlay } from './sponsors/SponsorLogoOverlay'
import { SponsorReel } from './sponsors/SponsorReel'
import { type GameAudio, useGameVolume } from './sponsors/useGameVolume'
import { useReelNow } from './sponsors/useReelNow'
import { useScreenInsets } from './useScreenInsets'
import type { WallMapping } from './wallMapping'
import { ZoneIcons } from './ZoneIcons'

export type MultiCamViewProps = MultiCamProps

/**
 * The tile the grid's logic holds, for a browser's own element.
 *
 * The one place the seam is crossed: in a browser the element is everything
 * `TileHandle` describes, under the DOM's own types.
 */
function asTile(element: HTMLVideoElement): TileHandle {
  return element
}

/**
 * A mouse button other than the main one.
 *
 * A right click is the browser's menu and a middle click its scroll, and
 * neither is a tap on the picture — a long right press used to start a crawl.
 */
function otherButton(event: { pointerType: string; button: number }): boolean {
  return event.pointerType === 'mouse' && event.button !== 0
}

/**
 * How much of the picture the `?debug=1` readout may cover, from the top of
 * the topmost angle: the half above the e2e rig's burned-in counter, which
 * starts at 0.56 of the picture (`testPattern.ts` `LAYOUT.counter.y`).
 */
export const READOUT_PICTURE_SHARE = 0.5

/** Of the player's width, the most the readout may take. */
const READOUT_WIDTH_SHARE = 0.6

/**
 * The `?debug=1` readout's bounds, in pixels, for its own box (`top` is the
 * box's top): no wider than `READOUT_WIDTH_SHARE` of the player, and ending
 * `READOUT_PICTURE_SHARE` down the topmost angle, or at once when it starts
 * below that. On the positioned box itself, never on a line inside it: the
 * box is as big as its lines, so a share of it bounds nothing.
 */
export function readoutBounds(
  layout: PlayerLayout,
  size: { width: number; height: number },
  top: number
): { maxWidth: number; maxHeight: number } {
  const topmost = layout.tiles.reduce<Rect | null>(
    (found, tile) => (found == null || tile.y < found.y ? tile : found),
    null
  )
  const bottom = topOfAngles(layout) + READOUT_PICTURE_SHARE * (topmost?.h ?? 0)
  return {
    maxWidth: READOUT_WIDTH_SHARE * size.width,
    maxHeight: Math.max(0, bottom - top)
  }
}

/** The readout's own trace lines (`playerTrace.ts`), drawn after the rest. */
function isTraceLine(line: string): boolean {
  return line.startsWith('trace ')
}

/**
 * Four angles of one game, playing together, in a browser.
 *
 * The pictures are ours to place, so the browser's own controls are off and
 * `MultiCamBar` draws the only ones there are. What the grid decides lives in
 * `useMultiCam`, shared with the phone's view; this file is the part that has
 * to touch the DOM — the elements, the pointer, the page behind, and the
 * browser's full screen.
 *
 * It lives inside the game screen rather than on a route of its own, because
 * this app renders only the top of its navigation stack and a route would tear
 * the game screen — and its player — down on the way in. That leaves the
 * single player mounted underneath, which is why it is suspended while this is
 * up: five decoders on a phone is not four, and two capture-phase key
 * listeners would both answer an arrow.
 */
export function MultiCamView(props: MultiCamViewProps): React.ReactElement {
  const { onClose } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  // The pane it covers: the window, or beside Tess's chat the rest of it.
  const frame = useContext(PaneFrameContext)
  const { height, width } = usePaneFrame()
  // Either way up: sideways a two-by-two grid, upright one column.
  const landscape = width > height
  /**
   * `?debug=1`, which draws what each tile is actually doing.
   *
   * Written because the view's own account of itself — "camera catching up",
   * "waiting for the pictures" — is a conclusion, and a conclusion is no use
   * to somebody on a gigabit line who can see the same view stall. This shows
   * the numbers it reached that conclusion from.
   */
  const debug = useMemo(() => playerDebug(), [])
  // Per angle: a game's angles can mix HEVC and H.264, and a browser that
  // decodes only one plays those and says so on the others. The browser is
  // asked once for each codec, since the grid draws again every second.
  const playable = useMemo(() => {
    const answers = new Map<string | null, boolean>()
    return ({ codecs }: Pick<VideoSummary, 'codecs'>): boolean => {
      const answer = answers.get(codecs) ?? playableHere(codecs)
      answers.set(codecs, answer)
      return answer
    }
  }, [])
  const othersPlay = useMemo(
    () => props.videos.some(playable),
    [props.videos, playable]
  )

  // The game's board and box score, at the wall time of the master tile's
  // frame, and the angles around them (`playerLayout`).
  const board = useGridBoard(props)
  // The game's sponsor logo on every tile: upright by the portrait
  // placement, sideways by the grid's, or the single camera's for one
  // picture alone.
  const sponsors = props.sponsors ?? null
  // Under the rounded corners and the camera while the grid is up: the
  // pictures run to the edges, and the board, the box and the controls keep
  // to what the hardware leaves.
  const insets = useScreenInsets()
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
  // top, the scrub line on its bottom. In the pane's coordinates, as the
  // tiles are.
  const { block, gap, icons, exitTop, blockRight } = gridControls(
    theme,
    layout,
    safe,
    width,
    zoomedIndex
  )
  /**
   * A pointer's place in the pane: the tiles, the block and the press grid
   * are laid out in it, and beside Tess's chat it does not start at the
   * window's corner.
   */
  const frameLeft = frame?.x ?? 0
  const frameTop = frame?.y ?? 0
  const paneX = (clientX: number): number => clientX - frameLeft
  const paneY = (clientY: number): number => clientY - frameTop
  const close = (): void => {
    onClose(mc.wallNow() ?? mc.atWallMs, mc.playing)
  }
  /** The grid's own toggle, for a highlight's end, which the hook calls. */
  const pauseRef = useRef<() => void>(() => undefined)
  const mc = useMultiCam(
    {
      ...props,
      // A highlight's end stops the pictures there, and leaves the view up:
      // the website's full screen is the browser's to leave.
      onEndReached: () => {
        props.onEndReached?.()
        pauseRef.current()
      }
    },
    {
      width,
      height,
      debug,
      block,
      icons,
      onCorner: () => {
        close()
      },
      rects: layout.tiles,
      fallbackMapping: board.mappingOf,
      playable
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
  pauseRef.current = () => {
    if (mc.playing) mc.toggle()
  }
  const {
    askAgain,
    attaching,
    attached,
    pressStart,
    pressMove,
    pressEnd,
    pressCancel,
    setTrackRect,
    showBar,
    showControls,
    moveTile,
    dropTile,
    takeElement,
    tileWaiting,
    barAngles
  } = mc

  // The track says where it is in the window; the press grid works in the
  // pane. Kept, so the bar measures again only when it moves.
  const takeTrackRect = useCallback(
    (rect: Rect): void => {
      setTrackRect({ ...rect, x: rect.x - frameLeft, y: rect.y - frameTop })
    },
    [setTrackRect, frameLeft, frameTop]
  )

  // A mouse over the press grid calls up its group, as a tap there does: the
  // scrub line over the bottom row, the controls above it. A mouse only: a
  // finger's `pointermove` is a drag, and belongs to the tiles.
  // The same reading of a point as a press makes: an icon moved into
  // another square, while it shows, is its own.
  const barRoot = useRef<HTMLDivElement | null>(null)
  const hoverRef = useRef({ block, icons, shown: mc.controlsShown })
  hoverRef.current = { block, icons, shown: mc.controlsShown }
  useEffect(() => {
    const hover = (event: PointerEvent): void => {
      // A mouse with a button held is dragging: the press's, not a hover.
      if (event.pointerType !== 'mouse' || event.buttons !== 0) return
      const held = hoverRef.current
      const x = event.clientX - frameLeft
      const y = event.clientY - frameTop
      // Only over the block of videos: a mouse over Tess's chat beside the
      // pane, or the page around it, is not over a square.
      const { block: over } = held
      if (
        x < over.x ||
        x > over.x + over.w ||
        y < over.y ||
        y > over.y + over.h
      )
        return
      showControls()
    }
    document.addEventListener('pointermove', hover)
    return () => {
      document.removeEventListener('pointermove', hover)
    }
  }, [showControls, frameLeft, frameTop])

  /**
   * The keyboard calls the bar up too, and Tab takes the focus into it.
   *
   * A hidden bar is inert, so Tab alone cannot be trusted to reach it: the
   * focus may move before React has drawn the bar as visible, and then lands
   * on the page behind the view instead. So a Tab from outside the bar is taken over —
   * the bar is shown, and once it has been drawn the focus goes to its first
   * control, or its last for Shift-Tab. Inside the bar, Tab is left alone and
   * only keeps it up. The keys the view answers show it as well, so a seek
   * from the keyboard shows where it went.
   */
  useEffect(() => {
    const keys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
    const down = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const bar = barRoot.current
      if (bar == null) return
      if (event.key === 'Tab') {
        // Both groups: the ✕ is reached by the keyboard as well.
        showBar()
        showControls()
        if (bar.contains(document.activeElement)) return
        event.preventDefault()
        const backwards = event.shiftKey
        requestAnimationFrame(() => {
          const controls = barRoot.current?.querySelectorAll<HTMLElement>(
            'button, [tabindex="0"]'
          )
          if (controls == null || controls.length === 0) return
          controls[backwards ? controls.length - 1 : 0]?.focus()
        })
        return
      }
      if (keys.has(event.key) || event.key === ' ' || event.key === 'k') {
        showBar()
      }
    }
    window.addEventListener('keydown', down, true)
    return () => {
      window.removeEventListener('keydown', down, true)
    }
  }, [showBar, showControls])

  // Black around the view as well as under it. Safari keeps the page out of
  // the notch and the home indicator when a phone is held sideways, and
  // paints those two strips in the page's own background — the app's pale
  // green-grey, which read as white bars either side of the pictures.
  useEffect(() => {
    const html = document.documentElement
    const body = document.body
    const theme = document.querySelector('meta[name="theme-color"]')
    const before = {
      html: html.style.backgroundColor,
      body: body.style.backgroundColor,
      theme: theme?.getAttribute('content') ?? null
    }
    html.style.backgroundColor = '#000000'
    body.style.backgroundColor = '#000000'
    theme?.setAttribute('content', '#000000')
    // A long press is a crawl or a move here, never a selection: Safari
    // answered one by selecting the whole view and offering to copy it. Set
    // on the body, where the prefixed names reach the browser as written.
    const unselectable = [
      'user-select',
      '-webkit-user-select',
      '-webkit-touch-callout'
    ]
    const selecting = unselectable.map(name =>
      body.style.getPropertyValue(name)
    )
    for (const name of unselectable) body.style.setProperty(name, 'none')
    return () => {
      unselectable.forEach((name, index) => {
        body.style.setProperty(name, selecting[index] ?? '')
      })
      html.style.backgroundColor = before.html
      body.style.backgroundColor = before.body
      if (before.theme != null) theme?.setAttribute('content', before.theme)
    }
  }, [])

  // Full screen, to the extent each browser allows, whichever way the screen
  // is turned. On an iPhone this is a swipe the viewer makes, and the layers
  // let it through to the page while it is wanted.
  const { swipeToHide } = useFullScreen(landscape, height)
  const touchAction = swipeToHide ? 'pan-y' : 'none'

  const notice = mc.ended
    ? lstrings.angles_all_ended
    : mc.waiting
      ? lstrings.angles_waiting
      : mc.soundBlocked
        ? lstrings.angles_tap_for_sound
        : swipeToHide
          ? lstrings.angles_swipe_full_screen
          : null

  // Into the document's own body, not into the screen that opened it.
  //
  // Two things go wrong without this, and both are invisible until it is on a
  // real page: the app's header is a later sibling with its own stacking
  // context, so it draws *over* a picture that is supposed to be the whole
  // screen; and `position: fixed` is measured against the nearest transformed
  // ancestor rather than the window, which a scroll view up the tree supplies
  // — so the grid started below the header and ran off the bottom by the same
  // amount.
  //
  // Beside Tess's chat it covers the pane rather than the window, so the
  // chat stays in view: the same fixed layer, placed on the pane's frame.
  return createPortal(
    <View
      style={[
        styles.overlay,
        frame != null &&
          webStyle({
            top: frame.y,
            left: frame.x,
            width: frame.width,
            height: frame.height,
            right: 'auto',
            bottom: 'auto'
          })
      ]}
    >
      {/* The black around the tiles, which takes the same squares they do. */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 0,
          touchAction
        }}
        onPointerDown={event => {
          if (otherButton(event)) return
          if (
            !pressStart(
              event.pointerId,
              paneX(event.clientX),
              paneY(event.clientY),
              null
            )
          ) {
            return
          }
          ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
        }}
        // The same press as on a tile: a drag scrubs, a hold crawls, a tap is
        // its square's.
        onPointerMove={event => {
          pressMove(event.pointerId, paneX(event.clientX), paneY(event.clientY))
        }}
        onPointerUp={event => {
          pressEnd(event.pointerId, paneX(event.clientX), paneY(event.clientY))
        }}
        onPointerCancel={event => {
          pressCancel(event.pointerId)
        }}
      />
      {mc.chosen.map((video, index) => (
        <Tile
          key={video.id}
          videoId={video.id}
          url={mc.urls[video.id] ?? null}
          unavailable={mc.urls[video.id] === null}
          unsupported={!playable(video)}
          othersPlay={othersPlay}
          codecs={video.codecs}
          onGiveUp={askAgain}
          // Silent throughout a crawl, whichever angle is heard: the sound
          // follows the moment, and a crawl across two recordings would
          // otherwise switch one on at a quarter speed.
          muted={
            mc.slow !== 0 ||
            video.id !== mc.heardId ||
            mc.soundBlocked ||
            mc.soundOff ||
            mc.gameDucked
          }
          onAttaching={attaching}
          onAttached={attached}
          wantsToPlay={() => mc.intents.current.get(video.id) === true}
          buffer={mc.bufferFor(video.id)}
          isLive={
            video.status === 'live' && props.isLive != null
              ? liveCheck(props.isLive, video.id)
              : undefined
          }
          rect={mc.shownRects[index] ?? { x: 0, y: 0, w: 0, h: 0 }}
          dragging={mc.drag?.index === index ? mc.drag : null}
          standingAside={mc.drag != null && mc.drag.index !== index}
          name={mc.names.get(video.id) ?? video.title}
          parked={mc.tiles[video.id]?.parked ?? null}
          waiting={tileWaiting(video.id)}
          unplaceable={video.startAt == null}
          takeRef={takeElement(video.id)}
          onWallMapping={mc.takeMapping(video.id)}
          onSoundHeld={() => {
            mc.soundHeld(video.id)
          }}
          touchAction={touchAction}
          heard={video.id === mc.heardId}
          logo={
            logoPlacement == null || sponsors?.logo == null
              ? null
              : { ...sponsors.logo, placement: logoPlacement }
          }
          armed={mc.armedTile === index}
          onPressStart={(pointerId, x, y) =>
            pressStart(pointerId, paneX(x), paneY(y), index)
          }
          onPressMove={(pointerId, x, y) => {
            pressMove(pointerId, paneX(x), paneY(y))
          }}
          onPressEnd={(pointerId, x, y) =>
            pressEnd(pointerId, paneX(x), paneY(y))
          }
          onPressCancel={pressCancel}
          onMove={(x, y) => {
            moveTile(index, x, y)
          }}
          onDrop={(x, y) => {
            dropTile(index, x, y)
          }}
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
      {/* Top right of the block, clear of the finger holding the crawl on
          the right, and stepped left of the way out while that shows. */}
      <SlowMoBadge
        rate={mc.slow}
        top={block.y + gap}
        right={blockRight + gap}
        clearance={exitClearance(theme)}
        buttonShown={mc.controlsShown}
      />
      <ExitButton
        onPressStateChange={mc.handleControlsPressed}
        visible={mc.controlsShown}
        onPress={close}
        top={exitTop - gap}
        right={blockRight}
      />

      {/* One at a time, most specific first: they share a place on the screen
          and two of them printed over each other unreadably. The swipe for
          full screen comes last, because it is advice about the browser and
          can wait while the pictures themselves have something to say. On
          the pictures, below the board's band: it is about them, and over
          the band it hid the score. */}
      {notice != null ? (
        <View
          style={[
            styles.notice,
            {
              // At the top of the highest angle: under the band upright, and
              // sideways with two angles, whose board rests on them; at the
              // top of the pictures otherwise.
              top:
                Math.max(safe.y, topOfAngles(layout)) +
                theme.rem(theme.spaceSmRem)
            }
          ]}
          pointerEvents="none"
        >
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      {debug && mc.readout.length > 0 ? (
        <View
          testID="playerReadout"
          style={[
            styles.readout,
            readoutBounds(
              layout,
              { width, height },
              theme.rem(theme.spaceSmRem)
            )
          ]}
          pointerEvents="none"
        >
          {mc.readout
            .filter(line => !isTraceLine(line))
            .map(line => (
              <Text key={line} style={styles.readoutText}>
                {line}
              </Text>
            ))}
          {/* Last, so a readout cut short at its bound loses these first;
              cut, they are still in the page, where the e2e rig reads them. */}
          {mc.readout.some(isTraceLine) ? (
            <Text style={styles.readoutText}>
              {mc.readout.filter(isTraceLine).join('\n')}
            </Text>
          ) : null}
        </View>
      ) : null}

      {mc.take != null && mc.atWallMs != null ? (
        <MultiCamBar
          onJumpToPresent={mc.anyLive ? mc.jumpToPresent : undefined}
          onPressStateChange={mc.handleControlsPressed}
          window={mc.take}
          atMs={mc.atWallMs}
          angles={barAngles(mc.take)}
          onTrackRect={takeTrackRect}
          onInteract={showBar}
          visible={mc.scrubShown}
          rootRef={barRoot}
          insets={insets}
          frame={{
            left: block.x,
            width: block.w,
            bottom: height - (block.y + block.h)
          }}
        />
      ) : null}
    </View>,
    document.body
  )
}

/** One tile's question to the server, about its own video. */
function liveCheck(
  isLive: (videoId: string) => Promise<boolean>,
  videoId: string
): () => Promise<boolean> {
  return async () => await isLive(videoId)
}

function Tile(props: {
  videoId: string
  /** This one has stopped drawing, and has been stopped long enough to say. */
  waiting: boolean
  url: string | null
  /** Its player has stopped trying; the address is what to try next. */
  onGiveUp: (videoId: string) => void
  muted: boolean
  /** Where this tile should start, and a note that it is not there yet. */
  onAttaching: (id: string) => number | null
  onAttached: (id: string, element: TileHandle, toSec: number | null) => void
  wantsToPlay: () => boolean
  /** How far ahead its source loads, and the grid's hold on that. */
  buffer: PlayIntent['buffer']
  /** For a tile that was live when it was opened (`PlayIntent.isLive`). */
  isLive?: PlayIntent['isLive']
  rect: Rect
  dragging: { x: number; y: number } | null
  /**
   * Another tile is being dragged, so this one slides to where it is told
   * rather than jumping. Only then: on the drop every tile is already where
   * it ends up except the one let go, which goes straight to its place.
   */
  standingAside: boolean
  name: string
  parked: ParkReason | null
  unplaceable: boolean
  /** Its media is not there — the server answered, and there is nothing to play. */
  unavailable: boolean
  /** Nothing in this browser can play it: nothing is attached. */
  unsupported: boolean
  /** It can play another of the game's videos. */
  othersPlay: boolean
  /** Its video's sample-entry tag, for the player to ask the browser about. */
  codecs: string | null
  takeRef: (node: TileHandle | null) => void
  /** Where its player hands its own wall-clock mapping. */
  onWallMapping: (mapping: WallMapping | null) => void
  /** Its player was left playing silent: its sound waits for a tap. */
  onSoundHeld: () => void
  /** `pan-y` while a swipe should reach the page and hide Safari's bars. */
  touchAction: 'none' | 'pan-y'
  /** True while this is the one being heard. */
  heard: boolean
  /** The view's press has picked this tile up, to be carried. */
  armed: boolean
  /**
   * The press itself, in window coordinates, for the view's squares, its
   * scrub and its hold. False when the view is ignoring this finger.
   */
  onPressStart: (pointerId: number, x: number, y: number) => boolean
  onPressMove: (pointerId: number, x: number, y: number) => void
  /** What the press had become when it came up. */
  onPressEnd: (pointerId: number, x: number, y: number) => PressMode | null
  onPressCancel: (pointerId: number) => void
  onMove: (x: number, y: number) => void
  onDrop: (x: number, y: number) => void
  /** The game's sponsor logo, drawn in the picture's upper right. */
  logo?: (GameSponsorLogo & { placement: LogoPlacement }) | null
}): React.ReactElement {
  const {
    rect,
    dragging,
    name,
    parked,
    unavailable,
    unsupported,
    unplaceable,
    waiting,
    takeRef,
    heard
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const element = useRef<HTMLVideoElement | null>(null)
  useVideoAnalytics(element, props.videoId, props.url, heard)
  /**
   * Whether this tile has drawn its first picture since its source was
   * attached. Until then it is black, and says it is loading rather than
   * leaving a black square to explain itself.
   */
  const [hasPicture, setHasPicture] = useState(false)
  useEffect(() => {
    const node = element.current
    setHasPicture(node != null && node.readyState >= 2)
    if (node == null) return
    const drew = (): void => {
      setHasPicture(true)
    }
    node.addEventListener('loadeddata', drew)
    return () => {
      node.removeEventListener('loadeddata', drew)
    }
  }, [props.url])

  // Its sound as the view wants it, set before its source is attached: the
  // first play of WebKit's own player is a silent one, and it puts back the
  // sound the view wants (`PlayIntent.muted`).
  const mutedNow = useRef(props.muted)
  mutedNow.current = props.muted
  // A tile landing a seek is left muted: the landing puts back `mutedNow`
  // when it lands, and unmuted now, outside a tap, an iPhone pauses it.
  useEffect(() => {
    const node = element.current
    if (node == null || (!props.muted && isLanding(node))) return
    node.muted = props.muted
  }, [props.muted])

  // This tile's own source, attached when it has one and detached with it.
  // The play intent is injected rather than read off the element's pause
  // events: the view pauses tiles itself — holding them while another stalls,
  // parking one that was not recording yet — and `attachHls` would otherwise
  // read every one of those as the viewer pressing pause and never resume this
  // tile after a media error again.
  useEffect(() => {
    const node = element.current
    const {
      url,
      videoId,
      onAttaching,
      onAttached,
      onGiveUp,
      wantsToPlay,
      buffer,
      isLive,
      onWallMapping,
      onSoundHeld,
      unsupported,
      codecs
    } = props
    if (node == null || url == null || unsupported) return
    const toSec = onAttaching(videoId)
    const detach = attachHls(
      node,
      url,
      () => {
        onGiveUp(videoId)
      },
      {
        wantsToPlay,
        buffer,
        isLive,
        onWallMapping,
        onSoundHeld,
        muted: () => mutedNow.current,
        startSec: toSec ?? undefined,
        surface: 'grid',
        codecs
      }
    )
    const start = (): void => {
      onAttached(videoId, asTile(node), toSec)
    }
    if (node.readyState >= 1) start()
    else node.addEventListener('loadedmetadata', start, { once: true })
    return () => {
      node.removeEventListener('loadedmetadata', start)
      detach()
    }
    // The source and which video it is. Muting and playing are handled
    // elsewhere; including them here would reset the element on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.url, props.videoId])

  /**
   * The press the view turns into a square's action, a scrub, a crawl or —
   * once it has picked this tile up — a drag that moves the picture.
   *
   * Not through the gesture library the single player uses, for two reasons
   * that are both about where this view lives: it is portalled into the
   * document body, outside the tree that library instruments, and the app is
   * web-only, so a pointer is a pointer. The same seam the game screen already
   * keeps for its `<video>` and its sticky `div`.
   */
  const dragFrom = useRef<{ x: number; y: number; id: number } | null>(null)
  /** It has been moved while picked up, and must go back if put down. */
  const carried = useRef(false)

  // Another finger has taken the press: a picture this tile had picked up
  // goes back where it was, and the finger that lifted it is done with it.
  const onDropRef = useRef(props.onDrop)
  onDropRef.current = props.onDrop
  useEffect(() => {
    if (props.armed || !carried.current || dragFrom.current == null) return
    carried.current = false
    onDropRef.current(0, 0)
  }, [props.armed])

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (otherButton(event)) return
    // A finger the view is ignoring — another is holding a crawl — is not
    // this tile's to follow either.
    if (!props.onPressStart(event.pointerId, event.clientX, event.clientY)) {
      return
    }
    ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
    dragFrom.current = {
      x: event.clientX,
      y: event.clientY,
      id: event.pointerId
    }
    carried.current = false
  }
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const from = dragFrom.current
    if (from?.id !== event.pointerId) return
    props.onPressMove(event.pointerId, event.clientX, event.clientY)
    if (!props.armed) return
    carried.current = true
    props.onMove(event.clientX - from.x, event.clientY - from.y)
  }
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const from = dragFrom.current
    if (from?.id !== event.pointerId) return
    dragFrom.current = null
    carried.current = false
    const mode = props.onPressEnd(event.pointerId, event.clientX, event.clientY)
    // Always: the parent puts the picture back when the press meant nothing.
    if (mode === 'reorder')
      props.onDrop(event.clientX - from.x, event.clientY - from.y)
    else props.onDrop(0, 0)
  }

  // What the tile is doing, as its label says it, for the e2e readings.
  const tileState = unsupported
    ? 'unsupported'
    : (parked ??
      (unavailable
        ? 'unavailable'
        : unplaceable
          ? 'unplaceable'
          : waiting
            ? 'waiting'
            : hasPicture
              ? 'playing'
              : 'loading'))
  return (
    <View
      // Which angle is heard, for the end-to-end suite, now that no name
      // chip on the picture says so.
      dataSet={{ tileState, heard: heard ? 'true' : 'false' }}
      // A picture, named for its angle, to assistive technology — and to the
      // end-to-end suite, which finds each tile's place on the glass by it.
      role="img"
      aria-label={sprintf(lstrings.angles_tile_label, name)}
      style={[
        styles.tile,
        {
          left: rect.x,
          top: rect.y,
          width: rect.w,
          height: rect.h,
          transform: [
            { translateX: dragging?.x ?? 0 },
            { translateY: dragging?.y ?? 0 }
          ],
          zIndex: dragging != null ? 2 : 1
        },
        props.standingAside ? styles.tileSliding : null
      ]}
    >
      <video
        ref={node => {
          element.current = node
          takeRef(node == null ? null : asTile(node))
        }}
        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        playsInline
      />
      {props.logo != null ? (
        <SponsorLogoOverlay
          logo={props.logo}
          tile={{ x: 0, y: 0, w: rect.w, h: rect.h }}
          placement={props.logo.placement}
        />
      ) : null}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          touchAction: props.touchAction,
          cursor: 'grab'
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={event => {
          if (dragFrom.current?.id !== event.pointerId) return
          dragFrom.current = null
          carried.current = false
          props.onPressCancel(event.pointerId)
          props.onDrop(0, 0)
        }}
      />
      {props.armed ? (
        <View style={styles.tileArmed} pointerEvents="none" />
      ) : null}
      {parked != null ||
      unsupported ||
      unavailable ||
      unplaceable ||
      waiting ||
      !hasPicture ? (
        <View style={styles.tileParked} pointerEvents="none">
          <Text style={styles.tileParkedText}>
            {tileNotice({
              unsupported,
              othersPlay: props.othersPlay,
              unavailable,
              unplaceable,
              parked,
              waiting
            })}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // Pinned to the window rather than to whatever happens to be positioned
  // above it in the tree: this is the whole screen while it is up. `fixed` is
  // a web value React Native has no name for, so it goes through the one cast
  // this app keeps for exactly that.
  overlay: webStyle({
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#000000',
    zIndex: 100
  }),
  tile: {
    position: 'absolute',
    overflow: 'hidden',
    backgroundColor: '#000000'
  },
  tileSliding: webStyle({
    transitionProperty: 'left, top',
    transitionDuration: '200ms',
    transitionTimingFunction: 'ease'
  }),
  tileArmed: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 3,
    borderColor: theme.activeColor
  },
  tileParked: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.55)'
  },
  tileParkedText: {
    color: '#ffffff',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    textAlign: 'center',
    paddingHorizontal: theme.rem(theme.spaceSmRem)
  },
  readout: {
    position: 'absolute',
    // Above the tiles and clear of the notice, which sits at the top middle.
    // Its bounds (`readoutBounds`) are measured from this top.
    zIndex: 6,
    top: theme.rem(theme.spaceSmRem),
    left: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(theme.spaceXsRem),
    paddingHorizontal: theme.rem(theme.spaceSmRem),
    borderRadius: theme.rem(0.375),
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    // Bounded where it is drawn (`readoutBounds`): what does not fit is cut.
    overflow: 'hidden'
  },
  readoutText: {
    color: '#9cff9c',
    fontFamily: 'monospace',
    fontSize: theme.rem(0.6875)
  },
  flashBox: {
    position: 'absolute',
    zIndex: 6
  },
  notice: {
    position: 'absolute',
    // Above the tiles, which stack explicitly: otherwise the pictures draw
    // over the words. Its top is the band's bottom, set where it is drawn.
    zIndex: 6,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem),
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
