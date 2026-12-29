import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

import type { TeamStationClient, VideoSummary } from '../../../common/api'
import type { GameSponsors } from '../../../common/sponsors/types'
import { lstrings } from '../../locales/strings'
import { watchForeground } from '../../sync/foreground'
import { CARD_HIDE_MS } from '../cardScrub'
import {
  angleOf,
  type GameClock,
  gameWindow,
  spanAt,
  useGameClock,
  wallCursor
} from '../gameClock'
import { type SeekFlash, useFlash } from '../GestureFeedback'
import { livePlaybackRetryDelay } from '../liveRejoin'
import { openBeforeEnd } from '../openAt'
import { markSeek } from '../playbackSession'
import { trace, traceLine } from '../playerTrace'
import type { PlayIntent } from '../playIntent'
import {
  type GridZone,
  type PlacedIcon,
  scrubFraction,
  worksWhileHidden,
  zoneAt
} from '../pressGrid'
import { isLanding, landHeldSeek, mayPlay } from '../seekLanding'
import { SLOW_RATE } from '../slowMotion'
import { volumeSettable } from '../sponsors/useGameVolume'
import { useKeyboardShortcuts } from '../useKeyboardShortcuts'
import { HAVE_CURRENT_DATA, HAVE_METADATA, seekableEndOf } from '../videoHandle'
import {
  type AngleVideo,
  placedAlone,
  secondsAt,
  wallAt,
  type Window,
  windowOf
} from '../wallClock'
import { MAPPING_WAIT_MS, type WallMapping } from '../wallMapping'
import {
  beyondSlop,
  gestureAction,
  HOLD_MS,
  STEP_SECONDS,
  STILL_FRACTION
} from '../zones'
import {
  correctionFor,
  endFor,
  everythingEnded,
  farSideOfHole,
  hasStalled,
  holdExpired,
  HOLE_PROBES_SEC,
  HOLE_SEC,
  isFinished,
  isOurSilence,
  JOIN_LEAD_SEC,
  liveOpeningMs,
  masterOf,
  NUDGE_MAX_SEC,
  nudgeRate,
  type ParkReason,
  type Placeable,
  WATCHDOG_MS,
  worthCorrecting
} from './align'
import type { BarAngle } from './barParts'
import {
  acrossStartHole,
  AHEAD_SEC,
  canStart,
  heldAhead,
  isDry,
  isReady,
  loadsItself,
  readyWhereItStands,
  REFILL_STRETCH_MAX,
  refilled,
  refillOverdue,
  refillStretch,
  refillWaitSec,
  START_GAP_SEC,
  strayed,
  TILE_BUFFER,
  type TileBuffer,
  toLeaveOut
} from './buffering'
import {
  aspectOf,
  dragSlots,
  gridShape,
  MAX_TILES,
  move,
  type Rect,
  swap,
  tileRects
} from './layout'
import { scrubSeeks } from './scrubSeeks'
import { angleLabels, soundAngle } from './takes'
import type { TileHandle } from './tileHandle'

export type { TileHandle }

/** One clock update per native video progress interval. */
const CRAWL_UPDATE_MS = 250

interface Crawl {
  rates: Map<string, number>
  lastUpdate: number
  timer: ReturnType<typeof setTimeout> | null
}

// Both the browser and React Native expose the monotonic performance clock.
function crawlTime(): number {
  return (
    globalThis as typeof globalThis & { performance: { now: () => number } }
  ).performance.now()
}

function slowTile(held: Crawl, id: string, tile: TileHandle): void {
  if (!held.rates.has(id)) held.rates.set(id, tile.playbackRate)
  if (tile.playbackRate !== SLOW_RATE) tile.playbackRate = SLOW_RATE
  if (!tile.muted) tile.muted = true
}

export interface MultiCamProps {
  client: TeamStationClient
  /**
   * The game the angles are of, whose scoreboard is drawn over them. Absent,
   * there is no board.
   */
  gameId?: string | null
  /**
   * The game's sponsorship, as the game screen reads it once for the card
   * and the grid (`useGameSponsors`): its logo on every tile and its reels.
   * None draws neither.
   */
  sponsors?: GameSponsors | null
  /** Every video of the game, for names and for the strips on the bar. */
  videos: VideoSummary[]
  /** The chosen angles, in quadrant order. */
  order: string[]
  /** Which tile is heard. */
  audioId: string | null
  /** Which tile fills the box, if any. */
  zoomedId: string | null
  /** Where to open, as an instant. */
  atMs?: number
  /**
   * Where a highlight stops, as an instant: `onEndReached` is called once
   * when the pictures get there, or when every recording has ended before
   * it. A seek the viewer makes past it lets it go. None for a game opened
   * without a highlight, which never stops on this.
   */
  endAtMs?: number | null
  onEndReached?: () => void
  onChange: (next: {
    order?: string[]
    audioId?: string | null
    zoomedId?: string | null
  }) => void
  /** Where the viewer now is, so the address can say so. */
  onMoment?: (wallMs: number) => void
  /**
   * The grid went, however it went — its ✕, or the browser's Back taking the
   * angles off the address — with where its pictures were then, or the
   * clock's reading where none was playing.
   */
  onGone?: (atWallMs: number | null, playing: boolean) => void
  /**
   * The viewer left, with the wall time the grid had got to, for the videos
   * page's player to pick up at; null before any tile has placed it. And
   * whether the grid was playing, for that player to carry on as it was.
   */
  onClose: (atWallMs: number | null, playing: boolean) => void
  /**
   * Whether the server still lists a video as live, for a tile whose live
   * playlist was closed under it (`PlayIntent.isLive`).
   */
  isLive?: (videoId: string) => Promise<boolean>
}

export interface MultiCamOptions {
  /** The box the tiles are laid out in. */
  width: number
  height: number
  /** Draw what each tile is doing (`?debug=1` on the web). */
  debug?: boolean
  /**
   * Each tile's rectangle, in reading order, as the player's layout puts
   * them around the board and the box score (`playerLayout`). Drags and
   * drops measure against them. Without them the tiles fill the box
   * (`tileRects`).
   */
  rects?: Rect[]
  /**
   * The box the press grid is laid on (`pressGrid.ts`): the block of videos,
   * kept inside the safe area (`controlBlock`). The whole box without it.
   */
  block?: Rect
  /**
   * Where the controls group's icons are drawn (`placeIcons`): a press on
   * one while they show runs it, wherever it was moved to.
   */
  icons?: PlacedIcon[]
  /**
   * A tap on the grid's top-right square while the controls are showing: the
   * way out. With them hidden, the same tap only shows them.
   */
  onCorner?: () => void
  /**
   * Called just before the tiles stand aside for a dragged one, so a phone
   * can animate the change it is about to draw.
   */
  beforeShuffle?: () => void
  /**
   * How long to wait before asking again for a live angle that has no
   * address yet, after so many asks; undefined to stop. Tests shorten it.
   */
  liveRetryDelay?: (asks: number) => number | undefined
  /**
   * A tile's mapping onto the wall clock when its player has none of its own:
   * the server's wall timeline for the video (`GridScoreboard`). Without
   * either, its start time places it. Undefined while the timeline is still
   * being fetched.
   */
  fallbackMapping?: (videoId: string) => WallMapping | null | undefined
  /**
   * Whether this browser can decode an angle (`playableHere` of its
   * `codecs`). One it cannot is never asked an address: it holds none, as an
   * angle whose media is gone does, so the sound, the clock and the opening
   * go to the angles that play. Without it every angle can.
   */
  playable?: (video: VideoSummary) => boolean
}

/**
 * How often a playing grid looks for a tile about to run dry.
 *
 * Faster than the watchdog, because the point is to stop everybody *before*
 * one of them stops on its own: at once a second a tile with half a second
 * left has usually frozen by the next look.
 */
export const DRY_CHECK_MS = 250

/**
 * How early the gate's look may come and still find a refill done. The gate
 * looks once a second, so the look that should find `refillSec` passed can
 * fire a millisecond short of it, and the grid then waits a whole second more.
 */
export const REFILL_SLACK_MS = 50

/** A phone tile refilling after it ran dry (`refillDone`). */
interface Refill {
  /** When it was last empty: when it ran dry, or a join's seek emptied it. */
  emptyAt: number
  /** When its player last said ready again; null while it is short. */
  readyAt: number | null
  /** Whether its player has said ready since it was last emptied. */
  saidReady: boolean
}

/** Tenths of a second from `since` to `now`, for the readout. */
function secondsSince(now: number, since: number | undefined): number {
  return Math.round((now - (since ?? now)) / 100) / 10
}

/** How often a joining tile looks to see whether the game has reached it. */
const JOIN_POLL_MS = 30

/**
 * A step the grid takes on a tile, in its `?debug=1` trace (`playerTrace.ts`):
 * `seek:<why>` for a place it sends it to, which the trace's times count
 * from, and `pause():<site>` for a pause. Nothing with the readout off.
 */
function noteTile(element: TileHandle, what: string): void {
  trace(element, what, what.startsWith('seek:') ? { seek: true } : undefined)
}

/**
 * Holds a tile paused, unless its player is landing a seek (`isLanding`):
 * that one plays, muted, only until the seek has finished, and pauses itself
 * there. Paused mid-seek, Safari's own player on an iPhone often never
 * finishes the seek, and the grid waited for it for good. So a tile still
 * seeking while it plays — sent while the grid ran it — is handed to its
 * landing (`landHeldSeek`) rather than paused.
 */
function holdPaused(element: TileHandle, site: string): void {
  if (isLanding(element)) return
  if (landHeldSeek(element)) {
    noteTile(element, `landing:${site}`)
    return
  }
  noteTile(element, `pause():${site}`)
  element.pause()
}

/**
 * Whether a tile is running: playing, and not only landing a seek, which
 * is a held tile still on its way to where it was sent.
 */
function runningNow(element: TileHandle): boolean {
  return !element.paused && !isLanding(element)
}

/**
 * How far from its picture a tile waiting where it stands starts looking
 * every `JOIN_POLL_MS`, and how long after it is set waiting: before that,
 * and while the view is paused, it is looked at once a second, as the
 * watchdog looks.
 */
const JOIN_NEAR_MS = 1000

/**
 * How long before the game reaches a tile waiting where it stands that it is
 * started: about what a player takes from being told to play to moving.
 */
const START_LEAD_MS = 150
/**
 * How long after a tile's pictures stop at a hole the grid looks to park it:
 * a timer's lateness, so the look lands inside the hole.
 */
const HOLE_EDGE_MARGIN_MS = 40

/** How far past the seekable end a tile's place may be and still count. */
const SEEKABLE_SLACK_SEC = 0.25

/** How long the bar stays up after the last touch of it. */
const BAR_HIDE_MS = CARD_HIDE_MS

export interface TileState {
  parked: ParkReason | null
  stalledSince: number | null
  ended: boolean
}

const freshTile = (): TileState => ({
  parked: null,
  stalledSince: null,
  ended: false
})

/** One finger on the view, followed from down to up. */
/**
 * What a press has become.
 *
 * - `pending`: down, and not yet anything; lifted under the tap slop it is a
 *   tap.
 * - `scrub`: it came down on the bottom row and went sideways, and moves the
 *   playhead to where the finger is on the scrub line.
 * - `held`: it rested on the middle-right square, and crawls until lifted.
 * - `reorder`: it rested on a tile of several, and carries the tile.
 * - `dead`: anything else; its lift does nothing.
 */
export type PressMode = 'pending' | 'held' | 'scrub' | 'reorder' | 'dead'

interface Press {
  pointerId: number
  x0: number
  y0: number
  /** The tile it came down on, or null on the black around them. */
  tile: number | null
  /** The square of the press grid it came down in. */
  zone: GridZone
  mode: PressMode
  /** Running while it may still become a hold. */
  timer: ReturnType<typeof setTimeout> | null
  /** It has moved beyond the tap slop, so its lift is not a tap. */
  travelled: boolean
  /** The scrub's next playhead, and the frame that will move there. */
  scrubTo: number | null
  frame: number
}

/** A tile being moved, by how far it has come from where it was picked up. */
export interface TileDrag {
  index: number
  x: number
  y: number
  /** The slot it would land in if it were let go now. */
  target: number | null
}

/** What a view gets from `useMultiCam`: the state to draw and what to call. */
export interface MultiCam {
  /** The angles on the grid, in quadrant order. */
  chosen: VideoSummary[]
  names: Map<string, string>
  /** Each angle's address; `null` when it cannot be played. */
  urls: Record<string, string | null>
  tiles: Record<string, TileState>
  playing: boolean
  atWallMs: number | null
  /**
   * Where the pictures are now, on the wall clock: the heard tile's frame, or
   * the clock where nothing plays. `atWallMs` is the watchdog's last reading,
   * up to a second behind a playing tile — a close that reported it came back
   * that much short.
   */
  wallNow: () => number | null
  /**
   * The tile the clock is read from (`masterOf`), as the watchdog last chose
   * it; null until it has.
   */
  masterId: string | null
  /** The player of one tile, while it has one. */
  elementOf: (id: string) => TileHandle | undefined
  /** The `debug` lines, when asked for. */
  readout: string[]
  ended: boolean
  waiting: boolean
  /** The heard tile is playing without sound until the next touch. */
  soundBlocked: boolean
  /**
   * A tile's player was left playing silent because its sound needs a tap
   * (`PlayIntent.onSoundHeld`): the heard one's is then held as a refused
   * play's is, until the next touch.
   */
  soundHeld: (id: string) => void
  heardId: string | null
  /**
   * The game's volume under a sponsor's reel, 0 to 1: set on the heard tile
   * only, the one whose sound plays.
   */
  setGameVolume: (volume: number) => void
  /**
   * Whether the heard tile's volume can be set (not in iOS Safari); null
   * while no tile is heard.
   */
  gameVolumeSettable: () => boolean | null
  /**
   * Where it cannot: the game is muted for a reel (true), and has the
   * viewer's own sound back after it (false).
   */
  setGameDucked: (ducked: boolean) => void
  /** The game is muted for a sponsor's reel. */
  gameDucked: boolean
  /** Where each tile rests. */
  rects: Rect[]
  /** The tile that takes the whole box, by its index in `rects`, or null. */
  zoomed: number | null
  /**
   * Where each tile is drawn: its resting place, or — while another is being
   * dragged — the place it has slid to, to show where that one would land.
   */
  shownRects: Rect[]
  /**
   * The stretch the bar scrubs: the game's window (`gameWindow`), from its
   * first picture to its last, whichever angles are on the grid; the chosen
   * angles' own (`windowOf`) until the clock has answered, and for a lone
   * recording no clock places.
   */
  take: Window | null
  /** The crawl's rate, or 0. */
  slow: number
  flash: SeekFlash | null
  /** The scrub line, shown together with every control. */
  scrubShown: boolean
  anyLive: boolean
  jumpToPresent: () => void
  /**
   * The controls above the scrub line, which show together: the sound, the
   * way out, ten seconds back, play or pause, ten seconds on.
   */
  controlsShown: boolean
  /** The sound is off, by the top-left square. */
  soundOff: boolean
  drag: TileDrag | null
  /** What the view wants each tile to be doing, for the source's recovery. */
  intents: { current: Map<string, boolean> }
  takeElement: (id: string) => (node: TileHandle | null) => void
  /** Where a tile's player hands its own wall-clock mapping (`PlayIntent`). */
  takeMapping: (id: string) => (mapping: WallMapping | null) => void
  attaching: (id: string) => number | null
  /**
   * Where a tile's phone player should open its source (`openAtSec`): the
   * second `attaching` would restore it to, for a recording; null for a live
   * angle, which joins at its live point, or with nothing to restore to. It
   * marks nothing as restoring.
   */
  openingSec: (id: string) => number | null
  attached: (id: string, element: TileHandle, toSec: number | null) => void
  askAgain: (videoId: string) => void
  toggle: () => void
  skip: (deltaSec: number) => void
  goTo: (wallMs: number) => void
  /**
   * A drag along the bar: the playhead follows every move, the players are
   * sought at most four times a second, and `final` — the finger lifting, or
   * a tap — is always sought (`scrubSeeks`).
   */
  scrub: (wallMs: number, final?: boolean) => void
  /** Shows the scrub line for two seconds. */
  showBar: () => void
  /** Shows the controls above it for two seconds. */
  showControls: () => void
  handleControlsPressed: (pressed: boolean) => void
  /**
   * Puts the shared controls and scrub line away at once.
   */
  hideBar: () => void
  hideControls: () => void
  beginSlow: () => boolean
  endSlow: () => void
  runZone: (zone: GridZone) => void
  /**
   * A finger, or the mouse, has come down at a point of the window, on a
   * tile or (null) the black around them. False when it is to be ignored,
   * because another finger is holding a crawl.
   */
  pressStart: (
    pointerId: number,
    x: number,
    y: number,
    tile: number | null
  ) => boolean
  /** It has moved to a point of the window. */
  pressMove: (pointerId: number, x: number, y: number) => void
  /** It has come up there; answers what it had become, or null if ignored. */
  pressEnd: (pointerId: number, x: number, y: number) => PressMode | null
  pressCancel: (pointerId: number) => void
  /**
   * Whether this finger's press may be given up — still only waiting to
   * become something, or already nothing — to a downward swipe that closes
   * the phone's sheet. A scrub, a crawl or a carried tile keeps its finger.
   */
  pressYields: (pointerId: number) => boolean
  /** The tile a press has picked up, to be carried; null for none. */
  armedTile: number | null
  /**
   * Where the scrub line is drawn, in the press layer's coordinates: a press
   * on the bottom row lands where the finger is on it.
   */
  setTrackRect: (rect: Rect | null) => void
  moveTile: (index: number, x: number, y: number) => void
  dropTile: (index: number, x: number, y: number) => void
  /**
   * The angles as the bar draws them: a name and the stretches of the take
   * each has pictures for, from the game clock (`GameClockAngle.spans`).
   */
  barAngles: (window: Window) => BarAngle[]
  /**
   * The game's start on the wall, which the bar reads its times from
   * (`gameLabel`); null until the game clock has answered, and for a lone
   * recording no clock places, which reads on its own media time.
   */
  zeroMs: number | null
  /**
   * A tile has stopped drawing for long enough to say so, or is being left
   * out until it has caught up.
   */
  tileWaiting: (id: string) => boolean
  /** What a browser tile's source is told about its buffer (`attachHls`). */
  bufferFor: (id: string) => PlayIntent['buffer']
}

/**
 * Four angles of one game, playing together: everything the grid decides,
 * for whichever screen draws it.
 *
 * Everything about where a tile should be is worked out in wall-clock time:
 * `align.ts` decides what to do with each follower, `wallClock.ts` converts,
 * and this hook holds the tiles to it — the watchdog, the parking, the sound,
 * the crawl, the bar's timer and what a finger on the grid means. The two
 * views draw it: `MultiCamView.tsx` with the browser's elements, and
 * `MultiCamView.native.tsx` with the phone's players, each a `TileHandle`.
 */
export function useMultiCam(
  props: MultiCamProps,
  options: MultiCamOptions
): MultiCam {
  const { client, videos, order, audioId, zoomedId, atMs, onChange, onMoment } =
    props
  const {
    width,
    height,
    debug = false,
    beforeShuffle,
    liveRetryDelay = livePlaybackRetryDelay,
    fallbackMapping
  } = options
  const block = options.block ?? { x: 0, y: 0, w: width, h: height }
  const iconsRef = useRef(options.icons ?? null)
  iconsRef.current = options.icons ?? null
  const onCornerRef = useRef(options.onCorner)
  onCornerRef.current = options.onCorner
  const playableRef = useRef(options.playable)
  playableRef.current = options.playable
  /** Each tile's own mapping, from its player; null when it has none. */
  const tileMappings = useRef(new Map<string, WallMapping | null>())
  const fallbackRef = useRef(fallbackMapping)
  fallbackRef.current = fallbackMapping
  /**
   * How far a tile's player can reach, for its newest footage, and whether
   * its player has gone quiet about it (`TileHandle.seekableQuiet`).
   */
  const seekableEndRef = useRef<
    (id: string) => { end: number | null; quiet: boolean }
  >(() => ({ end: null, quiet: false }))
  /**
   * The best mapping a tile has now: the server's wall timeline, then its
   * player's own.
   *
   * The timeline is placed by the frames' own wall clocks, across a reconnect
   * too. A playlist's program dates are when its segments were written: 4–5 s
   * after their pictures on a live ingest, and later still after a camera
   * stalled. A grid placed by them drew every board step that far ahead of its
   * picture, and two angles out of step by the stall. Its newest footage is
   * the timeline's wall time at what the player can reach — or, from a
   * player that has stopped saying what it can reach, the later of that and
   * the timeline's own newest picture: an iPhone tile paused to wait for its
   * live footage reports nothing more, and waited for good.
   */
  const mappingOf = (id: string): WallMapping | null => {
    const served = fallbackRef.current?.(id) ?? null
    if (served == null) return tileMappings.current.get(id) ?? null
    return {
      ...served,
      newestWall: () => {
        const { end, quiet } = seekableEndRef.current(id)
        const reached = end == null ? null : served.wallAt(end)
        const known = served.newestWall()
        if (reached == null) return known
        return quiet && known != null ? Math.max(reached, known) : reached
      }
    }
  }
  const mappingOfRef = useRef(mappingOf)
  mappingOfRef.current = mappingOf
  const takeMapping = useMemo(() => {
    const handed = new Map<string, (mapping: WallMapping | null) => void>()
    return (id: string) => {
      let take = handed.get(id)
      if (take == null) {
        take = mapping => {
          tileMappings.current.set(id, mapping)
        }
        handed.set(id, take)
      }
      return take
    }
  }, [])

  const chosen = useMemo(() => {
    const listed = order
      .map(id => videos.find(video => video.id === id))
      .filter((video): video is VideoSummary => video != null)
      .slice(0, MAX_TILES)
    // Each placed by its best mapping onto the wall clock, read afresh at
    // every conversion (`wallClock.ts`). A recording with no start has none:
    // alone it plays on its own media time, beside others it stays unplaced.
    return placedAlone(listed).map((video, index): VideoSummary & AngleVideo =>
      listed[index].startAt == null
        ? video
        : { ...video, clock: () => mappingOfRef.current(video.id) }
    )
  }, [order, videos])
  /**
   * The game's clock, shared with the card (one poll per game): the window
   * the bar scrubs, the label's zero, each angle's spans for the strips, and
   * where an angle has a hole. Null until it answers, and for a viewer the
   * route refuses.
   */
  const gameClock = useGameClock(client, props.gameId)
  const gameClockRef = useRef<GameClock | null>(gameClock)
  gameClockRef.current = gameClock
  /**
   * One recording with no start, watched on its own media time
   * (`placedAlone`): the clock places nothing of it, so it keeps its own
   * window and reads as it always has.
   */
  const unplacedAlone =
    chosen.length === 1 &&
    videos.find(video => video.id === chosen[0].id)?.startAt == null
  /**
   * Where a tile waits when the moment falls in one of its holes — a stretch
   * its recording has no pictures for — in its own seconds: the first
   * picture of its next span. Null when it is not in a hole.
   *
   * By the game clock's spans (`spanAt`), as the card decides it, so the
   * same moment reads the same in the grid opened from the card. Only an
   * angle the clock has no answer for (not yet answered, refused, or not
   * placed) falls back to its own mapping's test (`farSideOfHole`).
   */
  const holeOf = (
    video: VideoSummary & AngleVideo,
    wallMs: number
  ): number | null => {
    const angle = angleOf(gameClockRef.current, video.id)
    if (angle == null || angle.unplaceable || angle.spans.length === 0)
      return farSideOfHole(video, wallMs)
    const where = spanAt(angle, wallMs)
    if (where.kind !== 'hole') return null
    // Within a second of its next picture it is no hole: speed closes that
    // much (`HOLE_SEC`), and a tile started there a moment early on the
    // player's start lead is not parked again under it.
    if (where.next[0] - wallMs <= HOLE_SEC * 1000) return null
    return secondsAt(video, where.next[0])
  }
  const holeOfRef = useRef(holeOf)
  holeOfRef.current = holeOf

  /** The game's window, while the clock has one to give this grid. */
  const clockWindow = (liveEdgeMs?: number | null): Window | null =>
    unplacedAlone ? null : gameWindow(gameClock, liveEdgeMs)
  const names = useMemo(() => {
    const labels = angleLabels(
      videos.map(video => ({
        id: video.id,
        title: video.title,
        status: video.status,
        numCameras: video.numCameras,
        durationSec: video.durationSec
      }))
    )
    // The same name the picker used, mosaic and all: two names for one video
    // in two places of one feature is how a viewer loses track of which
    // picture is which.
    return new Map(
      labels.map(label => [
        label.id,
        label.mosaic ? lstrings.video_multi_angle : label.name
      ])
    )
  }, [videos])

  const [urls, setUrls] = useState<Record<string, string | null>>({})
  const [pendingUrls, setPendingUrls] = useState<Record<string, boolean>>({})
  const [tiles, setTiles] = useState<Record<string, TileState>>({})
  const [playing, setPlaying] = useState(true)
  const [atWallMs, setAtWallMs] = useState<number | null>(atMs ?? null)
  const [masterId, setMasterId] = useState<string | null>(null)

  const [readout, setReadout] = useState<string[]>([])
  const [ended, setEnded] = useState(false)

  /** A highlight's end, and the one already reached or passed, if any. */
  const endAtRef = useRef(props.endAtMs ?? null)
  endAtRef.current = props.endAtMs ?? null
  /**
   * The highlight has ended, or the viewer has gone past its end: it does
   * not end again, however its instant is worked out afresh, until the grid
   * is given no highlight.
   */
  const endPassed = useRef(false)
  const onEndRef = useRef(props.onEndReached)
  onEndRef.current = props.onEndReached
  /** Every camera that covers this moment is stuck. */
  const [waiting, setWaiting] = useState(false)
  /**
   * The browser would not let the heard tile play with its sound on.
   *
   * iOS Safari plays a video with sound only when a touch starts it, and the
   * grid starts its tiles once they hold enough — by when the touch that
   * opened it no longer counts. Refused, the heard tile sat paused and the
   * grid kept sending it to join the others, which on a phone is a black
   * flash every two seconds. It plays without sound instead, and the next
   * touch on the grid gives it back.
   */
  const [soundBlocked, setSoundBlocked] = useState(false)
  const soundBlockedRef = useRef(false)
  const playTile = useCallback((element: TileHandle, site: string): void => {
    // Before its load's metadata a Safari tile is not played: its landing
    // plays it after the metadata and the seek written there (`mayPlay`).
    if (!mayPlay(element)) {
      noteTile(element, `play-deferred:${site}`)
      return
    }
    noteTile(element, `play():${site}`)
    element.play().catch((error: unknown) => {
      const refused = error instanceof Error && error.name === 'NotAllowedError'
      if (!refused || element.muted) return
      element.muted = true
      soundBlockedRef.current = true
      setSoundBlocked(true)
      element.play().catch(() => undefined)
    })
  }, [])

  const crawl = useRef<Crawl | null>(null)
  const elements = useRef(new Map<string, TileHandle>())
  /** The game's volume under a sponsor's reel, for the heard tile (`setGameVolume`). */
  const gameVolume = useRef(1)
  /** The take's own window, readable from the watchdog. */
  const takeRef = useRef<Window | null>(null)
  /** What the view wants each tile to be doing, for `attachHls`'s recovery. */
  const intents = useRef(new Map<string, boolean>())
  /** How many pictures each tile had drawn at the last look. */
  const frames = useRef(new Map<string, number>())
  /** When this view last moved each tile, so its own silence is forgiven. */
  const seekedAt = useRef(new Map<string, number>())
  seekableEndRef.current = id => {
    const element = elements.current.get(id)
    return element == null
      ? { end: null, quiet: false }
      : { end: seekableEndOf(element), quiet: element.seekableQuiet === true }
  }
  /** Tiles that have had pictures at some point, for telling a stall apart. */
  const everStarted = useRef(new Set<string>())
  /**
   * The instant the view is showing, readable from an effect that must not
   * re-run when it changes — which is every attach. Without it a tile that is
   * attached later starts at the beginning of its own file while the rest of
   * the grid is an hour into the game.
   */
  const atWallRef = useRef<number | null>(atMs ?? null)
  atWallRef.current = atWallMs
  /**
   * Tiles that have been handed a source and have not yet been put back where
   * the game is.
   *
   * A freshly attached element reads `currentTime === 0`, and the watchdog
   * takes the master's position as the truth — so a master that is still
   * loading would tell the whole grid the game is back at its first frame, and
   * the restore would then aim at that. The tick is skipped until the seek
   * that follows `loadedmetadata` has happened.
   */
  const restoring = useRef(new Set<string>())

  /**
   * Whether the tiles may play: every tile the grid waits for held enough
   * when it last started, and none has run dry since. See `buffering.ts`.
   */
  const flowing = useRef(false)
  /**
   * Whether the grid stands aside for whatever paused its heard tile while
   * the page was hidden (`yieldToOther`): every tile held, none started.
   */
  const gaveWay = useRef(false)
  /** Tiles whose `pause` and `play` are heard (`hearPauses`). */
  const pausesHeard = useRef(new WeakSet<TileHandle>())
  /** Tiles something other than the grid has paused, until they play again. */
  const pausedByOther = useRef(new WeakSet<TileHandle>())
  /** When each tile the grid is waiting for was first seen short of enough. */
  const shortSince = useRef(new Map<string, number>())
  /**
   * The phone tiles whose running dry stopped the grid. The grid's pause
   * makes its player judge it on its start buffer again, not its restart
   * one, so the grid keeps it waiting after that ready (`refillDone`).
   */
  const refilling = useRef(new Map<string, Refill>())
  /**
   * How slowly each phone tile loaded its start buffer after its last seek
   * (`refillStretch`), timed by the gate from the seek to its ready: a load
   * no outage before it spans, which a refill's wait is never stretched
   * past (`refillWaitSec`). Forgotten when its source opens again.
   */
  const seekStretch = useRef(new Map<string, number>())
  /**
   * When each tile last drew a picture of its own while playing, by the
   * watchdog's look or the dry check's: not while this view's own seek is
   * still landing. Forgotten when its source opens again (`takeElement`).
   */
  const drewAt = useRef(new Map<string, number>())
  /** What each tile had drawn at the dry check's last look. */
  const dryLookDrawn = useRef(new Map<string, number>())
  /**
   * Puts the dry tiles whose player needs a refill into `refilling`: those
   * that drew pictures of their own since this view last moved them, and
   * ran dry playing. Their player waits for its restart buffer.
   *
   * Not one that ran dry before it played where it was sent. Its player has
   * not run out while playing there, so it starts on its start buffer: a
   * live tile that opens on its newest footage, a minute past a moment
   * scrubbed back to, or one still landing where the grid moved it. Held
   * for a refill as well, it stood still seconds past its own ready with
   * the grid waiting on it.
   */
  const markRefilling = (dry: VideoSummary[], now: number): void => {
    for (const video of dry) {
      if (refilling.current.has(video.id)) continue
      const refillSec = elements.current.get(video.id)?.refillSec ?? 0
      if (refillSec <= 0) continue
      const drew = drewAt.current.get(video.id)
      const seeked = seekedAt.current.get(video.id)
      if (drew == null || (seeked != null && drew < seeked)) continue
      refilling.current.set(video.id, {
        emptyAt: now,
        readyAt: null,
        saidReady: false
      })
    }
  }
  /**
   * Whether a tile is done refilling, given whether its player says ready
   * now: true for one not refilling. The refill is timed from the player's
   * ready, at the rate the tile loaded its start buffer (`refillWaitSec`),
   * and starts again from its next ready when its player goes short.
   */
  const refillDone = (
    id: string,
    ready: boolean,
    now: number,
    slackMs = 0
  ): boolean => {
    const refill = refilling.current.get(id)
    if (refill == null) return true
    if (!ready) {
      refill.readyAt = null
      return false
    }
    refill.saidReady = true
    refill.readyAt ??= now
    const waitSec = refillWaitSec(
      elements.current.get(id)?.refillSec ?? 0,
      refill.emptyAt,
      refill.readyAt,
      TILE_BUFFER.startSec,
      seekStretch.current.get(id)
    )
    return refilled(refill.readyAt, now + slackMs, waitSec)
  }
  /** Where each held tile was last moved to by the gate (`placeHeld`). */
  const heldPlace = useRef(new Map<string, number>())
  /**
   * Where each tile parked in a hole in its recording was sent to wait (the
   * first picture of its next span, `holeOf`), once for each place: a player
   * that lands a little off it — Safari's, on a live stream, by up to a
   * segment — waits where it landed rather than being sent there again on
   * every look.
   */
  const farSent = useRef(new Map<string, number>())
  /** When the first live tile had a picture, for a grid with no moment yet. */
  const liveSince = useRef<number | null>(null)
  /**
   * Tiles the grid has stopped waiting for: one that kept the rest standing
   * still too long, or one that arrived while the rest were already playing.
   * Each is kept where the game is and joins in once it holds enough there.
   */
  const leftOut = useRef(new Set<string>())
  /** The same, for drawing. */
  const [outIds, setOutIds] = useState<ReadonlySet<string>>(new Set())
  const showLeftOut = (): void => {
    setOutIds(new Set(leftOut.current))
  }
  /**
   * Tiles held on a picture just ahead of the moment, until it arrives: how
   * to stop each one's wait, and to look again at once (a play).
   */
  const joining = useRef(
    new Map<string, { stop: () => void; look?: () => void }>()
  )
  const stopJoining = (id?: string): void => {
    for (const [key, join] of joining.current) {
      if (id != null && key !== id) continue
      join.stop()
      joining.current.delete(key)
    }
  }
  useEffect(
    () => () => {
      stopJoining()
    },
    []
  )
  /** Whether the viewer wants the grid playing, for a timer that outlives a render. */
  const playingRef = useRef(playing)
  playingRef.current = playing
  /** `gate`, for a callback made before it in the render. */
  const gateRef = useRef<
    ((instant: number, finished?: Map<string, boolean>) => boolean) | null
  >(null)

  /**
   * The tile the sound comes out of.
   *
   * Derived here rather than handed in, because it depends on where the
   * viewer is: `soundAngle` keeps the angle chosen in the picker while it is
   * still on the grid, and otherwise takes the longest angle that has a
   * picture at this moment. A grid can span two takes, so an answer worked out
   * once when the address was written goes wrong the first time anybody
   * scrubs.
   */
  const heardId = useMemo(
    // Not the angles the game holds: the ones this grid has been told it can
    // play. A row can be `ready` with its media gone — a volume unmounted, an
    // object deleted — and `playback` answers `unavailable`. Those used to be
    // ticked, handed the sound because they are often the longest, and drawn
    // as a black square, so the game played in silence against a tile that
    // never had a source. `undefined` is "not asked yet", which is not the
    // same as "cannot play".
    () =>
      soundAngle(
        videos
          // As the grid places them: a lone unplaced angle on its media time.
          .map(one => chosen.find(placed => placed.id === one.id) ?? one)
          .filter(one => urls[one.id] !== null),
        order,
        audioId,
        atWallMs
      ),
    [atWallMs, audioId, chosen, order, urls, videos]
  )

  /**
   * A tile whose player has stopped trying, and wants a new address.
   *
   * `attachHls` rides out five minutes of network trouble and then stops, on
   * the reasoning that the address itself is the likeliest thing left to be
   * wrong — a playback token that ran out, or one minted by a server that has
   * since restarted. The single player has always answered that by asking for
   * a new one; the grid passed nothing, so a tile that used up its patience
   * was dead for the rest of the sitting with nothing able to bring it back.
   *
   * Forgetting the address is the whole of it: the effect that fetches them
   * skips any it already has, so dropping one makes it ask again, and the new
   * address re-attaches the tile.
   */
  const askAgain = useCallback((videoId: string) => {
    setUrls(current => {
      if (current[videoId] === undefined) return current
      return Object.fromEntries(
        Object.entries(current).filter(([id]) => id !== videoId)
      )
    })
  }, [])

  const zoomedAt =
    zoomedId == null ? -1 : chosen.findIndex(video => video.id === zoomedId)
  const zoomed = zoomedAt >= 0 ? zoomedAt : null
  const rects =
    options.rects ??
    tileRects({
      width,
      height,
      count: chosen.length,
      aspect: aspectOf(chosen),
      zoomed
    })

  /**
   * The moment the grid opens on.
   *
   * The take's beginning, unless a link named one. Without this every tile
   * started at its own zero and the first watchdog tick took the clock from
   * whichever of them was longest — which on a game whose longest angle
   * started *last* opened the grid three hours in, with the other cameras
   * already reading "Stopped recording".
   *
   * A live take is left alone: its beginning is hours ago and nobody opening
   * one wants the first pitch.
   *
   * The take's beginning is the game's first picture (`gameWindow`), on
   * whichever angle has it, though that angle is not on the grid: every
   * tile then waits under its notice and the clock runs on to the first
   * that has a picture. Until the clock has answered, the chosen angles'
   * own beginning, put right once it answers (`openedEarly`).
   */
  const clockOpeningMs = clockWindow()?.fromMs ?? null
  const openingMs = clockOpeningMs ?? windowOf(chosen)?.fromMs ?? null
  /**
   * The opening made from the chosen angles before the clock answered, until
   * the clock's first picture replaces it or the viewer moves the view.
   */
  const openedEarly = useRef<number | null>(null)
  useEffect(() => {
    if (atWallRef.current != null) return
    const anyLive = chosen.some(video => video.status === 'live')
    if (anyLive) return
    if (openingMs == null) return
    atWallRef.current = openingMs
    openedEarly.current = clockOpeningMs == null ? openingMs : null
    setAtWallMs(openingMs)
  }, [chosen, openingMs, clockOpeningMs])

  /** Those waiting for an angle's wall timeline, by id. */
  const timelineWaiters = useRef(new Map<string, Set<() => void>>())
  /** Settles once the angle's wall timeline has answered, or after a wait. */
  const timelineAnswered = useCallback(async (id: string): Promise<void> => {
    if (fallbackRef.current == null || fallbackRef.current(id) !== undefined)
      return
    await new Promise<void>(resolve => {
      const waiters = timelineWaiters.current.get(id) ?? new Set()
      timelineWaiters.current.set(id, waiters)
      const done = (): void => {
        clearTimeout(timer)
        waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, MAPPING_WAIT_MS)
      waiters.add(done)
    })
  }, [])
  // A timeline that arrives renders the grid again.
  useEffect(() => {
    for (const [id, waiters] of timelineWaiters.current)
      if (fallbackRef.current?.(id) !== undefined)
        for (const done of [...waiters]) done()
  })

  // Where to play each angle from. One request each, which is the same
  // membership check the single player makes, and the token it hands back
  // lasts six hours — longer than any game.
  //
  // A tile is handed its address only once the server's wall timeline has
  // answered, or `MAPPING_WAIT_MS` has passed, as the videos page's own
  // landing waits. It is placed the moment its source attaches, and placed
  // by its start instead — seconds off on a live ingest — it stayed there:
  // alone it is the master, and nothing moves it later.
  //
  // Each is asked for once, whatever else renders meanwhile: an angle given
  // its address used to ask again for every one still waiting, and start
  // each one's wait for its timeline over.
  const asking = useRef(new Map<string, TeamStationClient>())
  useEffect(() => {
    const held = asking.current
    return () => {
      held.clear()
    }
  }, [])
  useEffect(() => {
    for (const video of chosen) {
      const id = video.id
      if (urls[id] !== undefined || asking.current.get(id) === client) continue
      // Nothing here decodes it: no address, and nothing fetched for it.
      if (playableRef.current?.(video) === false) {
        setUrls(current => ({ ...current, [id]: null }))
        continue
      }
      asking.current.set(id, client)
      // Only the newest ask's answer, and none once the grid has gone.
      const answer = (url: string | null, pending?: boolean): void => {
        if (asking.current.get(id) !== client) return
        asking.current.delete(id)
        setUrls(current => ({ ...current, [id]: url }))
        if (pending != null)
          setPendingUrls(current => ({ ...current, [id]: pending }))
      }
      client
        .playback(id)
        .then(async found => {
          await timelineAnswered(id)
          answer(found.url, found.pending ?? false)
        })
        .catch(() => {
          answer(null)
        })
    }
  }, [chosen, client, timelineAnswered, urls])

  // A live angle is listed the moment its stream starts publishing, a few
  // seconds before its first segment is written, and until then `playback`
  // has no address for it. A grid opened in that moment drew the tile "not
  // available" and never asked again, so a viewer who opened All angles as a
  // camera came on saw it dead until a reload. Like the single player, the
  // grid asks again, backing off from 2 s to 30 s and giving up after ten
  // minutes, when a refused publish has plainly never written a segment.
  const [liveAsks, setLiveAsks] = useState<Record<string, number>>({})
  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = []
    for (const video of chosen) {
      if (
        (video.status !== 'live' && !pendingUrls[video.id]) ||
        urls[video.id] !== null ||
        playableRef.current?.(video) === false
      )
        continue
      const asks = liveAsks[video.id] ?? 0
      const wait = liveRetryDelay(asks)
      if (wait == null) continue
      timers.push(
        setTimeout(() => {
          setLiveAsks(current => ({ ...current, [video.id]: asks + 1 }))
          askAgain(video.id)
        }, wait)
      )
    }
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [askAgain, chosen, liveAsks, liveRetryDelay, pendingUrls, urls])

  /**
   * Notes when something other than the grid pauses a tile: iOS, for another
   * tab that has taken the sound. By the event, because a reload, and a live
   * tile out of footage, also leave a wanted tile paused. The grid's own
   * pauses are told apart by the intent, false by the time theirs is heard.
   */
  const hearPauses = useCallback((id: string, node: TileHandle): void => {
    if (pausesHeard.current.has(node)) return
    pausesHeard.current.add(node)
    const forget = (): void => {
      pausedByOther.current.delete(node)
    }
    node.addEventListener('pause', () => {
      if (
        node.paused &&
        node.ended !== true &&
        intents.current.get(id) === true
      )
        pausedByOther.current.add(node)
    })
    node.addEventListener('play', forget)
    node.addEventListener('emptied', forget)
    node.addEventListener('ended', forget)
  }, [])

  /**
   * Each tile's `emptied` listener, on the element it was added to. Kept
   * while the tile's ref is cleared and set again with the same element, as
   * it is on every render.
   */
  const emptiedListeners = useRef(
    new Map<string, { node: TileHandle; listener: () => void }>()
  )
  const takeElement = useCallback(
    (id: string) =>
      (node: TileHandle | null): void => {
        if (node == null) {
          elements.current.delete(id)
          return
        }
        // A new element, or its source opened again (`emptied` for a new
        // one, `reopened` for a native player's recovery reload): what it
        // drew and ran dry on belongs to the old one, and its player starts
        // on its start buffer, with no refill owed.
        const forgetPictures = (): void => {
          drewAt.current.delete(id)
          dryLookDrawn.current.delete(id)
          refilling.current.delete(id)
          seekStretch.current.delete(id)
        }
        const previous = emptiedListeners.current.get(id)
        if (previous?.node !== node) {
          if (previous != null) {
            previous.node.removeEventListener('emptied', previous.listener)
            previous.node.removeEventListener('reopened', previous.listener)
            forgetPictures()
          }
          node.addEventListener('emptied', forgetPictures)
          node.addEventListener('reopened', forgetPictures)
          emptiedListeners.current.set(id, { node, listener: forgetPictures })
        }
        elements.current.set(id, node)
        hearPauses(id, node)
        if (crawl.current != null) slowTile(crawl.current, id, node)
        // A heard tile's new element joins at the game's volume of the moment.
        if (id === heardRef.current && node.volume !== gameVolume.current)
          node.volume = gameVolume.current
      },
    [hearPauses]
  )

  /**
   * A tile has been handed a source. Where should it start, and may the
   * watchdog believe it yet?
   *
   * Each tile owns its own attach, so a tile given a new address, or taken
   * off the grid, leaves the others playing instead of tearing every element
   * down and rebuilding it.
   */
  const attaching = useCallback(
    (id: string): number | null => {
      const toSec = restoreSecIn(
        chosen.find(one => one.id === id),
        atWallRef.current
      )
      if (toSec == null) return null
      restoring.current.add(id)
      return toSec
    },
    [chosen]
  )

  const openingSec = useCallback(
    (id: string): number | null => {
      const video = chosen.find(one => one.id === id)
      // A live angle joins at its live point; `attached` takes it back.
      if (video == null || video.status === 'live') return null
      const toSec = restoreSecIn(video, atWallRef.current)
      // Never on its last second, where Android's player can end unloaded.
      return toSec == null ? null : openBeforeEnd(toSec, video.durationSec)
    },
    [chosen]
  )

  const attached = useCallback(
    (id: string, element: TileHandle, toSec: number | null): void => {
      restoring.current.delete(id)
      const video = chosen.find(one => one.id === id)
      const instant = atWallRef.current
      const correction =
        video == null || instant == null
          ? null
          : correctionFor({
              wallMs: instant,
              follower: {
                video,
                atSec: toSec ?? element.currentTime,
                mediaSec: endOfTile(video, element),
                newestSec: newestSecOf(video)
              }
            })

      // A camera that was not recording at this moment is parked before it is
      // ever played: it used to start at whatever frame it opened on — a
      // picture from later in the game, under a label saying it had not
      // started — and to play half a second of it out loud when it held the
      // sound.
      if (correction?.kind === 'park') {
        // A live camera behind the game waits where it opened.
        if (correction.reason !== 'notYet') {
          element.currentTime =
            correction.reason === 'beforeStart'
              ? 0
              : (mediaLengthOf(element) ?? element.currentTime)
          noteTile(element, 'seek:park')
        }
        intents.current.set(id, false)
        holdPaused(element, 'park')
        setTiles(current => ({
          ...current,
          [id]: { ...(current[id] ?? freshTile()), parked: correction.reason }
        }))
        return
      }

      // Nor is one whose camera has no picture of the moment, in one of its
      // holes: parked under the hole's notice at the first picture of its
      // next span, where it is started when the game gets there.
      const waitsAt =
        video == null || instant == null
          ? null
          : holeOfRef.current(video, instant)
      if (waitsAt != null) {
        element.currentTime = waitsAt
        noteTile(element, 'seek:hole')
        farSent.current.set(id, waitsAt)
        seekedAt.current.set(id, Date.now())
        intents.current.set(id, false)
        holdPaused(element, 'hole')
        setTiles(current => ({
          ...current,
          [id]: { ...(current[id] ?? freshTile()), parked: 'hole' }
        }))
        return
      }

      if (toSec != null) {
        element.currentTime = toSec
        noteTile(element, 'seek:arrive')
        seekedAt.current.set(id, Date.now())
      }
      // One that arrives in the middle of a crawl joins it at once, rather
      // than running a frame or two at full speed with its sound on.
      const crawling = crawl.current != null
      if (crawl.current != null) slowTile(crawl.current, id, element)
      // One that arrives while the rest are already playing has nothing in
      // hand yet. Waited for, it would stop the whole grid for the seconds it
      // takes to fill; so it fills where the game is, and joins in once it
      // holds enough there.
      if (!crawling && flowing.current) {
        leftOut.current.add(id)
        showLeftOut()
      }
      const run =
        crawling || (playing && flowing.current && !leftOut.current.has(id))
      intents.current.set(id, run)
      if (run) playTile(element, 'arrive')
      else holdPaused(element, 'arrive')
      // The last tile to arrive is often the one the others were waiting for.
      if (!crawling && !flowing.current && instant != null) {
        gateRef.current?.(instant)
      }
    },
    [chosen, playTile, playing]
  )

  /** Everything the alignment rules need to know about a tile right now. */
  const placeables = useCallback(
    (): Placeable[] =>
      chosen.map(video => ({
        id: video.id,
        video,
        playable:
          elements.current.get(video.id) != null && urls[video.id] != null,
        ended: tiles[video.id]?.ended
      })),
    [chosen, tiles, urls]
  )

  /** The angles and the heard one, for timers that outlive a render. */
  const chosenRef = useRef(chosen)
  chosenRef.current = chosen

  /**
   * Where a live angle's newest footage is on the wall, by its mapping, or
   * failing that its player's seekable end; null where neither can say.
   */
  const newestWallOf = (video: VideoSummary & AngleVideo): number | null => {
    const element = elements.current.get(video.id)
    if (element == null) return null
    const newest = video.clock?.()?.newestWall()
    if (newest != null) return newest
    const end = seekableEndOf(element)
    return end == null ? null : wallAt(video, end)
  }
  const heardRef = useRef(heardId)
  heardRef.current = heardId

  /**
   * Where the game is this instant, read off a tile that is playing — the
   * heard one where it can, since it is never moved — rather than the
   * watchdog's clock, which is up to a second old.
   */
  const gameNow = (except: string): number | null => {
    const ids = [heardRef.current, ...chosenRef.current.map(video => video.id)]
    for (const id of ids) {
      if (id == null || id === except || joining.current.has(id)) continue
      const element = elements.current.get(id)
      const video = chosenRef.current.find(one => one.id === id)
      if (element == null || video == null || !runningNow(element)) continue
      const there = wallAt(video, element.currentTime)
      if (there != null) return there
    }
    return null
  }
  /** `gameNow`, for callbacks made once and kept. */
  const gameNowRef = useRef(gameNow)
  gameNowRef.current = gameNow

  /**
   * The game's time while no tile carries it (`gameNow('')` null: every
   * tile parked, as a lone angle in its hole or before its start): a wall
   * cursor at 1× from that moment (`wallCursor`), which the bar's label and
   * the board read. It is ticked into the clock as the crawl ticks its own
   * (`advanceSlowClock`), pauses with the view and at the window's end, and
   * stops the moment a tile plays again and carries the game.
   */
  // Made once: an argument to `useRef` is built again on every render.
  const [madeCursor] = useState(() => wallCursor())
  const cursor = useRef(madeCursor)
  const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The end the cursor was started to stop at: the window's, then. */
  const cursorUntil = useRef<number | null>(null)
  /** The cursor held at a moment an angle has, for its picture to play. */
  const cursorWaits = useRef(false)
  const stopCursor = (): void => {
    cursor.current.stop()
    cursorWaits.current = false
    cursorUntil.current = null
    if (cursorTimer.current != null) clearTimeout(cursorTimer.current)
    cursorTimer.current = null
  }
  const tickCursor = (): void => {
    if (cursorTimer.current != null) return
    if (
      !cursor.current.running() &&
      !(cursorWaits.current && playingRef.current)
    )
      return
    cursorTimer.current = setTimeout(() => {
      cursorTimer.current = null
      // A tile plays again: it carries the game, and the cursor stops, the
      // clock read from that tile's picture at once. Left where the cursor
      // last ticked, the watchdog's next look measured the game from there,
      // inside the hole the tile had just played out of, and parked it there
      // again; Safari's player, landing a segment short of the hole's far
      // side, was sent back to it every look and never got past it.
      // A crawl steps the clock itself, from where the cursor had got to.
      const carried = gameNowRef.current('')
      if (carried != null || crawl.current != null) {
        stopCursor()
        if (carried != null && crawl.current == null) {
          atWallRef.current = carried
          setAtWallMs(carried)
        }
        return
      }
      const at = cursor.current.at()
      if (at != null && at !== atWallRef.current) {
        atWallRef.current = at
        setAtWallMs(at)
      }
      // Footage covers this moment and is still loading: the game waits for
      // it here, as the grid does (`hold`), rather than running on over
      // pictures nobody has seen. The tile carries it on once it plays.
      if (at != null && cursor.current.running() && expectedAtRef.current(at)) {
        cursor.current.pause()
        cursorWaits.current = true
      } else if (
        at != null &&
        cursorWaits.current &&
        playingRef.current &&
        !expectedAtRef.current(at)
      ) {
        // That picture will not come after all (left out, its address
        // refused, its recording over): the game runs on.
        cursorWaits.current = false
        cursor.current.resume()
      }
      tickCursor()
    }, CRAWL_UPDATE_MS)
  }
  const tickCursorRef = useRef(tickCursor)
  tickCursorRef.current = tickCursor
  /**
   * Lets the cursor carry the game from `fromMs`, unless it already does,
   * and says where it is. A live window that has grown since moves its end.
   */
  const carryClock = (fromMs: number): number => {
    const held = cursor.current
    const until = takeRef.current?.toMs ?? null
    const at = held.at()
    if (at == null || until !== cursorUntil.current) {
      const paused = at != null && !held.running() && !held.ended()
      held.start(at ?? fromMs, until)
      cursorUntil.current = until
      if (paused || !playingRef.current) held.pause()
    }
    // Nothing covers the moment after all: the wait for a picture is over.
    if (cursorWaits.current) {
      cursorWaits.current = false
      if (playingRef.current) held.resume()
    }
    tickCursor()
    return held.at() ?? fromMs
  }
  const carryClockRef = useRef(carryClock)
  carryClockRef.current = carryClock
  useEffect(
    () => () => {
      if (cursorTimer.current != null) clearTimeout(cursorTimer.current)
    },
    []
  )
  /**
   * Where the game is now: a playing tile's picture, the cursor where none
   * carries it, or the clock's last reading.
   */
  const hereNow = (): number | null =>
    gameNowRef.current('') ?? cursor.current.at() ?? atWallRef.current
  const onGoneRef = useRef(props.onGone)
  onGoneRef.current = props.onGone
  // A layout effect's cleanup runs before the tiles' refs are detached, so
  // it still reads the picture's own moment rather than the clock's.
  useLayoutEffect(() => {
    return () => {
      onGoneRef.current?.(
        gameNowRef.current('') ?? atWallRef.current,
        playingRef.current
      )
    }
  }, [])

  /**
   * How far ahead `joinAhead` sends a tile: `JOIN_LEAD_SEC`, and for one
   * still refilling after it ran dry what its player loads there before it
   * says ready (`TILE_BUFFER.startSec`) and its refill after that, so the
   * refill can run out while it waits there for the game.
   */
  const joinLead = (id: string, element: TileHandle): number =>
    JOIN_LEAD_SEC +
    (refilling.current.has(id)
      ? TILE_BUFFER.startSec + (element.refillSec ?? 0)
      : 0)

  /**
   * Sends a tile just ahead of the game and starts it on the moment the game
   * reaches it (`JOIN_LEAD_SEC`).
   *
   * Started when it is *ready* there and the game has *arrived*, both, rather
   * than after a fixed wait: a seek under four decodes can take longer than
   * any wait chosen in advance, and a tile started before it has landed
   * starts behind. One the game has passed before it was ready is sent
   * further ahead and tried again.
   *
   * A tile still refilling (`refilling`) is started only once its player
   * has also said ready there for its refill (`refillDone`), timed from the
   * seek, which empties it; and is never sent further ahead while it is
   * short: a seek would start the refill again. One the game has passed by
   * then holds about its start buffer and its refill past the join place:
   * started where the game is when that leaves it a start buffer
   * (`refillSec` past the place), not behind it; sent ahead again when the
   * game is further on, by what loading there takes at the rate it loaded
   * here (`refillStretch`), rather than started on nothing.
   */
  const joinAhead = (
    video: VideoSummary,
    element: TileHandle,
    leadSec: number
  ): void => {
    stopJoining(video.id)
    const fromMs = gameNow(video.id) ?? atWallRef.current
    const target = fromMs == null ? null : secondsAt(video, fromMs)
    if (target == null) return
    if (element.playbackRate !== 1) element.playbackRate = 1
    intents.current.set(video.id, false)
    if (!element.paused) holdPaused(element, 'join')
    element.currentTime = target + leadSec
    noteTile(element, 'seek:join')
    seekedAt.current.set(video.id, Date.now() + leadSec * 1000)
    const begun = Date.now()
    if (refilling.current.has(video.id)) {
      refilling.current.set(video.id, {
        emptyAt: begun,
        readyAt: null,
        saidReady: false
      })
    }
    const start = (): void => {
      stopJoining(video.id)
      refilling.current.delete(video.id)
      seekedAt.current.set(video.id, Date.now())
      const go =
        playingRef.current && flowing.current && !leftOut.current.has(video.id)
      intents.current.set(video.id, go)
      if (go) playTile(element, 'join')
    }
    const timer = setInterval(() => {
      if (elements.current.get(video.id) !== element) {
        stopJoining(video.id)
        return
      }
      // Held for the game, though its player started itself: an iPhone's
      // does when its rate is put back to 1 while it is paused
      // (react-native-video's `setRate` plays it to change the rate), and
      // the handle takes that for a play. Left running, it moved on as
      // fast as the game, never reached, and the watchdog leaves a joining
      // tile to its join: it ran that far ahead for good.
      if (!element.paused) holdPaused(element, 'join_wait')
      const playerReady = element.seeking !== true && element.readyState >= 3
      // A tile that ran dry has its refill timed from its player's ready
      // here, while it waits for the game.
      const full = refillDone(video.id, playerReady, Date.now())
      const saidReady = refilling.current.get(video.id)?.saidReady === true
      const now = gameNow(video.id)
      const there = wallAt(video, element.currentTime)
      // Nothing to follow: as good a guess as any is the lead itself, which
      // carries the refill; and the refill, once its player has said ready
      // there, though it went short since.
      if (now == null || there == null) {
        if (Date.now() - begun >= leadSec * 1000 && (full || !saidReady)) {
          start()
        }
        return
      }
      if (now < there) return
      if (playerReady && full) {
        // Passed while it refilled: started where the game is, which it
        // holds, rather than behind it.
        const at = secondsAt(video, now)
        const passedSec = (now - there) / 1000
        if (passedSec > NUDGE_MAX_SEC && at != null) {
          const refill = refilling.current.get(video.id)
          const refillSec = element.refillSec ?? 0
          if (refill?.readyAt != null && passedSec > refillSec) {
            const stretch = Math.min(
              refillStretch(
                refill.emptyAt,
                refill.readyAt,
                TILE_BUFFER.startSec
              ),
              seekStretch.current.get(video.id) ?? REFILL_STRETCH_MAX
            )
            joinAhead(
              video,
              element,
              JOIN_LEAD_SEC + (TILE_BUFFER.startSec + refillSec) * stretch
            )
            return
          }
          element.currentTime = at
        }
        start()
      } else if (!playerReady && now - there > 250) {
        joinAhead(
          video,
          element,
          Math.min(
            leadSec * 2,
            Math.max(JOIN_LEAD_SEC * 4, joinLead(video.id, element))
          )
        )
      }
    }, JOIN_POLL_MS)
    joining.current.set(video.id, {
      stop: () => {
        clearInterval(timer)
      }
    })
  }
  /** `joinAhead`, for the alignment, which is made once per render's angles. */
  const joinAheadRef = useRef(joinAhead)
  joinAheadRef.current = joinAhead

  /**
   * Starts a paused tile from where it stands the moment the game reaches
   * its picture, less the time a player takes to start (`START_LEAD_MS`):
   * a tile parked in a hole in its recording, waiting at the first picture
   * of its next span, or one parked before its camera started, at its first.
   *
   * Not `joinAhead`. That tile has waited at its picture for as long as the
   * hole lasted, and holds it; sent on from there to join, every player
   * emptied its buffer for a place it had not loaded, an iPhone's said it
   * was ready there only seconds later, paused, and the join, finding it not
   * ready when the game came, sent it further on each time: it stood still
   * for ten seconds after the game reached it, twenty on a browser. Started
   * where it stands, it needs nothing it does not already hold, and a phone
   * that is short there fills as it plays.
   *
   * Given up for the watchdog to look again if the place it should wait at
   * moves, as it does when the camera's footage after the hole arrives.
   */
  const startWhereItStands = (
    video: VideoSummary & AngleVideo,
    element: TileHandle,
    /** The picture it waits at (`waitPlaceOf`). */
    waitsAt: number
  ): void => {
    stopJoining(video.id)
    // Started from what it holds: no refill to wait for.
    refilling.current.delete(video.id)
    if (element.playbackRate !== 1) element.playbackRate = 1
    intents.current.set(video.id, false)
    const at = wallAt(video, element.currentTime)
    const from = gameNow(video.id) ?? atWallRef.current
    // Its own silence until then is the wait, not a stall.
    if (at != null && from != null && at > from) {
      seekedAt.current.set(video.id, Date.now() + (at - from))
    }
    // Looked at every `JOIN_POLL_MS` only in its first `JOIN_NEAR_MS`, while
    // a player that starts itself as its rate is put back is held paused,
    // and in the last `JOIN_NEAR_MS` before its picture; between, and while
    // the view is paused, once a second, which still sees the place to wait
    // at move as a live camera's footage arrives. An angle that starts an
    // hour late is looked at 3,600 times, not 120,000.
    const begun = Date.now()
    let timer: ReturnType<typeof setTimeout> | null = null
    const again = (ms: number): void => {
      timer = setTimeout(() => {
        timer = null
        look()
      }, ms)
    }
    const look = (): void => {
      if (timer != null) clearTimeout(timer)
      timer = null
      if (elements.current.get(video.id) !== element) {
        stopJoining(video.id)
        return
      }
      // Held for the game, though its player started itself (`joinAhead`).
      if (!element.paused) holdPaused(element, 'far_wait')
      // The game: another tile's picture, or with none playing the cursor
      // that carries it (`carryClock`).
      const now = gameNow(video.id) ?? cursor.current.at()
      const there = wallAt(video, element.currentTime)
      // Nothing to wait against yet: fast while settling or playing; paused,
      // the game stands still (its cursor stopped, no tile playing), so once
      // a second until play looks again at once.
      if (there == null || now == null) {
        again(
          Date.now() - begun < JOIN_NEAR_MS || playingRef.current
            ? JOIN_POLL_MS
            : JOIN_NEAR_MS
        )
        return
      }
      // Given up when the place to wait at moves; not for where its
      // player landed, a little off it, which is where it waits.
      const wanted = waitPlaceOf(video, now)
      if (wanted != null && Math.abs(wanted - waitsAt) > 0.5) {
        stopJoining(video.id)
        return
      }
      const left = there - START_LEAD_MS - now
      if (left > 0) {
        const settling = Date.now() - begun < JOIN_NEAR_MS
        again(
          settling || (playingRef.current && left <= JOIN_NEAR_MS)
            ? JOIN_POLL_MS
            : playingRef.current
              ? Math.min(left - JOIN_NEAR_MS, JOIN_NEAR_MS)
              : JOIN_NEAR_MS
        )
        return
      }
      stopJoining(video.id)
      seekedAt.current.set(video.id, Date.now())
      const go =
        playingRef.current && flowing.current && !leftOut.current.has(video.id)
      intents.current.set(video.id, go)
      if (!go) return
      // The game has reached its picture: off the notice, and playing.
      setTiles(current =>
        current[video.id]?.parked == null
          ? current
          : { ...current, [video.id]: { ...current[video.id], parked: null } }
      )
      playTile(element, 'far_start')
    }
    joining.current.set(video.id, {
      stop: () => {
        if (timer != null) clearTimeout(timer)
        timer = null
      },
      look
    })
    again(JOIN_POLL_MS)
  }
  const startWhereItStandsRef = useRef(startWhereItStands)
  startWhereItStandsRef.current = startWhereItStands
  // A play looks again at once at every tile waiting where it stands: while
  // the view was paused each was looked at only once a second.
  useEffect(() => {
    if (!playing) return
    for (const join of [...joining.current.values()]) join.look?.()
  }, [playing])

  /**
   * Whether any angle on the grid has a picture of `wallMs`, by its place on
   * the wall alone: within its recording and not in one of its holes.
   */
  const coveredAt = (wallMs: number): boolean =>
    chosenRef.current.some(video => {
      if (holeOfRef.current(video, wallMs) != null) return false
      const target = secondsAt(video, wallMs)
      if (target == null) return true
      return (
        target >= 0 &&
        (video.durationSec == null || target <= video.durationSec)
      )
    })

  /**
   * Whether an angle the game waits for has a picture of `wallMs` itself: not
   * one left out or with no address, as `awaited`; nor one that has
   * finished, however long its recording is declared; nor one whose
   * next picture is still ahead, however near (`holeOf` calls that no hole,
   * for a tile to start early). Its place first: a player is read only once
   * its footage is reached, not on every tick of an hour's wait.
   */
  const expectedAt = (wallMs: number): boolean =>
    chosenRef.current.some(video => {
      if (urls[video.id] === null || leftOut.current.has(video.id)) return false
      const angle = angleOf(gameClockRef.current, video.id)
      const spanned =
        angle != null && !angle.unplaceable && angle.spans.length > 0
      if (
        spanned
          ? spanAt(angle, wallMs).kind !== 'inside'
          : holeOfRef.current(video, wallMs) != null
      )
        return false
      const element = elements.current.get(video.id)
      if (element == null) return false
      const finished = isFinished({
        ended: element.ended === true,
        atSec: element.currentTime,
        mediaSec: video.status === 'live' ? null : mediaLengthOf(element)
      })
      if (finished) return false
      return (
        correctionFor({
          wallMs,
          follower: {
            video,
            atSec: element.currentTime,
            mediaSec: endOfTile(video, element)
          }
        }).kind !== 'park'
      )
    })
  const expectedAtRef = useRef(expectedAt)
  expectedAtRef.current = expectedAt

  /**
   * Where a parked tile waits for the game, in its own seconds: in a hole,
   * the first picture of its next span (`holeOf`); before its camera
   * started, its first. Null when it has the moment, or is past its end.
   */
  const waitPlaceOf = (
    video: VideoSummary & AngleVideo,
    wallMs: number
  ): number | null => {
    const inHole = holeOf(video, wallMs)
    if (inHole != null) return inHole
    const target = secondsAt(video, wallMs)
    return target != null && target < 0 ? 0 : null
  }

  /** Puts every tile on one instant, and says what each of them did. */
  const alignTo = useCallback(
    (
      asked: number,
      toleranceSec?: number,
      /**
       * Whether the tiles should run. Left out, each runs when the view is
       * playing, the grid is letting tiles play, and it is not left out.
       */
      runAll?: boolean,
      /**
       * `exact` goes where somebody asked: every tile to the instant, now.
       * `open` starts a held grid: every tile from where it stands, together.
       * `settle` is the watchdog's look: a tile still landing from the last
       * seek is left to land, one a little out is brought back by speed
       * (`nudgeRate`), and one joining or far out is sent just ahead and
       * started when the game reaches it (`JOIN_LEAD_SEC`).
       */
      mode: 'exact' | 'open' | 'settle' | 'crawl' = 'exact'
    ): void => {
      const settle = mode !== 'exact'
      const wallMs = asked
      for (const video of chosen) {
        const element = elements.current.get(video.id)
        if (element == null) continue
        // Waiting for the game to reach it: left alone by the watchdog, and
        // overtaken by anything somebody asked for.
        if (joining.current.has(video.id)) {
          if (mode === 'settle') continue
          stopJoining(video.id)
        }
        const run =
          runAll ??
          (playing && flowing.current && !leftOut.current.has(video.id))
        const correction = correctionFor({
          wallMs,
          follower: {
            video,
            atSec: element.currentTime,
            mediaSec: endOfTile(video, element),
            newestSec: newestSecOf(video)
          },
          toleranceSec
        })
        // Started a moment early on its first picture (`START_LEAD_MS`), as
        // a tile waiting for its camera's start is: it plays on.
        if (
          correction.kind === 'park' &&
          correction.reason === 'beforeStart' &&
          !element.paused &&
          intents.current.get(video.id) === true &&
          (secondsAt(video, wallMs) ?? Number.NEGATIVE_INFINITY) * 1000 >
            -2 * START_LEAD_MS
        ) {
          continue
        }
        if (correction.kind === 'park') {
          farSent.current.delete(video.id)
          // Parked, it plays again only from a join or a gate's start.
          refilling.current.delete(video.id)
          intents.current.set(video.id, false)
          if (!element.paused) holdPaused(element, 'park')
          // Waiting for its live footage to reach the game: left where it is,
          // with nothing sought, until its mapping says the footage is there.
          if (correction.reason === 'notYet') {
            setTiles(current =>
              current[video.id]?.parked === 'notYet'
                ? current
                : {
                    ...current,
                    [video.id]: {
                      ...(current[video.id] ?? freshTile()),
                      parked: 'notYet'
                    }
                  }
            )
            continue
          }
          // Its own first or last frame, rather than whatever it happened to
          // be showing when the viewer scrubbed out of its stretch of the
          // game: a scene from an hour later under a label saying this camera
          // was not recording yet is a contradiction on the face of it.
          const edge =
            correction.reason === 'beforeStart'
              ? 0
              : (mediaLengthOf(element) ?? element.currentTime)
          if (
            Math.abs(element.currentTime - edge) > 0.5 &&
            !(
              crawl.current != null &&
              (element.seeking === true ||
                isOurSilence(Date.now(), seekedAt.current.get(video.id)))
            )
          ) {
            element.currentTime = edge
            noteTile(element, 'seek:edge')
            seekedAt.current.set(video.id, Date.now())
          } else if (
            correction.reason === 'beforeStart' &&
            element.seeking !== true &&
            run &&
            crawl.current == null
          ) {
            // At its first picture and still: started from there when the
            // game reaches it, as a tile waiting out a hole is.
            startWhereItStandsRef.current(video, element, edge)
          }
          setTiles(current =>
            current[video.id]?.parked === correction.reason
              ? current
              : {
                  ...current,
                  [video.id]: {
                    ...(current[video.id] ?? freshTile()),
                    parked: correction.reason
                  }
                }
          )
          continue
        }
        // The moment is inside a hole in its own recording (`holeOf`): it
        // parks under the hole's notice, paused at the first picture of its
        // next span, until the game gets there, and is then started on it
        // from where it stands. Played from there, it ran ahead of the others
        // by the rest of the hole, and nothing here could see it, since that
        // picture is where its mapping puts every moment inside the hole.
        const farSide = holeOfRef.current(video, wallMs)
        if (farSide != null) {
          // Waits at the far side, and starts from what it holds there.
          refilling.current.delete(video.id)
          intents.current.set(video.id, false)
          if (!element.paused) holdPaused(element, 'far')
          const sent = farSent.current.get(video.id)
          if (
            Math.abs(element.currentTime - farSide) > 0.5 &&
            (sent == null || Math.abs(sent - farSide) > 0.5)
          ) {
            farSent.current.set(video.id, farSide)
            element.currentTime = farSide
            noteTile(element, 'seek:far')
            seekedAt.current.set(video.id, Date.now())
          } else if (element.seeking !== true && run && crawl.current == null) {
            // There, or where its player landed sent there, and still:
            // started from there when the game arrives.
            startWhereItStandsRef.current(video, element, farSide)
          }
          setTiles(current =>
            current[video.id]?.parked === 'hole'
              ? current
              : {
                  ...current,
                  [video.id]: {
                    ...(current[video.id] ?? freshTile()),
                    parked: 'hole'
                  }
                }
          )
          continue
        }
        farSent.current.delete(video.id)
        // A tile a little out, while it plays, is brought back by speed: a
        // seek costs more than the gap everywhere but Chrome (`align.ts`).
        const target = secondsAt(video, wallMs)
        const errorSec = target == null ? 0 : target - element.currentTime
        // Still landing a seek — the gate let the grid go on another angle's
        // word before this one's finished — it is left to land: wanted, so
        // its landing leaves it playing, and judged once it runs. Joined
        // now, its unfinished seek was replaced by one another lead ahead.
        if (
          mode === 'settle' &&
          run &&
          crawl.current == null &&
          target != null &&
          isLanding(element)
        ) {
          intents.current.set(video.id, true)
          setTiles(current =>
            current[video.id]?.parked == null
              ? current
              : {
                  ...current,
                  [video.id]: { ...current[video.id], parked: null }
                }
          )
          continue
        }
        // Joining — starting late, coming back, or too far out to close by
        // speed — it is sent just ahead and started when the game gets there.
        const joins =
          mode === 'settle' &&
          run &&
          crawl.current == null &&
          target != null &&
          (!runningNow(element) ||
            (Math.abs(errorSec) > NUDGE_MAX_SEC &&
              worthCorrecting(element.readyState, errorSec)))
        if (joins) {
          setTiles(current =>
            current[video.id]?.parked == null
              ? current
              : {
                  ...current,
                  [video.id]: { ...current[video.id], parked: null }
                }
          )
          joinAheadRef.current(video, element, joinLead(video.id, element))
          continue
        }
        const nudging =
          settle &&
          run &&
          crawl.current == null &&
          target != null &&
          Math.abs(errorSec) <= NUDGE_MAX_SEC
        if (nudging) {
          const rate = nudgeRate(errorSec)
          if (element.playbackRate !== rate) element.playbackRate = rate
        } else if (crawl.current == null && element.playbackRate !== 1) {
          element.playbackRate = 1
        }
        // A running tile is already advancing from its own picture at the
        // same quarter rate as the clock. A native seek can land on an
        // earlier keyframe; chasing the moving target would replay it again
        // and again. A newly unparked tile or a jump across a hole still seeks.
        const coasting = mode === 'crawl' && runningNow(element)
        if (correction.kind === 'seek' && !nudging && !coasting) {
          // Not a tile with nothing in hand: it cannot show where it is, let
          // alone where it is moved to, and every seek would be a fresh excuse
          // for the silence that follows — which is how a starved camera used
          // to drag the whole take down to a quarter speed in silence instead
          // of being dropped. It is aligned the moment it has pictures again.
          if (
            !worthCorrecting(
              element.readyState,
              correction.toSec - element.currentTime
            )
          ) {
            continue
          }
          const now = Date.now()
          // Still landing from the last seek: judge where it landed, not
          // where it is on the way.
          if (
            !(crawl.current != null && element.seeking === true) &&
            !(settle && isOurSilence(now, seekedAt.current.get(video.id)))
          ) {
            element.currentTime = correction.toSec
            noteTile(element, `seek:${mode}`)
            // We moved it, so it will draw nothing for a moment: that silence
            // is this view's own doing, for a second and a half and no longer.
            // The baseline stays. Deleting it made the next look read as "it
            // drew something" — because there was nothing to compare against
            // — which wiped the stall of a tile that had drawn nothing for a
            // minute and a half. `isOurSilence` is what forgives our own
            // seek; the evidence does not need destroying as well.
            seekedAt.current.set(video.id, now)
          }
        }
        setTiles(current =>
          current[video.id]?.parked == null
            ? current
            : {
                ...current,
                [video.id]: { ...current[video.id], parked: null }
              }
        )
        intents.current.set(video.id, run)
        if (run && element.paused) {
          playTile(element, mode)
        } else if (!run && !element.paused) {
          holdPaused(element, mode)
        }
      }
    },
    [playing, playTile, chosen]
  )

  /**
   * The tiles the grid waits for at this instant: those that cover it, can be
   * played, have not finished, and have not been left out.
   */
  const awaited = useCallback(
    (instant: number, finished?: Map<string, boolean>): VideoSummary[] => {
      return chosen.filter(video => {
        // An angle with no address is never coming; `undefined` is one still
        // being asked for, which is.
        if (urls[video.id] === null || leftOut.current.has(video.id)) {
          return false
        }
        if (finished?.get(video.id) ?? tiles[video.id]?.ended) {
          return false
        }
        // Nor one whose camera has no picture of it, inside a hole in its
        // recording: it waits under its notice for the game (`holeOf`).
        if (holeOfRef.current(video, instant) != null) return false
        const element = elements.current.get(video.id)
        const correction = correctionFor({
          wallMs: instant,
          follower: {
            video,
            atSec: element?.currentTime ?? 0,
            mediaSec: endOfTile(video, element),
            newestSec: newestSecOf(video)
          }
        })
        return correction.kind !== 'park'
      })
    },
    [chosen, tiles, urls]
  )

  /**
   * Whether anything has had a picture, which is when a hold is worth saying
   * out loud: a grid still opening says so on each tile instead.
   */
  const anyPicture = useCallback(
    (): boolean =>
      everStarted.current.size > 0 ||
      [...elements.current.values()].some(element => element.readyState >= 2),
    []
  )

  /**
   * A tile the grid waits for is about to run out of pictures — rather than
   * settling after this view moved it.
   *
   * A phone's player says it is buffering for a moment after every seek, even
   * one into what it already holds, and says nothing else about how much it
   * holds. Read as running dry, that held the grid after every alignment, and
   * the restart that followed moved the tiles again: a loop that kept a Pixel
   * standing still for half a minute at a time. A browser tile says how many
   * seconds it holds, which a seek does not fake, so it is taken at its word.
   *
   * A tile the gate let go on its player's word (`alone`, or one Safari's own
   * HLS plays) is judged by that same word, with the same grace after our
   * own seek as a phone's: it was let go with under a second in hand, and
   * measured by its seconds it would be held again straight away. If it also
   * says how much it holds, only for a seek already made: a join sets the time
   * ahead to where the game will reach it, and each join again pushes it
   * further, so a starved tile forgiven for a join would never be found dry,
   * and never held or left out. A phone's says nothing of what it holds and
   * buffers after every seek, a join's too: it keeps the grace for a join, as
   * it always has.
   */
  const runningDry = useCallback(
    (video: VideoSummary, now: number, alone: boolean): boolean => {
      const element = elements.current.get(video.id)
      const buffer = bufferOf(element)
      const byWord = alone || loadsItself(element ?? {})
      if (!isDry(buffer, byWord)) return false
      const seeked = seekedAt.current.get(video.id)
      // A join's time is ahead of now. A tile taken at its word that also
      // says how much it holds gets no grace for it; one that does not, a
      // phone's, keeps it, as it does for any other seek of ours. Any other
      // tile keeps its grace, and a browser's its measure.
      const joiningAhead = seeked != null && seeked > now
      if (byWord) {
        return (
          (joiningAhead && buffer.aheadSec != null) ||
          !isOurSilence(now, seeked)
        )
      }
      return buffer.aheadSec != null || !isOurSilence(now, seeked)
    },
    []
  )

  /** Stops every tile where it is, until they all hold enough again. */
  const hold = useCallback((): void => {
    flowing.current = false
    // A join stopped here leaves its tile ahead of the moment, with a grace
    // that still runs: to its lead, and on past it while the game is slow to
    // reach it. Forgotten, so that the grid's start puts the tile back on the
    // moment instead of taking that place as our own seek still landing.
    for (const id of joining.current.keys()) seekedAt.current.delete(id)
    stopJoining()
    // The clock stops where the pictures stop: read from the tile that is
    // heard, which is never moved, or failing that any tile still playing.
    // The watchdog last set it up to a second ago, and starting again from
    // there put every tile back by however far it had played since.
    const running = chosen.filter(video => {
      const element = elements.current.get(video.id)
      return element != null && runningNow(element)
    })
    const from = running.find(video => video.id === heardId) ?? running[0]
    const fromElement = from == null ? null : elements.current.get(from.id)
    const stoppedAt =
      from == null || fromElement == null
        ? null
        : wallAt(from, fromElement.currentTime)
    if (stoppedAt != null) {
      atWallRef.current = stoppedAt
      setAtWallMs(stoppedAt)
    }
    for (const [id, element] of elements.current) {
      if (element.paused) continue
      intents.current.set(id, false)
      holdPaused(element, 'hold')
    }
  }, [chosen, heardId])

  /**
   * Whether the grid stands aside for whatever paused its heard tile.
   *
   * iOS lets one tab have the sound: playing a tile in a hidden tab pauses
   * the tab on show, whose own grid then plays again and pauses this one, and
   * the video being watched stops every two seconds. So a hidden grid whose
   * heard tile was paused by something else holds every tile, until its page
   * is shown or that tile is played from outside: a lock-screen or
   * picture-in-picture control. A muted tile takes no sound from anybody, so
   * one paused alone is played again as before.
   *
   * The other angles play on past the heard one until this look, so they are
   * put back where it stopped, and the grid starts again from there together.
   */
  const yieldToOther = (): boolean => {
    // The phone app has no `document`, and looks here all the same.
    const page = globalThis as { document?: { visibilityState?: string } }
    const hidden = page.document?.visibilityState === 'hidden'
    const heard = heardId == null ? null : elements.current.get(heardId)
    if (gaveWay.current) {
      // Every tile was held, so one running was not started by the grid. A
      // landing plays too, and is not running (`runningNow`).
      gaveWay.current = hidden && (heard == null || !runningNow(heard))
      return gaveWay.current
    }
    if (
      !hidden ||
      !flowing.current ||
      heardId == null ||
      heard == null ||
      !pausedByOther.current.has(heard) ||
      !heard.paused ||
      heard.ended === true ||
      isLanding(heard) ||
      intents.current.get(heardId) !== true
    )
      return false
    gaveWay.current = true
    noteTile(heard, 'gave-way')
    hold()
    // `hold` passes over a tile already paused, and a reload plays any tile
    // still wanted.
    for (const id of intents.current.keys()) intents.current.set(id, false)
    // `hold` read the clock from a tile still running, not from this one.
    // A lone tile stands where it stopped, and has nobody to match.
    const heardVideo = chosen.find(video => video.id === heardId)
    const stoppedAt =
      heardVideo == null ? null : wallAt(heardVideo, heard.currentTime)
    if (chosen.length > 1 && stoppedAt != null) {
      atWallRef.current = stoppedAt
      setAtWallMs(stoppedAt)
      alignTo(stoppedAt, undefined, false)
    }
    return true
  }

  /**
   * Moves a held tile that holds nothing where the gate measures it to that
   * place, once for each place (`strayed`), and says whether it did: its
   * player loads around where it stands, so left there it never comes to hold
   * enough where it is wanted, or — within `START_GAP_SEC` of it — opens the
   * grid a segment past the moment.
   *
   * Only a browser's tile, which says what it holds, once it knows its
   * stream, and never past what can be sought to — a live tile ahead of its
   * footage waits as `notYet` instead. Once for each place, because a player
   * that steps over a hole at the start (`START_GAP_SEC`) lands a little past
   * where it was sent, and sending it back would be a loop.
   *
   * In a grid of several, a tile Safari's own HLS plays is also moved when it
   * stands more than `NUDGE_MAX_SEC` off the place, though it holds it: the
   * gate takes it at its player's word, which is about where it stands, and
   * one left ahead by a join the hold stopped would wait there for ever.
   */
  const placeHeld = useCallback(
    (video: VideoSummary, instant: number, alone = true): boolean => {
      const element = elements.current.get(video.id)
      if (element?.buffered == null || element.seeking === true) return false
      if (element.readyState < HAVE_METADATA) return false
      const target = secondsAt(video, instant)
      if (target == null || target < 0) return false
      const end = mediaLengthOf(element)
      if (end != null && target > end) return false
      // A recording's player steps over only a short hole where it starts:
      // one standing in a wider one, near the moment, is sent across it, or
      // it stays there frozen once the grid plays.
      const across =
        video.status === 'live'
          ? null
          : acrossStartHole(heldRanges(element), element.currentTime)
      if (
        across != null &&
        Math.abs(element.currentTime - target) <= START_GAP_SEC
      ) {
        // And not sent back into the hole for this place.
        heldPlace.current.set(video.id, target)
        seekedAt.current.set(video.id, Date.now())
        element.currentTime = across
        noteTile(element, 'seek:held_across')
        return true
      }
      if (heldPlace.current.get(video.id) === target) return false
      const off =
        !alone &&
        loadsItself(element) &&
        Math.abs(element.currentTime - target) > NUDGE_MAX_SEC
      if (!off && !strayed(heldRanges(element), element.currentTime, target)) {
        return false
      }
      heldPlace.current.set(video.id, target)
      seekedAt.current.set(video.id, Date.now())
      element.currentTime = target
      noteTile(element, 'seek:held')
      return true
    },
    []
  )

  /**
   * Lets the grid play from this instant if every tile it waits for holds
   * enough there, and says whether it did.
   *
   * Measured where each tile is about to be put rather than where it sits,
   * so a tile is not passed on a buffer it is about to be moved out of. One
   * that has kept the others standing still for `LEAVE_OUT_MS`, while another
   * was ready, is left out, and the rest go without it.
   */
  const gate = useCallback(
    (asked: number, finished?: Map<string, boolean>): boolean => {
      if (gaveWay.current) return false
      const now = Date.now()
      const instant = asked
      const awaiting = awaited(instant, finished)
      const alone = awaiting.length === 1
      const waits = awaiting.map(video => {
        const element = elements.current.get(video.id)
        // One just moved holds nothing yet where it was sent.
        const moved = placeHeld(video, instant, alone)
        let ready = !moved && isReady(bufferAt(video, element, instant))
        // A player that says it can play where it stands is not kept waiting
        // for seconds it will never fetch: Safari loads little ahead of a
        // paused video, so the grid's own measure, taken at its clock, can
        // stay short for ever — a lone angle has nobody to be left out for,
        // and a tile Safari's own HLS plays is taken at its word at once,
        // while it stands on the moment. Not while it is being moved: until
        // the seek lands its word is still about the place it left.
        const since = shortSince.current.get(video.id) ?? now
        // How far it stands from the moment. One the gate has already moved
        // for this moment stands on its place wherever it landed, as one
        // sent to the far side of a hole does (`farSent`): Safari lands a
        // live seek up to a segment off, and nothing moves it again. One
        // with no place on the clock is never moved, so it stands where the
        // moment is for it.
        const moment = secondsAt(video, instant)
        const sentHere =
          moment != null && heldPlace.current.get(video.id) === moment
        if (
          !ready &&
          !moved &&
          element != null &&
          element.seeking !== true &&
          readyWhereItStands({
            waitedMs: now - since,
            readyState: element.readyState,
            aheadSec: bufferOf(element).aheadSec,
            alone,
            loadsItself: loadsItself(element),
            offSec:
              moment == null || sentHere ? 0 : element.currentTime - moment
          })
        ) {
          ready = true
        }
        // A tile that ran dry waits out its refill after its player's ready,
        // as any tile still short does, but never so long that it is left
        // out for that wait alone (`refillOverdue`).
        if (!refillDone(video.id, ready, now, REFILL_SLACK_MS)) {
          ready = ready && refillOverdue(since, now)
        } else if (
          ready &&
          shortSince.current.has(video.id) &&
          !refilling.current.has(video.id) &&
          (element?.refillSec ?? 0) > 0
        ) {
          // A phone tile short since its last seek and ready now, not one
          // ending a refill: that load's rate, timed from the seek, or from
          // when the gate first found it short if the seek came after that.
          // Its ready is seen up to a look late, so the rate errs slow.
          const seeked = seekedAt.current.get(video.id)
          const loadFrom = seeked != null && seeked <= since ? seeked : since
          seekStretch.current.set(
            video.id,
            refillStretch(loadFrom, now, TILE_BUFFER.startSec)
          )
        }
        if (ready) shortSince.current.delete(video.id)
        else if (!shortSince.current.has(video.id)) {
          shortSince.current.set(video.id, now)
        }
        return {
          id: video.id,
          ready,
          waitingSinceMs: shortSince.current.get(video.id) ?? now
        }
      })
      const out = toLeaveOut(waits, now)
      for (const id of out) {
        leftOut.current.add(id)
        shortSince.current.delete(id)
      }
      if (out.length > 0) showLeftOut()
      if (!waits.every(wait => wait.ready || out.includes(wait.id))) {
        return false
      }
      // From where the heard tile actually is, which is never moved: starting
      // from the clock's last reading instead moved every tile on each
      // restart, and on a phone every move is a moment of buffering.
      const waited = awaited(instant, finished)
      // Not one a hole away, while another has the moment (`acrossHole`).
      const near = (video: VideoSummary & AngleVideo): boolean => {
        const element = elements.current.get(video.id)
        return (
          element != null && !acrossHole(video, element.currentTime, instant, 3)
        )
      }
      const from =
        waited.find(video => video.id === heardId && near(video)) ??
        waited.find(near) ??
        waited.find(video => video.id === heardId) ??
        waited[0]
      const fromElement = from == null ? null : elements.current.get(from.id)
      const there =
        from == null || fromElement == null
          ? null
          : wallAt(from, fromElement.currentTime)
      // Never further than that, even for a tile released on its player's
      // word: right after a seek its picture still stands where the seek
      // came from, and starting from there undid the seek.
      const startAt =
        there != null &&
        fromElement != null &&
        from != null &&
        mediaApartSec(from, fromElement.currentTime, instant) < 3
          ? there
          : instant
      if (startAt !== asked) {
        atWallRef.current = startAt
        setAtWallMs(startAt)
      }
      flowing.current = true
      for (const video of waited) {
        const element = elements.current.get(video.id)
        if (element != null) noteTile(element, 'release')
      }
      shortSince.current.clear()
      // The tiles it starts are refilled; one left out keeps its refill for
      // its join (`joinAhead`).
      for (const id of [...refilling.current.keys()]) {
        if (!leftOut.current.has(id)) refilling.current.delete(id)
      }
      // A stall recorded while everybody was held is forgotten: what it
      // measured was the hold.
      setTiles(current => {
        if (Object.values(current).every(tile => tile.stalledSince == null)) {
          return current
        }
        const next: Record<string, TileState> = {}
        for (const [id, tile] of Object.entries(current)) {
          next[id] = { ...tile, stalledSince: null }
        }
        return next
      })
      frames.current.clear()
      setWaiting(false)
      alignTo(startAt, undefined, undefined, 'open')
      return true
    },
    [alignTo, awaited, heardId, placeHeld]
  )
  gateRef.current = gate

  /**
   * Stops the grid the moment a tile it waits for is about to run dry,
   * rather than letting that tile freeze on its own and the others play on
   * past it.
   */
  const dryCheck = useRef(() => {})
  dryCheck.current = () => {
    if (!playing || !flowing.current || crawl.current != null) {
      // Looked at afresh once the grid plays again: what a tile drew before
      // it was held says nothing of whether it plays now.
      dryLookDrawn.current.clear()
      return
    }
    if (yieldToOther()) {
      // Standing aside, every tile held: looked at afresh as above.
      dryLookDrawn.current.clear()
      return
    }
    const instant = atWallRef.current
    if (instant == null) return
    const now = Date.now()
    const list = awaited(instant)
    // Drawing of its own, past the grace of its last move: looked at here as
    // well as by the watchdog, whose once a second can miss a tile that runs
    // dry soon after it was started.
    for (const video of list) {
      const element = elements.current.get(video.id)
      if (element == null) continue
      const drawn =
        element.getVideoPlaybackQuality?.().totalVideoFrames ??
        element.currentTime
      const before = dryLookDrawn.current.get(video.id)
      dryLookDrawn.current.set(video.id, drawn)
      if (
        before != null &&
        drawn !== before &&
        !element.paused &&
        element.seeking !== true &&
        !isOurSilence(now, seekedAt.current.get(video.id))
      ) {
        drewAt.current.set(video.id, now)
      }
    }
    const dry = list.filter(video => runningDry(video, now, list.length === 1))
    if (dry.length === 0) return
    markRefilling(dry, now)
    hold()
    setWaiting(anyPicture())
  }
  useEffect(() => {
    const timer = setInterval(() => {
      dryCheck.current()
    }, DRY_CHECK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [])

  // The watchdog. Once a second, not once a frame: four tiles through Media
  // Source were measured holding to 17 ms of each other over ten minutes, so
  // there is nothing here to chase — and hls.js ignores ManagedMediaSource's
  // `endstreaming` while an element is seeking, so a busier loop would suppress
  // WebKit's own load shedding on a phone.
  //
  // Both this and the dry check run on one timer each, started once, that
  // calls the newest render's look through a ref. A timer remade whenever the
  // tiles, the gate or the angles change was put back to a full second each
  // time — and after a scrub they change several times a second, so for
  // seconds at a time nothing looked at all: no stall noticed, no tile put
  // back in step, no readout.
  const watchdog = useRef(() => {})
  watchdog.current = () => {
    // Nothing is inferred while slow motion is stepping the clock itself.
    if (crawl.current != null) return
    const now = Date.now()

    /** What each tile is doing, for `?debug=1`. */
    const showReadout = (clockMs: number, ceiling: number): void => {
      const lines = chosen.map(video => {
        const element = elements.current.get(video.id)
        const tile = tiles[video.id]
        if (element == null) return `${names.get(video.id) ?? video.id}: —`
        const stalled =
          tile?.stalledSince == null
            ? 'ok'
            : `stalled ${Math.round((now - tile.stalledSince) / 100) / 10}s`
        return (
          `${(names.get(video.id) ?? video.id).padEnd(9)} ` +
          `buf ${bufferAhead(element).toFixed(1)}s  ` +
          `ready ${element.readyState}  ` +
          `at ${element.currentTime.toFixed(1)}  ` +
          `to ${secondsAt(video, clockMs)?.toFixed(1) ?? '—'}  ` +
          `end ${seekableEndOf(element)?.toFixed(1) ?? '—'}  ` +
          (element.networkState == null
            ? ''
            : `net ${element.networkState}  `) +
          (element.seeking === true ? 'seeking  ' : '') +
          `${runningNow(element) ? 'playing' : 'paused'}  ${stalled}` +
          (isLanding(element) ? '  landing' : '') +
          (tile?.parked != null ? `  parked ${tile.parked}` : '') +
          (leftOut.current.has(video.id) ? '  left out' : '') +
          // What the gate holds against it: how long it has been short,
          // where it was last sent, and what places it on the wall.
          (shortSince.current.has(video.id)
            ? `  short ${secondsSince(now, shortSince.current.get(video.id))}s`
            : '') +
          (heldPlace.current.has(video.id)
            ? `  sent ${heldPlace.current.get(video.id)?.toFixed(1)}`
            : '') +
          `  map ${mappingOfRef.current(video.id)?.source ?? 'none'}`
        )
      })
      const heard = chosen.find(video => video.id === heardId)
      const waits = [...shortSince.current.values()]
      // What each tile's player did since the newest seek, after every tile
      // and the clock, so a readout cut short loses these first.
      const traces = chosen.flatMap(video => {
        const element = elements.current.get(video.id)
        const line =
          element == null
            ? null
            : traceLine(names.get(video.id) ?? video.id, element)
        return line == null ? [] : [line]
      })
      lines.push(
        `clock ${((clockMs - (takeRef.current?.fromMs ?? clockMs)) / 1000).toFixed(1)}s  ` +
          `${flowing.current ? 'playing' : 'held'}  ahead ≤ ${ceiling.toFixed(0)}s` +
          (heard != null ? `  heard ${names.get(heard.id) ?? heard.id}` : '') +
          (flowing.current
            ? ''
            : `  gate ${waits.length} short` +
              (waits.length > 0
                ? ` ${secondsSince(now, Math.min(...waits))}s`
                : ''))
      )
      setReadout([...lines, ...traces])
    }

    if (playing && yieldToOther()) {
      if (debug) showReadout(atWallRef.current ?? 0, AHEAD_SEC)
      return
    }

    // A tile that has stopped moving on its own. By the clock, never by the
    // `waiting` event, which fires on every seek this view makes on purpose
    // — and never before a tile has any pictures at all, because a tile that
    // is still opening its source has not stalled, it has not started.
    const finishedNow = new Map<string, boolean>()
    /** Which tiles this tick found stuck, before React has re-rendered. */
    const stuckNow = new Map<string, boolean>()
    for (const video of chosen) {
      const tileElement = elements.current.get(video.id)
      if (tileElement == null) continue
      if (tileElement.readyState >= 2) everStarted.current.add(video.id)
      // What it has drawn, which is the one thing our own seeking cannot
      // fake: the alignment moves a starved tile's `currentTime` forward on
      // every tick, so a frozen picture reports a position that keeps
      // changing.
      const quality = tileElement.getVideoPlaybackQuality?.()
      const drawn = quality?.totalVideoFrames ?? tileElement.currentTime
      const lastDrawn = frames.current.get(video.id)
      const progressed = lastDrawn == null || drawn !== lastDrawn
      frames.current.set(video.id, drawn)
      // A tile that has never had a frame is opening, not stalling; one this
      // view has just moved is quiet because of us.
      const started = everStarted.current.has(video.id)
      const ours = isOurSilence(now, seekedAt.current.get(video.id))
      if (progressed && lastDrawn != null && !ours && !tileElement.paused) {
        drewAt.current.set(video.id, now)
      }
      const stalled =
        started &&
        !ours &&
        hasStalled({
          paused: !runningNow(tileElement),
          progressed,
          unchangedForMs: WATCHDOG_MS
        })
      stuckNow.set(video.id, stalled)
      // Worked out here rather than inside the state updater below, which
      // React may run later or twice: the rest of this tick reads it.
      const finished = isFinished({
        ended: tileElement.ended === true,
        atSec: tileElement.currentTime,
        mediaSec: video.status === 'live' ? null : mediaLengthOf(tileElement)
      })
      finishedNow.set(video.id, finished)
      setTiles(current => {
        const held = current[video.id] ?? freshTile()
        // Drawing again clears the record; stalling starts it; and a silence
        // this view caused leaves it exactly as it was. Clearing it on an
        // amnesty tick is what let a starved tile's stall be wiped over and
        // over, since a starved tile is the one that gets seeked most.
        const since = stalled
          ? (held.stalledSince ?? now)
          : progressed
            ? null
            : ours
              ? held.stalledSince
              : null
        if (held.stalledSince === since && held.ended === finished) {
          return current
        }
        return {
          ...current,
          [video.id]: { ...held, stalledSince: since, ended: finished }
        }
      })
    }

    // A live grid opens behind the newest footage its tiles have
    // (`liveOpeningMs`), once they have pictures and a mapping to say where
    // that is.
    if (atWallRef.current == null) {
      // Every live angle that may yet play, the ones still being asked
      // for included: the opening waits for them (`LIVE_OPEN_WAIT_MS`).
      // And only once each has a picture: before it, a player can say little
      // about where its footage ends. A move or the bar does not wait for
      // that, since a seek out of what they hold takes every tile's picture
      // away at once while their footage is no less there.
      const at = chosen
        .filter(video => video.status === 'live' && urls[video.id] !== null)
        .map(video =>
          (elements.current.get(video.id)?.readyState ?? 0) < HAVE_CURRENT_DATA
            ? null
            : newestWallOf(video)
        )
      if (liveSince.current == null && at.some(one => one != null)) {
        liveSince.current = now
      }
      const opening = liveOpeningMs(at, now - (liveSince.current ?? now))
      if (opening != null) {
        atWallRef.current = opening
        setAtWallMs(opening)
      }
    }

    /**
     * Who the clock is read from.
     *
     * Only a tile that is **showing this moment**: not parked, not still
     * being put back, and actually moving. A parked tile is paused wherever
     * it happened to stop, and reading the time off one of those is how the
     * view used to throw itself back to the start of the game the moment
     * somebody scrubbed past the end of the longest recording.
     */
    const instant = atWallRef.current

    /**
     * The tiles that *ought* to be showing this moment: the take covers it
     * as far as they are concerned, whatever they are actually managing.
     */
    const covering = placeables().filter(tile => {
      if (instant == null) return false
      // A tile that has finished expects nothing more of the take, whatever
      // the arithmetic makes of its declared length. Read from this tick's
      // own reckoning, not from the state written a moment ago: React has
      // not re-rendered yet, and the tick's lag was a second of `Waiting for
      // the pictures` at the end of every take.
      if (finishedNow.get(tile.id) === true || tile.ended === true) {
        return false
      }
      const element = elements.current.get(tile.id)
      const summary = chosen.find(video => video.id === tile.id)
      const correction = correctionFor({
        wallMs: instant,
        follower: {
          video: tile.video,
          atSec: element?.currentTime ?? 0,
          mediaSec: summary == null ? null : endOfTile(summary, element)
        }
      })
      // Nor one in a hole in its recording: parked there under its notice
      // (`holeOf`), it is not a picture the game waits for.
      if (summary != null && holeOfRef.current(summary, instant) != null) {
        return false
      }
      return correction.kind !== 'park'
    })

    /**
     * Those the game waits for: not one left out, nor one with no address
     * (`awaited`). A camera given up on is no reason to stand still where
     * nobody else has a picture: the clock runs on to the next one that has.
     */
    const waitedFor = covering.filter(
      tile => !leftOut.current.has(tile.id) && urls[tile.id] !== null
    )

    /** And of those covering it, the ones putting pictures up right now. */
    const showing = covering.filter(tile => {
      if (restoring.current.has(tile.id)) return false
      const tileElement = elements.current.get(tile.id)
      if (tileElement == null || !runningNow(tileElement)) return false
      // Not stuck, either: a picture that has stopped is not a clock,
      // however healthy the connection looks.
      const stalledSince = tiles[tile.id]?.stalledSince
      if (stalledSince != null && holdExpired(now - stalledSince)) return false
      // And showing *this* moment. A tile still sitting at its own zero —
      // freshly attached, or one the alignment has not reached yet — is not
      // the truth about where the game is; it is the thing to be corrected.
      const there = wallAt(tile.video, tileElement.currentTime)
      return (
        there != null &&
        (instant == null ||
          mediaApartSec(tile.video, tileElement.currentTime, instant) < 2)
      )
    })

    // The clock is a tile with the moment, not one a hole away from it
    // (`acrossHole`). Only when no other camera covers the moment does one
    // across its hole carry the game, as a lone tile has to: one whose
    // footage is merely on its way is a camera to wait for.
    const near = showing.filter(tile => {
      const tileElement = elements.current.get(tile.id)
      return (
        instant == null ||
        tileElement == null ||
        !acrossHole(tile.video, tileElement.currentTime, instant, 2)
      )
    })
    const across = new Set(
      showing.filter(tile => !near.includes(tile)).map(tile => tile.id)
    )
    const othersCover = covering.some(tile => !across.has(tile.id))
    const leader = masterOf(
      near.length > 0 ? near : othersCover ? [] : showing,
      heardId
    )
    if (leader != null) {
      setMasterId(leader)
      // A tile carries the game again: the cursor is done.
      stopCursor()
    }
    const leaderVideo = chosen.find(video => video.id === leader)
    const leaderElement = leader == null ? null : elements.current.get(leader)

    let wallMs: number | null = null
    if (leaderVideo != null && leaderElement != null) {
      wallMs = wallAt(leaderVideo, leaderElement.currentTime)
    } else if (playing && instant != null && waitedFor.length === 0) {
      // Nothing covers this moment — every camera is parked, or the take has
      // run past the last of them — so the clock keeps its own time rather
      // than being dragged back to whatever a stopped picture says, and the
      // stretch between recordings can be watched through and left. It stops
      // at the end of the take: a clock that runs past the last recording is
      // counting nothing.
      //
      // Only when nothing *covers* it. A camera that should be showing this
      // moment and is stuck is a picture to wait for, not a reason to run on
      // without it: letting the clock advance there skipped two minutes of a
      // game during a two-minute stall, and made the view seek every starved
      // element once a second to keep up the fiction.
      //
      // The time is the wall cursor's, at 1× from this moment, ticked into
      // the label and the board between looks (`carryClock`); a tile parked
      // in its hole or before its start rejoins as it reaches the tile's
      // next picture (`startWhereItStands`).
      wallMs = carryClock(instant)
    } else if (
      playing &&
      instant != null &&
      across.size > 0 &&
      near.length === 0 &&
      othersCover
    ) {
      // Only tiles that have played on over their hole show anything, and
      // another camera covers the moment: the game goes on at its own pace
      // into the hole, where they wait at its far side and the game waits for
      // the others' footage, rather than leaping the outage with them.
      wallMs = instant + WATCHDOG_MS
    }

    // A tile that was left out joins in once it holds enough where the game
    // is now.
    let rejoined = false
    for (const id of [...leftOut.current]) {
      const video = chosen.find(one => one.id === id)
      const ready =
        video != null &&
        instant != null &&
        isReady(bufferAt(video, elements.current.get(id), instant))
      if (video != null && !ready) continue
      leftOut.current.delete(id)
      rejoined = true
    }
    if (rejoined) showLeftOut()

    /**
     * Waiting: a tile the grid waits for is short of pictures, or a camera it
     * waits for covers this moment and none is managing to draw it.
     *
     * Said out loud, because still pictures with no explanation is the state
     * a viewer cannot diagnose. And **held**, every tile where it is, until
     * every one of them holds a few seconds (`buffering.ts`). Letting them
     * go the moment each had its next frame started them with nothing in
     * hand, so the first to run dry stopped them all again a moment later:
     * a stutter that never settled.
     */
    const waitingNow = playing && waitedFor.length > 0 && showing.length === 0
    if (playing && instant != null) {
      const list = awaited(instant, finishedNow)
      const dry = list.filter(video =>
        runningDry(video, now, list.length === 1)
      )
      if (flowing.current && (waitingNow || dry.length > 0)) {
        markRefilling(dry, now)
        hold()
      }
      if (!flowing.current) {
        if (gate(instant, finishedNow)) return
        hold()
        setWaiting(anyPicture())
        if (debug) showReadout(instant, AHEAD_SEC)
        return
      }
    } else if (instant != null) {
      // A refilling tile's ready is timed while the viewer has paused the
      // grid too, when the gate does not look: its player loads through a
      // pause as through a hold. A ready said during the pause counts the
      // rest of it toward its wait, and the load its refill is stretched by
      // is the real one (`refillWaitSec`). A joining tile's own look times
      // it (`joinAhead`).
      for (const id of refilling.current.keys()) {
        if (joining.current.has(id)) continue
        const video = chosen.find(one => one.id === id)
        const element = elements.current.get(id)
        if (video == null || element == null) continue
        const ready =
          element.seeking !== true && isReady(bufferAt(video, element, instant))
        refillDone(id, ready, now)
      }
    }
    setWaiting(false)

    if (wallMs == null) return

    // Ended is a property of the moment as well as of the tiles: at the end
    // of the take with nothing playing, the game is over whether the tiles
    // call themselves ended or merely parked.
    const end = takeRef.current?.toMs
    setEnded(
      everythingEnded(placeables()) ||
        (showing.length === 0 && end != null && wallMs >= end - 1000)
    )

    if (debug) showReadout(wallMs, AHEAD_SEC)

    // At once, as well as for the next render: the next look measures the
    // tiles against it, and one render late it was two seconds behind a
    // tile that had played on — far enough to hold the grid and to start it
    // again from before where the pictures were.
    atWallRef.current = wallMs
    setAtWallMs(wallMs)
    // A master that has stopped drawing is not a clock to pull everybody
    // back to. Aligning to it put the others back a second on every tick
    // until it was handed over — three healthy pictures jerking backwards
    // for the one that was stuck. They play on instead, and are put back on
    // it in one step when it moves again, or follow whoever takes over.
    const leaderStuck = leader != null && stuckNow.get(leader) === true
    if (!leaderStuck) alignTo(wallMs, undefined, undefined, 'settle')
  }
  /**
   * When the next playing tile's pictures stop at one of its holes, if that
   * comes before the watchdog's next look, measured from where the game is.
   * A reconnect its recording closed runs straight on into the footage after
   * the hole, so the grid looks again at that moment and parks the tile under
   * the hole's notice there, rather than letting it play up to a second of
   * what came after. Null when no tile reaches a hole that soon.
   */
  const nextHoleEdge = useRef((): number | null => null)
  nextHoleEdge.current = () => {
    const at = atWallRef.current
    if (at == null || crawl.current != null) return null
    let soonest: number | null = null
    for (const video of chosen) {
      const element = elements.current.get(video.id)
      if (element == null || element.paused) continue
      const angle = angleOf(gameClockRef.current, video.id)
      const where = spanAt(angle, at)
      if (where.kind !== 'inside' || angle == null) continue
      // Its last span ends at its end, not at a hole.
      if (where.span === angle.spans[angle.spans.length - 1]) continue
      const edge = where.span[1] - at
      if (edge < WATCHDOG_MS && (soonest == null || edge < soonest))
        soonest = edge
    }
    return soonest
  }
  useEffect(() => {
    let edgeTimer: ReturnType<typeof setTimeout> | undefined
    const look = (): void => {
      clearTimeout(edgeTimer)
      edgeTimer = undefined
      watchdog.current()
      const edge = nextHoleEdge.current()
      if (edge != null)
        edgeTimer = setTimeout(look, Math.max(0, edge) + HOLE_EDGE_MARGIN_MS)
    }
    const timer = setInterval(look, WATCHDOG_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(edgeTimer)
    }
  }, [])
  // A grid that gave way starts as its page is shown, not at the next look.
  useEffect(
    () =>
      watchForeground(() => {
        if (!gaveWay.current) return
        gaveWay.current = false
        watchdog.current()
      }),
    []
  )

  /**
   * The address follows the moment, every few seconds.
   *
   * On an interval rather than a timeout per change: the moment changes on
   * every watchdog tick, so a timeout that was reset each time only ever
   * elapsed once the clock had stopped — which meant a link copied while
   * watching pointed at wherever the viewer last paused.
   */
  const momentRef = useRef<number | null>(null)
  momentRef.current = atWallMs
  const onMomentRef = useRef(onMoment)
  onMomentRef.current = onMoment
  useEffect(() => {
    const timer = setInterval(() => {
      const at = momentRef.current
      if (at != null) onMomentRef.current?.(at)
    }, 5000)
    return () => {
      clearInterval(timer)
    }
  }, [])

  /**
   * The furthest a live take may be moved to: where a live viewer plays,
   * `LIVE_DELAY_SEC` behind the newest footage of its slowest angle
   * (`liveOpeningMs`). Only the angles the grid plays count, as at the
   * opening: one it has no address for, one left out, or one with no picture
   * yet would hold every other angle back at its own last footage. Null for
   * a take with nothing live, or none that can say yet.
   */
  const livePointMs = (): number | null => {
    // Only angles with an address that are not left out: none still being
    // asked for, which the opening waits for and a move need not. And none
    // whose newest footage the grid has already played past: a camera that
    // has stopped sending, though still listed live, is parked there and
    // would otherwise hold every other angle back at its last picture.
    const here = gameNowRef.current('') ?? atWallRef.current
    const at = chosenRef.current
      .filter(
        video =>
          video.status === 'live' &&
          urls[video.id] != null &&
          !leftOut.current.has(video.id)
      )
      .map(newestWallOf)
      .filter(newest => newest == null || here == null || newest >= here)
    return liveOpeningMs(at, Number.POSITIVE_INFINITY)
  }
  const livePointRef = useRef(livePointMs)
  livePointRef.current = livePointMs

  /**
   * A seek the viewer settled on: past a highlight's end, they have taken
   * over, and it no longer ends. Not a drag's passing moves, which may cross
   * the end on their way somewhere before it.
   */
  const settledAt = (wallMs: number): void => {
    if (endAtRef.current != null && wallMs >= endAtRef.current)
      endPassed.current = true
  }
  const settledAtRef = useRef(settledAt)
  settledAtRef.current = settledAt

  /**
   * A seek the viewer asked for: every tile, at once, to one instant.
   *
   * A step within what the tiles already hold plays straight on. One beyond
   * it holds the grid until every tile has filled at the new place, rather
   * than starting each the moment it has a frame.
   */
  const goTo = useCallback(
    (asked: number): void => {
      openedEarly.current = null
      // A drag or a tap at the end of a live bar lands at the live point:
      // the newest pictures are still arriving, and asked for, every angle
      // would wait for them. Never behind where the grid already is, though:
      // the live point moves a segment at a time, and an angle whose camera
      // has just gone holds it still while the pictures play on, so a move
      // forward from there would have jumped back.
      const limit = livePointRef.current()
      const here = gameNowRef.current('') ?? atWallRef.current
      const wallMs =
        limit == null || asked <= limit
          ? asked
          : Math.max(limit, Math.min(asked, here ?? limit))
      atWallRef.current = wallMs
      setAtWallMs(wallMs)
      shortSince.current.clear()
      // A scrub is a fresh start, to the grid as to the player.
      refilling.current.clear()
      if (flowing.current) {
        const held = awaited(wallMs).map(video =>
          bufferAt(video, elements.current.get(video.id), wallMs)
        )
        if (!canStart(held)) flowing.current = false
      }
      // The cursor carries the game from here at once where no angle has a
      // picture of it, rather than from where the watchdog next looks; where
      // one has, it gives way to the tiles.
      stopCursor()
      alignTo(wallMs)
      if (playingRef.current && !coveredAt(wallMs))
        carryClockRef.current(wallMs)
    },
    [alignTo, awaited]
  )

  // A drag's seeks, coalesced; the newest `goTo` is the one they make.
  const goToRef = useRef(goTo)
  goToRef.current = goTo
  // Opened on the chosen angles' beginning before the clock answered: once
  // it does, at the game's first picture (on an angle off the grid, say), as
  // the viewer's own seek, unless the viewer has moved the view since.
  useEffect(() => {
    const opened = openedEarly.current
    if (opened == null || clockOpeningMs == null) return
    openedEarly.current = null
    if (clockOpeningMs !== opened) goToRef.current(clockOpeningMs)
  }, [clockOpeningMs])
  const scrubber = useMemo(
    () =>
      scrubSeeks(wallMs => {
        goToRef.current(wallMs)
      }),
    []
  )
  useEffect(
    () => () => {
      scrubber.cancel()
    },
    [scrubber]
  )
  const scrub = useCallback(
    (wallMs: number, final = true): void => {
      if (final) {
        settledAtRef.current(wallMs)
        for (const element of elements.current.values())
          markSeek(element, 'scrub', false)
        scrubber.end(wallMs)
        return
      }
      // The playhead goes with the finger; the pictures follow at their pace.
      // Each seek on the way is the viewer's scrub too.
      for (const element of elements.current.values())
        markSeek(element, 'scrub', false)
      openedEarly.current = null
      atWallRef.current = wallMs
      setAtWallMs(wallMs)
      scrubber.move(wallMs)
    },
    [scrubber]
  )

  const toggle = useCallback((): void => {
    // Stopped where the pictures stop: the clock's last reading is up to a
    // second behind a playing tile, and a skip from it after the pause landed
    // short by that much.
    if (playingRef.current) {
      const there = gameNowRef.current('') ?? cursor.current.at()
      if (there != null) {
        atWallRef.current = there
        setAtWallMs(there)
      }
      // The cursor carrying the game pauses with the view.
      cursor.current.pause()
    } else {
      // Not one held for a picture: that starts it (`tickCursor`).
      if (!cursorWaits.current) cursor.current.resume()
      tickCursorRef.current()
    }
    setPlaying(current => {
      const next = !current
      for (const video of chosen) {
        const element = elements.current.get(video.id)
        if (element == null) continue
        if (tiles[video.id]?.parked != null) continue
        // A grid that is still filling, or a tile left out, plays when the
        // watchdog lets it.
        const run = next && flowing.current && !leftOut.current.has(video.id)
        intents.current.set(video.id, run)
        if (run) {
          // A heard tile still landing plays already, muted: the play does
          // nothing, so this tap gives it its sound, or none will.
          if (
            isLanding(element) &&
            video.id === heardRef.current &&
            crawl.current == null &&
            !soundOffRef.current &&
            !soundBlockedRef.current
          )
            element.muted = false
          playTile(element, 'viewer')
        } else if (next) {
          // Play pressed while the grid holds it: held like any held tile, so
          // a landing seek is left to finish and pause itself.
          holdPaused(element, 'viewer')
        } else {
          noteTile(element, 'pause():viewer')
          element.pause()
        }
      }
      return next
    })
  }, [chosen, playTile, tiles])

  const [slow, setSlow] = useState(0)
  const alignSlow = useRef(alignTo)
  alignSlow.current = alignTo

  // The players advance their own pictures. The grid needs its clock for the
  // scoreboard and to notice drift or a camera crossing a recording boundary.
  const advanceSlowClock = useCallback((held: Crawl): number => {
    const now = crawlTime()
    const next = (atWallRef.current ?? 0) + (now - held.lastUpdate) * SLOW_RATE
    held.lastUpdate = now
    atWallRef.current = next
    setAtWallMs(next)
    return next
  }, [])

  const beginSlow = useCallback((): boolean => {
    if (crawl.current != null || atWallRef.current == null) return false
    atWallRef.current = gameNowRef.current('') ?? atWallRef.current
    setAtWallMs(atWallRef.current)
    const held: Crawl = {
      rates: new Map(),
      lastUpdate: crawlTime(),
      timer: null
    }
    crawl.current = held
    // Every tile plays through the crawl, which refills the one that ran dry
    // as playing does: the grid plays on after it without waiting for one.
    refilling.current.clear()
    for (const [id, tile] of elements.current) slowTile(held, id, tile)
    setSlow(SLOW_RATE)
    alignSlow.current(atWallRef.current, undefined, true, 'open')
    const tick = (): void => {
      if (crawl.current !== held) return
      alignSlow.current(advanceSlowClock(held), undefined, true, 'crawl')
      held.timer = setTimeout(tick, CRAWL_UPDATE_MS)
    }
    held.timer = setTimeout(tick, CRAWL_UPDATE_MS)
    return true
  }, [advanceSlowClock])

  const endSlow = useCallback((): void => {
    const held = crawl.current
    if (held == null) return
    if (held.timer != null) clearTimeout(held.timer)
    // Settle play/pause and position while the crawl still owns the rates.
    // Normal alignment would first send 1× to every camera.
    alignSlow.current(advanceSlowClock(held), undefined, undefined, 'crawl')
    crawl.current = null
    setSlow(0)
    for (const [id, tile] of elements.current) {
      const saved = held.rates.get(id)
      if (saved != null && tile.playbackRate !== saved)
        tile.playbackRate = saved
      const muted =
        id !== heardRef.current ||
        soundOffRef.current ||
        soundBlockedRef.current
      // A tile landing a seek gets its sound back when it lands: unmuted
      // now, outside a tap, an iPhone would pause it mid-seek.
      if (tile.muted !== muted && (muted || !isLanding(tile)))
        tile.muted = muted
    }
  }, [advanceSlowClock])

  useEffect(
    () => () => {
      if (crawl.current?.timer != null) clearTimeout(crawl.current.timer)
      crawl.current = null
    },
    []
  )

  /**
   * The game's volume under a sponsor's reel, on the heard tile alone: the
   * others are silent, and are kept at full, so the sound moved to another
   * angle mid-reel plays there at the game's volume and the angle it left is
   * at full again for later. Written only where it differs.
   */
  const applyGameVolume = useCallback((): void => {
    for (const [id, element] of elements.current) {
      const volume = id === heardRef.current ? gameVolume.current : 1
      if (element.volume !== volume) element.volume = volume
    }
  }, [])
  const setGameVolume = useCallback(
    (volume: number): void => {
      gameVolume.current = volume
      applyGameVolume()
    },
    [applyGameVolume]
  )
  useEffect(() => {
    applyGameVolume()
  }, [applyGameVolume, heardId])
  const settableOf = useRef(new WeakMap<TileHandle, boolean>())
  const gameVolumeSettable = useCallback((): boolean | null => {
    const id = heardRef.current
    const heard = id == null ? undefined : elements.current.get(id)
    if (heard == null) return null
    let known = settableOf.current.get(heard)
    if (known == null) {
      known = volumeSettable(heard)
      settableOf.current.set(heard, known)
    }
    return known
  }, [])
  const [gameDucked, setGameDucked] = useState(false)

  // From the ref, not the render: a tap on a tile acts a moment after it
  // lands, by which time the render it was made in is behind the game.
  const skip = useCallback(
    (deltaSec: number): void => {
      if (atWallRef.current == null) return
      // From where the pictures are, as a crawl begins: the clock was last
      // set up to a second ago, and a skip from it landed short by that much.
      const from =
        gameNowRef.current('') ?? cursor.current.at() ?? atWallRef.current
      settledAtRef.current(from + deltaSec * 1000)
      goTo(from + deltaSec * 1000)
    },
    [goTo]
  )

  // Icons and scrub line share one deadline and synchronous visibility ref.
  const controls = useAutoHide(BAR_HIDE_MS)
  const barShown = controls.shown
  const controlsShown = controls.shown
  const controlsShownRef = controls.shownRef
  const showBar = controls.show
  const showControls = controls.show
  const hideBar = controls.hide
  const hideControls = controls.hide

  const [flash, flashFor] = useFlash()

  /** The sound, off and on again by the top-left square. */
  const [soundOff, setSoundOff] = useState(false)
  const soundOffRef = useRef(false)
  soundOffRef.current = soundOff

  /** What a tap in one of the squares above the scrub line does. */
  const runZone = (zone: GridZone, allowedAtStart = false): void => {
    const allowed =
      allowedAtStart || controlsShownRef.current || worksWhileHidden(zone)
    showControls()
    if (!allowed) return
    if (zone === 'scrub') return
    if (zone === 'corner') {
      onCornerRef.current?.()
      return
    }
    if (zone === 'audio') {
      const off = !soundOffRef.current
      // Inside the touch, the one moment iOS lets the sound back on:
      // unmuted any later, a playing video is paused instead.
      const heard = heardId == null ? null : elements.current.get(heardId)
      if (heard != null && slow === 0 && !soundBlockedRef.current)
        heard.muted = off
      soundOffRef.current = off
      setSoundOff(off)
      return
    }
    if (zone === 'reveal') return
    if (zone === 'seekBack' || zone === 'seekForward') {
      const back = zone === 'seekBack'
      skip(back ? -STEP_SECONDS : STEP_SECONDS)
      flashFor(back ? 'back' : 'forward')
      return
    }
    toggle()
    flashFor(playing ? 'pause' : 'play')
  }
  const runZoneRef = useRef(runZone)
  runZoneRef.current = runZone

  /**
   * One finger on the screen, from down to up.
   *
   * The squares are worked out against the block of videos (`block`), not
   * against whichever tile the finger happens to be on.
   */
  const press = useRef<Press | null>(null)

  /** The tile a press is carrying, for the views to draw it picked up. */
  const [armedTile, setArmedTile] = useState<number | null>(null)
  /** Where the scrub line is drawn; the block's width until the bar says. */
  const trackRect = useRef<Rect | null>(null)
  const setTrackRect = useCallback((rect: Rect | null): void => {
    trackRect.current = rect != null && rect.w > 0 ? rect : null
  }, [])
  /** The take's clock where a point of the scrub row falls on the line. */
  const scrubWallAt = (x: number): number | null => {
    const window = takeRef.current
    if (window == null) return null
    const at = scrubFraction(x, trackRect.current ?? block)
    return window.fromMs + at * (window.toMs - window.fromMs)
  }

  /** Stops a press's timer and any scrub frame it has waiting. */
  const settlePress = (state: Press): void => {
    if (state.timer != null) clearTimeout(state.timer)
    state.timer = null
    if (state.frame !== 0) cancelAnimationFrame(state.frame)
    state.frame = 0
  }

  /**
   * A finger has come down. False when it is to be ignored, because another
   * finger is holding a crawl or finishing a consumed gesture.
   *
   * Every finger reaches this one press, so it is kept by pointer. A second
   * finger used to replace the first outright: the crawl the first was holding
   * then never saw its finger lift and ran on for good, and the second
   * finger's lift was taken for a tap. A consumed gesture also keeps its
   * pointer until it ends. Any other press is given up to the
   * newer finger, which is the one the viewer is thinking about.
   */
  const pressStart = (
    pointerId: number,
    x: number,
    y: number,
    tile: number | null
  ): boolean => {
    const current = press.current
    if (
      (current?.mode === 'held' || current?.mode === 'dead') &&
      current.pointerId !== pointerId
    ) {
      // A consumed reveal keeps ownership until its pointer ends. Showing
      // controls must not let a second finger turn that reveal into an action.
      return false
    }
    if (current != null) {
      // A scrub given up where it had got to, and settled on there.
      if (current.scrubTo != null) {
        goTo(current.scrubTo)
        settledAtRef.current(current.scrubTo)
      }
      settlePress(current)
    }
    setArmedTile(null)
    const state: Press = {
      pointerId,
      x0: x,
      y0: y,
      tile,
      zone: zoneAt(
        x,
        y,
        block,
        controlsShownRef.current ? iconsRef.current : null
      ),
      mode: 'pending',
      timer: null,
      travelled: false,
      scrubTo: null,
      frame: 0
    }
    // A revealing touch owns no action, including a later drag or hold.
    if (!controlsShownRef.current && !worksWhileHidden(state.zone)) {
      state.mode = 'dead'
      showControls()
    }
    // Still for `HOLD_MS`: a crawl on the +10 s squares (`gestureAction`),
    // a tile picked up anywhere above the scrub line when there are others to
    // swap it with. Otherwise it stays a press whose lift, still under the
    // slop, is a tap.
    state.timer = setTimeout(() => {
      state.timer = null
      if (press.current !== state || state.mode !== 'pending') return
      if (state.zone === 'scrub') return
      if (
        state.zone === 'seekForward' &&
        gestureAction(state.zone, 'hold') === 'slowForward'
      ) {
        // Held only if this press started the crawl. One already running —
        // an arrow key held down — belongs to its key, and lifting this
        // finger must not end it.
        state.mode = beginSlow() ? 'held' : 'dead'
        showControls()
        return
      }
      if (state.tile != null && chosen.length > 1) {
        state.mode = 'reorder'
        setArmedTile(state.tile)
      }
    }, HOLD_MS)
    press.current = state
    return true
  }

  /** The press this pointer is making, if it is the one being followed. */
  const pressOf = (pointerId: number): Press | null =>
    press.current?.pointerId === pointerId ? press.current : null

  /**
   * The finger has moved. On the bottom row a sideways move past the tap slop
   * is a scrub: the playhead follows the finger along the scrub line, once a
   * frame, and nothing but the line shows while it does. Anywhere else a
   * move of `STILL_FRACTION` of the width is a drag, which does nothing.
   */
  const pressMove = (pointerId: number, x: number, y: number): void => {
    const state = pressOf(pointerId)
    if (state == null) return
    const dx = x - state.x0
    const dy = y - state.y0
    if (beyondSlop(dx, dy)) state.travelled = true
    if (state.mode === 'pending') {
      if (state.zone === 'scrub') {
        if (!beyondSlop(dx, dy)) return
        settlePress(state)
        state.mode = Math.abs(dx) > Math.abs(dy) ? 'scrub' : 'dead'
      } else {
        if (Math.hypot(dx, dy) < STILL_FRACTION * width) return
        settlePress(state)
        state.mode = 'dead'
      }
    }
    if (state.mode !== 'scrub') return
    const to = scrubWallAt(x)
    if (to == null) return
    state.scrubTo = to
    showBar()
    if (state.frame !== 0) return
    state.frame = requestAnimationFrame(() => {
      state.frame = 0
      if (state.scrubTo != null) scrub(state.scrubTo, false)
    })
  }

  /**
   * The finger has come up: a crawl ends, a scrub lands, and a press that
   * never became anything and stayed under the slop is a tap.
   */
  const pressEnd = (
    pointerId: number,
    x: number,
    y: number
  ): PressMode | null => {
    const state = pressOf(pointerId)
    if (state == null) return null
    // Inside the touch, which is the one moment iOS lets the sound back on:
    // unmuted any other time, a playing video is paused instead.
    const unblocked = soundBlockedRef.current
    if (unblocked && state.mode !== 'dead') {
      const heard = heardId == null ? null : elements.current.get(heardId)
      if (heard != null && !soundOffRef.current) heard.muted = false
      soundBlockedRef.current = false
      setSoundBlocked(false)
    }
    press.current = null
    settlePress(state)
    setArmedTile(null)
    if (state.mode === 'held') endSlow()
    if (state.mode === 'scrub' && state.scrubTo != null) scrub(state.scrubTo)
    if (state.mode === 'pending' && !state.travelled) {
      // A tap on the scrub row seeks to where it landed on the line.
      if (state.zone === 'scrub') {
        const to = scrubWallAt(x)
        if (to != null) scrub(to)
      }
      // A tap on the sound that only gave back the sound the browser held
      // has done what it was for: it does not turn it straight off again.
      if (state.zone === 'audio' && unblocked && !soundOffRef.current)
        showControls()
      else runZoneRef.current(state.zone, true)
    }
    return state.mode
  }

  const pressCancel = (pointerId: number): void => {
    const state = pressOf(pointerId)
    if (state == null) return
    press.current = null
    settlePress(state)
    setArmedTile(null)
    if (state.mode === 'held') endSlow()
    // A scrub taken away mid-drag stays where it had got to, as one let go.
    if (state.mode === 'scrub' && state.scrubTo != null) scrub(state.scrubTo)
  }

  useEffect(() => {
    return () => {
      if (press.current != null) settlePress(press.current)
    }
  }, [])

  // The keyboard, and only here: the single player behind this stands down.
  // The same hook it uses, so the two cannot both answer one key — and the
  // arrows are taken over, because moving a take means moving four pictures
  // rather than the one this hook would otherwise seek.
  useKeyboardShortcuts({
    video: () => elements.current.get(chosen[0]?.id ?? '') ?? null,
    act: zone => {
      if (zone === 'toggle') toggle()
    },
    seek: skip,
    beginSlow: action => {
      if (action === 'slowForward') beginSlow()
    },
    endSlow,
    // The keyboard and touch handlers share the same crawl owner.
    holding: () => crawl.current != null
  })

  // A live take has no end of its own: it ends at the newest footage any of
  // its angles has, which grows as they stream, from the first picture of the
  // first camera at 0. Held at the moment the viewer had reached, the bar
  // could only ever go back: dragging it forward reached nothing, and a
  // viewer who had fallen behind could not get back to live. A finished take
  // has none: letting the clock extend the window made the total in the
  // corner of the bar grow by a second every time it was watched to the end.
  const anyLive = chosen.some(video => video.status === 'live')
  const jumpToPresent = (): void => {
    const allowed = controlsShownRef.current
    showControls()
    if (!allowed || !anyLive) return
    const target = livePointRef.current()
    if (target == null || !Number.isFinite(target)) return
    const here = gameNowRef.current('') ?? atWallRef.current
    for (const element of elements.current.values())
      markSeek(element, 'jump_to_present')
    scrub(Math.max(target, here ?? target))
  }

  // Each angle read as the live point reads it (`newestWallOf`): by its
  // mapping, or its player's seekable end where it has none, as a phone's
  // tile before the server's timeline arrives.
  const newest = anyLive
    ? chosen
        .filter(video => video.status === 'live')
        .map(newestWallOf)
        .reduce<number | null>(
          (most, one) => (one == null ? most : Math.max(most ?? one, one)),
          null
        )
    : null
  const played = anyLive ? atWallMs : null
  const liveEnd =
    newest != null && played != null
      ? Math.max(newest, played)
      : (newest ?? played ?? undefined)
  // The game's window when the clock has one, so the full screen scrubs
  // the stretch the card does; the chosen angles' own until it answers.
  const gameTake = clockWindow(liveEnd)
  const take = gameTake ?? windowOf(chosen, liveEnd)
  takeRef.current = take
  const zeroMs = gameTake == null ? null : (gameClock?.zeroMs ?? null)

  // A highlight's end, looked for as often as a tile running dry is.
  const endAtMs = props.endAtMs ?? null
  useEffect(() => {
    if (endAtMs == null) {
      endPassed.current = false
      return
    }
    let timer: ReturnType<typeof setInterval> | undefined
    const look = (): void => {
      if (endPassed.current) {
        clearInterval(timer)
        return
      }
      // A drag is the viewer's, not the play's: where it lets go decides
      // (`settledAt`), and what it passes on the way is not an end.
      if (press.current?.mode === 'scrub') return
      const now = gameNowRef.current('') ?? atWallRef.current
      if (!ended && (now == null || now < endAtMs)) return
      endPassed.current = true
      clearInterval(timer)
      onEndRef.current?.()
    }
    look()
    if (!endPassed.current) timer = setInterval(look, DRY_CHECK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [endAtMs, ended])

  // The two seconds start when there is a bar to see, not when the view
  // mounts: four sources take longer than that to open, and a bar that hid
  // before it was ever drawn left the view with no sign it had one.
  const barReady = take != null && atWallMs != null
  useEffect(() => {
    if (!barReady) return
    showBar()
    showControls()
  }, [barReady, showBar, showControls])

  const [drag, setDrag] = useState<TileDrag | null>(null)
  const { columns } = gridShape(width, height, rects.length)

  /** Each tile's place while `drag` is in flight, or its resting one. */
  const slots =
    drag == null
      ? null
      : dragSlots(rects, columns, drag.index, { x: drag.x, y: drag.y }).slots
  const shownRects =
    slots == null
      ? rects
      : rects.map((rect, index) => rects[slots[index]] ?? rect)

  /** A tile has been carried `x`, `y` from where it was picked up. */
  const moveTile = (index: number, x: number, y: number): void => {
    const { target } = dragSlots(rects, columns, index, { x, y })
    if (target !== (drag?.target ?? index)) beforeShuffle?.()
    setDrag({ index, x, y, target })
  }

  /**
   * A tile was let go `x`, `y` from where it was picked up. Upright it is put
   * in the row under its centre and the others close up (`move`); sideways it
   * swaps with the tile under its centre (`swap`). A press that went nowhere
   * is a tap, and the tile goes back where it was.
   */
  const dropTile = (index: number, x: number, y: number): void => {
    setDrag(null)
    if (!beyondSlop(x, y)) return
    const { target } = dragSlots(rects, columns, index, { x, y })
    if (target == null || target === index) return
    const ids = chosen.map(video => video.id)
    const next =
      columns === 1 ? move(ids, index, target) : swap(ids, index, target)
    // Angles chosen but not on the grid (past the fourth, or not found) keep
    // their place after the ones that are.
    const rest = order.filter(id => !ids.includes(id))
    onChange({ order: [...next, ...rest] })
  }

  /**
   * What a browser tile's source is told: load `AHEAD_SEC` ahead, as every
   * player does.
   */
  const bufferFor = useCallback(
    (_id: string): PlayIntent['buffer'] => ({ aheadSec: AHEAD_SEC }),
    []
  )

  return {
    chosen,
    names,
    urls,
    tiles,
    playing,
    atWallMs,
    masterId,
    elementOf: (id: string) => elements.current.get(id),
    readout,
    ended,
    waiting,
    soundBlocked,
    soundHeld: (id: string): void => {
      // The heard angle now: a tile's landing calls this from the render that
      // attached it, and the viewer may have chosen another since.
      if (id !== heardRef.current) return
      soundBlockedRef.current = true
      setSoundBlocked(true)
    },
    heardId,
    setGameVolume,
    gameVolumeSettable,
    setGameDucked,
    gameDucked,
    rects,
    zoomed,
    shownRects,
    take,
    slow,
    flash,
    scrubShown: barShown,
    anyLive,
    jumpToPresent,
    controlsShown,
    handleControlsPressed: controls.setPressed,
    soundOff,
    drag,
    intents,
    takeElement,
    attaching,
    openingSec,
    attached,
    askAgain,
    toggle,
    skip,
    goTo,
    scrub,
    showBar,
    showControls,
    hideBar,
    hideControls,
    beginSlow,
    endSlow,
    runZone,
    takeMapping,
    pressStart,
    pressMove,
    pressEnd,
    pressCancel,
    pressYields: (pointerId: number): boolean => {
      const mode = pressOf(pointerId)?.mode
      return mode == null || mode === 'pending' || mode === 'dead'
    },
    armedTile,
    setTrackRect,
    moveTile,
    dropTile,
    barAngles: (window: Window): BarAngle[] =>
      chosen.map(video => {
        // The spans the clock has for it, holes and all; one placed by its
        // start, or one the clock does not place, is one stretch from its
        // start for its length, as the bar always drew it.
        const angle = unplacedAlone ? null : angleOf(gameClock, video.id)
        if (angle != null && !angle.unplaceable && angle.spans.length > 0) {
          return {
            id: video.id,
            name: names.get(video.id) ?? video.title,
            spans: angle.spans
          }
        }
        const fromMs = startOf(video, window.fromMs)
        const lengthMs =
          (video.durationSec ?? (window.toMs - window.fromMs) / 1000) * 1000
        return {
          id: video.id,
          name: names.get(video.id) ?? video.title,
          spans: [[fromMs, fromMs + lengthMs]]
        }
      }),
    zeroMs,
    wallNow: hereNow,
    tileWaiting: (id: string): boolean =>
      outIds.has(id) ||
      (tiles[id]?.stalledSince != null &&
        holdExpired(Date.now() - (tiles[id]?.stalledSince ?? 0))),
    bufferFor
  }
}

/**
 * Whether a tile at `atSec`, `withinSec` of the moment `wallMs` in its own
 * media (`mediaApartSec`), is past a hole in its recording from it: just
 * before a hole, the moment and the first picture after it are a second
 * apart in media and the whole outage apart on the wall. Taken for the
 * clock while another tile had the moment, that tile carried the game over
 * the outage, and every other camera stood at its live edge waiting for
 * footage that did not exist yet. One frame whose own clock jumped and came
 * back is no hole, as the probes past it show (`HOLE_PROBES_SEC`). Only a
 * tile ahead of the moment is caught: the probes look forward, the way a
 * tile plays into its hole.
 */
export function acrossHole(
  video: AngleVideo,
  atSec: number,
  wallMs: number,
  withinSec: number
): boolean {
  if (mediaApartSec(video, atSec, wallMs) >= withinSec) return false
  if (farSideOfHole(video, wallMs) != null) return true
  const ahead = (sec: number): boolean => {
    const shown = wallAt(video, atSec + sec)
    return (
      shown != null &&
      shown - sec * 1000 - wallMs > (withinSec + HOLE_SEC) * 1000
    )
  }
  return ahead(0) && HOLE_PROBES_SEC.every(ahead)
}

/**
 * How far a tile at `atSec` is from the moment `wallMs`, in its own
 * seconds: the pictures between them, rather than the wall time.
 *
 * Across a hole in its recording the two part. A lone tile that had just
 * played over a hole a second and a half wide was, on the wall, more than
 * the two seconds out it may be and still be the clock, though one picture
 * on from where the clock had last read it: the grid held it, found it too
 * far from the moment to start from, and sent it back before the hole, to
 * play over it again — round and round, a few seconds at a time.
 */
function mediaApartSec(
  video: AngleVideo,
  atSec: number,
  wallMs: number
): number {
  const target = secondsAt(video, wallMs)
  if (target != null) return Math.abs(atSec - target)
  const there = wallAt(video, atSec)
  return there == null
    ? Number.POSITIVE_INFINITY
    : Math.abs(there - wallMs) / 1000
}

/**
 * The end to judge one tile by: what its element holds, less the slack, and
 * nothing at all for a live recording — whose seekable range ends at the live
 * edge, which is not an end but the present moment.
 */
function endOfTile(
  video: { status: string },
  element: TileHandle | null | undefined
): number | null {
  if (element == null || video.status === 'live') return null
  return endFor(mediaLengthOf(element))
}

/**
 * How much media an element actually holds, when it knows.
 *
 * `duration` once the metadata is in, and the end of the seekable range where
 * that is shorter — which is what a recording whose row overstates its length
 * looks like from here.
 */
function mediaLengthOf(element: TileHandle): number | null {
  const declared = Number.isFinite(element.duration) ? element.duration : null
  const ranges = element.seekable
  const seekable =
    ranges != null && ranges.length > 0 ? ranges.end(ranges.length - 1) : null
  if (declared == null) return seekable
  if (seekable == null) return declared
  return Math.min(declared, seekable)
}

/** The stretches a tile holds, in order; none where its player does not say. */
function heldRanges(element: TileHandle): Array<[number, number]> {
  const ranges = element.buffered
  if (ranges == null) return []
  const held: Array<[number, number]> = []
  for (let index = 0; index < ranges.length; index++) {
    held.push([ranges.start(index), ranges.end(index)])
  }
  return held
}

/** Seconds of stream ahead of where a tile is playing (`heldAhead`). */
function bufferAhead(element: TileHandle, at = element.currentTime): number {
  return heldAhead(heldRanges(element), at)
}

/**
 * Where in `video` the restore instant falls, when the tile is to be sent
 * there: inside the recording, and not past a live camera's newest footage.
 * Null otherwise, or with no video or no instant.
 */
function restoreSecIn(
  video: (VideoSummary & AngleVideo) | undefined,
  restore: number | null | undefined
): number | null {
  if (video == null || restore == null) return null
  const toSec = secondsAt(video, restore)
  const newest = newestSecOf(video)
  const inRange =
    toSec != null &&
    toSec >= 0 &&
    (video.durationSec == null || toSec <= video.durationSec) &&
    // Not yet at a live camera: it is not sent past its newest footage.
    (newest == null || toSec <= newest)
  return inRange ? toSec : null
}

/**
 * A live tile's newest footage, in its own seconds, by its mapping onto the
 * wall clock; null for a recording, or a tile whose mapping cannot say.
 */
function newestSecOf(video: VideoSummary & AngleVideo): number | null {
  if (video.status !== 'live') return null
  const mapping = video.clock?.()
  const newest = mapping?.newestWall()
  return mapping == null || newest == null ? null : mapping.secAt(newest)
}

/**
 * What a tile has in hand, measured from `atSec` — where it is playing, unless
 * the caller is about to put it somewhere else.
 *
 * A tile with no element has nothing; one whose player does not say how much
 * it holds (a phone's) answers with its `readyState` alone.
 */
function bufferOf(element: TileHandle | undefined, atSec?: number): TileBuffer {
  if (element == null) return { aheadSec: 0, leftSec: null, readyState: 0 }
  const at = atSec ?? element.currentTime
  const end = mediaLengthOf(element)
  // A place past what can be sought to holds nothing, and is not a tile at
  // the end of everything there is: it is not ready.
  if (end != null && at > end + SEEKABLE_SLACK_SEC) {
    return { aheadSec: 0, leftSec: null, readyState: element.readyState }
  }
  return {
    aheadSec: element.buffered == null ? null : bufferAhead(element, at),
    leftSec: end == null ? null : Math.max(0, end - at),
    readyState: element.readyState
  }
}

/** What a tile holds at the place the game is, at this instant. */
function bufferAt(
  video: VideoSummary,
  element: TileHandle | undefined,
  instant: number
): TileBuffer {
  const target = secondsAt(video, instant)
  return bufferOf(element, target != null && target >= 0 ? target : undefined)
}

/**
 * When a recording began, in wall-clock milliseconds, or the take's own start
 * where it has no time of its own — which is the one case the strips cannot
 * draw and the picker already warns about.
 */
export function startOf(video: VideoSummary, takeFromMs: number): number {
  const parsed = Date.parse(video.startAt ?? '')
  return Number.isNaN(parsed) ? takeFromMs : parsed
}

/**
 * Something that shows for `ms` after whatever last called it, then hides:
 * the grid's shared controls. A held button stays visible until release.
 */
export function useAutoHide(ms: number): {
  shown: boolean
  /** Whether it is up now, for a press that reads it between renders. */
  shownRef: { current: boolean }
  show: () => void
  hide: () => void
  setPressed: (pressed: boolean) => void
} {
  const [shown, setShown] = useState(true)
  const shownRef = useRef(true)
  const pressed = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const set = (next: boolean): void => {
    shownRef.current = next
    setShown(next)
  }
  const show = useCallback((): void => {
    set(true)
    if (timer.current != null) clearTimeout(timer.current)
    timer.current = null
    if (pressed.current) return
    timer.current = setTimeout(() => {
      timer.current = null
      set(false)
    }, ms)
  }, [ms])
  const hide = useCallback((): void => {
    if (timer.current != null) clearTimeout(timer.current)
    timer.current = null
    set(false)
  }, [])
  useEffect(
    () => () => {
      if (timer.current != null) clearTimeout(timer.current)
    },
    []
  )
  const setPressed = useCallback(
    (next: boolean): void => {
      pressed.current = next
      show()
    },
    [show]
  )
  return { shown, shownRef, show, hide, setPressed }
}
