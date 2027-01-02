import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  Animated,
  AppState,
  BackHandler,
  Easing,
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { Defs, LinearGradient, Rect, Stop, Svg } from 'react-native-svg'
import type { VideoRef } from 'react-native-video'

import type {
  TeamStationClient,
  TvHighlight,
  VideoSummary
} from '../../common/api'
import type { ScoreboardOverlay } from '../../common/nodeSettings'
import {
  battingTotals,
  type ReplayBoxScore
} from '../../common/replay/replayBoxScore'
import { exitWipes, SCOREBOARD_BOARD_SIZE } from '../../common/scoreboard'
import type { BoardLine } from '../../common/scoring/boardLineTypes'
import type { StatFlags } from '../../common/statFlags'
import { wallAt, type WallTimeline } from '../../common/wallTimeline'
import { useMotionPreference } from '../components/useMotionPreference'
import { livePlaybackRetryDelay } from '../player/liveRejoin'
import type { Rect as TileRect } from '../player/multiCam/layout'
import type { PlayerLayout, ReelInput } from '../player/multiCam/playerLayout'
import { angleLabels } from '../player/multiCam/takes'
import { boardAt } from '../player/scoreboardOverlay/boardAt'
import { latestQueue } from '../player/scoreboardOverlay/latestQueue'
import { LineScoreBox } from '../player/scoreboardOverlay/LineScoreBox'
import { ScoreboardOverlay as PlacedScoreboard } from '../player/scoreboardOverlay/ScoreboardOverlay'
import {
  BOARD_POLL_MS,
  useBoardTimeline
} from '../player/scoreboardOverlay/useBoardTimeline'
import { useLineScore } from '../player/scoreboardOverlay/useLineScore'
import { windowStart } from '../player/scoreboardOverlay/wallTimeline'
import { reelAspect } from '../player/sponsors/reelTimeline'
import { SponsorLogoOverlay } from '../player/sponsors/SponsorLogoOverlay'
import { SponsorReel } from '../player/sponsors/SponsorReel'
import { useGameSponsors } from '../player/sponsors/useGameSponsors'
import { type GameAudio, useGameVolume } from '../player/sponsors/useGameVolume'
import { useReelNow } from '../player/sponsors/useReelNow'
import { usePictureClock } from '../scoreboard/boardClock'
import {
  realSchedule,
  RECONNECT_MS,
  type Schedule,
  type SocketConstructor,
  type SocketUpkeep
} from '../scoreboard/scoreboardSocket'
import {
  replayBattingLabels,
  replayBoxLabelsFor,
  replayPitchingFigures,
  replayPitchingLabelsFor,
  replayPitchingTotals
} from '../screens/boxScoreLabels'
import { StatsKey } from '../screens/StatsKey'
import {
  focusMagnification,
  NativeGradient,
  PlaybackBoundary,
  reducedMotionThumbnail,
  staticTileFocus,
  TvPoster
} from './NativePresentation'
import { NativeSeekQueue } from './nativeSeekQueue'
import { PlaybackClock } from './playbackClock'
import {
  initialPlayback,
  type PlaybackAction,
  playbackReducer,
  type SidePanel
} from './playbackState'
import { timelineFor } from './playbackTimeline'
import { normalizeRemote, tvControl, tvEvents, TvFocusGuide } from './remote'
import {
  isDenied,
  lineOf,
  readTvStatistics,
  type ReplayStatistics,
  statisticsAt
} from './replayStatistics'
import { TvTransport } from './transportState'
import { TransportVideo } from './TransportVideo'
import type { TvPlayRequest } from './TvBrowser'
import { TvButton } from './TvButton'
import { angleNeighbor, tvLayout } from './tvLayout'

const HIGHLIGHTS_PANEL_WIDTH = 420
const LAYOUT_DURATION = 240
const STATS_SCROLL_SENSITIVITY = 0.5
/** How long a reopened live camera plays on before its retries start over. */
const RETRIES_RESET_AFTER_SEC = 10
/**
 * How long after the last move of the clock the board and line score are asked
 * for again: longer than a held skip's repeat, so a whole hold asks once.
 */
const SEEK_SETTLE_MS = 500
/**
 * How long a game's first board waits for its line score, so both appear
 * together. A line score that is slower, or that failed, comes after it.
 */
const LINE_WAIT_MS = 1000
/**
 * How long the TVs on a game spread their sponsor reads over after a notice:
 * short enough that a reel, announced as its fade begins, is known before the
 * picture, which runs seconds behind, gets to it.
 */
const SPONSORS_SPREAD_MS = 3000
/**
 * The TV's sockets: the first try comes about 3 s after a close and each next
 * one after twice as long, up to about 20 s, a quarter either way so that the
 * TVs a restart dropped together come back apart. The hooks' 10 s polls run
 * meanwhile.
 */
const SOCKET_UPKEEP: SocketUpkeep = {
  retryMs: tries =>
    Math.min(RECONNECT_MS * 2 ** tries, 20_000) * (0.75 + Math.random() / 2),
  steadyMs: 10_000,
  aliveMs: 30_000
}

/** A read failed, and asking again may help. */
const mayRetry = (failure: unknown): boolean =>
  failure !== undefined && !isDenied(failure)
/** A name's width in the statistics' rows, and in pitching's ten columns'. */
const STAT_NAME_WIDTH = 300
const PITCHING_NAME_WIDTH = 240
/** LBFP's share of the row, where every other figure has one. */
const LBFP_SHARE = 1.4

interface Angle {
  name: string
  video: VideoSummary
  uri: string
  timeline: WallTimeline
}
/** What a load read of the game, and which load it was. */
interface OpenedGame {
  request: TvPlayRequest
  retry: number
  angles: Angle[]
  inProgress: boolean
  /**
   * Where the angles' wall window starts; null until a timeline says. It then
   * stays as it is for the whole load: a new one would reopen the board's
   * socket.
   */
  fromMs: number | null
}
const EMPTY_STATS: ReplayStatistics = {
  boxes: [],
  message: 'Loading statistics…',
  failed: false
}

/** The earliest moment any of the timelines has a picture of. */
function earliestStart(timelines: Array<WallTimeline | null>): number | null {
  const starts = timelines
    .map(timeline => windowStart(timeline))
    .filter(start => start !== null)
  return starts.length === 0 ? null : Math.min(...starts)
}

export function TvPlayer({
  client,
  request,
  onClose,
  WebSocketImpl,
  schedule = realSchedule
}: {
  client: TeamStationClient
  request: TvPlayRequest
  onClose: () => void
  /** A test's socket and clock; the platform's otherwise. */
  WebSocketImpl?: SocketConstructor
  schedule?: Schedule
}): React.ReactElement {
  const [lastOpened, setOpened] = useState<OpenedGame | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  // Another load's answer is none of this one's, not even for the one render
  // before the new load's effect clears it.
  const opened =
    lastOpened !== null &&
    lastOpened.request === request &&
    lastOpened.retry === retry
      ? lastOpened
      : null
  const angles = opened?.angles ?? null
  const live = angles?.some(angle => angle.video.status === 'live') === true
  /** The game can still change. */
  const followed = live || opened?.inProgress === true
  const fromMs = opened?.fromMs ?? null
  const screen = useWindowDimensions()
  const reducedMotion = useMotionPreference()
  const lastExpanded = useRef<number | null>(null)
  const [boardSize, setBoardSize] = useState<{ width: number; height: number }>(
    SCOREBOARD_BOARD_SIZE
  )
  /** The board on screen has measured itself, and so is drawn. */
  const [boardMeasured, setBoardMeasured] = useState(false)
  const measureBoard = useCallback(
    (size: { width: number; height: number }): void => {
      setBoardMeasured(true)
      setBoardSize(old =>
        old.width === size.width && old.height === size.height ? old : size
      )
    },
    []
  )
  /** The static line score's view is in place, seen or not. */
  const [linePlaced, setLinePlaced] = useState(false)
  const angleNodes = useRef<Array<React.ComponentRef<typeof View> | null>>([])
  const focusedAngle = useRef<number | null>(0)
  const lastAngle = useRef(0)
  const focusChangedAt = useRef(0)
  const [highlightFocus, setHighlightFocus] = useState<string | null>(null)
  const [cameraFocus, setCameraFocus] = useState<number | null>(null)
  const statsScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const statsOffset = useRef(0)
  const statsPan = useRef<{
    y: number
    startY: number
    moved: boolean
    startedAtTop: boolean
  } | null>(null)
  const statsPanEnded = useRef(0)
  const statsMomentum = useRef<ReturnType<typeof requestAnimationFrame> | null>(
    null
  )
  const statsExtent = useRef({ content: 0, viewport: 0 })
  const scoreScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scoreOffset = useRef(0)
  const scoreExtent = useRef({ content: 0, viewport: 0 })
  // The game's sponsor logo on every camera, over a socket of its own while
  // the game is live: the board's is open only while the board shows.
  const sponsorship = useGameSponsors(client, request.game.id, live, {
    spreadMs: SPONSORS_SPREAD_MS,
    upkeep: SOCKET_UPKEEP,
    WebSocketImpl,
    schedule
  })
  const { sponsors } = sponsorship
  const [placement, setPlacement] = useState<ScoreboardOverlay | null>(null)
  /** The first read of the placement has ended, well or badly. */
  const [placementRead, setPlacementRead] = useState(false)
  useEffect(() => {
    let active = true
    let pending = false
    setPlacement(null)
    setPlacementRead(false)
    const refresh = async (): Promise<void> => {
      if (pending) return
      pending = true
      try {
        const value = await client.scoreboardOverlay(request.game.id)
        if (active) setPlacement(value)
      } catch {
        /* Retain the last authorized placement during transient failures. */
      } finally {
        pending = false
        if (active) setPlacementRead(true)
      }
    }
    refresh().catch(() => undefined)
    const timer = setInterval(() => {
      refresh().catch(() => undefined)
    }, 5000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [client, request.game.id])
  const [focus, setFocus] = useState<number | null>(null)
  /** The last list that arrived, and the game it is of. */
  const [clipList, setClipList] = useState<{
    gameId: string
    clips: TvHighlight[]
  } | null>(null)
  const clips =
    clipList !== null && clipList.gameId === request.game.id
      ? clipList.clips
      : null
  const [clipsFailed, setClipsFailed] = useState(false)
  const clipError = clipsFailed && clips === null
  const [stats, setStats] = useState<ReplayStatistics>(EMPTY_STATS)
  const boardClock = usePictureClock()
  const [wall, setWall] = useState<number | null>(null)
  const [failures, setFailures] = useState<number[]>([])
  const [buffering, setBuffering] = useState<number[]>([])
  /** How many times each angle's player has been opened again after an error. */
  const [reopened, setReopened] = useState<number[]>([])
  const retries = useRef<number[]>([])
  /** Each reopened camera's playback since it loaded: where it last was, and how much it has played. */
  const playedSince = useRef<Array<{ at: number; sec: number } | null>>([])
  const retryTimers = useRef<Array<ReturnType<typeof setTimeout>>>([])
  const [state, dispatch] = useReducer(playbackReducer, 0, initialPlayback)
  const current = useRef(state)
  current.current = state
  const refs = useRef<Array<VideoRef | null>>([])
  const seekQueues = useRef<NativeSeekQueue[]>([])
  const clock = useRef(new PlaybackClock())
  const showing = placement?.show === true
  /** The board has a socket of its own, or its poll while that is down. */
  const boardWatches = live && showing && fromMs !== null
  /** The line score's ask, for the board's changes to make. */
  const refetchLines = useRef<() => void>(() => undefined)
  /** The game changed after the statistics and highlights were last read. */
  const panelsPending = useRef(false)
  const boardSource = useBoardTimeline({
    client,
    gameId: showing ? request.game.id : null,
    fromMs,
    live,
    playheadWall: () => clock.current.wall,
    onChange: () => {
      refetchLines.current()
      panelsPending.current = true
    },
    upkeep: SOCKET_UPKEEP,
    WebSocketImpl,
    schedule
  })
  const lines = useLineScore({
    client,
    gameId: request.game.id,
    // Its own socket only when the board's is not watching the game.
    live: live && !boardWatches,
    upkeep: SOCKET_UPKEEP,
    WebSocketImpl,
    schedule
  })
  refetchLines.current = lines.refetch
  // Three cameras place the line score by whether there is a board, so the
  // first line score waits until the board is known, and never moves for it.
  const boardKnown =
    angles !== null && placementRead && (!showing || boardSource.steps !== null)
  const [settledFor, setSettledFor] = useState<Angle[] | null>(null)
  const settled = boardKnown || (angles !== null && settledFor === angles)
  // Set while rendering, as the other marks below are: it changes nothing on
  // the screen, so an effect would draw the whole player twice.
  if (boardKnown && settledFor !== angles) setSettledFor(angles)
  const lineMissing = lines.steps === null
  const boardMissing = showing && fromMs !== null && boardSource.steps === null
  /** Asks again for a board or line score that never arrived. */
  const askMissing = (): void => {
    if (lineMissing) lines.refetch()
    if (boardMissing) boardSource.refetchAround(null)
  }
  /** Reads the statistics and highlights again: one read out, one waiting. */
  const refreshPanels = useRef<() => void>(() => undefined)
  const onTick = useRef<(count: number) => void>(() => undefined)
  onTick.current = count => {
    // A first read may still be out at the first tick.
    const again = count > 1
    const unwatched = followed && !boardWatches
    if (unwatched) panelsPending.current = true
    // With a socket open nothing else repeats a read that failed.
    const failed = (source: { failure: () => unknown }): boolean =>
      followed && mayRetry(source.failure())
    if (unwatched || (again && lineMissing) || failed(lines)) lines.refetch()
    // Around the picture, as the hook's own poll asks: a move of the clock
    // asks around where it went. With no board yet, all of it.
    if ((unwatched && !live) || (again && boardMissing) || failed(boardSource))
      boardSource.refetchAround(clock.current.wall)
    if ((unwatched && !live) || failed(sponsorship)) sponsorship.refetch()
    if (followed && panelsPending.current) refreshPanels.current()
  }
  /** Drawn once a load, so TVs on one game read at moments of their own. */
  const firstTick = useRef(0)
  const ticking = angles !== null && (followed || lineMissing || boardMissing)
  useEffect(() => {
    if (!ticking) return
    let count = 0
    let cancel: () => void
    const tick = (): void => {
      cancel = schedule(tick, BOARD_POLL_MS)
      onTick.current(++count)
    }
    cancel = schedule(tick, firstTick.current)
    return () => {
      cancel()
    }
  }, [angles, ticking, schedule])
  /** What a move of the clock asks for, once the moves have stopped. */
  const afterSeek = useRef<() => void>(() => undefined)
  afterSeek.current = () => {
    if (!followed) {
      askMissing()
      return
    }
    boardSource.refetchAround(clock.current.wall)
    lines.refetch()
  }
  const seekWait = useRef<(() => void) | undefined>(undefined)
  const sought = useRef<() => void>(() => undefined)
  sought.current = () => {
    seekWait.current?.()
    seekWait.current = schedule(() => {
      seekWait.current = undefined
      afterSeek.current()
    }, SEEK_SETTLE_MS)
  }
  useLayoutEffect(() => {
    boardClock.sample(clock.current.wall)
  }, [boardClock, wall])
  // The game's sponsor reels on the cameras' wall clock: the last reading,
  // carried forward while playing (the cameras report four times a second).
  const wallSeen = useRef<{ wall: number | null; at: number }>({
    wall: null,
    at: 0
  })
  const runningRef = useRef(false)
  const reelWallNow = useCallback((): number | null => {
    const seen = wallSeen.current
    if (seen.wall === null) return null
    return runningRef.current
      ? seen.wall + Math.min(1000, Date.now() - seen.at)
      : seen.wall
  }, [])
  const reels = sponsors?.reels ?? null
  const reelNow = useReelNow({ reels, wallNow: reelWallNow })
  // The heard camera's volume under a reel, in steps of 5%: a prop, and
  // every step a render.
  const [gameVolume, setGameVolume] = useState(1)
  const gameAudio = useMemo<GameAudio>(
    () => ({
      setVolume: volume => {
        setGameVolume(Math.round(volume * 20) / 20)
      },
      settable: () => true,
      setDucked: () => undefined
    }),
    []
  )
  const [transportState, setTransportState] = useState({
    visible: false,
    rate: 1,
    scrubbing: false
  })
  const pendingRecordingEnd = useRef(false)
  const scrubber = useRef<ScrubberHandle>(null)
  const scrubWidth = useRef(screen.width - 320)
  const transport = useRef<TvTransport | null>(null)
  transport.current ??= new TvTransport({
    move: seconds => {
      const next = clock.current.move(seconds)
      if (next !== null) {
        setWall(next)
        dispatch({ type: 'seek' })
        sought.current()
      }
    },
    seek: target => {
      clock.current.seek(target)
      setWall(target)
      dispatch({ type: 'seek' })
      sought.current()
    },
    preview: target => scrubber.current?.preview(target),
    position: () => clock.current.wall,
    extent: () => clock.current.extent(),
    width: () => scrubWidth.current,
    panEnabled: enabled =>
      enabled || current.current.box !== 'closed'
        ? tvControl?.enableTVPanGesture()
        : tvControl?.disableTVPanGesture(),
    changed: snapshot => {
      setTransportState(snapshot)
      // Drain after the whole input action (cancel + optional seek), independently
      // of React batching. A new drag or game invalidates this pending drain.
      if (!snapshot.scrubbing) {
        const activeGeneration = generation.current
        queueMicrotask(() => {
          if (
            generation.current !== activeGeneration ||
            transport.current?.scrubbing === true
          )
            return
          if (pendingRecordingEnd.current) {
            pendingRecordingEnd.current = false
            if (
              !clock.current.ports.some((_, i) => clock.current.available(i))
            ) {
              dispatch({ type: 'ended' })
              dispatch({ type: 'open', panel: 'highlights' })
            }
          }
          const position = clock.current.wall
          if (position !== null) dispatch({ type: 'progress', wall: position })
        })
      }
    },
    now: Date.now,
    later: (callback, ms) => setTimeout(callback, ms),
    clear: timer => {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
    }
  })
  useEffect(() => {
    const subscription = AppState.addEventListener('change', value => {
      if (value !== 'active') transport.current?.cancel()
    })
    return () => {
      subscription.remove()
      transport.current?.cancel()
    }
  }, [])
  useEffect(() => {
    if (state.side !== null || state.box !== 'closed' || error !== null)
      transport.current?.cancel()
  }, [state.side, state.box, error])
  const ready = useRef(false)
  const generation = useRef(0)
  const [readySequence, setReadySequence] = useState(0)
  const pendingClip = useRef(request.clip)
  const highlightScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const highlightOffset = useRef(0)
  const [renderedSide, setRenderedSide] =
    useState<Exclude<SidePanel, null>>('cameras')
  const [renderedBox, setRenderedBox] = useState<typeof state.box>('closed')
  const sideMotion = useRef(new Animated.Value(0)).current
  const boxMotion = useRef(new Animated.Value(0)).current
  useEffect(() => {
    tvControl?.enableTVMenuKey()
    return () => {
      tvControl?.disableTVMenuKey()
    }
  }, [])
  useEffect(() => {
    let active = true
    const activeGeneration = ++generation.current
    ready.current = false
    pendingRecordingEnd.current = false
    setReadySequence(0)
    clock.current = new PlaybackClock()
    // The new clock has no time yet. A line score at the old one would be
    // drawn before the board, which is read at the clock.
    setWall(null)
    setError(null)
    setOpened(null)
    setFailures([])
    setReopened([])
    retries.current = []
    playedSince.current = []
    setStats(EMPTY_STATS)
    panelsPending.current = false
    firstTick.current = Math.random() * BOARD_POLL_MS
    let cancelTimelines: (() => void) | undefined
    const load = async (): Promise<void> => {
      const game = await client.game(request.game.id)
      const videos = game.videos
        .filter(
          video =>
            video.numCameras <= 1 &&
            video.durationSec !== 0 &&
            (video.status === 'ready' || video.status === 'live')
        )
        .slice(0, 4)
      if (videos.length === 0)
        throw new Error('No camera angles are available for this game.')
      const names = new Map(
        angleLabels(game.videos).map(label => [label.id, label.name])
      )
      const results = await Promise.allSettled(
        videos.map(async video => {
          const [playback, timeline] = await Promise.all([
            client.playback(video.id),
            client
              .wallTimeline(video.id)
              .catch(() => timelineFor(video.startAt))
          ])
          if (playback.url === null)
            throw new Error(
              'This game is still preparing its video. Please try again.'
            )
          return {
            video,
            name: names.get(video.id) ?? video.title,
            uri: playback.url,
            timeline
          }
        })
      )
      const loaded = results.flatMap(result =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      if (loaded.length === 0) {
        const failed = results.find(result => result.status === 'rejected')
        throw failed?.reason ?? new Error('No camera angles could open.')
      }
      if (!active) return
      loaded.forEach((angle, index) => {
        seekQueues.current[index] = seekQueue(index)
        clock.current.register(index, angle.timeline, seconds => {
          seekQueues.current[index]?.request(seconds)
        })
      })
      dispatch({ type: 'reset', count: loaded.length })
      const anglesLive = loaded.some(a => a.video.status === 'live')
      const inProgress = game.status === 'inProgress'
      setOpened({
        request,
        retry,
        angles: loaded,
        inProgress,
        fromMs: earliestStart(loaded.map(angle => angle.timeline))
      })
      const queue = latestQueue()
      /** The highlights of the last list read. */
      let listed: Set<string> | null = null
      const refresh = (): void => {
        queue(async () => {
          if (!active) return
          // Before the read, not after: a change during it needs another.
          panelsPending.current = false
          let clipsMayFollow = false
          const [replay, highlights] = await Promise.all([
            readTvStatistics(client, request.game.id),
            client.tvHighlights(loaded[0].video.id).catch((reason: unknown) => {
              clipsMayFollow = !isDenied(reason)
              return null
            })
          ])
          if (!active) return
          // A play is scored before its second of video has reached the
          // server, so a new highlight may have no still to give yet, and a
          // poster asks once for each address. The next tick's list has
          // another address for it.
          const added = highlights?.some(
            clip => listed !== null && !listed.has(clip.eventId)
          )
          if (highlights !== null)
            listed = new Set(highlights.map(clip => clip.eventId))
          if (
            (anglesLive || inProgress) &&
            (replay.failed || clipsMayFollow || added === true)
          )
            panelsPending.current = true
          setStats(shown =>
            replay.failed && shown.boxes.length > 0 ? shown : replay
          )
          setClipsFailed(highlights === null)
          if (highlights !== null)
            setClipList({ gameId: request.game.id, clips: highlights })
        })
      }
      refreshPanels.current = refresh
      refresh()
      if (!anglesLive) return
      let asked = 0
      let applied = 0
      const readTimelines = async (): Promise<void> => {
        const sequence = ++asked
        const updates = await Promise.all(
          loaded.map(
            async a => await client.wallTimeline(a.video.id).catch(() => null)
          )
        )
        if (!active || sequence < applied) return
        applied = sequence
        updates.forEach((update, i) => {
          if (update !== null) clock.current.ports[i].timeline = update
        })
        const start = earliestStart(updates)
        if (start === null) return
        setOpened(was =>
          was !== null && was.angles === loaded && was.fromMs === null
            ? { ...was, fromMs: start }
            : was
        )
      }
      const pollTimelines = (): void => {
        cancelTimelines = schedule(pollTimelines, BOARD_POLL_MS)
        readTimelines().catch(() => undefined)
      }
      pollTimelines()
    }
    load().catch((reason: unknown) => {
      if (active)
        setError(
          reason instanceof Error ? reason.message : 'This game could not open.'
        )
    })
    return () => {
      active = false
      refreshPanels.current = () => undefined
      generation.current = activeGeneration + 1
      cancelTimelines?.()
      seekWait.current?.()
      seekWait.current = undefined
      retryTimers.current.forEach(clearTimeout)
      retryTimers.current = []
    }
  }, [client, request, retry, schedule])
  const previousOverlay = useRef(false)
  const previousFull = useRef<number | null>(null)
  useEffect(() => {
    const overlay =
      state.side !== null || state.box !== 'closed' || error !== null
    const restore =
      !overlay &&
      (previousOverlay.current || previousFull.current !== state.full)
    previousFull.current = state.full
    previousOverlay.current = overlay
    if (!restore) return
    const timer = setTimeout(() => {
      const node =
        angleNodes.current[
          current.current.full ??
            (current.current.visible.includes(lastAngle.current)
              ? lastAngle.current
              : current.current.visible[0])
        ]
      if (
        node != null &&
        'requestTVFocus' in node &&
        typeof node.requestTVFocus === 'function'
      )
        node.requestTVFocus()
    }, 250)
    return () => {
      clearTimeout(timer)
    }
  }, [state.side, state.box, state.full, error])
  const sources = useMemo(
    () => angles?.map(angle => ({ uri: angle.uri })) ?? [],
    [angles]
  )
  const open = useCallback(
    (panel: Exclude<SidePanel, null>): void => {
      if (panel === 'cameras' && (angles?.length ?? 0) < 2) return
      dispatch({ type: 'open', panel })
    },
    [angles]
  )
  const changeLayout = useCallback(
    (
      action: Extract<
        PlaybackAction,
        { type: 'toggle' | 'enlarge' | 'collapse' }
      >
    ): void => {
      if (Platform.isTV && !reducedMotion) {
        LayoutAnimation.configureNext(
          LayoutAnimation.create(LAYOUT_DURATION, 'easeInEaseOut', 'scaleXY')
        )
      }
      if (action.type === 'enlarge') lastExpanded.current = action.index
      dispatch(action)
    },
    [reducedMotion]
  )
  const back = useCallback((): void => {
    transport.current?.cancel()
    const held = current.current
    if (held.side !== null || held.box !== 'closed')
      dispatch({ type: 'dismiss' })
    else if (held.full !== null) changeLayout({ type: 'collapse' })
    else onClose()
  }, [onClose, changeLayout])
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        back()
        return true
      }
    )
    return () => {
      subscription.remove()
    }
  }, [back])
  useEffect(() => {
    if (readySequence === 0) return
    const timer = setTimeout(() => {
      dispatch({ type: 'previewTimeout' })
    }, 2000)
    return () => {
      clearTimeout(timer)
    }
  }, [readySequence])
  useEffect(() => {
    if (state.side !== 'cameras' || state.preview) return
    const timer = setTimeout(() => {
      dispatch({ type: 'cameraTimeout' })
    }, 3000)
    return () => {
      clearTimeout(timer)
    }
  }, [state.side, state.preview, state.activity])
  useEffect(() => {
    if (state.side !== null) {
      setRenderedSide(state.side)
      sideMotion.setValue(0)
    }
    const animation = Animated.timing(sideMotion, {
      toValue: state.side === null ? 0 : 1,
      duration: 220,
      useNativeDriver: true
    })
    animation.start()
    return () => {
      animation.stop()
    }
  }, [state.side, sideMotion])
  useEffect(() => {
    if (renderedSide === 'highlights')
      highlightScroll.current?.scrollTo({
        y: highlightOffset.current,
        animated: false
      })
  }, [renderedSide])
  useEffect(() => {
    if (state.box !== 'closed') setRenderedBox(state.box)
    if (state.box === 'compact') {
      statsOffset.current = 0
      statsScroll.current?.scrollTo({ y: 0, animated: false })
    }
    const animation = Animated.timing(boxMotion, {
      toValue: state.box === 'closed' ? 0 : 1,
      duration: 220,
      useNativeDriver: false
    })
    animation.start()
    return () => {
      animation.stop()
    }
  }, [state.box, boxMotion])
  const stopStatsMomentum = useCallback(() => {
    if (statsMomentum.current !== null)
      cancelAnimationFrame(statsMomentum.current)
    statsMomentum.current = null
  }, [])
  const glideStats = useCallback(
    (initialVelocity: number) => {
      stopStatsMomentum()
      let velocity =
        Math.max(-2400, Math.min(2400, initialVelocity)) *
        STATS_SCROLL_SENSITIVITY
      let last = Date.now()
      const tick = (): void => {
        if (current.current.box === 'closed') return
        const now = Date.now()
        const dt = Math.min(32, Math.max(1, now - last))
        last = now
        const next = Math.max(
          0,
          Math.min(
            Math.max(
              0,
              statsExtent.current.content - statsExtent.current.viewport
            ),
            statsOffset.current + (velocity * dt) / 1000
          )
        )
        if (Math.abs(next - statsOffset.current) < 0.01) return
        statsOffset.current = next
        statsScroll.current?.scrollTo({ y: next, animated: false })
        velocity *= Math.exp(-dt / 260)
        if (Math.abs(velocity) > 12 * STATS_SCROLL_SENSITIVITY)
          statsMomentum.current = requestAnimationFrame(tick)
      }
      statsMomentum.current = requestAnimationFrame(tick)
    },
    [stopStatsMomentum]
  )
  const statsOpen = state.box !== 'closed'
  useEffect(() => {
    if (!statsOpen) return
    tvControl?.enableTVPanGesture()
    return () => {
      statsPan.current = null
      stopStatsMomentum()
      tvControl?.disableTVPanGesture()
    }
  }, [statsOpen, stopStatsMomentum])
  const handleStatsPan = useCallback(
    (body: { state: string; y?: number; velocityY?: number }) => {
      if (current.current.box === 'closed') return
      if (body?.state === 'Ended' || body?.state === 'Cancelled') {
        if (statsPan.current?.moved === true) statsPanEnded.current = Date.now()
        if (body?.state === 'Ended' && Number.isFinite(body.velocityY))
          glideStats(body.velocityY!)
        else stopStatsMomentum()
        statsPan.current = null
        return
      }
      if (!Number.isFinite(body?.y)) return
      const y = body.y!
      if (body?.state === 'Began' || statsPan.current === null) {
        stopStatsMomentum()
        statsPan.current = {
          y,
          startY: y,
          moved: false,
          startedAtTop: statsOffset.current <= 1
        }
        return
      }
      const delta = y - statsPan.current.y
      statsPan.current.y = y
      if (Math.abs(delta) < 0.1) return
      statsPan.current.moved = true
      if (
        y - statsPan.current.startY < -8 &&
        statsPan.current.startedAtTop &&
        statsOffset.current <= 1
      ) {
        statsPanEnded.current = Date.now()
        dispatch({ type: 'dismiss' })
        return
      }
      if (delta > 0 && current.current.box !== 'expanded') {
        dispatch({ type: 'box' })
        return
      }
      statsOffset.current = Math.max(
        0,
        Math.min(
          Math.max(
            0,
            statsExtent.current.content - statsExtent.current.viewport
          ),
          statsOffset.current + delta * STATS_SCROLL_SENSITIVITY
        )
      )
      statsScroll.current?.scrollTo({
        y: statsOffset.current,
        animated: false
      })
    },
    [glideStats, stopStatsMomentum]
  )
  useEffect(() => {
    const subscription = tvEvents?.addListener(event => {
      if (current.current.box !== 'closed' && event.eventType === 'pan') {
        // Physical tvOS receives a dedicated native pan stream below.
        if (Platform.OS !== 'ios' && event.body !== undefined)
          handleStatsPan(event.body)
        return
      }
      const input = normalizeRemote(event, Platform.OS === 'ios')
      if (input === null) return
      if (input.kind === 'cancel') {
        transport.current?.cancel()
        return
      }
      if (input.kind === 'playPause') {
        togglePlayback()
        return
      }
      const held = current.current
      if (error !== null) return
      if (
        held.side === null &&
        held.box === 'closed' &&
        focusedAngle.current !== null &&
        transport.current?.handle(input) === true
      )
        return
      if (input.kind !== 'click' && input.kind !== 'swipe') return
      const direction = input.direction
      if (held.side !== null) {
        if (held.side === 'cameras') dispatch({ type: 'activity' })
        if (
          input.kind === 'swipe' &&
          ((held.side === 'cameras' && direction === 'right') ||
            (held.side === 'highlights' && direction === 'left'))
        )
          dispatch({ type: 'dismiss' })
        return
      }
      if (held.box !== 'closed') {
        // The same touch also emits a discrete swipe; do not scroll twice.
        if (
          input.kind === 'swipe' &&
          (statsPan.current?.moved === true ||
            Date.now() - statsPanEnded.current < 250)
        )
          return
        if (direction === 'up' && statsOffset.current <= 1) {
          dispatch({ type: 'dismiss' })
          return
        }
        if (direction === 'left' || direction === 'right') {
          scoreOffset.current = Math.max(
            0,
            Math.min(
              scoreExtent.current.content - scoreExtent.current.viewport,
              scoreOffset.current +
                ((direction === 'right' ? 1 : -1) *
                  scoreExtent.current.viewport) /
                  2
            )
          )
          scoreScroll.current?.scrollTo({
            x: scoreOffset.current,
            animated: true
          })
        }
        if (direction === 'down' && held.box !== 'expanded')
          dispatch({ type: 'box' })
        else if (
          (direction === 'down' || direction === 'up') &&
          input.kind === 'click'
        ) {
          statsOffset.current = Math.max(
            0,
            Math.min(
              statsExtent.current.content - statsExtent.current.viewport,
              statsOffset.current +
                (direction === 'down' ? 100 : -100) * STATS_SCROLL_SENSITIVITY
            )
          )
          statsScroll.current?.scrollTo({
            y: statsOffset.current,
            animated: true
          })
        }
        return
      }
      const index = focusedAngle.current
      if (index === null) return
      if (input.kind !== 'swipe') return
      // Ignore only the event that just moved UIKit focus, not the next gesture.
      if (Date.now() - focusChangedAt.current < 100) return
      const neighbor = angleNeighbor(held, index, direction)
      if (neighbor !== null) return
      if (direction === 'left') open('cameras')
      else if (direction === 'right') open('highlights')
      else if (direction === 'down') {
        statsOffset.current = 0
        dispatch({ type: 'box' })
      }
    })
    return () => {
      subscription?.remove()
    }
  }, [open, error, handleStatsPan])
  const chooseClip = (clip: TvHighlight, sourceIndex = 0): void => {
    const timeline = clock.current.ports[sourceIndex]?.timeline
    if (timeline === undefined) return
    const start = wallAt(timeline.anchors, clip.startOffsetSec * 1000)
    const end =
      clip.endOffsetSec === undefined
        ? null
        : wallAt(timeline.anchors, clip.endOffsetSec * 1000)
    if (start === null) {
      setError('This highlight has no video timeline.')
      return
    }
    clock.current.seek(start)
    setWall(start)
    dispatch({ type: 'clip', id: clip.eventId, end })
    sought.current()
  }
  function togglePlayback(): void {
    const held = clock.current
    const port = held.ports[held.master]
    if (
      current.current.paused &&
      port !== undefined &&
      Number.isFinite(port.duration) &&
      port.position >= port.duration - 0.5
    ) {
      const start = wallAt(port.timeline.anchors, 0)
      if (start !== null) {
        held.seek(start)
        setWall(start)
        sought.current()
      }
    }
    dispatch({ type: 'pause' })
  }
  function seekQueue(index: number): NativeSeekQueue {
    return new NativeSeekQueue(
      seconds => refs.current[index]?.seek(seconds, 0),
      () => {
        clock.current.settled(index)
      }
    )
  }
  /**
   * A live camera whose player failed — AVPlayer gives up on a playlist that
   * stopped growing while its publisher was away — is opened again, backing
   * off as the phone's grid does, and rejoins the others at the wall clock
   * once it loads. The others play on meanwhile.
   */
  function reopenLater(index: number): boolean {
    const wait = livePlaybackRetryDelay(retries.current[index] ?? 0)
    if (wait === undefined) return false
    const activeGeneration = generation.current
    clearTimeout(retryTimers.current[index])
    retryTimers.current[index] = setTimeout(() => {
      if (generation.current !== activeGeneration) return
      retries.current[index] = (retries.current[index] ?? 0) + 1
      seekQueues.current[index] = seekQueue(index)
      clock.current.retry(index)
      setBuffering(previous => previous.filter(i => i !== index))
      setReopened(previous => {
        const next = [...previous]
        next[index] = (next[index] ?? 0) + 1
        return next
      })
    }, wait)
    return true
  }
  const loaded = (index: number, duration: number): void => {
    clock.current.load(
      index,
      angles?.[index].video.status === 'live' ? Infinity : duration
    )
    if (ready.current || !clock.current.ports.every(p => p.loaded || p.failed))
      return
    ready.current = true
    setReadySequence(n => n + 1)
    if (!live) clock.current.start()
    dispatch({ type: 'ready', count: angles?.length ?? 0 })
    if (pendingClip.current !== undefined) {
      const capturedGeneration = generation.current
      const clip = pendingClip.current
      const source = angles?.findIndex(a => a.video.id === clip.videoId) ?? -1
      if (source >= 0) chooseClip(clip, source)
      else
        client
          .wallTimeline(clip.videoId)
          .then(timeline => {
            if (capturedGeneration !== generation.current) return
            const start = wallAt(timeline.anchors, clip.startOffsetSec * 1000)
            const end =
              clip.endOffsetSec === undefined
                ? null
                : wallAt(timeline.anchors, clip.endOffsetSec * 1000)
            if (start !== null) {
              clock.current.seek(start)
              dispatch({ type: 'clip', id: clip.eventId, end })
              sought.current()
            }
          })
          .catch(() => {
            if (capturedGeneration !== generation.current) return
            setError('This highlight is unavailable.')
          })
      pendingClip.current = undefined
    }
  }
  const progress = (index: number, seconds: number): void => {
    const next = clock.current.progress(index, seconds)
    if (index !== clock.current.master || next === null) return
    boardClock.sample(next)
    if (
      wall === null ||
      Math.floor(wall / 1000) !== Math.floor(next / 1000) ||
      boardAt(boardSteps, next) !== boardStep
    )
      setWall(next)
    if (
      transport.current?.scrubbing !== true &&
      current.current.clipEnd !== null &&
      next >= current.current.clipEnd
    )
      dispatch({ type: 'progress', wall: next })
  }
  const boardSteps = boardSource.steps ?? []
  // A load that has not opened has no picture, whatever its old clock says.
  const picture = opened === null ? null : clock.current.wall
  // Draw the step of the current native frame, even within one second.
  const boardStep = boardAt(boardSteps, picture)
  const board = boardStep?.state
  // Native progress is normally reported four times a second. Request finer
  // samples from the master around a hit, including the next second of
  // playback so a recorded hit starts on its frame.
  const lookAhead = 1000 * Math.max(1, transportState.rate)
  const upcoming =
    picture == null ? null : boardAt(boardSteps, picture + lookAhead)
  const radarMotion =
    picture != null &&
    [board?.exitReading, upcoming?.state.exitReading].some(
      reading =>
        reading != null &&
        exitWipes(reading).some(
          wipe => picture < wipe.to && picture + lookAhead >= wipe.from
        )
    )
  const { box, message: statsMessage } = statisticsAt(stats, wall)
  const line =
    boardAt(lines.steps ?? [], wall)?.line ??
    (box === undefined ? null : lineOf(box))
  const teams = lines.teams ?? {
    away: request.game.awayTeamName,
    home: request.game.homeTeamName
  }
  if (wallSeen.current.wall !== wall)
    wallSeen.current = { wall, at: Date.now() }
  runningRef.current = !state.paused && readySequence > 0
  const reelInput =
    sponsors == null || sponsors.reels.length === 0
      ? null
      : {
          active: reelNow != null,
          aspect: reelAspect(reelNow ?? sponsors.reels[0]),
          placements: sponsors.overlay.reel,
          any: true
        }
  const layoutWith = (reel: ReelInput | null): PlayerLayout =>
    tvLayout(
      state,
      screen,
      placement,
      board != null,
      line != null && settled,
      boardSize,
      reel
    )
  const layout = layoutWith(reelInput)
  // No reel is drawn where the layout has no place for one, so the game is
  // not turned down for it either.
  const reelPlace =
    reelInput != null && layoutWith({ ...reelInput, active: true }).reel != null
  useGameVolume({
    reels: reelPlace ? reels : null,
    wallNow: reelWallNow,
    audio: gameAudio
  })
  const staticScore =
    state.full === null &&
    (state.visible.length === 2 || state.visible.length === 3)
  const hasBoard = board != null && showing
  const hasLine = staticScore && settled && line != null && layout.box !== null
  // A sponsor reel in the board's place takes its view away, as turning the
  // overlay off does: the next one has to measure itself again.
  const boardDrawn = hasBoard && layout.board !== null
  if (!boardDrawn && boardMeasured) setBoardMeasured(false)
  if (!hasLine && linePlaced) setLinePlaced(false)
  // The first board of a load waits for the line score drawn with it: for its
  // answer, and for its view, since the TV shows a view added in a commit
  // later than a change to one already there. Once it has been let go, no
  // later board waits.
  const lineReady = hasLine
    ? linePlaced
    : line != null || (lines.steps !== null && wall !== null)
  const [boardLetGoFor, setBoardLetGoFor] = useState<Angle[] | null>(null)
  const boardFirst = hasBoard && boardLetGoFor !== angles
  const boardWaits = boardFirst && staticScore && !lineReady
  if (boardFirst && !boardWaits) setBoardLetGoFor(angles)
  useEffect(() => {
    if (!boardWaits) return
    return schedule(() => {
      setBoardLetGoFor(angles)
    }, LINE_WAIT_MS)
  }, [boardWaits, angles, schedule])
  // A new board is there unseen until it has measured itself and waits no
  // more. The line score keeps its last place until then, or is unseen in its
  // new one, so both change in one commit.
  const boardUnseen = boardDrawn && (!boardMeasured || boardWaits)
  const lastLineRect = useRef<TileRect | null>(null)
  const lineUnseen = boardUnseen && lastLineRect.current === null
  const lineRect = !hasLine
    ? null
    : boardUnseen
      ? (lastLineRect.current ?? layout.box)
      : layout.box
  useLayoutEffect(() => {
    lastLineRect.current = lineUnseen ? null : lineRect
  })
  // What the statistics panel scrolls, as it is drawn: a message, the line
  // score or the box that gives way to another fades out as it was, then in
  // as it is. Closed, the panel changes unseen, at once.
  const boxOpen = state.box !== 'closed'
  const panelNow = {
    box,
    line,
    message: statsMessage,
    staticScore,
    retry: stats.message !== null && stats.message !== 'Loading statistics…'
  }
  const panelKey = [
    panelNow.retry,
    staticScore,
    line == null,
    box == null,
    line == null || box == null ? statsMessage : ''
  ].join('|')
  const panel = useFaded(
    panelNow,
    panelKey,
    boxOpen ? 'open' : `closed ${panelKey}`
  )
  // A new inning is a new column of the line score.
  const inningsNow = inningsOf(panel.drawn.line)
  const score = useFaded(
    panel.drawn.line,
    String(inningsNow),
    boxOpen ? panel.key : `closed ${inningsNow}`
  )
  const innings = inningsOf(score.drawn)
  const scoreWidth = Math.min(
    screen.width - 80,
    360 + (Math.min(9, innings) + 3) * 64
  )
  const boxGrowth = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const animation = Animated.timing(boxGrowth, {
      toValue: state.box === 'expanded' ? 1 : 0,
      duration: 280,
      useNativeDriver: false
    })
    animation.start()
    return () => {
      animation.stop()
    }
  }, [state.box, boxGrowth])
  const audio =
    (state.full !== null && clock.current.available(state.full)
      ? state.full
      : state.visible.find(i => clock.current.available(i))) ??
    clock.current.master
  const overlay =
    state.side !== null || state.box !== 'closed' || error !== null
  const extent = clock.current.recordingExtent()
  return (
    <PlaybackBoundary
      testID="tv-player"
      style={styles.scene}
      transportEnabled={!overlay && focus !== null}
      scrubEnabled={
        state.box !== 'closed' || (!overlay && transportState.visible)
      }
      onTransportRelease={event =>
        transport.current?.handle({
          kind: 'hold',
          direction: event.nativeEvent.direction,
          phase: 'end'
        })
      }
      statsPanEnabled={statsOpen}
      onStatsPan={event => {
        handleStatsPan(event.nativeEvent)
      }}
      onCancelTransport={() => transport.current?.cancel()}
      onPanCancelled={() =>
        transport.current?.handle({ kind: 'pan', phase: 'cancel', x: 0 })
      }
    >
      <TvFocusGuide
        style={StyleSheet.absoluteFill}
        {...{
          trapFocusLeft: true,
          trapFocusRight: true,
          trapFocusDown: true,
          trapFocusUp: true
        }}
      >
        {angles?.map((angle, index) => {
          const rect = layout.tiles[state.visible.indexOf(index)]
          const available = clock.current.available(index)
          return (
            <CameraFrame
              key={angle.video.id}
              rect={rect}
              reducedMotion={reducedMotion}
              zIndex={
                state.full === index
                  ? 4
                  : rect === undefined
                    ? 3
                    : lastExpanded.current === index
                      ? 2
                      : 1
              }
            >
              <Pressable
                ref={node => {
                  angleNodes.current[index] = node
                }}
                testID={`tv-angle-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`Camera ${angle.name}`}
                accessibilityValue={{
                  text: `${clock.current.ports[index]?.position.toFixed(1)} seconds`
                }}
                focusable={
                  !overlay &&
                  state.visible.includes(index) &&
                  (state.full === null || state.full === index)
                }
                {...{
                  hasTVPreferredFocus:
                    !overlay && (state.full ?? state.visible[0]) === index
                }}
                onFocus={() => {
                  focusChangedAt.current = Date.now()
                  lastAngle.current = index
                  focusedAngle.current = index
                  setFocus(index)
                }}
                onBlur={() => {
                  transport.current?.cancel()
                  if (focusedAngle.current === index)
                    focusedAngle.current = null
                  setFocus(null)
                }}
                onPress={() => {
                  changeLayout({ type: 'enlarge', index })
                }}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: 0,
                  bottom: 0,
                  borderWidth:
                    focus === index &&
                    state.full === null &&
                    state.visible.length > 1
                      ? 4
                      : 0,
                  borderColor: '#fff'
                }}
              >
                <TransportVideo
                  key={reopened[index] ?? 0}
                  ref={ref => {
                    refs.current[index] = ref
                  }}
                  source={sources[index]}
                  style={StyleSheet.absoluteFill}
                  muted={index !== audio}
                  volume={index === audio ? gameVolume : 1}
                  rate={transportState.rate}
                  paused={
                    readySequence === 0 ||
                    (state.paused && transportState.rate === 1) ||
                    (buffering.includes(clock.current.master) &&
                      index !== clock.current.master)
                  }
                  resizeMode="contain"
                  progressUpdateInterval={
                    index === clock.current.master && showing && radarMotion
                      ? 33
                      : 250
                  }
                  onLoad={event => {
                    loaded(index, event.duration)
                    // Its retries start over only once it plays on: a camera
                    // that loads and fails again each time backs off to the end.
                    playedSince.current[index] = null
                    setFailures(previous => previous.filter(i => i !== index))
                  }}
                  onSeek={event => {
                    seekQueues.current[index]?.complete(event.seekTime)
                  }}
                  onProgress={event => {
                    if ((retries.current[index] ?? 0) > 0) {
                      const was = playedSince.current[index]
                      const step = was == null ? 0 : event.currentTime - was.at
                      const sec =
                        (was?.sec ?? 0) + (step > 0 && step < 1 ? step : 0)
                      playedSince.current[index] =
                        sec >= RETRIES_RESET_AFTER_SEC
                          ? null
                          : { at: event.currentTime, sec }
                      if (sec >= RETRIES_RESET_AFTER_SEC)
                        retries.current[index] = 0
                    }
                    progress(index, event.currentTime)
                  }}
                  onBuffer={event => {
                    setBuffering(previous =>
                      event.isBuffering
                        ? [...new Set([...previous, index])]
                        : previous.filter(i => i !== index)
                    )
                  }}
                  onEnd={() => {
                    const complete = clock.current.end(index)
                    setWall(clock.current.wall)
                    setReadySequence(n => n + 1)
                    if (complete) {
                      if (transport.current?.scrubbing === true) {
                        pendingRecordingEnd.current = true
                        return
                      }
                      dispatch({ type: 'ended' })
                      open('highlights')
                    }
                  }}
                  onError={() => {
                    const unavailable = clock.current.fail(index)
                    loaded(index, 0)
                    setFailures(previous => [...new Set([...previous, index])])
                    if (angle.video.status === 'live' && reopenLater(index))
                      return
                    if (unavailable)
                      setError('The cameras could not play. Try again.')
                  }}
                />
                {rect !== undefined && sponsors != null ? (
                  <SponsorLogoOverlay
                    logo={sponsors.logo}
                    tile={{ x: 0, y: 0, w: rect.w, h: rect.h }}
                    placement={sponsors.overlay.logo.tv}
                  />
                ) : null}
                {(!available || failures.includes(index)) && (
                  <View style={styles.unavailable}>
                    <Text style={styles.copy}>
                      {angle.name}: video unavailable at this moment
                    </Text>
                  </View>
                )}
              </Pressable>
            </CameraFrame>
          )
        })}
      </TvFocusGuide>
      {transportState.visible && !overlay && (
        <Scrubber
          ref={scrubber}
          wall={wall}
          extent={extent}
          width={scrubWidth}
        />
      )}
      {angles === null && error === null && (
        <Text style={styles.copy}>Opening game…</Text>
      )}
      <SponsorReel
        reels={reels ?? []}
        wallNow={reelWallNow}
        rect={layout.reel}
        muted={false}
        paused={state.paused}
        // Over a camera made full, which stacks at 4.
        zIndex={4}
        game={{
          id: request.game.id,
          leagueId: sponsors?.leagueId ?? null,
          live
        }}
      />
      {hasBoard && layout.board != null && (
        <View
          pointerEvents="none"
          testID="tv-scoreboard"
          collapsable={false}
          style={[styles.placedScore, frameStyle(layout.board)]}
        >
          <PlacedScoreboard
            step={boardStep}
            clock={boardClock}
            onNaturalSize={measureBoard}
            place={() => (boardWaits ? null : { ...layout.board!, x: 0, y: 0 })}
          />
        </View>
      )}
      {lineRect !== null && (
        <View
          pointerEvents="none"
          collapsable={false}
          onLayout={() => {
            // Only a load's first board waits for it.
            if (boardLetGoFor !== angles) setLinePlaced(true)
          }}
          style={[
            styles.placedScore,
            frameStyle(lineRect),
            lineUnseen ? styles.unseen : null
          ]}
        >
          <LineScoreBox
            rect={{ ...lineRect, x: 0, y: 0 }}
            line={line ?? null}
            teams={teams}
            at={wall}
          />
        </View>
      )}
      <Animated.View
        testID={state.side === null ? undefined : `tv-${renderedSide}-panel`}
        accessibilityElementsHidden={state.side === null}
        pointerEvents={state.side === null ? 'none' : 'auto'}
        style={[
          styles.side,
          renderedSide === 'cameras'
            ? { left: 0, paddingTop: 40, width: 356 }
            : { right: 0, width: HIGHLIGHTS_PANEL_WIDTH },
          {
            opacity: sideMotion,
            transform: [
              {
                translateX: sideMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [renderedSide === 'cameras' ? -550 : 550, 0]
                })
              }
            ]
          }
        ]}
      >
        <View
          pointerEvents="none"
          style={[
            styles.sideGradient,
            { width: HIGHLIGHTS_PANEL_WIDTH + screen.width * 0.25 },
            renderedSide === 'cameras' ? { left: 0 } : { right: 0 }
          ]}
        >
          <PanelGradient
            direction={renderedSide === 'cameras' ? 'left' : 'right'}
          />
        </View>
        <TvFocusGuide
          autoFocus
          focusable={state.side !== null}
          style={{ flex: 1, display: state.side === null ? 'none' : 'flex' }}
        >
          {renderedSide === 'highlights' && (
            <Text style={styles.heading}>Highlights</Text>
          )}
          {renderedSide === 'cameras' ? (
            angles?.map((angle, index) => (
              <Pressable
                key={angle.video.id}
                testID={`tv-toggle-${index}`}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: state.visible.includes(index) }}
                accessibilityLabel={`Toggle ${angle.name}`}
                {...{
                  hasTVPreferredFocus:
                    state.side === 'cameras' &&
                    !state.preview &&
                    index === (focus ?? state.visible[0]),
                  tvParallaxProperties: {
                    enabled: true,
                    magnification: focusMagnification,
                    shiftDistanceX: 10,
                    shiftDistanceY: 10,
                    tiltAngle: 0.08,
                    pressMagnification: 1.08
                  }
                }}
                onFocus={() => {
                  setCameraFocus(index)
                  dispatch({ type: 'activity' })
                }}
                onBlur={() => {
                  setCameraFocus(null)
                }}
                onPress={() => {
                  changeLayout({ type: 'toggle', index })
                }}
                style={[
                  styles.angleOption,
                  {
                    shadowOpacity: cameraFocus === index ? 0.5 : 0,
                    shadowRadius: 12,
                    shadowColor: '#fff',
                    shadowOffset: { width: 0, height: 0 }
                  }
                ]}
              >
                <View style={styles.cameraThumbnail}>
                  {angle.video.posterUrl !== null && (
                    <TvPoster uri={angle.video.posterUrl} focused={false} />
                  )}
                  {!state.visible.includes(index) && (
                    <View
                      testID={`tv-camera-dim-${index}`}
                      pointerEvents="none"
                      style={[
                        StyleSheet.absoluteFill,
                        { backgroundColor: 'rgba(0,0,0,0.6)' }
                      ]}
                    />
                  )}
                  <View pointerEvents="none" style={styles.cameraCaption}>
                    <Svg
                      style={StyleSheet.absoluteFill}
                      width="100%"
                      height="100%"
                    >
                      <Defs>
                        <LinearGradient
                          id={`camera-${index}`}
                          x1="0"
                          y1="0"
                          x2="0"
                          y2="1"
                        >
                          <Stop offset="0" stopColor="#000" stopOpacity={0} />
                          <Stop
                            offset="1"
                            stopColor="#000"
                            stopOpacity={0.75}
                          />
                        </LinearGradient>
                      </Defs>
                      <Rect
                        width="100%"
                        height="100%"
                        fill={`url(#camera-${index})`}
                      />
                    </Svg>
                    <Text numberOfLines={1} style={styles.cameraName}>
                      {angle.name}
                    </Text>
                  </View>
                </View>
              </Pressable>
            ))
          ) : (
            <ScrollView
              ref={highlightScroll}
              style={{ marginLeft: -16 }}
              contentContainerStyle={{ padding: 8, paddingLeft: 24 }}
              onScroll={event => {
                highlightOffset.current = event.nativeEvent.contentOffset.y
              }}
              scrollEventThrottle={100}
            >
              {clipError && (
                <Text style={styles.copy}>
                  Highlights are unavailable. Reopen this game to retry.
                </Text>
              )}
              {!clipError && (clips ?? []).length === 0 && (
                <Text style={styles.copy}>
                  No highlights for this game yet.
                </Text>
              )}
              {clips?.map((clip, index) => (
                <Pressable
                  key={clip.eventId}
                  testID={`tv-highlight-${index}`}
                  accessibilityRole="button"
                  accessibilityLabel={clip.title}
                  {...{
                    hasTVPreferredFocus:
                      state.side === 'highlights' &&
                      (state.selectedClip === clip.eventId ||
                        (state.selectedClip === null && index === 0))
                  }}
                  onPress={() => {
                    chooseClip(clip)
                  }}
                  onFocus={() => {
                    setHighlightFocus(clip.eventId)
                  }}
                  onBlur={() => {
                    setHighlightFocus(null)
                  }}
                  style={styles.clip}
                >
                  <View
                    testID={`tv-highlight-thumbnail-${index}`}
                    style={[
                      styles.preview,
                      reducedMotion && reducedMotionThumbnail,
                      reducedMotion &&
                        highlightFocus === clip.eventId &&
                        staticTileFocus
                    ]}
                  >
                    <TvPoster
                      uri={clip.stillUrl}
                      focused={highlightFocus === clip.eventId}
                    />
                  </View>
                  <Text style={[styles.copy, styles.clipText]}>
                    {clip.title}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}
        </TvFocusGuide>
      </Animated.View>
      <Animated.View
        testID={state.box === 'closed' ? undefined : 'tv-box-panel'}
        accessibilityElementsHidden={state.box === 'closed'}
        pointerEvents={state.box === 'closed' ? 'none' : 'auto'}
        style={[
          styles.box,
          {
            height: boxGrowth.interpolate({
              inputRange: [0, 1],
              outputRange: ['20%', '25%']
            }),
            opacity: boxMotion,
            transform: [
              {
                translateY: boxMotion.interpolate({
                  inputRange: [0, 1],
                  outputRange: [400, 0]
                })
              }
            ]
          }
        ]}
      >
        <View
          collapsable={false}
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            { top: -screen.height * 0.1, bottom: -screen.height * 0.15 }
          ]}
        >
          <PanelGradient direction="bottom" maxOpacity={0.75} />
        </View>
        <TvFocusGuide
          autoFocus
          focusable={state.box !== 'closed'}
          style={{ flex: 1, display: state.box === 'closed' ? 'none' : 'flex' }}
        >
          <ScrollView
            testID="tv-stats-scroll"
            ref={statsScroll}
            scrollEnabled={false}
            onContentSizeChange={(_width, height) => {
              statsExtent.current.content = height
            }}
            onLayout={event => {
              statsExtent.current.viewport = event.nativeEvent.layout.height
            }}
            onScroll={event => {
              statsOffset.current = event.nativeEvent.contentOffset.y
            }}
            scrollEventThrottle={16}
          >
            <Animated.View
              testID="tv-stats-content"
              style={{ opacity: panel.opacity }}
            >
              {panel.drawn.retry && (
                <View style={{ alignSelf: 'flex-start' }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Retry statistics"
                    onPress={() => {
                      refreshPanels.current()
                      askMissing()
                    }}
                    style={{ paddingVertical: 6 }}
                  >
                    <Text style={styles.statsNote}>Retry statistics</Text>
                  </Pressable>
                </View>
              )}
              {panel.drawn.staticScore ? null : score.drawn == null ? (
                <Text style={styles.statsNote}>{panel.drawn.message}</Text>
              ) : (
                <Animated.View
                  testID="tv-line-score-fade"
                  style={{ opacity: score.opacity }}
                >
                  <ScrollView
                    ref={scoreScroll}
                    onContentSizeChange={width => {
                      scoreExtent.current.content = width
                    }}
                    onLayout={event => {
                      scoreExtent.current.viewport =
                        event.nativeEvent.layout.width
                    }}
                    onScroll={event => {
                      scoreOffset.current = event.nativeEvent.contentOffset.x
                    }}
                    scrollEventThrottle={16}
                    testID="tv-line-score"
                    horizontal
                    style={{ width: scoreWidth, alignSelf: 'center' }}
                    contentContainerStyle={{
                      width: 360 + (innings + 3) * 64
                    }}
                  >
                    <View
                      style={{
                        flex: 1,
                        minWidth: 360 + (innings + 3) * 64
                      }}
                    >
                      <StatRow
                        name="Team"
                        onPress={() => {
                          dispatch({ type: 'box' })
                        }}
                        values={[
                          ...Array.from({ length: innings }, (_, i) => i + 1),
                          'R',
                          'H',
                          'E'
                        ]}
                        heading
                      />
                      {(
                        [
                          ['away', score.drawn.away],
                          ['home', score.drawn.home]
                        ] as const
                      ).map(([side, runs]) => (
                        <StatRow
                          key={side}
                          singleLine
                          name={teams[side]}
                          values={[
                            ...Array.from(
                              { length: innings },
                              (_, i) => runs.innings[i] ?? '–'
                            ),
                            runs.r,
                            runs.h ?? '–',
                            runs.e ?? '–'
                          ]}
                        />
                      ))}
                    </View>
                  </ScrollView>
                </Animated.View>
              )}
              {!panel.drawn.staticScore &&
              renderedBox !== 'expanded' ? null : panel.drawn.box == null ? (
                panel.drawn.staticScore || panel.drawn.line != null ? (
                  <Text style={styles.statsNote}>{panel.drawn.message}</Text>
                ) : null
              ) : (
                <BoxSides box={panel.drawn.box} />
              )}
            </Animated.View>
          </ScrollView>
        </TvFocusGuide>
      </Animated.View>
      {error !== null && (
        <View style={styles.error}>
          <Text style={styles.statsNote}>{error}</Text>
          <TvButton
            label="Retry video"
            preferred
            onPress={() => {
              setRetry(n => n + 1)
            }}
          />
        </View>
      )}
    </PlaybackBoundary>
  )
}

/** How many innings the line score draws: six, and each one after as it begins. */
function inningsOf(line: BoardLine | null): number {
  return Math.max(
    6,
    line?.away.innings.length ?? 0,
    line?.home.innings.length ?? 0
  )
}

/**
 * What to draw of `value`, and at what opacity, on React Native's `Animated`,
 * since the TV app has no Reanimated. When `key` changes, the value as it was
 * fades out, and the new one then fades in; until then it goes on answering
 * the old one. A change that comes with one of `of`, which names where it is
 * drawn, is answered at once.
 */
function useFaded<T>(
  value: T,
  key: string,
  of: string
): { drawn: T; key: string; opacity: Animated.Value } {
  const opacity = useRef(new Animated.Value(1)).current
  const [shown, setShown] = useState({ key, of })
  const last = useRef(value)
  const atOnce = shown.of !== of
  if (atOnce) setShown({ key, of })
  const current = atOnce || shown.key === key
  if (current) last.current = value
  const settled = useRef(true)
  useEffect(() => {
    // Nothing to fade in at the first draw.
    if (current && settled.current) return
    settled.current = false
    const animation = Animated.timing(opacity, {
      toValue: current ? 1 : 0,
      duration: current ? 160 : 120,
      easing: Easing.out(value => Easing.cubic(value)),
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false
    })
    animation.start(({ finished }) => {
      if (!finished) return
      if (current) settled.current = true
      else setShown({ key, of })
    })
    return () => {
      animation.stop()
    }
  }, [current, key, of, opacity])
  return {
    drawn: last.current,
    key: current ? key : shown.key,
    opacity
  }
}

/** Both sides' tables, and the key under them. */
function BoxSides({ box }: { box: ReplayBoxScore }): React.ReactElement {
  const pitchingLabels = replayPitchingLabelsFor(box.statFlags)
  return (
    <>
      {box.from !== null && (
        <Text style={styles.small}>
          Recorded statistics begin in inning {box.from.inning} ({box.from.half}
          ).
        </Text>
      )}
      <View style={styles.statsColumns}>
        {(['away', 'home'] as const).map(side => (
          <EasedHeight key={side} testID={`tv-stats-${side}`}>
            <Text style={styles.statsHeading}>{box[side].name}</Text>
            <Text style={styles.statText}>
              Runs {box[side].runs} Hits {box[side].hits ?? '—'} Errors{' '}
              {box[side].errors ?? '—'}
            </Text>
            <StatRow name="Batting" values={replayBattingLabels} heading />
            {box[side].batting.map(player => (
              <StatRow
                key={player.id}
                name={player.name}
                values={[
                  player.ab,
                  player.r,
                  player.h,
                  player.rbi,
                  player.bb,
                  player.k
                ]}
              />
            ))}
            {box[side].batting.length > 0 && (
              <TvBattingTotal rows={box[side].batting} />
            )}
            <View
              testID="tv-batting-pitching-spacer"
              style={styles.statsSpacer}
              accessible={false}
            />
            <StatRow
              name="Pitching"
              values={pitchingLabels}
              heading
              pitching={pitchingLabels}
            />
            {box[side].pitching.map(player => (
              <StatRow
                key={player.id}
                name={player.name}
                values={replayPitchingFigures(player, box.statFlags)}
                pitching={pitchingLabels}
              />
            ))}
            {box[side].pitching.length > 0 && (
              <TvPitchingTotal
                rows={box[side].pitching}
                flags={box.statFlags}
              />
            )}
          </EasedHeight>
        ))}
      </View>
      <StatsKey
        kind="box"
        columns={replayBoxLabelsFor(box.statFlags)}
        color="#fff"
        fontSize={28}
      />
    </>
  )
}

/**
 * A side of the box, as tall as its rows. One that joins or leaves eases it to
 * its new height, the rows clipped to it meanwhile, and what is below moves
 * with it.
 */
function EasedHeight({
  testID,
  children
}: {
  testID: string
  children: React.ReactNode
}): React.ReactElement {
  const height = useRef(new Animated.Value(0)).current
  // As tall as its rows until they have been measured.
  const measured = useRef<number | null>(null)
  const [held, setHeld] = useState(false)
  const easing = useRef<Animated.CompositeAnimation | null>(null)
  useEffect(
    () => () => {
      easing.current?.stop()
    },
    []
  )
  return (
    <Animated.View
      testID={testID}
      style={[styles.statsTeam, held && { height, overflow: 'hidden' }]}
    >
      <View
        style={styles.statsRows}
        onLayout={event => {
          const next = event.nativeEvent.layout.height
          // The panel closed is not laid out: its rows keep their height.
          if (next === 0 || next === measured.current) return
          const first = measured.current === null
          measured.current = next
          easing.current?.stop()
          if (first) {
            height.setValue(next)
            setHeld(true)
            return
          }
          easing.current = Animated.timing(height, {
            toValue: next,
            duration: 220,
            easing: Easing.out(value => Easing.cubic(value)),
            useNativeDriver: false,
            isInteraction: false
          })
          easing.current.start()
        }}
      >
        {children}
      </View>
    </Animated.View>
  )
}

function TvBattingTotal({
  rows
}: {
  rows: Parameters<typeof battingTotals>[0]
}): React.ReactElement {
  const total = battingTotals(rows)
  return (
    <StatRow
      name="Totals"
      values={[total.ab, total.r, total.h, total.rbi, total.bb, total.k]}
    />
  )
}

function TvPitchingTotal({
  rows,
  flags
}: {
  rows: Parameters<typeof replayPitchingTotals>[0]
  /** The columns the game's rules call for; Baseball's when absent. */
  flags?: StatFlags
}): React.ReactElement {
  const columns = replayPitchingLabelsFor(flags)
  return (
    <StatRow
      name="Totals"
      values={replayPitchingTotals(rows, flags)}
      pitching={columns}
    />
  )
}

function StatRow({
  name,
  values,
  heading = false,
  singleLine = false,
  pitching,
  onPress
}: {
  name: string
  values: Array<string | number>
  heading?: boolean
  singleLine?: boolean
  /** Pitching's columns: a narrower name for its ten, LBFP wider than the rest. */
  pitching?: readonly string[]
  onPress?: () => void
}): React.ReactElement {
  const nameWidth = pitching != null ? PITCHING_NAME_WIDTH : STAT_NAME_WIDTH
  return (
    <View style={styles.statRow}>
      {onPress === undefined ? (
        <Text
          numberOfLines={singleLine ? 1 : 2}
          style={[
            heading ? styles.statLabel : styles.statText,
            styles.statName,
            { width: nameWidth }
          ]}
        >
          {name}
        </Text>
      ) : (
        <Pressable
          testID="Team and player statistics"
          accessibilityRole="button"
          accessibilityLabel="Team and player statistics"
          onPress={onPress}
          style={[styles.statName, { width: nameWidth }]}
        >
          <Text style={styles.statLabel}>{name} ⌃</Text>
        </Pressable>
      )}
      {values.map((value, index) => (
        <Text
          key={index}
          numberOfLines={heading ? 1 : undefined}
          testID={
            heading && name === 'Team' ? `tv-score-column-${value}` : undefined
          }
          style={[
            heading ? styles.statLabel : styles.statText,
            styles.statCell,
            pitching?.[index] === 'LBFP' && { flexGrow: LBFP_SHARE }
          ]}
        >
          {value}
        </Text>
      ))}
    </View>
  )
}

function frameStyle(rect: TileRect): {
  left: number
  top: number
  width: number
  height: number
} {
  return { left: rect.x, top: rect.y, width: rect.w, height: rect.h }
}

/** Keep the decoder and focus target mounted even after their picture shrinks away. */
function CameraFrame({
  rect,
  reducedMotion,
  zIndex,
  children
}: {
  rect: TileRect | undefined
  reducedMotion: boolean
  zIndex: number
  children: React.ReactNode
}): React.ReactElement {
  const shown = rect !== undefined
  const lastRect = useRef<TileRect>({ x: 0, y: 0, w: 1, h: 1 })
  const [visibility] = useState(() => new Animated.Value(shown ? 1 : 0))
  useLayoutEffect(() => {
    if (rect !== undefined) lastRect.current = rect
  }, [rect])
  useLayoutEffect(() => {
    const toValue = shown ? 1 : 0
    if (reducedMotion) {
      visibility.setValue(toValue)
      return
    }
    const animation = Animated.timing(visibility, {
      toValue,
      duration: LAYOUT_DURATION,
      easing: Easing.inOut(value => Easing.ease(value)),
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false
    })
    animation.start()
    return () => {
      animation.stop()
    }
  }, [reducedMotion, shown, visibility])
  return (
    <Animated.View
      collapsable={false}
      pointerEvents={shown ? 'auto' : 'none'}
      accessibilityElementsHidden={!shown}
      style={[
        styles.cameraFrame,
        frameStyle(rect ?? lastRect.current),
        { zIndex, opacity: visibility, transform: [{ scale: visibility }] }
      ]}
    >
      {children}
    </Animated.View>
  )
}

function PanelGradient({
  direction,
  maxOpacity = 0.75
}: {
  maxOpacity?: number
  direction: 'left' | 'right' | 'bottom'
}): React.ReactElement {
  const id = useId().replace(/[^A-Za-z0-9]/g, '')
  const [size, setSize] = useState({ width: 0, height: 0 })
  if (NativeGradient !== null)
    return (
      <NativeGradient
        testID="tv-panel-gradient"
        collapsable={false}
        pointerEvents="none"
        gradientDirection={direction}
        maxOpacity={maxOpacity}
        style={StyleSheet.absoluteFill}
      />
    )
  return (
    <View
      testID="tv-panel-gradient"
      collapsable={false}
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent: { layout } }) => {
        setSize(previous =>
          previous.width === layout.width && previous.height === layout.height
            ? previous
            : { width: layout.width, height: layout.height }
        )
      }}
    >
      <Svg
        width={size.width}
        height={size.height}
        style={StyleSheet.absoluteFill}
      >
        <Defs>
          <LinearGradient
            id={id}
            x1={direction === 'right' ? '100%' : '0%'}
            y1={direction === 'bottom' ? '100%' : '0%'}
            x2={direction === 'left' ? '100%' : '0%'}
            y2="0%"
          >
            <Stop offset="0" stopColor="#000" stopOpacity={maxOpacity} />
            <Stop offset="1" stopColor="#000" stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  )
}
interface ScrubberHandle {
  preview: (wall: number | null) => void
}

/** Touch updates stay inside this small view, away from replay and video work. */
const Scrubber = React.forwardRef<
  ScrubberHandle,
  {
    wall: number | null
    extent: { start: number; end: number } | null
    width: React.RefObject<number>
  }
>(function Scrubber({ wall, extent, width }, ref) {
  const [preview, setPreview] = useState<number | null>(null)
  React.useImperativeHandle(ref, () => ({ preview: setPreview }), [])
  const position = preview ?? wall
  const elapsed =
    extent === null || position === null
      ? 0
      : Math.max(0, (position - extent.start) / 1000)
  const duration = extent === null ? 0 : (extent.end - extent.start) / 1000
  const timeLabel = (seconds: number): string => {
    const total = Math.floor(seconds)
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  }
  return (
    <View testID="tv-scrubber" pointerEvents="none" style={styles.scrubber}>
      <Text testID="tv-current-time" style={styles.copy}>
        {extent === null ? 'LIVE' : timeLabel(elapsed)}
      </Text>
      <View
        testID="tv-scrub-track"
        style={styles.scrubTrack}
        onLayout={event => {
          width.current = event.nativeEvent.layout.width
        }}
      >
        <View
          testID="tv-scrub-dot"
          style={[
            styles.scrubDot,
            {
              left: `${duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0}%`
            }
          ]}
        />
      </View>
      <Text testID="tv-total-time" style={styles.copy}>
        {extent === null ? 'Seeking unavailable' : timeLabel(duration)}
      </Text>
    </View>
  )
})

const styles = StyleSheet.create({
  statRow: { flexDirection: 'row', paddingVertical: 2, alignItems: 'center' },
  statsSpacer: { height: 44 },
  statName: { paddingRight: 20 },
  statCell: { flex: 1, minWidth: 48, textAlign: 'center' },
  statText: {
    color: '#fff',
    fontSize: 33,
    textShadowColor: '#0009',
    textShadowRadius: 3,
    textShadowOffset: { width: 0, height: 1 }
  },
  statLabel: { color: '#fff', fontSize: 29.25, fontWeight: '600' },
  statsHeading: { color: '#fff', fontSize: 39, fontWeight: '700' },
  statsColumns: { flexDirection: 'row', gap: 48 },
  hidden: { display: 'none' },
  scene: {
    flex: 1,
    width: '100%',
    backgroundColor: '#000',
    alignItems: 'center',
    justifyContent: 'center'
  },
  copy: { color: '#fff', fontSize: 25 },
  small: { color: '#ddd', fontSize: 16.5 },
  statsNote: { color: '#fff', fontSize: 18.75 },
  heading: { color: '#fff', fontSize: 30, fontWeight: '700', marginBottom: 16 },
  error: {
    zIndex: 8,
    backgroundColor: '#252525',
    padding: 40,
    gap: 24,
    borderRadius: 24
  },
  scrubber: {
    position: 'absolute',
    left: 40,
    right: 40,
    bottom: 40,
    zIndex: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 24,
    padding: 20,
    backgroundColor: '#0006',
    borderRadius: 16
  },
  scrubTrack: { flex: 1, height: 5, backgroundColor: '#fff7' },
  scrubDot: {
    position: 'absolute',
    top: -8,
    marginLeft: -10,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#fff'
  },
  scoreboard: {
    position: 'absolute',
    top: 24,
    left: 32,
    pointerEvents: 'none',
    zIndex: 6
  },
  side: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    paddingBottom: 32,
    width: 540,
    paddingTop: 100,
    paddingHorizontal: 40,
    zIndex: 5
  },
  box: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingBottom: 6,
    paddingTop: 12,
    paddingHorizontal: 40,
    zIndex: 4
  },
  angleOption: {
    width: 207,
    borderRadius: 12,
    marginVertical: 12
  },
  cameraThumbnail: {
    width: 207,
    height: (207 * 9) / 16,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#252525'
  },
  cameraCaption: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '33.333333%',
    justifyContent: 'center',
    paddingHorizontal: 12
  },
  cameraName: { color: '#fff', fontSize: 25, fontWeight: '600' },
  cameraFrame: { position: 'absolute', overflow: 'hidden' },
  placedScore: { position: 'absolute', zIndex: 4 },
  unseen: { opacity: 0 },
  sideGradient: { position: 'absolute', top: 0, bottom: 0 },
  clip: {
    width: 306,
    alignSelf: 'flex-start',
    alignItems: 'flex-start',
    gap: 16,
    paddingTop: 10,
    paddingBottom: 20
  },
  preview: { width: 300, height: 170, margin: 3, borderRadius: 6 },
  clipText: { alignSelf: 'stretch', fontSize: 31.25 },
  statsTeam: { flex: 1 },
  statsRows: { gap: 8, paddingVertical: 12 },
  unavailable: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: '#171717',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40
  }
})
