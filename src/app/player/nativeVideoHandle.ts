import type {
  OnBufferData,
  OnLoadData,
  OnPlaybackStateChangedData,
  OnProgressData,
  OnSeekData,
  OnVideoAspectRatioData,
  OnVideoErrorData,
  OnVideoTracksData,
  ReactVideoSource,
  VideoRef
} from 'react-native-video'

import {
  nextReadiness,
  NOTHING_LOADED,
  type Readiness,
  type ReadinessEvent
} from './nativeReadiness'
import {
  answersSeek,
  SEEK_TOLERANCE,
  shouldAdoptProgress,
  shouldResumeAfterSeek
} from './seekTracker'
import {
  HAVE_ENOUGH_DATA,
  type VideoEventName,
  type VideoHandle,
  type VideoListenerOptions
} from './videoHandle'

/**
 * `VideoHandle`, over a `react-native-video` player.
 *
 * The six modules that drive the picture read `currentTime` **synchronously**,
 * often in the same breath as writing it: `slowMotion` integrates
 * `currentTime - elapsed * 0.25` frame by frame, and `switchAngle` reads the
 * playhead at the instant of the swap to work out where the other camera was.
 * A `react-native-video` ref offers `seek()`, a `getCurrentPosition()` that
 * returns a promise, and an `onProgress` callback four times a second — and
 * nothing synchronous at all.
 *
 * So this is not a wrapper. It **owns** the playhead: a write goes into the
 * field and out to `seek()` in the same call, and the value the player reports
 * back is adopted only once every seek it has been given has landed. Reading
 * back a pre-seek position is not a small inaccuracy — it is a crawl that
 * stalls where it stands, and an angle change that arrives a quarter of a
 * second out.
 *
 * `rate`, `muted` and `paused` are props on the component rather than setters
 * on the player, so those go into `props` and the view is told to re-render.
 *
 * Between the player's reports the playhead is carried forward at the rate it
 * plays: `t = lastReport + (now − lastReportAt) · rate`, from the last report,
 * seek or change of pace. Four reports a second moved the scoreboard drawn
 * over the picture a quarter of a second late, and the grid measured its
 * angles against each other a quarter of a second apart; a browser's element
 * is read to the frame, and this is read as nearly so.
 */

/**
 * How long without a progress report before the seekable end the player last
 * reported counts as old (`seekableQuiet`): eight of its quarter-second
 * reports.
 */
export const SEEKABLE_QUIET_MS = 2000

/** What the component has to pass to the player. */
export interface NativeVideoProps {
  paused: boolean
  muted: boolean
  rate: number
  /** How loud, from 0 to 1; full when not given. */
  volume?: number
}

interface Listener {
  fn: () => void
  once: boolean
}

/**
 * The furthest the playhead is carried past the player's last report: four
 * of its reports. A player that has stopped reporting without saying it
 * stopped has most likely stalled, and the picture is not moving either; a
 * second is also short of what the scoreboard reads as a seek, so the step
 * back when the next report comes is never taken for one.
 */
export const MAX_INTERPOLATION_MS = 1000

/**
 * How soon after the player says it stopped a buffering report makes that
 * stop a stall. Android sends the two in the same batch, the buffering one
 * last.
 */
export const STALL_REPORT_MS = 1000

/**
 * How long before the app says it left the front a stop the player reported
 * was already the leaving: the two reach the handle in either order.
 */
export const LEAVE_REPORT_MS = 1000

/**
 * How long after the app is back what the player does by itself is still the
 * return's doing. Android starts the player by itself and then mounts the
 * pause that waited for the app, before or after the app says it is active.
 */
export const RETURN_REPORT_MS = 1000

/**
 * How much picture has to run on after a return before the place the viewer
 * left at is let go. AVPlayer can fail within a second of the return, having
 * first reported the end of the last playlist it read as where it is.
 */
export const RUN_ON_MS = 3000

/**
 * How long AVPlayer may play on after a return from the background without
 * having said that it has a picture to show. On a healthy return it says so
 * just before it says that it is playing.
 */
export const UNSEEN_MS = 1000

/**
 * How long a paused live picture may be back in front before AVPlayer says
 * that it has a picture to show. A healthy one said so within 1.3 s, and one
 * that failed had said that within 0.6 s; one that came back black said
 * neither, and a paused player reports no time to tell by.
 */
export const PAUSED_UNSEEN_MS = 2000

/**
 * How long the app has to have been out of sight before a paused picture is
 * waited for. Every black one measured followed 90 s away. On a quick return
 * AVPlayer's words about the leaving and about the return run together, and
 * the picture never went.
 */
export const PAUSED_AWAY_MS = 5000

/**
 * How far apart the audio route's loss and the player's stop it caused, or the
 * other screen's going that caused it, may be said, in either order.
 */
export const ROUTE_REPORT_MS = 1000

/** How far past what it could have played a report still carries on. */
const RUN_SLACK_SEC = 1

/**
 * A picture that was meant to be playing when an absence took it, and where.
 * With it the run of progress reports that says whether the player is still
 * at that place, or has reported itself somewhere else.
 */
interface AbsenceMark {
  /** The place it was left at; null until the source has first loaded. */
  leftOffSec: number | null
  /** The last report counted, or the last place written, and when. */
  lastSec: number
  lastAt: number
  /**
   * How far behind `lastSec` the next report may be and still carry on from
   * it: a playhead carried past the player's last word is ahead of the player.
   */
  aheadSec: number
  /** The run of reports carries on from `leftOffSec`, and moves it. */
  onPlace: boolean
  /** Where the picture run on since the return is counted from. */
  countedFromSec: number
}

/** A stop the player reported by itself, and the mark it cleared. */
interface PlayerStop {
  at: number
  mark: AbsenceMark | null
}

// React Native has `performance.now()`, but its types leave it out.
const monotonic = (globalThis as { performance?: { now: () => number } })
  .performance
const steadyNow = (): number => monotonic?.now() ?? Date.now()

export class NativeVideoHandle implements VideoHandle {
  /** Set by the view once the player exists. */
  private player: VideoRef | null = null
  private readonly listeners = new Map<VideoEventName, Listener[]>()
  private readonly onPropsChange: () => void
  /** A clock that only goes forwards, which the playhead is carried on. */
  private readonly clock: () => number
  /**
   * The time of day. An absence is measured by it: the other clock can stand
   * still while the phone sleeps.
   */
  private readonly wallClock: () => number

  /** The playhead as last reported, sought or fixed by a change of pace. */
  private time = 0
  /** When, on `clock`, `time` was true. */
  private timeAt = 0
  private length = Number.POSITIVE_INFINITY
  /** Changed only by `advance`. */
  private readiness: Readiness = NOTHING_LOADED
  private width = 0
  private height = 0
  /**
   * Where the last seek was sent to, until the player has caught up with it.
   *
   * A **target**, not a count, and that distinction is the whole of it.
   * ExoPlayer keeps one `isSeeking` boolean and coalesces: hand it ten seeks
   * in ten frames — which is exactly what a quarter-speed crawl does — and it
   * answers once. A counter would go up ten times and down once, stay
   * permanently positive, and the player's own position would never be
   * believed again for the life of the source; the playhead would freeze at
   * wherever the crawl left it, and every `?t=` written into the address from
   * then on would be wrong. A target has nothing to desynchronise: a newer
   * seek simply replaces an older one.
   */
  private pendingSeekTo: number | null = null
  /** This source has loaded, if only before a reload: it has had a place. */
  private hasLoaded = false
  /** It has played to its end, and stays ended until it is moved back. */
  private over = false
  /**
   * When that seek was sent, so a seek nobody ever acknowledges cannot wedge
   * the playhead for ever.
   *
   * ExoPlayer does not report a seek at all when it happens while paused *and*
   * buffering, which is precisely a seek on a stalled live stream.
   */
  private pendingSeekAt = 0

  props: NativeVideoProps = { paused: true, muted: false, rate: 1 }

  /** Handed to `attachHls.native.ts`, which decides what to do about it. */
  onError: ((error: OnVideoErrorData) => void) | null = null
  /**
   * It is back after the app's return and has shown nothing: told once a
   * return at most, with `currentTime` put back to where it came back.
   * `stands`: it was left paused, and stays so.
   */
  onUnseen: ((stands: boolean) => void) | null = null
  /** Which phone player this is, for the playback telemetry. */
  engine: 'avplayer' | 'exoplayer' = 'avplayer'
  /**
   * The error the player still stands on, until its stream is loaded again or
   * it says that it plays. A page that is covered lets go of its player, and
   * the app's return covers it before the player has said what became of it
   * meanwhile: whoever attaches next asks here, as nobody was listening.
   */
  standingError: OnVideoErrorData | null = null
  /** The player's last error, for the playback telemetry to bucket. */
  lastError: OnVideoErrorData | null = null
  /** Where the player's loaded footage ends, in seconds into the stream. */
  bufferedEnd: number | null = null
  /**
   * ExoPlayer's estimate of the line's throughput, in bits a second, from its
   * bandwidth meter: not the stream's bitrate.
   */
  bandwidthEstimate: number | null = null
  /**
   * The declared bitrate of the variant AVPlayer is playing, from its access
   * log's `indicatedBitrate`, which react-native-video reports through the
   * same bandwidth callback: the stream's bitrate, not the line's.
   */
  streamBitrate: number | null = null

  /** What is playing, kept so a stalled stream can be asked for again. */
  source: string | null = null

  /** The source as the view built it, buffer and live settings included. */
  sourceConfig: ReactVideoSource | null = null

  /**
   * The moment, in seconds, the current source was opened at
   * (`startPosition`), or null for its start. Set by the view with the
   * source, on Android.
   *
   * Until the first write to `currentTime` claims it, the playhead reads it
   * before the load, a load reported at 0 does not take the playhead back
   * there, and a first write to where the player already stands is answered
   * in place rather than sent as a seek that fills the buffer a second time.
   */
  opening: number | null = null

  /** The first write since the source opened has been made. */
  private openingClaimed = false

  /**
   * Whether the player stands at the opening as far as it has said: true
   * until its load reports where it is, then whether that report was the
   * opening. A load at 0 for a source opened at a moment is read as the
   * moment, but the first write still seeks, in case the player really is
   * at its start.
   */
  private loadedAtOpening = true

  /**
   * A first write answered in place before the load: the load that comes
   * next has to confirm it, or it is sent as a seek after all.
   */
  private answeredInPlace: number | null = null

  /**
   * The player ended while the opening was unclaimed, past the file's end,
   * and that end was not said. A player in that state may not report its end
   * again when it is sought to it, so a write to the end ends it here.
   */
  private endHeld = false

  /**
   * The player has reported a position past the opening while it was still
   * unclaimed: it has played on from there, so an end it reaches now is the
   * file's real end, said as any other, not an open past it held for a
   * restore that may never write.
   */
  private playedOnFromOpening = false

  /**
   * Whether `reload` has to clear the player's source before handing it the
   * same one again. Set by the view on Android.
   *
   * Android's player compares a new source with the one it holds and, when
   * they match, does nothing at all: a player that has failed stays failed,
   * with Play on its control bar, and the recovery in `attachHls.native.ts`
   * waits for a picture that never comes. Clearing first makes the second
   * source a new one. iOS loads whatever it is handed.
   */
  clearBeforeReload = false

  /**
   * Whether a loaded player's buffer-ready report is enough to play, picture
   * reported or not. Set by the view on Android, whose player can report its
   * first picture before its load and so leave a tile looking short for
   * good. AVPlayer says it is ready before it has a picture, so on iOS the
   * picture is still what is waited for.
   */
  readyOnBuffer = false

  /**
   * Seconds a tile that ran dry and was stopped by the grid still lacks when
   * its player says ready again (`refillSec` in `videoViewProps.ts`). Set by
   * the view on Android; 0 on iOS, whose player takes no start numbers.
   */
  refillSec = 0

  /**
   * The player has run out of picture and is waiting for more, from the
   * player's `onBuffer` until it says it has enough again.
   */
  private buffering = false
  actuallyPlaying = false
  private reportedPlaying = false

  /**
   * The player's last word that it had stopped playing, by itself, until
   * anything else happens: the buffering report that follows a stall.
   */
  private playerStop: PlayerStop | null = null

  /**
   * When the player last stopped by its own report, for as long as that stop
   * is why it is paused. Unlike `playerStop` it outlasts a buffering report.
   */
  private stoppedItselfAt: number | null = null

  // An absence is held in four things, and a return acts on them alone:
  //
  // - Where the app is: in front (`leftAt` null), inactive (`leftAt` set), or
  //   out of sight (`outOfSight` too).
  // - What the picture was doing. Meant to be playing, stalled or held for a
  //   reload included: `absence` marks it. Paused: `keepsPausedPlace`.
  // - AVPlayer's picture (`picture`): gone, back since it went, or unknown.
  // - The audio route: lost in sight (`routeLostAt`), a stop is a pause, unless
  //   it went with the other screen (`screenGoneAt`).
  //
  // What the return then does:
  //
  //   marked                    plays it, from its place
  //   marked, held for a load   leaves it to whoever holds it (`play`)
  //   paused                    leaves it, at its place
  //
  // and, on an iPhone's own card that was out of sight, with no picture back:
  //
  //   marked, and it stopped    `pictureDueSec`: loaded after 1 s of playing
  //   paused, away 5 s or more  `pausedUnseen`: loaded after 2 s, stays paused
  //
  // Both outlast Control Center and another absence, until there is a picture.

  /** When the app left the front; null while it is there. */
  private leftAt: number | null = null

  /** The app is in the background, not only inactive. */
  private outOfSight = false

  /** When the app last came back to the front. */
  private returnedAt: number | null = null

  /** The picture an absence took, until it plays on or is paused. */
  private absence: AbsenceMark | null = null

  /**
   * The app was left with this picture paused, or it was paused while the app
   * was away: until it plays, only a seek or a load moves it. A live AVPlayer
   * that fails on the return first reports the end of its last playlist, and
   * the reload would put the paused picture there.
   */
  private keepsPausedPlace = false

  /** The player last said it is somewhere else than that place. */
  private strayed = false

  /** The picture is on another screen (AirPlay), which plays on without us. */
  private onOtherScreen = false

  /**
   * The place the app came back at from the background, until AVPlayer says
   * that it has a picture to show. Sometimes it never does, on a live game
   * after a long absence: its time runs on over a black picture, it raises no
   * error, and only loading the stream again brings the picture back. A pause
   * or Control Center brings no picture either, so it stays due through both.
   */
  private pictureDueSec: number | null = null

  /**
   * The player has said that it stopped since the app left, as it did before
   * every black return measured. Back before iOS stops it, the picture never
   * went, and the player says nothing of it: there is none to wait for.
   */
  private stoppedSinceLeft = false

  /** Back from the background unstopped: due after all if the stop yet comes. */
  private pictureDueIfStopped = false

  /** A picture that came back paused has yet to be seen. */
  private pausedUnseen = false

  /** The wait for it, while the app is in front. */
  private pausedWait: ReturnType<typeof setTimeout> | undefined

  /** When the app last went out of sight, by `wallClock`. */
  private hiddenAt = 0

  /**
   * AVPlayer's picture: `gone` by its own word, `back` by its word after that,
   * or null, not known since the app left. One that is back is there however
   * long ago it said so.
   */
  private picture: 'gone' | 'back' | null = null

  /**
   * When AVPlayer last said it had a picture, by `wallClock`, unless it has
   * since said that the picture went, or the app has left. Without a word that
   * the picture had gone, only its age tells the return's from the leaving's.
   */
  private readyAt: number | null = null

  /** When and where it was first seen playing with its picture still due. */
  private unseen: { at: number; sec: number } | null = null

  /**
   * Paused only until a load that waits for it has a picture to play: meant to
   * be playing, for an absence.
   */
  private heldForPicture = false

  /** When the audio route was lost, the picture in sight. */
  private routeLostAt: number | null = null

  /** When the other screen last went. */
  private screenGoneAt: number | null = null

  /** When the player last said that it stopped, whatever became of it. */
  private saidStoppedAt: number | null = null

  /**
   * Whether the app's return plays a picture its absence stopped. Set by the
   * view: false for a grid's tile, which the grid starts with the others.
   */
  playsOnReturn = true

  /**
   * The player has reported an error and shown no picture since.
   *
   * Media3 that fails a source — a server answering 502 for the seconds a
   * restart takes — reports the error and then "not playing". Read as a
   * pause, that told the game page the viewer had paused, and the recovery,
   * which resumes only what the viewer wants playing, left a reloaded picture
   * standing on Play for good. Measured on a Pixel with a minute buffered.
   */
  private failed = false

  /**
   * Where the footage the player could seek to ends: for a live game, its
   * newest moment. From the player's progress reports; null until one says.
   */
  private seekableTo: number | null = null

  /** When `seekableTo` was last reported, by `clock`. */
  private seekableAt = 0

  constructor(
    onPropsChange: () => void,
    clock: () => number = steadyNow,
    wallClock: () => number = Date.now
  ) {
    this.onPropsChange = onPropsChange
    this.clock = clock
    this.wallClock = wallClock
  }

  attach(player: VideoRef | null): void {
    this.player = player
    // A remount is a new player with none of the old one's state, and
    // inheriting a stale position or a stale `readyState` would let a seek be
    // issued against a player that has not loaded anything.
    if (player == null) {
      this.settlePaused()
      this.onOtherScreen = false
      this.reset()
    }
  }

  // ---- leaving the app and coming back --------------------------------

  /**
   * An absence took this picture while it was meant to be playing, and it has
   * neither played on since nor been paused.
   */
  get interrupted(): boolean {
    return this.absence != null
  }

  /**
   * The place the absence took it at. Not `currentTime`: a live AVPlayer that
   * fails on the return first reports the end of its last playlist. Null with
   * no absence, and for a picture left before it had loaded.
   */
  get leftOffSec(): number | null {
    return this.absence?.leftOffSec ?? null
  }

  /** The place a picture paused around an absence keeps, while it is paused. */
  get pausedPlaceSec(): number | null {
    return this.keepsPausedPlace && this.props.paused ? this.currentTime : null
  }

  /**
   * The picture is playing on another screen (AirPlay, iOS only). It plays on
   * there while the app is away, so an absence takes nothing from it and a
   * stop is a pause made there. If the screen goes while the app is away, it
   * is the screen that went, not the wish to watch.
   */
  get external(): boolean {
    return this.onOtherScreen
  }

  set external(value: boolean) {
    if (this.onOtherScreen === value) return
    this.onOtherScreen = value
    this.expectPicture(null)
    if (value) return
    this.screenGoneAt = this.clock()
    if (this.leftAt != null) this.markIfPlaying()
  }

  /**
   * The app left the front: `background` when it is out of sight, not only
   * inactive (Control Center). iOS says inactive first, then background.
   */
  appLeft(background: boolean): void {
    // One still due is due again after this absence: the player has yet to
    // play since its last stop, so it may have no other to report.
    if (this.leftAt == null) {
      this.stoppedSinceLeft =
        this.stoppedByLeaving() || this.pictureDueSec != null
      this.forgetReady()
    }
    this.leftAt ??= this.clock()
    this.stopPictureWait()
    if (background && !this.outOfSight) {
      this.outOfSight = true
      this.forgetReady()
      this.routeLostAt = null
      this.hiddenAt = this.wallClock()
    }
    if (this.onOtherScreen) return
    this.markIfPlaying()
    if (this.props.paused && !this.interrupted) this.keepPausedPlace()
  }

  /** Paused here: where it stands is its place, once it has loaded. */
  private keepPausedPlace(): void {
    this.keepsPausedPlace = this.hasLoaded
  }

  /** The place is kept no longer: the player's word is taken again. */
  private letPlaceGo(): void {
    this.keepsPausedPlace = false
    this.strayed = false
  }

  /** The playhead is further from `sec` than a report corrects it by. */
  private jumpsFrom(sec: number): boolean {
    return Math.abs(sec - this.time) > RUN_SLACK_SEC
  }

  /** A report from somewhere else than the place a paused picture keeps. */
  private jumpsWhilePaused(sec: number): boolean {
    return (
      this.keepsPausedPlace &&
      this.props.paused &&
      !this.onOtherScreen &&
      this.pendingSeekTo == null &&
      this.jumpsFrom(sec)
    )
  }

  /** The app is back in front: a picture its absence stopped plays on. */
  appReturned(): void {
    if (this.leftAt == null) return
    this.leftAt = null
    // Only AVPlayer comes back black, and a grid owns its tiles.
    if (
      this.engine === 'avplayer' &&
      this.playsOnReturn &&
      !this.onOtherScreen
    ) {
      if (this.outOfSight) this.judgePicture()
      this.waitForPausedPicture()
    }
    this.outOfSight = false
    this.returnedAt = this.clock()
    // Nothing played while it was stopped, however long that was.
    if (this.absence != null) this.absence.lastAt = this.clock()
    this.restartRunOn()
    // One held for a load that is still opening has nothing to play yet:
    // whoever holds it plays it once it has.
    const opening = this.heldForPicture && !this.failed
    if (this.playsOnReturn && this.interrupted && this.paused && !opening)
      this.play().catch(() => undefined)
    // The system can have stopped a player whose stop never became a pause
    // (it was buffering, or mid-seek), and one whose `paused` prop went true
    // and false within one render was never told. One playing is unchanged.
    if (this.saysPlaying()) this.player?.resume()
  }

  /** A picture is due from `sec` on, or, for null, none is any more. */
  private expectPicture(sec: number | null): void {
    this.stopPictureWait()
    this.pausedUnseen = false
    this.pictureDueSec = sec
  }

  /** Nothing is waited for now; a picture that is due stays due. */
  private stopPictureWait(): void {
    this.stopPausedWait()
    this.pictureDueIfStopped = false
    this.unseen = null
  }

  /** What AVPlayer had said of a picture was said before the app left. */
  private forgetReady(): void {
    this.readyAt = null
    if (this.picture === 'back') this.picture = null
  }

  /** The return has its picture: AVPlayer can say so before the app is told. */
  private readyForReturn(): boolean {
    return (
      this.picture === 'back' ||
      (this.readyAt != null &&
        this.wallClock() - this.readyAt <= RETURN_REPORT_MS)
    )
  }

  /**
   * Back from out of sight: is a picture due? One still due from before stays
   * so. A time of day set back makes no paused one due.
   */
  private judgePicture(): void {
    if (this.readyForReturn()) this.expectPicture(null)
    else if (this.paused && !this.interrupted) {
      if (this.wallClock() - this.hiddenAt >= PAUSED_AWAY_MS)
        this.pausedUnseen = true
    } else if (this.stoppedSinceLeft) this.expectPictureHere()
    else this.pictureDueIfStopped = true
  }

  /**
   * In front, with a paused picture yet to be seen: a paused player reports
   * nothing as time goes by, so the wait is a timer. A load still opening is
   * no black picture.
   */
  private waitForPausedPicture(): void {
    if (!this.pausedUnseen || !this.readiness.loaded || this.failed) return
    if (this.onUnseen == null) return
    this.pausedWait = setTimeout(() => {
      this.settlePaused()
      if (this.props.paused) this.onUnseen?.(true)
    }, PAUSED_UNSEEN_MS)
  }

  private stopPausedWait(): void {
    if (this.pausedWait != null) clearTimeout(this.pausedWait)
    this.pausedWait = undefined
  }

  /** A paused picture is waited for no more. */
  private settlePaused(): void {
    this.stopPausedWait()
    this.pausedUnseen = false
  }

  /** A progress report at `sec`: is it playing on with its picture still due? */
  private watchForPicture(sec: number): void {
    const place = this.pictureDueSec
    if (place == null || this.leftAt != null) return
    if (!this.reportedPlaying || this.buffering || !this.saysPlaying()) {
      this.unseen = null
      return
    }
    const now = this.clock()
    this.unseen ??= { at: now, sec }
    if (now - this.unseen.at < UNSEEN_MS || sec <= this.unseen.sec) return
    this.expectPicture(null)
    if (this.onUnseen == null) return
    // Nobody saw what it has played since, so any load puts it back here.
    this.time = place
    this.timeAt = now
    this.placeMark(this.absence, place)
    this.onUnseen(false)
  }

  /** Meant to be playing, and able to. */
  private saysPlaying(): boolean {
    return !this.props.paused && !this.failed && !this.over
  }

  /** Whether a start now would play where nobody sees it. */
  private heldOutOfSight(): boolean {
    return this.outOfSight && !this.onOtherScreen
  }

  /** What the player does by itself now is the absence's or return's doing. */
  private aroundAbsence(): boolean {
    return (this.leftAt != null && !this.onOtherScreen) || this.justReturned()
  }

  /** Back so lately that a stop is the leaving's, or the return's. */
  private justReturned(): boolean {
    return (
      !this.onOtherScreen &&
      this.leftAt == null &&
      this.returnedAt != null &&
      this.clock() - this.returnedAt <= RETURN_REPORT_MS
    )
  }

  /** The player stopped by itself so lately that the leaving did it. */
  private stoppedByLeaving(): boolean {
    return (
      this.stoppedItselfAt != null &&
      this.clock() - this.stoppedItselfAt <= LEAVE_REPORT_MS
    )
  }

  /** The player says it stopped: the leaving's doing, or said just after it. */
  private noteStop(): void {
    if (this.leftAt != null) this.stoppedSinceLeft = true
    else if (this.pictureDueIfStopped && this.justReturned())
      this.expectPictureHere()
  }

  /** A picture is due from the place the absence took it at. */
  private expectPictureHere(): void {
    this.expectPicture(this.leftOffSec ?? this.currentTime)
  }

  /**
   * Marks a picture that is playing, was until the leaving stopped it, or
   * will be once its load has a picture.
   */
  private markIfPlaying(): void {
    if (this.saysPlaying() || this.heldForPicture || this.stoppedByLeaving())
      this.markInterrupted()
  }

  /** Marks the picture as taken where it stands, unless it is marked. */
  private markInterrupted(): void {
    if (this.absence != null) return
    const at = this.currentTime
    this.absence = {
      leftOffSec: this.hasLoaded ? at : null,
      lastSec: at,
      lastAt: this.clock(),
      aheadSec: (MAX_INTERPOLATION_MS / 1000) * this.props.rate,
      onPlace: true,
      countedFromSec: at
    }
  }

  /** Puts a mark's place at `sec`, and starts its run of reports there. */
  private placeMark(mark: AbsenceMark | null | undefined, sec: number): void {
    if (mark == null) return
    mark.leftOffSec = sec
    mark.lastSec = sec
    mark.lastAt = this.clock()
    mark.aheadSec = 0
    mark.onPlace = true
    mark.countedFromSec = sec
  }

  /** The picture run on since the return is counted afresh from here. */
  private restartRunOn(): void {
    if (this.absence != null) this.absence.countedFromSec = this.absence.lastSec
  }

  /**
   * An adopted progress report, for the mark: one that carries on from the
   * place takes it along, one from somewhere else leaves it alone, and once
   * the picture has run on by `RUN_ON_MS` in front the mark is let go.
   */
  private followPlace(sec: number): void {
    const mark = this.absence
    if (mark?.leftOffSec == null) return
    const now = this.clock()
    // Only time the player says it was playing, and in sight, counts.
    const playedSec =
      this.reportedPlaying && !this.outOfSight
        ? (Math.max(0, now - mark.lastAt) / 1000) * this.props.rate
        : 0
    const moved = sec - mark.lastSec
    const carriesOn =
      moved <= playedSec + RUN_SLACK_SEC &&
      moved >= -2 * SEEK_TOLERANCE - mark.aheadSec
    if (!carriesOn) mark.onPlace = false
    else if (mark.onPlace) mark.leftOffSec = sec
    mark.lastSec = sec
    mark.lastAt = now
    mark.aheadSec = 0
    mark.countedFromSec = Math.min(mark.countedFromSec, sec)
    if (!carriesOn || this.leftAt != null || !this.saysPlaying()) {
      mark.countedFromSec = sec
    } else if ((sec - mark.countedFromSec) * 1000 >= RUN_ON_MS) {
      this.absence = null
    }
  }

  /** The picture is paused, ended or gone: nothing is left to play on. */
  private forgetAbsence(): void {
    this.pictureDueIfStopped = false
    this.unseen = null
    this.absence = null
    this.stoppedItselfAt = null
    this.playerStop = null
  }

  // ---- the shape the shared modules use -------------------------------

  get currentTime(): number {
    return this.time + this.carried()
  }

  set currentTime(seconds: number) {
    const next = Number.isFinite(seconds) ? Math.max(0, seconds) : 0
    const opening = this.unclaimedOpening()
    const standing = this.currentTime
    const endHeld = this.endHeld
    this.openingClaimed = true
    this.answeredInPlace = null
    this.endHeld = false
    this.time = next
    this.timeAt = this.clock()
    this.strayed = false
    this.settlePaused()
    if (this.pictureDueSec != null) this.expectPicture(next)
    // Where it is put is the place now. Before the first load there is none.
    if (this.hasLoaded) {
      this.placeMark(this.absence, next)
      this.placeMark(this.playerStop?.mark, next)
    }
    if (next < this.length - 0.5) this.over = false
    // The restore after an open at the moment asks for where the player
    // already stands: answered as a browser's element answers a seek to
    // where it is, without a seek that would fill the buffer again. Only
    // while it still stands there: a player that has played on since, or
    // whose load put it somewhere else, is sought as any other.
    if (
      opening != null &&
      this.loadedAtOpening &&
      Math.abs(next - opening) <= SEEK_TOLERANCE &&
      Math.abs(next - standing) <= SEEK_TOLERANCE
    ) {
      if (!this.readiness.loaded) this.answeredInPlace = next
      this.pendingSeekTo = null
      this.emit('seeking')
      this.emit('seeked')
      return
    }
    // Already at the file's end, from an end that was held: ended as a
    // browser's element would end there, since the player may not say so.
    // Ended after the writer's own code has run, as the player's end arrives
    // after a seek: a restore that writes the moment and then plays is left
    // ended and paused, not playing on a frame that will never move.
    if (endHeld && Number.isFinite(this.length) && next >= this.length - 0.5) {
      this.time = this.length
      this.pendingSeekTo = null
      this.emit('seeking')
      this.emit('seeked')
      const source = this.source
      queueMicrotask(() => {
        // Only if nothing since has moved it off that end or opened anew.
        if (
          this.source !== source ||
          this.over ||
          this.pendingSeekTo != null ||
          this.time !== this.length
        ) {
          return
        }
        this.finish()
      })
      return
    }
    this.pendingSeekTo = next
    this.pendingSeekAt = Date.now()
    this.actuallyPlaying = false
    this.emit('seeking')
    this.player?.seek(next, SEEK_TOLERANCE)
  }

  get duration(): number {
    return this.length
  }

  /**
   * Paused, or failed: a player that has given up is not playing, and a tap
   * on its picture should play it — which is what has it loaded again — not
   * pause it. Only a pause is ever *said*, though: a failure sends no
   * `pause`, so nobody takes it for the viewer's.
   */
  get paused(): boolean {
    return this.props.paused || this.failed
  }

  /** What a browser's element calls `ended`: it played to the end. */
  get ended(): boolean {
    return this.over
  }

  get muted(): boolean {
    return this.props.muted
  }

  set muted(value: boolean) {
    if (this.props.muted === value) return
    this.props = { ...this.props, muted: value }
    this.onPropsChange()
  }

  /** How loud the player is, 0 to 1: a prop, so the view re-renders. */
  get volume(): number {
    return this.props.volume ?? 1
  }

  set volume(value: number) {
    const next = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 1))
    if (this.volume === next) return
    this.props = { ...this.props, volume: next }
    this.onPropsChange()
  }

  get playbackRate(): number {
    return this.props.rate
  }

  set playbackRate(value: number) {
    if (this.props.rate === value) return
    this.rebase()
    this.props = { ...this.props, rate: value }
    this.onPropsChange()
    this.emit('ratechange')
  }

  /** A seek has been asked for and the player has not yet said it landed. */
  get seeking(): boolean {
    return this.pendingSeekTo != null
  }

  get readyState(): number {
    return this.readiness.state
  }

  get videoWidth(): number {
    return this.width
  }

  get videoHeight(): number {
    return this.height
  }

  async play(): Promise<void> {
    // Nothing starts out of sight, whoever asks: the return plays it.
    if (this.heldOutOfSight()) {
      this.markInterrupted()
      // Its load has a picture. Held by the absence now, as after a stop out
      // of sight, which was said as a pause too.
      if (this.heldForPicture) {
        this.heldForPicture = false
        this.emit('pause')
      }
      return
    }
    this.settlePaused()
    this.playerStop = null
    this.stoppedItselfAt = null
    const { strayed } = this
    this.letPlaceGo()
    if (!this.props.paused) {
      // A failed player was never told to pause, and a press of Play — or a
      // highlight's, or a tap on its picture — is what has it loaded again:
      // said, so the recovery hears it.
      if (this.failed) this.emit('play')
      return
    }
    this.rebase()
    // The player stands elsewhere without having failed: nothing loads it
    // again, so it is sent back to the place it plays on from.
    if (strayed && !this.failed) this.currentTime = this.time
    this.props = { ...this.props, paused: false }
    this.heldForPicture = false
    this.onPropsChange()
    // `play` is emitted here rather than waiting for the player to say so,
    // because `attachHls` records what the viewer asked for at the moment they
    // asked, and a recovery that arrives first would otherwise read the answer
    // as "they wanted it paused".
    this.emit('play')
  }

  pause(): void {
    this.actuallyPlaying = false
    this.reportedPlaying = false
    // Before the early return: a pause asked for while the player has already
    // stopped is one all the same, and the return leaves it paused.
    const mark = this.absence
    this.forgetAbsence()
    // Away, or back with the absence not yet played out: a player about to
    // fail has reported, or may yet report, somewhere else.
    if ((mark != null || this.leftAt != null) && !this.onOtherScreen) {
      this.rebase()
      this.keepPausedPlace()
      const place = mark?.leftOffSec
      if (place != null && mark?.onPlace === false && this.jumpsFrom(place)) {
        this.time = place
        this.strayed = true
      }
    }
    if (this.props.paused) {
      // Nobody was told of that hold, so this pause has yet to be heard.
      if (this.heldForPicture) this.emit('pause')
      this.heldForPicture = false
      return
    }
    this.rebase()
    this.props = { ...this.props, paused: true }
    this.onPropsChange()
    this.emit('pause')
  }

  addEventListener(
    type: VideoEventName,
    fn: () => void,
    options?: VideoListenerOptions
  ): void {
    const held = this.listeners.get(type) ?? []
    held.push({ fn, once: options?.once === true })
    this.listeners.set(type, held)
  }

  removeEventListener(type: VideoEventName, fn: () => void): void {
    const held = this.listeners.get(type)
    if (held == null) return
    const index = held.findIndex(entry => entry.fn === fn)
    if (index >= 0) held.splice(index, 1)
  }

  /**
   * Accepted, and ignored.
   *
   * AVPlayer's default time-pitch algorithm already keeps speech at its own
   * pitch when it slows down, and ExoPlayer has no equivalent to offer.
   */
  preservesPitch = true
  webkitPreservesPitch = true

  // ---- what the view feeds in -----------------------------------------

  /**
   * Android's player has started opening an item: on its own (back from the
   * background, or retrying) as well as when handed a source. What the last
   * item had no longer counts, and its first picture and buffer-ready report
   * come next, ahead of its load. A source the player judges the same as the
   * one it holds opens nothing and says nothing, and changes nothing here.
   */
  handleLoadStart = (): void => {
    this.settlePaused()
    this.advance('loadStart')
  }

  handleLoad = (data: OnLoadData): void => {
    // A live stream has no length, and ExoPlayer says so with a **zero** — not
    // a `NaN`, which is what a browser gives and what every caller checks for
    // with `Number.isFinite`. Left as nought, `zones.seekBy` clamps every seek
    // to the range `[0, 0]`, so tapping ten-seconds-forward during a live game
    // sends the picture to the top of the stream.
    const length = data.duration > 0 ? data.duration : Number.POSITIVE_INFINITY
    const lengthChanged = length !== this.length
    this.length = length
    this.width = data.naturalSize.width
    this.height = data.naturalSize.height
    // The first load never lowers: ExoPlayer draws its first frame, and
    // says so, before it reports the load, and knocking that picture back to
    // "metadata only" left every tile of a phone's grid short for good — the
    // grid waits for `HAVE_ENOUGH_DATA` before it plays, so it held them
    // frozen on their first frame until somebody scrubbed.
    this.advance('load')
    // A fresh source starts where it says it does, and a seek aimed at the
    // *previous* one will never be answered now. One opened at a moment and
    // reported at 0 has not gone back to the start: the report is early.
    //
    // Not so on a paused picture that keeps its place: AVPlayer is sent a seek
    // that waited for the load just before it reports it, still where it
    // opened. Where that seek goes is the place now.
    const sought = this.pausedPlaceSec != null ? this.pendingSeekTo : null
    this.pendingSeekTo = null
    const opening = this.unclaimedOpening()
    this.loadedAtOpening =
      opening != null && Math.abs(data.currentTime - opening) <= SEEK_TOLERANCE
    this.time =
      opening != null && data.currentTime < SEEK_TOLERANCE
        ? opening
        : (sought ?? data.currentTime)
    this.timeAt = this.clock()
    // Until it reports itself there, a play sends it.
    this.strayed = sought != null && this.jumpsFrom(data.currentTime)
    if (!this.hasLoaded) {
      // A picture left while it was opening was left where it opens.
      this.hasLoaded = true
      this.placeMark(this.absence, this.time)
      this.placeMark(this.playerStop?.mark, this.time)
    }
    this.emit('loadedmetadata')
    if (lengthChanged) this.emit('durationchange')
    // A write answered in place before this load, which puts the player
    // somewhere else: sent now, as it would have been. Kept through the
    // events above so that a listener's own write, which clears it, wins: a
    // restore or a `?t=` jump made on the load is where the player goes.
    const inPlace = this.answeredInPlace
    this.answeredInPlace = null
    if (
      inPlace != null &&
      Math.abs(data.currentTime - inPlace) > SEEK_TOLERANCE
    ) {
      this.currentTime = inPlace
    }
  }

  /** The newest moment the player could seek to, or null while unknown. */
  get liveEdge(): number | null {
    return this.seekableTo
  }

  /** The same, by the name `seekableEndOf` reads on every platform. */
  get seekableEnd(): number | null {
    return this.seekableTo
  }

  /**
   * Whether the player has stopped reporting how far it could seek, so that
   * `seekableEnd` says only where its footage had reached, not where it is.
   *
   * AVPlayer reports progress only while its time moves: a paused or stalled
   * iPhone tile says nothing, however far its live playlist grows. A camera
   * the grid paused to wait for its footage then never heard that the
   * footage had come, and waited for good. Android reports while paused.
   */
  get seekableQuiet(): boolean {
    return (
      this.seekableTo != null &&
      this.clock() - this.seekableAt > SEEKABLE_QUIET_MS
    )
  }

  handleProgress = (data: OnProgressData): void => {
    if (Number.isFinite(data.playableDuration))
      this.bufferedEnd = data.playableDuration
    // AVPlayer reports the length of its seekable range, which for a game's
    // playlist starts at its first segment and so ends at the newest one.
    if (Number.isFinite(data.seekableDuration) && data.seekableDuration > 0) {
      this.seekableTo = data.seekableDuration
      this.seekableAt = this.clock()
      // A live game's playlist grows. AVPlayer gives its length once, on
      // load, and a browser's grows with it: held at that first length, a
      // tile played up to it and the grid took it for the end of the footage
      // and waited there for good. A recording never reaches past its length.
      if (Number.isFinite(this.length) && data.seekableDuration > this.length) {
        this.length = data.seekableDuration
        this.emit('durationchange')
      }
    }
    const opening = this.unclaimedOpening()
    if (opening != null && data.currentTime > opening + SEEK_TOLERANCE)
      this.playedOnFromOpening = true
    const adopt = shouldAdoptProgress({
      target: this.pendingSeekTo,
      reported: data.currentTime,
      sentAt: this.pendingSeekAt,
      now: Date.now()
    })
    if (adopt && this.jumpsWhilePaused(data.currentTime)) {
      this.strayed = true
    } else if (adopt) {
      this.strayed = false
      this.pendingSeekTo = null
      this.time = data.currentTime
      this.timeAt = this.clock()
      this.followPlace(data.currentTime)
      // Android can report playing while isSeeking remains true, then acknowledge
      // the seek through progress without another playback-state callback.
      if (
        this.reportedPlaying &&
        !this.props.paused &&
        !this.buffering &&
        !this.actuallyPlaying
      ) {
        this.actuallyPlaying = true
        this.emit('playing')
      }
    }
    this.emit('progress')
    this.emit('timeupdate')
    this.watchForPicture(data.currentTime)
  }

  handleSeek = (data: OnSeekData): void => {
    if (answersSeek(this.pendingSeekTo, data.seekTime)) {
      // Held where it was sent while the player got there, and carried on
      // from there now that it has.
      this.pendingSeekTo = null
      this.timeAt = this.clock()
      this.emit('seeked')
    }
    if (
      shouldResumeAfterSeek({ wantsPaused: this.props.paused }) &&
      !this.heldOutOfSight()
    ) {
      this.player?.resume()
    }
  }

  handlePlaybackState = (data: OnPlaybackStateChangedData): void => {
    if (data.isPlaying) {
      if (!this.reportedPlaying && this.absence != null)
        this.absence.lastAt = this.clock()
    } else {
      this.restartRunOn()
    }
    this.reportedPlaying = data.isPlaying
    // In mid-seek too: iOS says so only of a player that stands still.
    if (!data.isPlaying) {
      this.noteStop()
      this.saidStoppedAt = this.clock()
      if (this.lately(this.routeLostAt)) {
        this.pause()
        return
      }
    }
    // Android starts its player by itself on the way back, whatever it was
    // told while the app was away. Nobody asked for that.
    if (data.isPlaying && this.props.paused && this.aroundAbsence()) {
      this.actuallyPlaying = false
      this.player?.pause()
      return
    }
    // And then mounts the pause that waited for the app, or iOS says late
    // that it had stopped: not a pause anybody asked for either.
    if (
      !data.isPlaying &&
      !data.isSeeking &&
      this.saysPlaying() &&
      this.justReturned()
    ) {
      this.actuallyPlaying = false
      this.player?.resume()
      return
    }
    this.actuallyPlaying = data.isPlaying && !data.isSeeking
    this.emit(
      data.isSeeking ? 'seeking' : data.isPlaying ? 'playing' : 'waiting'
    )
    // A seek is never information about intent. ExoPlayer reports
    // `isPlaying: false, isSeeking: true` while it works, and reading that as
    // "not playing" would flip a **paused** player to playing the moment
    // somebody tapped a seek square — and `attachHls` would record that as the
    // viewer asking for playback, and put it back after the next stumble.
    if (data.isSeeking) return
    // Otherwise only when the player disagrees with what it was told — a
    // stall, an end, an interruption. When it agrees, the event was already
    // emitted by `play` or `pause`, and emitting it twice makes `attachHls`
    // believe a viewer paused something they did not.
    const paused = !data.isPlaying
    // Playing is a picture again, whatever came before it.
    if (!paused) {
      this.failed = false
      this.standingError = null
    }
    if (paused === this.props.paused) return
    // A player that has run dry is waiting, not paused, as a browser's
    // element is. Android says "not playing" for both, and taking a stall for
    // a pause handed `paused` back to the player, which then stayed stopped
    // when the picture came again: a live viewer at the end of what had been
    // written, while the phone filming it was away, was left on Play for good.
    // Kept playing, the player carries on by itself once there is more.
    // Android reports "not playing" before it reports buffering, so a stop
    // is taken for a pause here and given back by `handleBuffer` when the
    // buffering report follows it; one that comes after is ignored here.
    if (paused && this.buffering) return
    // Nor is a player that has failed paused: the recovery reloads it, and
    // plays it again if the viewer still wants it playing.
    if (paused && this.failed) return
    this.rebase()
    this.props = { ...this.props, paused }
    this.onPropsChange()
    this.stoppedItselfAt = paused ? this.clock() : null
    const { strayed } = this
    this.letPlaceGo()
    if (strayed) this.currentTime = this.time
    this.playerStop = null
    if (paused) {
      this.playerStop = { at: this.clock(), mark: null }
      // In front, or on another screen, it is a pause like any other, and the
      // next return leaves it paused.
      // The mark goes with it, but is kept with the stop, in case that turns
      // out to be a stall or a failure.
      if (this.leftAt == null || this.onOtherScreen) {
        this.playerStop.mark = this.absence
        this.absence = null
      }
    }
    this.emit(paused ? 'pause' : 'play')
  }

  /**
   * The player has a picture, or, with a false `isReadyForDisplay`, no longer
   * has one: AVPlayer says both. Android, and an iPhone build without the
   * app's patch, give no value, which counts as a picture.
   */
  handleReadyForDisplay = (data?: { isReadyForDisplay?: boolean }): void => {
    if (data?.isReadyForDisplay === false) {
      this.picture = 'gone'
      this.readyAt = null
      return
    }
    if (this.picture === 'gone') this.picture = 'back'
    this.readyAt = this.wallClock()
    // Out of sight it can be about the leaving: the return judges it.
    if (!this.outOfSight) this.expectPicture(null)
    this.rebase()
    this.failed = false
    this.advance('picture')
    this.emit('canplay')
    this.emit('loadeddata')
  }

  /**
   * The audio route went, as when headphones are unplugged or disconnected:
   * iOS stops the player for it. With the picture in sight that stop is a
   * pause, as the viewer's own is: whichever of the two is said first, stalled
   * or not, and though the return has just played it on. Music started from
   * Control Center takes no route away, so the game plays on after it. Nor is
   * a route lost as the other screen goes a pause: it is that screen's, and iOS
   * can say either first.
   */
  handleAudioBecomingNoisy = (): void => {
    if (this.engine !== 'avplayer' || this.outOfSight || this.onOtherScreen)
      return
    if (this.lately(this.screenGoneAt)) return
    this.routeLostAt = this.clock()
    if (this.lately(this.saidStoppedAt)) this.pause()
  }

  /** So lately that it and what is said now are one and the same event. */
  private lately(at: number | null): boolean {
    return at != null && this.clock() - at <= ROUTE_REPORT_MS
  }

  /**
   * The player has run short, or has enough again.
   *
   * What a browser says with `readyState`, which on a phone otherwise reached
   * `HAVE_ENOUGH_DATA` with the first picture and stayed there: a tile that
   * had run dry looked as healthy as one with a minute in hand, so the grid
   * kept nudging it instead of waiting for it. Buffering takes it back to a
   * picture with nothing behind it; ready puts it back. A player still
   * opening its source has no picture yet, and stays where it is.
   *
   * Android's player says ready only once it holds what it was told to start
   * with: `bufferForPlaybackMs` at its first open and after a seek, and
   * `bufferForPlaybackAfterRebufferMs` after it ran out while still told to
   * play. A pause or a play forgets the running out, so a tile the grid
   * stopped is judged on the first again and the grid waits out the rest
   * (`refillSec`). AVPlayer says it when it judges playback likely to keep
   * up. On Android it is enough to play once the source has loaded, picture
   * reported or not (`readyOnBuffer`).
   */
  handleBuffer = (data: OnBufferData): void => {
    this.rebase()
    this.buffering = data.isBuffering
    if (data.isBuffering) {
      this.actuallyPlaying = false
      this.emit('waiting')
    }
    const stop = this.playerStop
    this.playerStop = null
    if (data.isBuffering) {
      this.advance('bufferStart')
      // The player's "not playing" just before this was the stall, not a
      // pause: it is still meant to be playing, and plays on by itself.
      this.giveBack(stop)
      return
    }
    const before = this.readiness.state
    this.advance('bufferEnd')
    if (this.readiness.state !== before) this.emit('canplay')
  }

  /**
   * Takes back a stop that was a stall or a failure, not a pause: the handle
   * says playing again, and the mark that stop cleared is as it was, its
   * place too, before anybody hears of it. Out of sight only the mark is
   * given back: nothing starts there, and the return plays it.
   */
  private giveBack(stop: PlayerStop | null): void {
    if (
      stop == null ||
      !this.props.paused ||
      this.clock() - stop.at > STALL_REPORT_MS
    ) {
      return
    }
    this.absence ??= stop.mark
    this.restartRunOn()
    if (this.heldOutOfSight()) return
    this.stoppedItselfAt = null
    this.props = { ...this.props, paused: false }
    this.onPropsChange()
    this.emit('play')
  }

  handleVideoTracks = (data: OnVideoTracksData): void => {
    // The shape of the track that was chosen, at the moment it is chosen. It
    // does **not** stand in for the DOM's `resize`: adaptive switches inside
    // one track group do not re-announce the tracks, so this fires when a
    // source is opened and rarely after. That is enough — renditions of one
    // recording share an aspect ratio, and the box only has to be cut once —
    // and `handleAspectRatio` below catches the rest.
    const chosen = data.videoTracks.find(track => track.selected === true)
    if (chosen?.width == null || chosen.height == null) return
    this.resized(chosen.width, chosen.height)
  }

  /** The player's own word on the shape, which is closer to `resize`. */
  handleAspectRatio = (data: OnVideoAspectRatioData): void => {
    this.resized(data.width, data.height)
  }

  private resized(width: number, height: number): void {
    if (width <= 0 || height <= 0) return
    if (width === this.width && height === this.height) return
    this.width = width
    this.height = height
    this.emit('resize')
  }

  handleEnd = (): void => {
    this.actuallyPlaying = false
    this.reportedPlaying = false
    // Opened at a moment the file does not reach (a video row can run past
    // its file): that is not the viewer's end, so nothing is paused or said,
    // and the caller's restore seeks as it would have from the start. Not
    // once the player has played on from the moment: that end is real.
    if (this.unclaimedOpening() != null && !this.playedOnFromOpening) {
      this.opening = null
      this.buffering = false
      this.playerStop = null
      // Never loaded, the player may say nothing more and the restore, which
      // waits for the load, would never run: it is opened again from the
      // start instead.
      if (!this.readiness.loaded) {
        this.reopenFromStart()
        return
      }
      if (Number.isFinite(this.length)) this.time = this.length
      this.timeAt = this.clock()
      this.endHeld = true
      return
    }
    this.finish()
  }

  /** Played to its end: ended and paused, as a browser's element is. */
  private finish(): void {
    this.forgetAbsence()
    this.expectPicture(null)
    this.letPlaceGo()
    this.emit('ended')
    this.rebase()
    this.over = true
    // Ended is paused, as a browser's element is. Said here because a player
    // that ran dry before it ended, as a live one does when its playlist is
    // closed while it waits, said "not playing" already and will not again.
    this.buffering = false
    if (this.props.paused) return
    this.props = { ...this.props, paused: true }
    this.onPropsChange()
    this.emit('pause')
  }

  /** ExoPlayer's bandwidth report (`reportBandwidth`). */
  handleBandwidth = (data: { bitrate: number }): void => {
    if (!Number.isFinite(data.bitrate) || data.bitrate <= 0) return
    if (this.engine === 'avplayer') this.streamBitrate = data.bitrate
    else this.bandwidthEstimate = data.bitrate
  }

  handleError = (error: OnVideoErrorData): void => {
    this.lastError = error
    this.standingError = error
    this.expectPicture(null)
    this.actuallyPlaying = false
    this.reportedPlaying = false
    this.emit('error')
    // Held where it failed: nothing moves in a player that has given up.
    this.rebase()
    this.failed = true
    // The "not playing" just before this was the failure, not a pause, as
    // the one before a buffering report is a stall. Given back before the
    // recovery hears of the error, so it knows the viewer still wants it.
    const stop = this.playerStop
    this.playerStop = null
    this.restartRunOn()
    this.giveBack(stop)
    this.onError?.(error)
  }

  /**
   * Ask for the same stream again.
   *
   * The retry a browser gets from hls.js, which owns the segment loads there
   * and can simply start loading again. Here the player owns them, and the
   * only way back in is to hand it the source a second time — which it treats
   * as a fresh start and which is exactly what is wanted after a field has
   * lost its signal for a minute.
   *
   * `held`: whoever asks plays it once it has a picture. Nobody is told that
   * it is paused until then, so a pause the viewer makes meanwhile is said.
   */
  reload(held = false): void {
    if (this.source == null) return
    this.expectPicture(null)
    // Paused first, and that is not tidiness. A player handed its source again
    // starts stopped, exactly as a browser's does after `load()`, and the
    // recovery in `attachHls.native.ts` decides whether to resume by asking
    // whether it is paused. Leaving this saying "playing" makes that question
    // answer itself wrongly and the resume never runs — in precisely the case
    // the whole ladder exists for.
    if (!this.props.paused) {
      this.heldForPicture = held
      this.rebase()
      this.props = { ...this.props, paused: true }
      this.onPropsChange()
    }
    // A fresh attempt, paused until somebody plays it, with nothing loaded yet:
    // `reopened`, not `emptied`. The same source carries on, so the viewing
    // watched from it (`watchPlayer.ts`) has not ended.
    this.failed = false
    this.bufferedEnd = null
    this.restartRunOn()
    this.emit('reopened')
    this.advance('reopen')
    // From the start, as before the source opened at a moment: the recovery
    // in `attachHls.native.ts` puts the moment back itself.
    this.opening = null
    this.handOver()
  }

  /**
   * Opens the source again from its start, for an open at a moment past the
   * file's end that ended before it loaded. Unlike `reload` nothing is said
   * and the player plays on if it was meant to: the caller is still waiting
   * for its first load, which now comes as it would have without the moment.
   */
  private reopenFromStart(): void {
    this.opening = null
    this.time = 0
    this.timeAt = this.clock()
    this.advance('reopen')
    this.handOver()
  }

  /**
   * Hands the player its source again, without `startPosition`.
   *
   * The whole source, not only its address: on Android the buffer and the
   * live offset travel with it, and a bare address put ExoPlayer back on its
   * defaults after every reload.
   */
  private handOver(): void {
    if (this.source == null) return
    this.standingError = null
    if (this.clearBeforeReload) this.player?.setSource(undefined)
    this.player?.setSource(fromStart(this.sourceConfig) ?? { uri: this.source })
  }

  /** A new source: everything known about the last one is now wrong. */
  reset(): void {
    this.expectPicture(null)
    this.heldForPicture = false
    this.routeLostAt = null
    this.saidStoppedAt = null
    this.reportedPlaying = false
    this.actuallyPlaying = false
    this.emit('emptied')
    this.advance('reopen')
    // Where it opens: the moment it was opened at, until written.
    this.openingClaimed = false
    this.loadedAtOpening = true
    this.answeredInPlace = null
    this.endHeld = false
    this.playedOnFromOpening = false
    this.time = this.opening ?? 0
    this.timeAt = this.clock()
    this.length = Number.POSITIVE_INFINITY
    this.width = 0
    this.height = 0
    this.pendingSeekTo = null
    this.over = false
    this.buffering = false
    this.forgetAbsence()
    this.letPlaceGo()
    this.hasLoaded = false
    this.failed = false
    this.seekableTo = null
    // The playback telemetry's readings were the last source's.
    this.bufferedEnd = null
    this.bandwidthEstimate = null
    this.streamBitrate = null
    this.lastError = null
    this.standingError = null
  }

  /**
   * How far the picture has moved since `time` was true: only while it is
   * playing a picture with enough behind it, not ended and not on its way to
   * a seek, at the rate it plays, never past `MAX_INTERPOLATION_MS` of it and
   * never past the end.
   */
  private carried(): number {
    if (
      this.props.paused ||
      this.failed ||
      this.over ||
      this.readiness.state !== HAVE_ENOUGH_DATA ||
      this.pendingSeekTo != null
    ) {
      return 0
    }
    const elapsed = Math.min(
      Math.max(0, this.clock() - this.timeAt),
      MAX_INTERPOLATION_MS
    )
    return Math.min(
      (elapsed / 1000) * this.props.rate,
      Math.max(0, this.length - this.time)
    )
  }

  /** The moment the source opened at, while no write has claimed it. */
  private unclaimedOpening(): number | null {
    return this.openingClaimed ? null : this.opening
  }

  /**
   * Moves the readiness on for what the player reported. The carried
   * playhead reads it, so the playhead is fixed first whenever it changes.
   */
  private advance(event: ReadinessEvent): void {
    const next = nextReadiness(this.readiness, event, {
      readyOnBuffer: this.readyOnBuffer
    })
    if (next.state !== this.readiness.state) this.rebase()
    this.readiness = next
  }

  /**
   * Fixes the carried playhead as the new starting point, just before the
   * pace changes: a pause, a new rate, a stall, or a stall's end.
   */
  private rebase(): void {
    this.time = this.currentTime
    this.timeAt = this.clock()
  }

  private emit(type: VideoEventName): void {
    const held = this.listeners.get(type)
    if (held == null || held.length === 0) return
    // A copy, because a listener may remove itself or add another.
    for (const entry of [...held]) {
      // By identity of the registration, not of the function: the same
      // function can be registered twice, once with `once` and once without,
      // and dropping it by name would take the wrong one away.
      if (entry.once) {
        const index = held.indexOf(entry)
        if (index >= 0) held.splice(index, 1)
      }
      entry.fn()
    }
  }
}

/** A source as the view built it, opened from its start. */
function fromStart(config: ReactVideoSource | null): ReactVideoSource | null {
  if (config?.startPosition == null) return config
  const { startPosition: _opened, ...rest } = config
  return rest
}
