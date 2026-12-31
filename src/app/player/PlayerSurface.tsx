import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { type GestureResponderEvent, Pressable, Text, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { GameSponsors } from '../../common/sponsors/types'
import type { WallTimeline } from '../../common/wallTimeline'
import { livePillBox, LivePillTop } from '../components/LivePill'
import {
  FADE_IN,
  FADE_OUT,
  HIDE_MOTION,
  SHOW_MOTION
} from '../components/presenceMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings } from '../locales/strings'
import { elevationFor } from '../theme/elevation'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { CARD_HIDE_MS, cardSeekTarget } from './cardScrub'
import { seekTo } from './explicitSeek'
import { SlowMoBadge } from './GestureFeedback'
import {
  clock,
  getBarStyles,
  JumpToPresent,
  TrackStrips
} from './multiCam/barParts'
import type { Rect } from './multiCam/layout'
import { scrubSeeks } from './multiCam/scrubSeeks'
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
import { ZoneIcons } from './ZoneIcons'
import { beyondSlop, HOLD_MS, seekBy, STEP_SECONDS } from './zones'

/** No client: the overlay is asked for no game. */
const noClient: PictureScoreboardProps['client'] = Object.create(null)

/** How long the bar shows a seek's target before the player's own time. */
const AIM_HOLD_MS = 3000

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
   * The viewer's press is about to play the video, or to pause it: what they
   * want, which the player's own `play` and `pause` events do not say.
   */
  onPlayPress?: (plays: boolean) => void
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
 * The icons and scrub line show together for two seconds after an
 * interaction, and fade in and out together.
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
    onPlayPress,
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
  // Where the finger has asked the video to be, in seconds: the bar shows it
  // while a drag is in hand and until the player says it is there, so the
  // time and the playhead follow the finger rather than the throttled seeks.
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
      if (at != null && !dragging && Math.abs(player.currentTime - at) < 0.5) {
        aiming.current = { at: null, dragging: false }
        setAimed(null)
      }
      const length = Number.isFinite(player.duration)
        ? player.duration
        : (seekableEndOf(player) ?? 0)
      setPlace({
        at: Math.max(0, Math.min(player.currentTime, length)),
        length: Math.max(0, length)
      })
    }
    read()
    const events = [
      'play',
      'pause',
      'timeupdate',
      'seeked',
      'durationchange'
    ] as const
    for (const name of events) player.addEventListener(name, read)
    return () => {
      for (const name of events) player.removeEventListener(name, read)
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

  // How far in they have faded: a change midway starts from where it stands.
  // A press never waits for it (`shownRef`).
  const showing = playable && shown
  const shade = useSharedValue(0)
  useLayoutEffect(() => {
    shade.value = withTiming(
      showing ? 1 : 0,
      showing ? SHOW_MOTION : HIDE_MOTION
    )
  }, [shade, showing])
  const shadeStyle = useAnimatedStyle(() => ({ opacity: shade.value }))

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
  const iconGap = theme.rem(theme.spaceXsRem)
  const iconInset = theme.rem(theme.spaceSmRem) + iconSize / 2
  // Only a board that is drawn: gone, it has nothing to keep clear of.
  const boardDrawn = scoreboard != null && active ? board : null
  const icons = useMemo(
    () =>
      placeIcons(box, iconSize, [boardDrawn], iconGap, true, {
        x: iconInset,
        y: iconInset
      }),
    [box, iconSize, boardDrawn, iconGap, iconInset]
  )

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
  const wallNow = useCallback((): number | null => {
    const video = videoRef.current
    const known = timelineRef.current
    if (video == null || known == null) return null
    return wallAt(known.anchors, video.currentTime * 1000)
  }, [videoRef])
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
  const step = onOpen == null ? 0 : iconSize + theme.rem(theme.spaceXsRem)
  // With Reduce Motion on it stands beside the icon's place throughout.
  const still = useMotionPreference(true)
  const badgeStep = useAnimatedStyle(() => ({
    transform: [{ translateX: -step * (still ? 1 : shade.value) }]
  }))

  // Where the bar's track is drawn in the card, so a press on the bottom row
  // lands where the finger is on it, as the full-screen bar's does.
  const track = useRef<Rect | null>(null)

  /** Seconds into the video for a point of the bottom row; null unknown. */
  const scrubTarget = (x: number): number | null => {
    const video = videoRef.current
    if (video == null) return null
    const along =
      track.current != null && track.current.w > 0
        ? scrubFraction(x, track.current)
        : x / Math.max(1, width)
    return cardSeekTarget(along, {
      duration: video.duration,
      seekableEnd: seekableEndOf(video)
    })
  }
  // A drag's seeks, at most four a second and always where the finger
  // lifts, as the full-screen bar's: a seek a move stutters a player.
  const seeks = useMemo(
    () =>
      scrubSeeks(sec => {
        const video = videoRef.current
        if (video != null) seekTo(video, sec, 'scrub', false)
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
      seekBy(video, zone === 'seekBack' ? -STEP_SECONDS : STEP_SECONDS)
      return
    }
    onPlayPress?.(video.paused)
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
    if (state.mode === 'pending' && state.zone === 'seekForward')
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
      {active ? (
        <SponsorReel
          reels={reels ?? []}
          wallNow={wallNow}
          rect={reelSpace}
          muted={muted}
          paused={!playing}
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
        visible={showing}
        shade={shade}
        playing={playing}
        soundOff={muted}
        corner={onOpen != null ? 'fullscreen' : undefined}
      />
      {/* The scrub line follows the full-screen player's bar, with
          where the video is on the left and its length on the right. */}
      <Animated.View
        testID="gameVideoScrubLine"
        pointerEvents={showing ? 'box-none' : 'none'}
        accessibilityElementsHidden={!shown}
        importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
        style={[bar.bar, styles.scrubLine, shadeStyle]}
      >
        <Text pointerEvents="none" style={bar.time}>
          {clock((aimed ?? place.at) * 1000)}
        </Text>
        <View
          pointerEvents="none"
          style={styles.track}
          onLayout={event => {
            const { x, y, width: w, height: h } = event.nativeEvent.layout
            track.current = { x, y, w, h }
          }}
        >
          {/* The full-screen bar's strips: the card has one video, so one
              strip the whole length, where the grid draws one per camera. */}
          <TrackStrips
            take={{ fromMs: 0, toMs: Math.max(1, place.length * 1000) }}
            atMs={(aimed ?? place.at) * 1000}
            angles={[
              { id: 'video', name: '', fromMs: 0, toMs: place.length * 1000 }
            ]}
          />
        </View>
        <Text pointerEvents="none" style={bar.time}>
          {clock(place.length * 1000)}
        </Text>
        {live ? (
          <JumpToPresent
            onPressStateChange={setControlPressed}
            visible={showing}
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
              aimAt(to, false)
              seeks.end(to)
            }}
          />
        ) : null}
      </Animated.View>
      {/* Top right, stepped left of the full-screen icon as that shows. */}
      <Animated.View pointerEvents="none" style={[styles.badge, badgeStep]}>
        {slow === 0 ? null : (
          <Animated.View
            entering={FADE_IN}
            exiting={FADE_OUT}
            style={styles.badgeArea}
          >
            <SlowMoBadge rate={slow} right={theme.rem(theme.spaceSmRem)} />
          </Animated.View>
        )}
      </Animated.View>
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
  // Over the press layer and the icons, taking no touch.
  badge: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 6
  },
  badgeArea: {
    flex: 1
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
