import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { ActivityIndicator, Platform, Text, View } from 'react-native'
import type { SharedValue } from 'react-native-reanimated'

import type { TeamStationClient, VideoSummary } from '../../common/api'
import type { SeekKind } from '../../common/observability/contract'
import { ContentEase } from '../components/contentEase'
import { useContentInset } from '../components/contentInset'
import { SHOW_MOTION, SIZE_MOTION } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { holdScrollAnchoring, scrollerOf } from '../components/scrollAnchoring'
import { usePageActive } from '../components/TabPages'
import { useMotionPreference } from '../components/useMotionPreference'
import { MIN_VIDEO_HEIGHT } from '../layout/watch'
import { lstrings } from '../locales/strings'
import { attachHls } from '../player/attachHls'
import { onExplicitSeek, seekTo } from '../player/explicitSeek'
import { livePlaybackRetryDelay } from '../player/liveRejoin'
import { notSupported } from '../player/multiCam/tileNotice'
import { ON_PICTURE } from '../player/onPicture'
import { PictureCover, PictureState } from '../player/PictureState'
import { playableHere } from '../player/playable'
import { playbackOutcome, startFetchLog } from '../player/playbackFetchLog'
import { markedSeek, playbackOf } from '../player/playbackSession'
import { PlayerSurface } from '../player/PlayerSurface'
import {
  HAVE_CURRENT_DATA,
  HAVE_METADATA,
  type VideoHandle
} from '../player/videoHandle'
import { VideoView } from '../player/VideoView'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { OpenClip } from './useGameRecap'

/** How long it waits before asking for another address: longer each time. */
const ASK_FIRST_MS = 2000
const ASK_MAX_MS = 10_000
/** How long a picture that never says it has landed stays covered. */
const UNCOVER_MS = 6000

const ASPECT = 16 / 9

/** Whether the player is on show, rather than on its way out. */
const RecapPlayerShown = createContext(true)

export interface RecapPlayerSize {
  width: number
  height: number
}

/**
 * The player's size under the pills: 16:9, no wider than the column and at
 * most 35% of the window's height, but never too low to watch.
 */
export function recapPlayerSize(
  column: number,
  windowHeight: number
): RecapPlayerSize {
  const height = Math.max(
    MIN_VIDEO_HEIGHT,
    Math.min(column / ASPECT, windowHeight * 0.35)
  )
  return {
    width: Math.round(Math.min(column, height * ASPECT)),
    height: Math.round(height)
  }
}

/** An address to play from: a new one each time it is asked for. */
interface Address {
  videoId: string
  url: string
  /** The video's sample-entry tag, as the same answer had it. */
  codecs: string | null
}

/** The game's videos: what each is encoded in, where its row says. */
type ClipVideos = ReadonlyArray<Pick<VideoSummary, 'id' | 'codecs'>>

const codecsOf = (videos: ClipVideos, videoId: string): string | null =>
  videos.find(({ id }) => id === videoId)?.codecs ?? null

type Trouble = 'unavailable' | 'unsupported'

/**
 * The address of a clip's video, and the asking for it: again while a copy is
 * pending, and, once `lost` says the player gave up on one, again for as long
 * as it is on screen: under another one it asks for nothing until it is back.
 * What a player says of its address counts only for the video that address is
 * of: the last clip's still plays while the next one's is awaited. `trouble`
 * is what to say in the picture's place: that this browser cannot play the
 * video, or, only when a second address running could not be had or played,
 * that it is unavailable.
 *
 * `codecs` is the video's own (`playable.ts`). One this browser cannot play is
 * never asked for. A row without any is taken for HEVC, and is asked for all
 * the same: the answer that gives its address may name another.
 */
function useAddress(
  client: Pick<TeamStationClient, 'playback'>,
  videoId: string,
  codecs: string | null,
  onShow: boolean
): {
  address: Address | undefined
  trouble: Trouble | undefined
  lost: (from: Address) => void
  shown: () => void
  unsupported: (from: Address) => void
} {
  // What an answer said of a video whose row says nothing.
  const [told, setTold] = useState<Omit<Address, 'url'> | undefined>(undefined)
  const known = useMemo(() => playableHere(codecs), [codecs])
  const answered = told?.videoId === videoId ? told.codecs : null
  const playable = useMemo(
    () => playableHere(codecs ?? answered),
    [codecs, answered]
  )
  const asks = known || codecs == null
  const [held, setHeld] = useState<Address | undefined>(undefined)
  const heldNow = useRef(held)
  heldNow.current = held
  const [trouble, setTrouble] = useState<
    { videoId: string; is: Trouble } | undefined
  >(undefined)
  // Addresses in a row that could not be had or played.
  const strikes = useRef(0)
  const lostNow = useRef<() => void>(() => undefined)
  const wanted = useRef(videoId)
  wanted.current = videoId
  const onShowRef = useRef(onShow)
  onShowRef.current = onShow
  /** The ask that came due while this was not on show. */
  const owed = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (!asks) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let asked = 0
    let pendingAsks = 0
    strikes.current = 0
    setTrouble(undefined)
    const strike = (): void => {
      strikes.current += 1
      if (strikes.current > 1) setTrouble({ videoId, is: 'unavailable' })
    }
    const askLater = (): void => {
      const wait = Math.min(
        ASK_FIRST_MS * 2 ** Math.max(0, strikes.current - 1),
        ASK_MAX_MS
      )
      timer = setTimeout(ask, wait)
    }
    const ask = (): void => {
      if (!onShowRef.current) {
        owed.current = ask
        return
      }
      const attempt = asked++
      const log = startFetchLog({
        kind: 'playback',
        surface: 'game',
        videoId,
        attempt
      })
      // One asked again since, as its player gave up, answers nothing.
      const current = (): boolean => live && asked === attempt + 1
      client.playback(videoId).then(
        answer => {
          log.answered(playbackOutcome(answer))
          if (!current()) return
          const { codecs = null } = answer
          if (codecs != null) setTold({ videoId, codecs })
          if (answer.url != null) {
            setHeld({ videoId, url: answer.url, codecs })
            return
          }
          const wait =
            answer.pending === true
              ? livePlaybackRetryDelay(pendingAsks++)
              : undefined
          // The server has no such video: asking again would say the same.
          if (wait == null) setTrouble({ videoId, is: 'unavailable' })
          else timer = setTimeout(ask, wait)
        },
        (error: unknown) => {
          log.failed(error)
          if (!current()) return
          if ((error as { status?: unknown } | null)?.status === 404) {
            setTrouble({ videoId, is: 'unavailable' })
            return
          }
          strike()
          askLater()
        }
      )
    }
    lostNow.current = () => {
      setHeld(undefined)
      strike()
      clearTimeout(timer)
      owed.current = undefined
      // A token that ran out is replaced at once.
      if (strikes.current > 1) askLater()
      else ask()
    }
    // Back to the recording still attached: its address is good as it is.
    if (heldNow.current?.videoId !== videoId) ask()
    return () => {
      live = false
      clearTimeout(timer)
      owed.current = undefined
      lostNow.current = () => undefined
    }
    // `known` too: a row that gains its codec as one that plays here starts over.
  }, [client, videoId, asks, known])
  useEffect(() => {
    if (!onShow) return
    const ask = owed.current
    owed.current = undefined
    ask?.()
  }, [onShow])

  const lost = useCallback((from: Address) => {
    if (from.videoId === wanted.current) lostNow.current()
    // The last clip's has ended: it is let go, and the next one's is awaited.
    else setHeld(last => (last === from ? undefined : last))
  }, [])
  const shown = useCallback(() => {
    strikes.current = 0
    setTrouble(last => (last?.is === 'unavailable' ? undefined : last))
  }, [])
  const unsupported = useCallback((from: Address) => {
    // Let go, so that coming back to it asks, and says so, again.
    setHeld(last => (last === from ? undefined : last))
    if (from.videoId === wanted.current)
      setTrouble({ videoId: from.videoId, is: 'unsupported' })
  }, [])
  return {
    // The last clip's stands until the next one's comes, under the cover.
    address: held,
    trouble: !playable
      ? 'unsupported'
      : trouble?.videoId === videoId
        ? trouble.is
        : undefined,
    lost,
    shown,
    unsupported
  }
}

/**
 * One play of a recap, on its video: from the clip's start to its end, where
 * it stops. The viewer's own presses are the whole of whether it plays
 * (`OpenClip.at.plays`): a pause its stream makes while it recovers is undone,
 * and one the viewer made is kept. Seeking past the clip's end plays on.
 */
export function RecapPlayer(
  props: RecapPlayerSize & {
    client: Pick<TeamStationClient, 'playback'>
    videos: ClipVideos
    open: OpenClip
  }
): React.ReactElement {
  const { client, videos, open, width, height } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { videoId } = open.clip
  // Another section, another screen over this one, or its own way out.
  const staying = useContext(RecapPlayerShown)
  const pageActive = usePageActive()
  const sceneShown = useSceneShown()
  const onShow = staying && pageActive && sceneShown
  const { address, trouble, lost, shown, unsupported } = useAddress(
    client,
    videoId,
    codecsOf(videos, videoId),
    onShow
  )
  /** What it says where it cannot: it may play another of the game's. */
  const cannotPlay = useMemo(
    () => notSupported(videos.some(({ codecs }) => playableHere(codecs))),
    [videos]
  )
  const videosRef = useRef(videos)
  videosRef.current = videos
  const playerRef = useRef<VideoHandle | null>(null)
  const [player, setPlayer] = useState<VideoHandle | null>(null)
  const takePlayer = useCallback((next: VideoHandle | null) => {
    playerRef.current = next
    setPlayer(next)
  }, [])
  const [muted, setMuted] = useState(open.at.muted)
  const openRef = useRef(open)
  openRef.current = open
  const mute = useCallback((next: boolean) => {
    openRef.current.at.muted = next
    setMuted(next)
  }, [])

  const onShowRef = useRef(onShow)
  onShowRef.current = onShow
  useLayoutEffect(() => {
    if (onShow) return
    openRef.current.at.plays = false
    playerRef.current?.pause()
  }, [onShow])

  // The clip whose moment the picture is at, and on which address.
  const [landed, setLanded] = useState<
    { open: OpenClip; address: Address } | undefined
  >(undefined)
  const ready = address?.videoId === videoId
  const covered = !ready || landed?.open !== open || landed?.address !== address
  /** Whether a picture was up as this was last drawn. */
  const pictured = useRef(false)
  const hadPicture = pictured.current
  useLayoutEffect(() => {
    pictured.current = !covered
  })

  // Once for each player and address: a tap on another recording's sentence
  // leaves the open one attached until the new address comes.
  useEffect(() => {
    if (player == null || address == null) return
    const gaveUp = (): void => {
      lost(address)
    }
    return attachHls(player, address.url, gaveUp, {
      wantsToPlay: () =>
        onShowRef.current &&
        openRef.current.clip.videoId === address.videoId &&
        openRef.current.at.plays,
      startAtLiveEdge: false,
      startSec: openRef.current.at.sec,
      muted: () => openRef.current.at.muted,
      codecs: codecsOf(videosRef.current, address.videoId) ?? address.codecs,
      onSoundHeld: () => {
        mute(true)
      },
      onUnsupported: () => {
        unsupported(address)
      }
    })
  }, [player, address, lost, mute, unsupported])

  // Another clip: the last one stops where it is, under the cover.
  const fadeFirst = useRef(false)
  useLayoutEffect(() => {
    fadeFirst.current = hadPicture
    return () => {
      playerRef.current?.pause()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as it is opened
  }, [open])

  useEffect(() => {
    if (player == null || address == null || !ready) return
    const { at, clip } = open
    let live = true
    let moved = false
    let landing = false
    // Where the viewer went while the stream was loading itself again.
    let aim: { sec: number; kind: SeekKind } | undefined
    // Whether play reaching the clip's end stops it there.
    let stops = !at.ended && at.sec < clip.end
    const play = (): void => {
      player.play().catch((error: unknown) => {
        if (!live || !at.plays || player.muted) return
        if (!(error instanceof Error) || error.name !== 'NotAllowedError')
          return
        // Refused with its sound: it plays without, which a press turns on.
        playbackOf(player)?.refused()
        player.muted = true
        mute(true)
        player.play().catch(() => undefined)
      })
    }
    let uncover: ReturnType<typeof setTimeout> | undefined
    const settled = (): void => {
      clearTimeout(uncover)
      uncover = undefined
      setLanded({ open, address })
    }
    const land = (): void => {
      if (moved || player.readyState < HAVE_METADATA) return
      moved = true
      uncover = setTimeout(settled, UNCOVER_MS)
      landing = true
      seekTo(player, at.sec, 'restore')
      landing = false
      if (at.plays && onShowRef.current) play()
    }
    // Safari's stream goes back to where it was as it loads; then it goes on
    // to where the viewer went meanwhile.
    const reopen = (): void => {
      const to = aim
      if (to == null || player.readyState < HAVE_METADATA) return
      setTimeout(() => {
        if (!live || aim !== to) return
        aim = undefined
        landing = true
        seekTo(player, to.sec, to.kind)
        landing = false
      })
    }
    const onSeeked = (): void => {
      if (!moved || uncover == null) return
      settled()
      if (player.readyState >= HAVE_CURRENT_DATA) shown()
    }
    const onTime = (): void => {
      if (!moved || aim != null) return
      if ((player as { seeking?: boolean }).seeking === true) return
      if (uncover != null) settled()
      // One the phone app's absence stopped can have lost its place.
      const now = player.leftOffSec ?? player.currentTime
      // A stream loading itself again stands at 0 for a moment.
      if (now <= 0 || player.readyState < HAVE_CURRENT_DATA) return
      at.sec = now
      shown()
      if (now < clip.end) {
        if (!at.ended) stops = true
      } else if (stops) {
        stops = false
        at.plays = false
        at.ended = true
        player.pause()
      }
    }
    const onPictures = (): void => {
      if (moved && player.readyState >= HAVE_CURRENT_DATA) shown()
    }
    // Where the viewer goes, the clip's stop goes with: past its end it plays
    // on, and back before it, it stops there again. Told before the player
    // is moved.
    const stopHearing = onExplicitSeek(player, stepSec => {
      if (landing) return
      const kind = markedSeek(player)
      // A step before the clip has its place, or while its stream loads
      // again, is from the clip's place: the player's own can read 0.
      const placeless = !moved || player.readyState < HAVE_METADATA
      queueMicrotask(() => {
        if (!live) return
        at.sec =
          stepSec != null && placeless
            ? Math.max(0, at.sec + stepSec)
            : player.currentTime
        at.ended = false
        stops = at.sec < clip.end
        if (!moved) return
        aim =
          player.readyState < HAVE_METADATA ? { sec: at.sec, kind } : undefined
      })
    })
    // The video's own end.
    const onEnded = (): void => {
      at.plays = false
      at.ended = true
    }
    player.addEventListener('loadedmetadata', land)
    player.addEventListener('canplay', land)
    player.addEventListener('canplay', onPictures)
    player.addEventListener('loadedmetadata', reopen)
    player.addEventListener('seeked', onSeeked)
    player.addEventListener('timeupdate', onTime)
    player.addEventListener('ended', onEnded)
    // Over a picture still up, the cover comes in first.
    const wait = fadeFirst.current
      ? setTimeout(() => {
          fadeFirst.current = false
          land()
        }, SHOW_MOTION.duration)
      : undefined
    if (wait == null) land()
    return () => {
      live = false
      clearTimeout(wait)
      clearTimeout(uncover)
      stopHearing()
      player.removeEventListener('loadedmetadata', land)
      player.removeEventListener('canplay', land)
      player.removeEventListener('canplay', onPictures)
      player.removeEventListener('loadedmetadata', reopen)
      player.removeEventListener('seeked', onSeeked)
      player.removeEventListener('timeupdate', onTime)
      player.removeEventListener('ended', onEnded)
    }
  }, [player, address, ready, open, mute, shown])

  const onPlayPress = (plays: boolean): void => {
    const { at, clip } = open
    at.plays = plays
    if (!plays || !at.ended || player == null) return
    at.ended = false
    seekTo(player, clip.start)
  }

  return (
    <PlayerSurface
      videoRef={playerRef}
      player={player}
      width={width}
      height={height}
      playable={ready && trouble == null}
      muted={muted}
      onMutedChange={mute}
      onPlayPress={onPlayPress}
    >
      <VideoView
        source={address?.url ?? null}
        onHandle={takePlayer}
        controls={false}
        primary
        muted={muted}
        openAtSec={open.at.sec}
      />
      <PictureCover shown={covered} testID="recap-clip-cover" />
      <PictureState
        // Told apart by its words too, as in Videos.
        state={
          trouble === 'unsupported'
            ? cannotPlay
            : (trouble ?? (ready ? undefined : 'waiting'))
        }
        testID={trouble != null ? 'recap-clip-message' : 'recap-clip-waiting'}
      >
        {trouble != null ? (
          <Text accessibilityRole="alert" style={styles.message}>
            {trouble === 'unsupported'
              ? cannotPlay
              : lstrings.game_video_unavailable}
          </Text>
        ) : (
          <ActivityIndicator
            accessibilityLabel={lstrings.recap_clip_loading}
            color={ON_PICTURE}
          />
        )}
      </PictureState>
    </PlayerSurface>
  )
}

/**
 * The player's place under the pills (`PillBand`'s `under`). It opens and
 * closes there by its own height, which moves the text below by as much. The
 * phone's head is told as each begins, and closing gives it the time to make
 * the room the page needs before anything shrinks. With Reduce Motion the
 * player goes at once, in the commit that makes that room. The page's own scroll
 * stays where it is: a browser would otherwise follow the text down.
 */
export function RecapSlot(
  props: RecapPlayerSize & {
    client: Pick<TeamStationClient, 'playback'>
    videos: ClipVideos
    open: OpenClip | null
    /** The pinned head's `underDrawn`. */
    drawn?: SharedValue<number>
  }
): React.ReactElement {
  const { client, videos, open, drawn } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const inset = useContentInset()
  // Never wider than the column is drawn: a browser's scrollbar narrows it.
  const [room, setRoom] = useState(Infinity)
  const width = Math.min(props.width, room)
  const height =
    width === props.width ? props.height : Math.round(width / ASPECT)
  const ease = useContext(ContentEase)
  const moving = !useMotionPreference(true)
  const wanted = open != null
  const last = useRef(open)
  if (open != null) last.current = open
  const [shown, setShown] = useState(wanted)
  // A phone's page needs its room no later than the shrink: a page at its end
  // is pulled back otherwise, and what is pinned over it is drawn too low.
  const waits = Platform.OS !== 'web'
  if (shown !== wanted && (wanted || !waits)) setShown(wanted)
  const full = height + theme.rem(theme.spaceSmRem) + theme.rem(UNDER_REM)
  const told = useRef(shown)
  useLayoutEffect(() => {
    if (wanted === told.current) return
    told.current = wanted
    // Growing at once moves no page, so the head is not told of that.
    if (moving || (waits && !wanted))
      ease?.(
        wanted ? full : -full,
        SIZE_MOTION.duration + (wanted ? 0 : ROOM_MS)
      )
    if (wanted || !waits) return
    if (!moving) {
      // Drawn in one commit with the room the head has just been asked for.
      setShown(false)
      return
    }
    const frame = requestAnimationFrame(() => {
      setShown(false)
    })
    return () => {
      cancelAnimationFrame(frame)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each way
  }, [wanted])

  // In the page, from the first frame of opening to the last of closing.
  const [present, setPresent] = useState(shown)
  if (shown && !present) setPresent(true)
  const gone = useCallback(() => {
    setPresent(false)
  }, [])

  return (
    <RecapPlayerShown.Provider value={wanted}>
      {/* Through the column's margins, so the picture's shadow is not cut. */}
      <View
        testID="clip-player-slot"
        onLayout={event => {
          const across = event.nativeEvent.layout.width
          // A page under another one is laid out with no width at all.
          if (across > 0) setRoom(Math.floor(across - inset.left - inset.right))
        }}
        style={{ marginLeft: -inset.left, marginRight: -inset.right }}
      >
        {present && Platform.OS === 'web' ? <PageHeldStill /> : null}
        {/* The head has been told above, a frame ahead: not once more here. */}
        <ContentEase.Provider value={undefined}>
          <Reveal
            shown={shown}
            drawn={drawn}
            onGone={gone}
            testID="recap-player"
            style={styles.slot}
          >
            {last.current == null ? null : (
              <RecapPlayer
                client={client}
                videos={videos}
                open={last.current}
                width={width}
                height={height}
              />
            )}
          </Reveal>
        </ContentEase.Provider>
      </View>
    </RecapPlayerShown.Provider>
  )
}

/**
 * Keeps a browser from following the text while it is drawn. It stands before
 * the player, so it holds the page before the player is measured: read at its
 * full height for an instant, that alone would have the page scrolled by it.
 */
function PageHeldStill(): React.ReactElement {
  const here = useRef<React.ComponentRef<typeof View>>(null)
  useLayoutEffect(() => {
    const page = scrollerOf(here.current as unknown as HTMLElement)
    return page == null ? undefined : holdScrollAnchoring(page)
  }, [])
  return <View ref={here} />
}

/** The player beside the article, in a short window: it only fades. */
export function RecapSidePlayer(
  props: RecapPlayerSize & {
    client: Pick<TeamStationClient, 'playback'>
    videos: ClipVideos
    open: OpenClip | null
  }
): React.ReactElement {
  const { client, videos, open, width, height } = props
  const last = useRef(open)
  if (open != null) last.current = open
  const place = useMemo(() => ({ width, height }), [width, height])
  return (
    <RecapPlayerShown.Provider value={open != null}>
      <View style={place}>
        <Reveal still shown={open != null} testID="recap-player">
          {last.current == null ? null : (
            <RecapPlayer
              client={client}
              videos={videos}
              open={last.current}
              {...place}
            />
          )}
        </Reveal>
      </View>
    </RecapPlayerShown.Provider>
  )
}

/** The space under the picture before the text, as in Videos, in rem. */
const UNDER_REM = 0.75
/** The frames a closing player waits for its room, and to spare. */
const ROOM_MS = 48

const getStyles = cacheStyles((theme: Theme) => ({
  slot: {
    paddingTop: theme.rem(theme.spaceSmRem),
    paddingBottom: theme.rem(UNDER_REM),
    alignItems: 'center'
  },
  message: {
    color: ON_PICTURE,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    maxWidth: theme.rem(22),
    padding: theme.rem(0.75),
    textAlign: 'center'
  }
}))
