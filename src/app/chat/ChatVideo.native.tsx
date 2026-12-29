import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { AppState, Platform } from 'react-native'
import Video, { type VideoRef } from 'react-native-video'

import { useSceneShown } from '../components/sceneShown'
import type { ChatVideoProps } from './chatVideoProps'
import { useHeldShown } from './HeldContent'

export type { ChatVideoProps }

/** How long Android's full screen may take to close before its player goes. */
const DISMISS_MS = 300

/**
 * How long the app must stay in front after a player reports that it stopped,
 * for that to have been the person: the library stops it as the app leaves.
 */
const PAUSED_MS = 300

/**
 * An opened video on a phone, played from the cache file it was decrypted
 * to, with the platform's own controls. The web's twin is a `<video>`.
 */
export function ChatVideo(props: ChatVideoProps): React.ReactElement | null {
  const covered = !useSceneShown()
  // Hidden while the chat is read again, or closed, it is taken out: a fade
  // reaches neither its sound nor the platform's own full screen.
  const out = !useHeldShown() || props.stopped === true
  const video = useRef<VideoRef>(null)
  // Where it is, and whether the person has it playing: until it first
  // reports, it is to play.
  const at = useRef(0)
  const playing = useRef(true)
  const stopping = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // While the app is away: how it stood as it left.
  const away = useRef<{ playing: boolean } | undefined>(undefined)
  // The share sheet is open: how it stands then says nothing of the person.
  const sheet = useRef(false)
  const inWindow = useRef(false)
  const fullscreen = useRef(false)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [player, setPlayer] = useState<
    { start: number; paused: boolean } | undefined
  >(() => (out ? undefined : { start: 0, paused: false }))

  const unmount = useCallback((): void => {
    clearTimeout(leaving.current)
    leaving.current = undefined
    fullscreen.current = false
    inWindow.current = false
    setPlayer(undefined)
  }, [])
  const taken = player == null
  useLayoutEffect(() => {
    if (!out) {
      // One still on its way out is made again once it has gone.
      if (taken)
        setPlayer({
          start: at.current,
          // Made while the app is away, it waits for the return.
          paused: away.current != null || sheet.current || !playing.current
        })
      return
    }
    const node = video.current
    if (taken || node == null || leaving.current != null) return
    // A stop reported just now is the app's leaving, if it has left since.
    if (AppState.currentState === 'active' && stopping.current != null)
      playing.current = false
    clearTimeout(stopping.current)
    stopping.current = undefined
    node.pause()
    node.exitPictureInPicture()
    if (Platform.OS === 'android' && fullscreen.current) {
      // Its full screen is a window that an unmount does not close.
      node.dismissFullscreenPlayer()
      leaving.current = setTimeout(unmount, DISMISS_MS)
      return
    }
    unmount()
  }, [out, taken, unmount])

  const shows = useRef(!out && !covered)
  shows.current = !out && !covered
  useEffect(
    () => () => {
      clearTimeout(stopping.current)
      clearTimeout(leaving.current)
    },
    []
  )
  // Android plays a video again as the app comes back, one the person had
  // paused with the player's controls too. Told to pause, it stays paused.
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const listening = AppState.addEventListener('change', state => {
      if (state === 'active') {
        const left = away.current
        away.current = undefined
        if (left == null) return
        playing.current = left.playing
        if (left.playing && shows.current) video.current?.resume()
        return
      }
      // The sheet's own rule holds while it is open, whatever is chosen in it.
      if (away.current != null || inWindow.current || sheet.current) return
      clearTimeout(stopping.current)
      stopping.current = undefined
      away.current = { playing: playing.current }
      video.current?.pause()
    })
    return () => {
      listening.remove()
    }
  }, [])
  const onPlaying = (now: boolean): void => {
    if (out || away.current != null || sheet.current) return
    clearTimeout(stopping.current)
    stopping.current = undefined
    if (now) {
      playing.current = true
      // From here on the person has it as they left it.
      setPlayer(held =>
        held?.paused === true ? { ...held, paused: false } : held
      )
    } else
      stopping.current = setTimeout(() => {
        stopping.current = undefined
        playing.current = false
      }, PAUSED_MS)
  }
  const stop = useCallback((): void => {
    clearTimeout(stopping.current)
    stopping.current = undefined
    playing.current = false
    // Each time, whatever it was last told: its own controls may have played
    // it since.
    video.current?.pause()
  }, [])
  useImperativeHandle(
    props.player,
    () => ({
      pause: stop,
      pauseForSheet: () => {
        // A stop reported just now was the person's.
        if (stopping.current != null) playing.current = false
        clearTimeout(stopping.current)
        stopping.current = undefined
        sheet.current = true
        video.current?.pause()
      },
      sheetClosed: plays => {
        if (!sheet.current) return
        sheet.current = false
        if (!plays) playing.current = false
        else if (playing.current && shows.current) {
          setPlayer(held => (held == null ? held : { ...held, paused: false }))
          video.current?.resume()
        }
      }
    }),
    [stop]
  )
  if (player == null) return null
  return (
    <Video
      ref={video}
      accessibilityLabel={props.label}
      source={{
        uri: props.uri,
        ...(player.start > 0 ? { startPosition: player.start * 1000 } : {})
      }}
      controls
      // A screen pushed over the chat leaves no control in reach.
      paused={covered || out || player.paused}
      onProgress={({ currentTime }) => {
        at.current = currentTime
      }}
      onPlaybackStateChanged={({ isPlaying }) => {
        // The pause under a pushed screen is not the person's.
        if (!covered) onPlaying(isPlaying)
      }}
      onReadyForDisplay={props.onShows}
      onLoad={({ naturalSize }) => {
        const { width, height, orientation } = naturalSize
        if (!(width > 0 && height > 0)) return
        // An iPhone tells the size as it is stored, turned or not.
        const lies = orientation === 'portrait' && width > height
        props.onSize?.(
          lies ? { width: height, height: width } : { width, height }
        )
      }}
      onError={() => {
        props.onError?.()
      }}
      onFullscreenPlayerWillPresent={() => {
        fullscreen.current = true
        props.onFullscreen?.(true)
      }}
      onFullscreenPlayerDidDismiss={() => {
        fullscreen.current = false
        props.onFullscreen?.(false)
        if (leaving.current != null) unmount()
      }}
      onPictureInPictureStatusChanged={({ isActive }) => {
        inWindow.current = isActive
        // It left the app for a window of its own, where it plays on.
        const left = away.current
        if (isActive && left != null) {
          away.current = undefined
          if (left.playing && shows.current) video.current?.resume()
        }
      }}
      resizeMode="contain"
      style={{ width: props.width, height: props.height }}
    />
  )
}
