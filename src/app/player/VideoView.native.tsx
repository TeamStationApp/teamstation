import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, Platform, StyleSheet } from 'react-native'
import Video, {
  BufferingStrategyType,
  type VideoRef,
  ViewType
} from 'react-native-video'

import { nativeSource } from './nativeSource'
import { handleState, sendProbe } from './returnProbe'
import { NativeVideoHandle } from './nativeVideoHandle'
import { SLOW_RATE } from './slowMotion'
import {
  audioSession,
  forwardBufferSec,
  refillSec,
  type VideoViewProps
} from './videoViewProps'

export type { VideoViewProps }

/**
 * Four times a second, which is what a browser's `timeupdate` does.
 *
 * The number matters because the shared code was written against that rate:
 * the play description clears itself by counting played seconds, and a coarser
 * interval would leave it up too long.
 */
const PROGRESS_MS = 250

/**
 * ExoPlayer's own LIVE badge, which it draws over a live picture with or
 * without its controls, is turned off: the app says live itself (`LivePill`),
 * and in a grid tile the badge sat under the tile's name, the two words on top
 * of each other. One object, so the player is not handed new styles on every
 * render.
 */
const CONTROLS_STYLES = { hideLiveBadge: true }

/**
 * The picture, on a phone.
 *
 * `react-native-video` rather than anything of our own: AVPlayer and ExoPlayer
 * both play HLS natively, both decode HEVC in hardware on the devices that
 * matter, and both bring a control bar that scrubs, mutes and goes fullscreen
 * the way the platform's own players do — which is the same bargain the web
 * app strikes with the browser's controls.
 *
 * Two decisions that are not obvious:
 *
 * **`ViewType.TEXTURE` on Android.** The default is a `SurfaceView`, which is
 * punched through the window rather than drawn in the view tree: it cannot be
 * clipped by the rounded corners and `overflow: 'hidden'` on `PlayerSurface`,
 * and nothing drawn above it composites — which is the nine invisible gesture
 * squares, the live pill and the `0.25×` badge, all of them. A `TextureView`
 * costs a little power and behaves like a view.
 *
 * **The handle outlives the player.** It is made once, on the first render,
 * and handed up; the `<Video>` beneath it is free to be handed a new source.
 * The shared code holds the handle in a ref across angle changes and would
 * lose its place if a new object arrived with each one.
 */
export function VideoViewNative(props: VideoViewProps): React.ReactElement {
  const {
    source,
    onHandle,
    controls = false,
    primary = controls,
    onControlsVisible,
    muted = false,
    resizeMode = 'contain',
    opacity = 1,
    buffer,
    live = false,
    openAtSec
  } = props

  // A counter, not the props object: the handle owns those and mutates them,
  // so the only thing to tell React is *that* they changed.
  const [, bump] = useState(0)
  const handleRef = useRef<NativeVideoHandle | null>(null)
  handleRef.current ??= new NativeVideoHandle(() => {
    bump(count => count + 1)
  })
  const handle = handleRef.current
  handle.engine = Platform.OS === 'android' ? 'exoplayer' : 'avplayer'
  // Android ignores the same source handed to it twice (`clearBeforeReload`).
  handle.clearBeforeReload = Platform.OS === 'android'
  // And says it can play before it says it has a picture (`readyOnBuffer`).
  handle.readyOnBuffer = Platform.OS === 'android'
  // And forgets it ran dry once the grid pauses it, so the grid waits out the
  // rest of its restart buffer itself (`refillSec`). AVPlayer takes neither.
  handle.refillSec = Platform.OS === 'android' ? refillSec(buffer) : 0
  // The full-screen grid starts its own tiles, together, through its gate.
  handle.playsOnReturn = props.gridTransport !== true
  const playerRef = useRef<VideoRef | null>(null)

  const takePlayer = useCallback(
    (player: VideoRef | null): void => {
      playerRef.current = player
      handle.attach(player)
    },
    [handle]
  )

  // Whether the app is in front, which decides what a stop means and what a
  // return plays. Ahead of the handing up below, so that a view mounted while
  // the app is away knows it before anybody plays it.
  useEffect(() => {
    const follow = (state: string | null | undefined): void => {
      if (state === 'active') handle.appReturned()
      else handle.appLeft(state === 'background')
    }
    if (AppState.currentState !== 'active') follow(AppState.currentState)
    const watching = AppState.addEventListener('change', follow)
    return () => {
      watching.remove()
    }
  }, [handle])

  const sourceRef = useRef(source)
  sourceRef.current = source
  const probe = (kind: string, data: Record<string, unknown> = {}): void => {
    sendProbe(sourceRef.current, kind, { ...data, lv: live, pr: primary })
  }
  const probeRef = useRef(probe)
  probeRef.current = probe
  useEffect(() => {
    const tick = setInterval(() => {
      probeRef.current('state', handleState(handle))
    }, 1000)
    const app = AppState.addEventListener('change', state => {
      probeRef.current(`app-${state}`, handleState(handle))
    })
    return () => {
      clearInterval(tick)
      app.remove()
    }
  }, [handle])
  const lastProgress = useRef(0)

  // Handed up once, and taken back when this goes. `onHandle` is the same
  // callback the web file calls with the `<video>` element, so the screens
  // above cannot tell which platform they are on.
  useEffect(() => {
    onHandle(handle)
    return () => {
      onHandle(null)
    }
  }, [handle, onHandle])

  // Where this source opens, kept with it: a caller clears its resume once
  // the restore has run, and a changed `startPosition` is a new source to
  // ExoPlayer, which would load it again. Android only: AVPlayer shows no
  // first frame ahead of the restore, and its `startPosition` is a seek at
  // ready-to-play whose position the load can report before it lands.
  const openFor = useRef<{
    source: string | null
    atSec: number | null
  } | null>(null)
  if (openFor.current?.source !== source) {
    openFor.current = {
      source,
      atSec:
        Platform.OS === 'android' && openAtSec != null && openAtSec > 0
          ? openAtSec
          : null
    }
  }
  const openSec = openFor.current.atSec

  // Everything known about the old recording is wrong the moment the source
  // changes — its length, its shape, and where the playhead was, which is
  // now where it opens.
  useEffect(() => {
    handle.source = source
    handle.opening = openFor.current?.atSec ?? null
    handle.reset()
  }, [handle, source])

  // Android takes its buffer with the source, so the source is built once per
  // address and per setting rather than on every render.
  // Whether this source was live when it was handed over, kept with it.
  const liveFor = useRef<{ source: string | null; live: boolean } | null>(null)
  if (liveFor.current?.source !== source) liveFor.current = { source, live }
  const liveSource = liveFor.current.live

  const aheadSec = buffer?.aheadSec
  const startSec = buffer?.startSec
  const rebufferSec = buffer?.rebufferSec
  const behindSec = buffer?.behindSec
  const heapShare = buffer?.heapShare
  const videoSource = useMemo(
    () =>
      nativeSource(source ?? '', {
        live: liveSource,
        aheadSec,
        startSec,
        rebufferSec,
        behindSec,
        heapShare,
        openAtSec: openSec
      }),
    [
      source,
      liveSource,
      aheadSec,
      startSec,
      rebufferSec,
      behindSec,
      heapShare,
      openSec
    ]
  )

  // A reload asks for exactly this again, settings and all, from the start.
  handle.sourceConfig = source == null || source === '' ? null : videoSource

  if (source == null || source === '') {
    return <></>
  }

  return (
    <Video
      ref={takePlayer}
      source={videoSource}
      style={[StyleSheet.absoluteFill, { opacity }]}
      resizeMode={resizeMode}
      controls={controls}
      controlsStyles={CONTROLS_STYLES}
      onControlsVisibilityChange={event => {
        onControlsVisible?.(event.isVisible)
      }}
      paused={handle.props.paused}
      muted={props.deferGridRelease === true || muted || handle.props.muted}
      rate={props.deferGridRelease === true ? SLOW_RATE : handle.props.rate}
      volume={handle.props.volume ?? 1}
      {...(Platform.OS === 'ios' && props.gridTransport === true
        ? { teamstationGridCrawlRate: SLOW_RATE }
        : {})}
      progressUpdateInterval={PROGRESS_MS}
      // A card's silent preview must not take the audio session away from
      // whatever the person was already listening to.
      {...audioSession(primary)}
      // Pulling down Control Center or Notification Center only makes the app
      // inactive, and react-native-video pauses AVPlayer for that unless told
      // not to. It means to resume on the way back, but the pause has already
      // told it the player stopped, so it never does: a viewer who toggled
      // Wi-Fi to cellular in Control Center came back to a live game standing
      // still until they pressed play. Leaving the app still stops the
      // player, and the handle plays it on the return (`appReturned`).
      playWhenInactive
      onExternalPlaybackChange={event => {
        probe('external', { is: event.isExternalPlaybackActive })
        handle.external = event.isExternalPlaybackActive
      }}
      viewType={Platform.OS === 'android' ? ViewType.TEXTURE : undefined}
      onLoadStart={(event: any) => {
        probe('loadStart', {  })
        ;(handle.handleLoadStart as any)(event)
      }}
      onLoad={(event: any) => {
        probe('load', { dur: event?.duration, at: event?.currentTime })
        ;(handle.handleLoad as any)(event)
      }}
      onProgress={event => {
        if (Date.now() - lastProgress.current >= 1000) {
          lastProgress.current = Date.now()
          probe('progress', {
            at: event.currentTime,
            pl: event.playableDuration
          })
        }
        handle.handleProgress(event)
      }}
      onSeek={(event: any) => {
        probe('seek', { at: event?.currentTime, to: event?.seekTime })
        ;(handle.handleSeek as any)(event)
      }}
      onPlaybackStateChanged={(event: any) => {
        probe('playing', { is: event?.isPlaying, sk: event?.isSeeking })
        ;(handle.handlePlaybackState as any)(event)
      }}
      onBuffer={(event: any) => {
        probe('buffer', { is: event?.isBuffering })
        ;(handle.handleBuffer as any)(event)
      }}
      // For the playback telemetry's heartbeat: ExoPlayer's line throughput
      // estimate, or AVPlayer's declared bitrate of the variant it plays.
      reportBandwidth
      onBandwidthUpdate={handle.handleBandwidth}
      bufferingStrategy={
        heapShare == null
          ? BufferingStrategyType.DEFAULT
          : BufferingStrategyType.DEPENDING_ON_MEMORY
      }
      // iOS's half of `buffer`; AVPlayer decides for itself when to start.
      preferredForwardBufferDuration={forwardBufferSec(buffer)}
      onReadyForDisplay={(event: any) => {
        probe('readyForDisplay', {  })
        ;(handle.handleReadyForDisplay as any)(event)
      }}
      onVideoTracks={handle.handleVideoTracks}
      onAspectRatio={handle.handleAspectRatio}
      onEnd={(event: any) => {
        probe('end', {  })
        ;(handle.handleEnd as any)(event)
      }}
      onError={(event: any) => {
        probe('error', { code: event?.error?.code, dom: event?.error?.domain })
        ;(handle.handleError as any)(event)
      }}
    />
  )
}

export { VideoViewNative as VideoView }
