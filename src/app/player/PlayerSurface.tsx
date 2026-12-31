import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { type GestureResponderEvent, Pressable, Text, View } from 'react-native'

import type { GameSponsors } from '../../common/sponsors/types'
import { HOLE_MS, type WallTimeline } from '../../common/wallTimeline'
import { DisabledFade } from '../components/DisabledFade'
import { livePillBox, LivePillTop } from '../components/LivePill'
import { useSceneShown } from '../components/sceneShown'
import { lstrings } from '../locales/strings'
import { elevationFor } from '../theme/elevation'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  CARD_HIDE_MS,
  cardSeekTarget,
  mediaWindow,
  placeOnAngle
} from './cardScrub'
import { seekTo } from './explicitSeek'
import {
  angleOf,
  type GameClock,
  type GameClockAngle,
  gameLabel,
  gameWindow,
  spanAt,
  useGameClock,
  wallCursor
} from './gameClock'
import { SlowMoBadge } from './GestureFeedback'
import type { ParkReason } from './multiCam/align'
import {
  clock,
  getBarStyles,
  JumpToPresent,
  TrackStrips
} from './multiCam/barParts'
import type { Rect } from './multiCam/layout'
import { ParkedNotice } from './multiCam/ParkedNotice'
import { scrubSeeks } from './multiCam/scrubSeeks'
import { tileNotice } from './multiCam/tileNotice'
import { markSeek } from './playbackSession'
import {
  type ControlGroup,
  type GridZone,
  placeIcons,
  pressInputOf,
  pressMayAct,
  scrubFraction,
  worksWhileHidden,
  zoneAt,
  zoneGroup
} from './pressGrid'
import {
  PictureScoreboard,
  type PictureScoreboardProps
} from './scoreboardOverlay/ScoreboardOverlay'
import { useScoreboardOverlay } from './scoreboardOverlay/useScoreboardOverlay'
import { wallAt } from './scoreboardOverlay/wallTimeline'
import { slowMotion } from './slowMotion'
import {
  boardPlaceSpace,
  livePillTop,
  logoRect,
  reelRect
} from './sponsors/overlayRects'
import { reelAspect } from './sponsors/reelTimeline'
import { SponsorLogoOverlay } from './sponsors/SponsorLogoOverlay'
import { SponsorReel } from './sponsors/SponsorReel'
import {
  type GameAudio,
  useGameVolume,
  volumeSettable
} from './sponsors/useGameVolume'
import { useReelNow } from './sponsors/useReelNow'
import { seekableEndOf, type VideoHandle } from './videoHandle'
import type { Window } from './wallClock'
import type { WallMapping } from './wallMapping'
import { ZoneIcons } from './ZoneIcons'
import { beyondSlop, HOLD_MS, seekBy, STEP_SECONDS, stepWall } from './zones'

/** No client: the overlay is asked for no game. */
const noClient: PictureScoreboardProps['client'] = Object.create(null)

/** How long the bar shows a seek's target before the player's own time. */
const AIM_HOLD_MS = 3000

/**
 * How often a parked card reads its wall cursor: the label, the track and
 * the hand-back at the angle's next picture.
 */
export const PARK_TICK_MS = 250

/**
 * The card's hold on the game clock, for the game page: what moment it
 * shows, and a moment to go to on the selected angle.
 */
export interface CardHandle {
  /** The wall time on screen: the picture's, or the cursor's while parked. Null off the clock. */
  wallNow: () => number | null
  /** While parked: where the cursor is, and whether the view is playing. */
  parked: () => { wallMs: number; playing: boolean } | null
  /**
   * Puts the card at wall time `wallMs`, playing or not: true when the
   * selected angle has no pictures there and the card parked; false when it
   * has (or the card is off the clock), and the caller seeks its player as
   * it would.
   */
  parkAt: (wallMs: number, playing: boolean) => boolean
}

/** What the card has parked for, and whether the view plays on while it is. */
interface Parked {
  reason: ParkReason
  playing: boolean
}

/** The game clock as the card reads it, with its selected angle placed on it. */
interface OnClock {
  angle: GameClockAngle
  window: Window
  zeroMs: number
  mapping: WallMapping
  /** Whether any angle is live: the window's end then moves on. */
  live: boolean
}

export interface PlayerSurfaceProps {
  videoRef: React.RefObject<VideoHandle | null>
  /**
   * The same player, as state: the card follows its playing and its place,
   * which a ref cannot say have changed.
   */
  player?: VideoHandle | null
  width: number
  height: number
  /**
   * False while the full-screen player has the screen. It is a state of the
   * game screen, not a route, so this picture is still mounted behind it, and
   * its board would go on asking for steps nobody can see.
   */
  active?: boolean
  /**
   * The game's board over the picture, at the wall time of the frame on
   * screen: the game and the video it is of, whether it is live, and where
   * the picture is in this view. Absent, no board.
   */
  scoreboard?: Omit<PictureScoreboardProps, 'videoRef'>
  /**
   * The game's sponsorship (`useGameSponsors`): its logo goes in the
   * picture's upper right, by the node's single-camera placement, from the
   * first frame. Absent or null, none.
   */
  sponsors?: GameSponsors | null
  /**
   * The game the picture is of: with `sponsors`, five seconds of one of its
   * reels played is recorded as a view of it.
   */
  gameId?: string
  /** The top-right square: opens the full-screen player. */
  onOpen?: () => void
  /**
   * False while there is no video to play (loading, unavailable, or one this
   * device can't play): the card then shows no controls and takes no press,
   * bar its way into full screen.
   */
  playable?: boolean
  /** Whether the selected video is currently live. */
  live?: boolean
  /** The card is silent until its own sound square turns the sound on. */
  muted?: boolean
  onMutedChange?: (muted: boolean) => void
  /**
   * The selected angle's mapping onto the wall clock (the game page's
   * `inlineMapping`), read whenever the card places a moment. With the
   * game's clock placing that angle, the card is on the game clock: its
   * labels, its track and its steps are the game's. Absent, or for a
   * recording no clock places, the card is on the recording's own time.
   */
  mapping?: () => WallMapping | null
  /** Told the game's clock each time it changes. */
  onClock?: (clock: GameClock | null) => void
  /**
   * The picture is not in yet, or is still on its way to a moment: the skips
   * and the scrub line are dimmed and take no press.
   */
  seekWaits?: boolean
  /**
   * Told as the viewer moves the picture on this card, before it moves. True
   * where the picture was on its way to a moment it was to play from.
   */
  onViewerSeek?: () => boolean
  /** Filled with the card's hold on the game clock (`CardHandle`). */
  handle?: React.RefObject<CardHandle | null>
  /**
   * The moment a switch of angle is taking the card to, on the wall clock,
   * until the new angle's player has been sent there: the label and the
   * playhead hold it, rather than reading the new player's opening frame.
   * Read as the card draws, which its clock does without the page.
   */
  holdWall?: () => number | null
  children: React.ReactNode
}

/** One finger on the card, from down to up. */
interface Press {
  x0: number
  y0: number
  zone: GridZone
  /** Running while it may still become a hold. */
  timer: ReturnType<typeof setTimeout> | null
  mode: 'pending' | 'held' | 'scrub' | 'dead'
}

/**
 * The event page's video card: the video, its board, and the press grid
 * (`pressGrid.ts`) over it, as in the full-screen player.
 *
 * Four by four squares: sound top left, full screen top right, the two
 * top-centre squares only bringing the controls up, ten seconds back and on
 * two rows tall down the sides (a hold on the right is slow motion for as
 * long as it lasts), play and pause the four in the middle, and the bottom
 * row the scrub line, which seeks to where it is pressed without pausing.
 * Hidden non-transport controls reveal first; the whole revealing gesture is consumed.
 *
 * The icons and scrub line show together for two seconds after an interaction.
 */
export function PlayerSurface(props: PlayerSurfaceProps): React.ReactElement {
  const {
    videoRef,
    player,
    width,
    height,
    active = true,
    scoreboard,
    sponsors,
    gameId,
    onOpen,
    playable = true,
    muted = true,
    live = false,
    onMutedChange,
    mapping,
    onClock,
    seekWaits = false,
    onViewerSeek,
    handle,
    holdWall,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const bar = getBarStyles(theme)
  const box = useMemo(
    () => ({ x: 0, y: 0, w: width, h: height }),
    [width, height]
  )

  // What the card shows of its player: playing or not, where it is, and how
  // long the video is (live, as far as it can be sought), in seconds.
  const [playing, setPlaying] = useState(false)
  const [place, setPlace] = useState({ at: 0, length: 0 })

  // The game's clock, asked only while the card has the screen, as its board
  // is: behind the full-screen player the grid asks for it itself, and a
  // page covered beneath another asks nothing. Either keeps the clock it had.
  const sceneShown = useSceneShown()
  const gameClock = useGameClock(
    scoreboard?.client ?? null,
    scoreboard?.gameId ?? null,
    { standDown: !active || !sceneShown }
  )
  const mappingRef = useRef(mapping)
  mappingRef.current = mapping
  const selected = angleOf(gameClock, scoreboard?.videoId)
  const mappingNow = mapping?.() ?? null
  // On the game clock only where it places the selected angle: a recording
  // with no start plays on its own media time, as it always has.
  const gameWin =
    selected == null ||
    selected.unplaceable ||
    mappingNow == null ||
    mappingNow.source === 'media'
      ? null
      : gameWindow(gameClock, live ? mappingNow.newestWall() : null)
  const onGame: OnClock | null =
    gameWin == null ||
    gameClock == null ||
    selected == null ||
    mappingNow == null
      ? null
      : {
          angle: selected,
          window: gameWin,
          zeroMs: gameClock.zeroMs,
          mapping: mappingNow,
          live: gameClock.live
        }
  const onGameRef = useRef(onGame)
  onGameRef.current = onGame

  // The clock with no picture: while the selected angle has no footage at
  // the moment, its player is paused under the notice and the moment runs
  // on here, at 1x, while the view plays.
  const cursor = useMemo(() => wallCursor(), [])
  const [parked, setParkedState] = useState<Parked | null>(null)
  const parkedRef = useRef<Parked | null>(null)
  const setParked = (next: Parked | null): void => {
    parkedRef.current = next
    setParkedState(next)
  }
  const [, setTick] = useState(0)

  // Where the finger has asked the card to be, on the line's own axis (a
  // wall time on the game clock, media ms off it): the bar shows it while a
  // drag is in hand and until the player says it is there, so the time and
  // the playhead follow the finger rather than the throttled seeks.
  const [aimed, setAimed] = useState<number | null>(null)
  const aiming = useRef<{ at: number | null; dragging: boolean }>({
    at: null,
    dragging: false
  })
  const aimTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const aimAt = (at: number | null, dragging: boolean): void => {
    aiming.current = { at, dragging }
    setAimed(at)
    if (aimTimer.current != null) clearTimeout(aimTimer.current)
    aimTimer.current = null
    // A seek the player never says it finished does not hold the bar.
    if (at != null && !dragging)
      aimTimer.current = setTimeout(() => {
        aimTimer.current = null
        aiming.current = { at: null, dragging: false }
        setAimed(null)
      }, AIM_HOLD_MS)
  }
  useEffect(
    () => () => {
      if (aimTimer.current != null) clearTimeout(aimTimer.current)
    },
    []
  )

  /**
   * Parks the card at wall time `wallMs` for `reason`: the player paused
   * under the notice, and the cursor run from there to the window's end,
   * running while the view plays.
   */
  const park = (wallMs: number, reason: ParkReason, plays: boolean): void => {
    const game = onGameRef.current
    setParked({ reason, playing: plays })
    cursor.start(wallMs, game?.window.toMs ?? null)
    if (!plays) cursor.pause()
    // A drag's target is shown while the finger is down; a seek's would hold
    // the label still while the cursor runs.
    if (!aiming.current.dragging) aimAt(null, false)
    const video = videoRef.current
    if (video != null && !video.paused) video.pause()
  }
  const unpark = (): void => {
    if (parkedRef.current == null) return
    cursor.stop()
    setParked(null)
  }
  /**
   * The card to wall time `wallMs` on the game clock: the selected angle
   * sought there, playing on if the view was, or parked where it has no
   * pictures.
   */
  const goWall = (wallMs: number, kind: 'scrub' | 'seek_by'): void => {
    const game = onGameRef.current
    const video = videoRef.current
    if (game == null || video == null) return
    const lands = onViewerSeek?.() === true
    const held = parkedRef.current
    const plays = held != null ? held.playing : lands || !video.paused
    const target = placeOnAngle(
      game.angle,
      wallMs,
      at => mappingRef.current?.()?.secAt(at) ?? null
    )
    if (target.kind === 'park') {
      park(wallMs, target.reason, plays)
      return
    }
    unpark()
    seekTo(video, target.sec, kind, kind !== 'scrub')
    if (plays && video.paused) video.play().catch(() => undefined)
  }
  const onViewerSeekRef = useRef(onViewerSeek)
  onViewerSeekRef.current = onViewerSeek
  const seekWaitsRef = useRef(seekWaits)
  seekWaitsRef.current = seekWaits
  const goWallRef = useRef(goWall)
  goWallRef.current = goWall
  /**
   * What the player's own progress parks: playing into a filled hole (its
   * black filler paused under the notice), or to the end of the angle's
   * last picture while the game window runs on past it. A gap the recording
   * closed is played straight across, its media running on.
   */
  const watch = useRef<(player: VideoHandle, ended: boolean) => void>(
    () => undefined
  )
  watch.current = (player, ended) => {
    const game = onGameRef.current
    if (game == null || parkedRef.current != null || aiming.current.dragging)
      return
    const wallMs = game.mapping.wallAt(player.currentTime)
    if (wallMs == null) return
    const length = Number.isFinite(player.duration) ? player.duration : null
    const atEnd =
      ended ||
      (length != null &&
        length > 0 &&
        !player.paused &&
        player.currentTime >= length)
    if (atEnd && !game.angle.live) {
      const where = spanAt(game.angle, wallMs)
      const end =
        where.kind === 'inside'
          ? where.span[1]
          : where.kind === 'afterEnd'
            ? where.last[1]
            : wallMs
      // The window ends with this angle: it stops at its end, as a player
      // does, with its last picture.
      if (game.window.toMs - end > HOLE_MS) park(end, 'afterEnd', true)
      return
    }
    if (!player.paused && spanAt(game.angle, wallMs).kind === 'hole')
      park(wallMs, 'hole', true)
  }
  // While parked and playing, the cursor is read four times a second: the
  // label and the track move with it, and at the angle's next picture the
  // card hands back to its player. With no later picture it stops at the
  // window's end, or, while the game is live, waits there as the window
  // grows. Held (paused, or stopped at the end), nothing moves: no tick.
  const runs = parked?.playing === true
  useEffect(() => {
    if (!runs) return
    let shownAt = cursor.at()
    const timer = setInterval(() => {
      const game = onGameRef.current
      const held = parkedRef.current
      const at = cursor.at()
      if (game == null || held == null || at == null) return
      const where = spanAt(game.angle, at)
      if (where.kind === 'inside') {
        // From the moment the clock has reached: a tick held back (a tab in
        // the background) can come seconds into the span.
        const sec = mappingRef.current?.()?.secAt(at) ?? null
        cursor.stop()
        setParked(null)
        const video = videoRef.current
        if (video != null && sec != null) {
          seekTo(video, sec, 'restore')
          video.play().catch(() => undefined)
        }
        return
      }
      if (cursor.ended() && !game.live) {
        setParked({ ...held, playing: false })
        return
      }
      // At a live window's edge the cursor stands still until it grows.
      if (at === shownAt) return
      shownAt = at
      setTick(tick => tick + 1)
    }, PARK_TICK_MS)
    return () => {
      clearInterval(timer)
    }
  }, [runs, cursor, videoRef])
  // A live game's window grows with each answer: the cursor's end with it.
  const windowEnd = gameWin?.toMs ?? null
  useEffect(() => {
    if (parkedRef.current == null) return
    cursor.extend(windowEnd)
  }, [windowEnd, cursor])
  // Another angle, another player, or the card giving the screen up (to the
  // grid, or to a screen pushed over the page): the notice was this one's,
  // and the moment goes with the page's resume (`parked()`, read before).
  const selectedId = scoreboard?.videoId
  const placesGame = onGame != null
  useEffect(() => {
    if (parkedRef.current == null) return
    cursor.stop()
    setParked(null)
  }, [selectedId, player, active, sceneShown, placesGame, cursor])
  // Told after the effect above: the page may park the card at a moment that
  // waited for this clock, and the first clock is also what places the game,
  // which would clear that notice in the same commit.
  useEffect(() => {
    onClock?.(gameClock)
  }, [gameClock, onClock])
  /** The wall time on screen: the cursor's while parked, else the picture's. */
  const wallOnScreen = (): number | null => {
    const game = onGameRef.current
    if (game == null) return null
    if (parkedRef.current != null) return cursor.at()
    const video = videoRef.current
    return video == null ? null : game.mapping.wallAt(video.currentTime)
  }
  useLayoutEffect(() => {
    if (handle == null) return
    handle.current = {
      wallNow: wallOnScreen,
      parked: () => {
        const held = parkedRef.current
        const at = cursor.at()
        return held == null || at == null
          ? null
          : { wallMs: at, playing: held.playing }
      },
      parkAt: (wallMs, plays) => {
        const game = onGameRef.current
        if (game == null) return false
        const target = placeOnAngle(
          game.angle,
          wallMs,
          at => mappingRef.current?.()?.secAt(at) ?? null
        )
        if (target.kind === 'park') {
          park(wallMs, target.reason, plays)
          return true
        }
        unpark()
        return false
      }
    }
  })
  useEffect(
    () => () => {
      if (handle != null) handle.current = null
    },
    [handle]
  )

  useEffect(() => {
    // A target is the last player's: a new one, or none, starts clear.
    if (aimTimer.current != null) clearTimeout(aimTimer.current)
    aimTimer.current = null
    aiming.current = { at: null, dragging: false }
    setAimed(null)
    if (player == null) {
      // No player, nothing to say: not the last one's time and length.
      setPlaying(false)
      setPlace({ at: 0, length: 0 })
      return
    }
    const read = (): void => {
      setPlaying(!player.paused)
      // The player has got to where the finger left it.
      const { at, dragging } = aiming.current
      const game = onGameRef.current
      const here =
        game == null
          ? player.currentTime * 1000
          : game.mapping.wallAt(player.currentTime)
      if (
        at != null &&
        !dragging &&
        here != null &&
        parkedRef.current == null &&
        Math.abs(here - at) < 500
      ) {
        aiming.current = { at: null, dragging: false }
        setAimed(null)
      }
      watch.current(player, false)
      const length = Number.isFinite(player.duration)
        ? player.duration
        : (seekableEndOf(player) ?? 0)
      setPlace({
        at: Math.max(0, Math.min(player.currentTime, length)),
        length: Math.max(0, length)
      })
    }
    read()
    const ended = (): void => {
      read()
      watch.current(player, true)
    }
    const events = [
      'play',
      'pause',
      'timeupdate',
      'seeked',
      'durationchange'
    ] as const
    for (const name of events) player.addEventListener(name, read)
    player.addEventListener('ended', ended)
    return () => {
      for (const name of events) player.removeEventListener(name, read)
      player.removeEventListener('ended', ended)
    }
  }, [player])

  // One interval for every control, read synchronously at gesture start.
  const [shown, setShown] = useState(false)
  const shownRef = useRef(false)
  const controlPressed = useRef(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const show = useCallback((group: ControlGroup, forMs = CARD_HIDE_MS) => {
    shownRef.current = true
    setShown(true)
    if (hideTimer.current != null) clearTimeout(hideTimer.current)
    hideTimer.current = null
    if (controlPressed.current) return
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null
      shownRef.current = false
      setShown(false)
    }, forMs)
  }, [])
  useEffect(
    () => () => {
      if (hideTimer.current != null) clearTimeout(hideTimer.current)
    },
    []
  )

  // Where the board is drawn, which the icons keep clear of.
  const [board, setBoard] = useState<{
    x: number
    y: number
    w: number
    h: number
  } | null>(null)

  // The controls group's icons: the sound and full screen in the top
  // corners, over the board while they show, and the rest clear of it. Drawn
  // there, and pressed there while they show.
  const iconSize = theme.rem(2.25)
  const icons = placeIcons(
    box,
    iconSize,
    // Only a board that is drawn: gone, it has nothing to keep clear of.
    [scoreboard != null && active ? board : null],
    theme.rem(theme.spaceXsRem),
    true,
    {
      x: theme.rem(theme.spaceSmRem) + iconSize / 2,
      y: theme.rem(theme.spaceSmRem) + iconSize / 2
    }
  )

  // The hole notice's words end above play or pause, a gap clear of it,
  // where the controls show over the middle of the picture.
  const toggle = icons.find(icon => icon.zone === 'toggle')
  const wordsEnd =
    toggle == null ? null : toggle.y - toggle.r - theme.rem(theme.spaceXsRem)

  // The game's sponsor reels on the card: on the picture's wall clock, the
  // one playing takes the board's place (the single-camera placement), the
  // board making way for it, and the game's sound fades under it.
  // Asked only while the card has the screen, as its board is.
  const overlay = useScoreboardOverlay(
    scoreboard?.client ?? noClient,
    active ? (scoreboard?.gameId ?? null) : null,
    scoreboard?.videoId
  )
  const [timeline, setTimeline] = useState<WallTimeline | null>(null)
  const timelineRef = useRef(timeline)
  timelineRef.current = timeline
  const takeTimeline = scoreboard?.onTimeline
  const onTimeline = useCallback(
    (next: WallTimeline | null): void => {
      setTimeline(next)
      takeTimeline?.(next)
    },
    [takeTimeline]
  )
  // While parked the paused picture says nothing of the moment: the board
  // and the reels read the cursor.
  const heldWall = useCallback(
    (): number | null => (parkedRef.current == null ? null : cursor.at()),
    [cursor]
  )
  const wallNow = useCallback((): number | null => {
    if (parkedRef.current != null) return cursor.at()
    const video = videoRef.current
    const known = timelineRef.current
    if (video == null || known == null) return null
    return wallAt(known.anchors, video.currentTime * 1000)
  }, [videoRef, cursor])
  const reels = sponsors?.reels ?? null
  const reelNow = useReelNow({ reels, wallNow })
  const picture = scoreboard?.picture ?? box
  const reelSpace =
    reelNow == null || overlay == null || sponsors == null
      ? null
      : reelRect(
          boardPlaceSpace(picture, overlay.single),
          sponsors.overlay.reel.landscape1,
          { width, height },
          reelAspect(reelNow)
        )
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const gameAudio = useMemo<GameAudio>(() => {
    const settable = new WeakMap<VideoHandle, boolean>()
    return {
      setVolume: volume => {
        const video = videoRef.current
        if (video != null && video.volume !== volume) video.volume = volume
      },
      settable: () => {
        const video = videoRef.current
        if (video == null) return null
        let known = settable.get(video)
        if (known == null) {
          known = volumeSettable(video)
          settable.set(video, known)
        }
        return known
      },
      setDucked: ducked => {
        const video = videoRef.current
        if (video != null) video.muted = ducked || mutedRef.current
      }
    }
  }, [videoRef])
  // Behind the full-screen player the card's own picture is not heard. With
  // no answer on where the board goes, no reel is drawn, so the game is not
  // turned down for one either.
  useGameVolume({
    reels: overlay == null ? null : reels,
    wallNow,
    audio: active ? gameAudio : null
  })

  const crawl = useMemo(() => slowMotion(() => videoRef.current), [videoRef])
  const [slow, setSlow] = useState(0)

  // Where the bar's track is drawn in the card, so a press on the bottom row
  // lands where the finger is on it, as the full-screen bar's does.
  const track = useRef<Rect | null>(null)

  /**
   * The time a point of the bottom row stands for, on the line's axis: a
   * wall time across the game window, or media ms across the recording's
   * own length; null unknown.
   */
  const scrubTarget = (x: number): number | null => {
    const video = videoRef.current
    if (video == null) return null
    const along =
      track.current != null && track.current.w > 0
        ? scrubFraction(x, track.current)
        : x / Math.max(1, width)
    return cardSeekTarget(
      along,
      onGameRef.current?.window ??
        mediaWindow({
          duration: video.duration,
          seekableEnd: seekableEndOf(video)
        })
    )
  }
  // A drag's seeks, at most four a second and always where the finger
  // lifts, as the full-screen bar's: a seek a move stutters a player.
  const seeks = useMemo(
    () =>
      scrubSeeks(at => {
        if (seekWaitsRef.current) return
        if (onGameRef.current != null) {
          goWallRef.current(at, 'scrub')
          return
        }
        const video = videoRef.current
        if (video == null) return
        const lands = onViewerSeekRef.current?.() === true
        seekTo(video, at / 1000, 'scrub', false)
        if (lands && video.paused) video.play().catch(() => undefined)
      }),
    [videoRef]
  )
  useEffect(
    () => () => {
      seeks.cancel()
    },
    [seeks]
  )
  const scrubTo = (x: number, final = true): void => {
    // A drag the picture left from under lets the line go back to it.
    if (seekWaits) {
      aimAt(null, false)
      return
    }
    const to = scrubTarget(x)
    if (to == null) return
    aimAt(to, !final)
    if (final) seeks.end(to)
    else seeks.move(to)
  }

  /** What a tap in a square does. */
  const run = (zone: GridZone, x: number): void => {
    show(zoneGroup(zone))
    const video = videoRef.current
    if (zone === 'scrub') {
      scrubTo(x)
      return
    }
    if (zone === 'audio') {
      // Inside the touch, the one moment iOS lets the sound back on.
      if (video != null) video.muted = !muted
      onMutedChange?.(!muted)
      return
    }
    if (zone === 'corner') {
      onOpen?.()
      return
    }
    if (video == null || zone === 'reveal') return
    if (zone === 'seekBack' || zone === 'seekForward') {
      if (seekWaits) return
      const step = zone === 'seekBack' ? -STEP_SECONDS : STEP_SECONDS
      const game = onGameRef.current
      // From the moment the label shows, which may still be on its way.
      const from = holdWall?.() ?? wallOnScreen()
      // On the game clock the step moves the moment, kept in the window,
      // which the angle may have no pictures for.
      if (game != null && from != null)
        goWall(stepWall(from, step, game.window), 'seek_by')
      else {
        const lands = onViewerSeek?.() === true
        seekBy(video, step)
        if (lands && video.paused) video.play().catch(() => undefined)
      }
      return
    }
    // Parked, the play button runs and holds the cursor; the player stays
    // paused under the notice. At the window's end there is nothing to run.
    const held = parkedRef.current
    if (held != null) {
      if (held.playing) cursor.pause()
      else if (!cursor.ended()) cursor.resume()
      else return
      setParked({ ...held, playing: !held.playing })
      return
    }
    if (video.paused) video.play().catch(() => undefined)
    else video.pause()
  }

  const setControlPressed = (pressed: boolean): void => {
    controlPressed.current = pressed
    show('controls')
  }

  const press = useRef<Press | null>(null)
  const openAllowed = useRef<boolean | null>(null)
  const openKeyboard = useRef(false)
  const settle = (state: Press): void => {
    if (state.timer != null) clearTimeout(state.timer)
    state.timer = null
  }
  const onGrant = (event: GestureResponderEvent): void => {
    const { locationX, locationY } = event.nativeEvent
    const state: Press = {
      x0: locationX,
      y0: locationY,
      zone: zoneAt(locationX, locationY, box, shownRef.current ? icons : null),
      timer: null,
      mode: 'pending'
    }
    if (!shownRef.current && !worksWhileHidden(state.zone)) {
      state.mode = 'dead'
      show('controls')
    }
    // Held still on fast forward: slow motion until the finger lifts.
    if (state.mode === 'pending' && state.zone === 'seekForward' && !seekWaits)
      state.timer = setTimeout(() => {
        state.timer = null
        if (press.current !== state || state.mode !== 'pending') return
        state.mode = 'held'
        crawl.start()
        setSlow(crawl.rate())
        show('controls')
      }, HOLD_MS)
    press.current = state
  }
  const onMove = (event: GestureResponderEvent): void => {
    const state = press.current
    if (state == null) return
    const { locationX, locationY } = event.nativeEvent
    const dx = locationX - state.x0
    const dy = locationY - state.y0
    if (state.mode === 'pending' && beyondSlop(dx, dy)) {
      settle(state)
      state.mode =
        state.zone === 'scrub' && Math.abs(dx) > Math.abs(dy) ? 'scrub' : 'dead'
    }
    if (state.mode !== 'scrub') return
    show('scrub')
    scrubTo(locationX, false)
  }
  const onEnd = (event: GestureResponderEvent | null): void => {
    const state = press.current
    press.current = null
    if (state == null) return
    settle(state)
    if (state.mode === 'held') {
      crawl.stop()
      setSlow(0)
    }
    if (state.mode === 'scrub') {
      show('scrub')
      if (event != null) scrubTo(event.nativeEvent.locationX)
      // Taken away mid-drag: the drag's last seek stands, as it is shown.
      else aimAt(aiming.current.at, false)
    }
    if (state.mode === 'pending' && event != null)
      run(state.zone, event.nativeEvent.locationX)
  }

  // A logo over the live pill's corner moves the pill just below it, or
  // above it when below would leave the picture (`livePillTop`).
  const logoTile = scoreboard?.picture ?? box
  const logo = sponsors?.logo
  const logoBox =
    logo == null || sponsors == null || !(logoTile.w > 0 && logoTile.h > 0)
      ? null
      : logoRect(logoTile, sponsors.overlay.logo.single, {
          width: logo.width,
          height: logo.height
        })
  const pillTop = livePillTop(
    width,
    logoTile,
    logoBox,
    livePillBox(theme),
    theme.rem(theme.spaceSmRem)
  )

  // The scrub line: on the game clock, the game window with the selected
  // angle's spans and the signed time from the game's start; off it, the
  // recording's own length and media time.
  const lineWindow: Window = onGame?.window ?? {
    fromMs: 0,
    toMs: Math.max(1, place.length * 1000)
  }
  const lineNow =
    onGame == null
      ? place.at * 1000
      : parked != null
        ? (cursor.at() ?? lineWindow.fromMs)
        : (onGame.mapping.wallAt(place.at) ?? lineWindow.fromMs)
  const shownAt = aimed ?? (onGame == null ? null : holdWall?.()) ?? lineNow
  const leftLabel =
    onGame == null ? clock(shownAt) : gameLabel(shownAt - onGame.zeroMs)
  const rightLabel =
    onGame == null
      ? clock(place.length * 1000)
      : gameLabel(onGame.window.toMs - onGame.zeroMs)
  const strips =
    onGame == null
      ? [
          {
            id: 'video',
            name: '',
            spans: [[0, place.length * 1000]] as Array<[number, number]>
          }
        ]
      : [{ id: onGame.angle.videoId, name: '', spans: onGame.angle.spans }]

  return (
    <View style={[styles.surface, { width, height }]}>
      <LivePillTop.Provider value={pillTop}>{children}</LivePillTop.Provider>
      {sponsors != null ? (
        <SponsorLogoOverlay
          logo={sponsors.logo}
          tile={logoTile}
          placement={sponsors.overlay.logo.single}
        />
      ) : null}
      {/* Over the picture and the logo, under the reel, the board and the
          scrub line, which stay usable above it: as a grid tile's. */}
      <ParkedNotice
        wordsEnd={wordsEnd}
        text={
          parked != null
            ? tileNotice({
                unavailable: false,
                unplaceable: false,
                parked: parked.reason,
                waiting: false
              })
            : null
        }
      />
      {active ? (
        <SponsorReel
          reels={reels ?? []}
          wallNow={wallNow}
          rect={reelSpace}
          muted={muted}
          paused={!(parked?.playing ?? playing)}
          game={
            gameId == null
              ? undefined
              : { id: gameId, leagueId: sponsors?.leagueId ?? null, live }
          }
        />
      ) : null}
      {scoreboard != null && active ? (
        <PictureScoreboard
          {...scoreboard}
          videoRef={videoRef}
          heldWall={heldWall}
          onTimeline={onTimeline}
          onPlaced={setBoard}
          reelPlaying={reelSpace != null}
        />
      ) : null}
      {/* Every press on the picture, and the mouse over it. */}
      {playable ? (
        <View
          testID="gameVideoZones"
          style={styles.layer}
          onStartShouldSetResponder={() => true}
          onResponderTerminationRequest={() =>
            press.current == null || press.current.mode === 'pending'
          }
          onResponderGrant={onGrant}
          onResponderMove={onMove}
          onResponderRelease={onEnd}
          onResponderTerminate={() => {
            onEnd(null)
          }}
          onPointerMove={event => {
            // A mouse with a button held is dragging: the press's, not a hover.
            if (
              event.nativeEvent.pointerType !== 'mouse' ||
              event.nativeEvent.buttons !== 0
            )
              return
            const { offsetX, offsetY } = event.nativeEvent
            show(
              zoneGroup(
                zoneAt(offsetX, offsetY, box, shownRef.current ? icons : null)
              )
            )
          }}
          onPointerLeave={() => {
            if (shownRef.current) show('controls')
          }}
        />
      ) : null}
      <ZoneIcons
        icons={icons}
        visible={playable && shown}
        playing={parked?.playing ?? playing}
        soundOff={muted}
        seekWaits={seekWaits}
        corner={onOpen != null ? 'fullscreen' : undefined}
      />
      {/* The scrub line follows the full-screen player's bar, with
          where the video is on the left and its length on the right. */}
      <DisabledFade
        disabled={seekWaits}
        pointerEvents="box-none"
        style={styles.scrubLine}
      >
        <View
          testID="gameVideoScrubLine"
          pointerEvents={playable && shown ? 'box-none' : 'none'}
          accessibilityElementsHidden={!shown}
          importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
          style={[bar.bar, { opacity: playable && shown ? 1 : 0 }]}
        >
          <Text testID="gameClockLabel" pointerEvents="none" style={bar.time}>
            {leftLabel}
          </Text>
          <View
            pointerEvents="none"
            style={styles.track}
            onLayout={event => {
              const { x, y, width: w, height: h } = event.nativeEvent.layout
              track.current = { x, y, w, h }
            }}
          >
            {/* The full-screen bar's strips: the card has one angle, so one
                row, where the grid draws one per camera, with a gap wherever
                the angle has no pictures. */}
            <TrackStrips take={lineWindow} atMs={shownAt} angles={strips} />
          </View>
          <Text pointerEvents="none" style={bar.time}>
            {rightLabel}
          </Text>
          {live ? (
            <JumpToPresent
              disabled={seekWaits}
              onPressStateChange={setControlPressed}
              visible={playable && shown}
              onPress={() => {
                const allowed = shownRef.current
                show('controls')
                if (!allowed) return
                const video = videoRef.current
                if (video == null) return
                const end = seekableEndOf(video)
                if (end == null || !Number.isFinite(end) || end <= 0) return
                const to = Math.max(video.currentTime, end)
                markSeek(video, 'jump_to_present')
                const game = onGameRef.current
                const line = game == null ? to * 1000 : game.mapping.wallAt(to)
                if (line == null) return
                aimAt(line, false)
                seeks.end(line)
              }}
            />
          ) : null}
        </View>
      </DisabledFade>
      {/* Top right, stepped left of the full-screen icon while it shows. */}
      <SlowMoBadge
        rate={slow}
        right={
          theme.rem(theme.spaceSmRem) +
          (shownRef.current && onOpen != null
            ? iconSize + theme.rem(theme.spaceXsRem)
            : 0)
        }
      />
      {onOpen != null ? (
        // The top-right square is its own button, so the way into full
        // screen is one a screen reader, a test or a finger finds by name.
        <Pressable
          testID="gameVideoOpen"
          accessibilityRole="button"
          accessibilityLabel={lstrings.game_video_open}
          // This is also the accessible way to reveal the hidden controls.
          tabIndex={0}
          onPressIn={event => {
            openAllowed.current = !playable || shownRef.current
            openKeyboard.current = pressInputOf(event) === 'keyboard'
            setControlPressed(openAllowed.current)
          }}
          onPressOut={() => {
            setControlPressed(false)
          }}
          onBlur={() => {
            if (!openKeyboard.current) return
            openKeyboard.current = false
            openAllowed.current = null
            setControlPressed(false)
          }}
          onPress={event => {
            const allowed =
              !playable ||
              pressMayAct(
                event,
                openAllowed.current,
                shownRef.current,
                openKeyboard.current
              )
            openAllowed.current = null
            openKeyboard.current = false
            show('controls')
            if (allowed) onOpen()
          }}
          style={[
            styles.corner,
            { left: (width * 3) / 4, width: width / 4, height: height / 4 }
          ]}
        />
      ) : null}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  surface: {
    position: 'relative',
    backgroundColor: '#000000',
    overflow: 'hidden',
    borderRadius: theme.rem(theme.radiusRem),
    // The highlights run under the picture while it is pegged, so it needs to
    // read as being above them rather than as a hole they vanish into.
    shadowColor: theme.shadowColor,
    shadowOpacity: 1,
    shadowRadius: theme.rem(0.75),
    shadowOffset: { width: 0, height: theme.rem(0.25) },
    elevation: elevationFor(theme.rem(0.75))
  },
  layer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 4
  },
  corner: {
    position: 'absolute',
    top: 0,
    zIndex: 6
  },
  // Across the bottom of the picture, as the bottom row is.
  scrubLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 5
  },
  track: {
    flex: 1,
    height: theme.rem(1.5)
  }
}))
