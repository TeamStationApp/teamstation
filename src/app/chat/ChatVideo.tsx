import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useSceneShown } from '../components/sceneShown'
import { useTheme } from '../theme/ThemeContext'
import type { ChatVideoProps } from './chatVideoProps'
import { useHeldShown } from './HeldContent'

export type { ChatVideoProps }

/** What Safari alone has, for a video it has moved out of the page. */
interface WebkitVideo {
  webkitDisplayingFullscreen?: boolean
  webkitExitFullscreen?: () => void
  webkitPresentationMode?: string
  webkitSetPresentationMode?: (mode: string) => void
}

/** Leaves nothing of a video in any window of the browser, nor its sound. */
function takeOut(node: HTMLVideoElement & WebkitVideo): void {
  node.pause()
  const page = node.ownerDocument
  if (page.fullscreenElement?.contains(node) === true)
    page.exitFullscreen().catch(() => undefined)
  else if (node.webkitDisplayingFullscreen === true)
    node.webkitExitFullscreen?.()
  if (page.pictureInPictureElement === node)
    page.exitPictureInPicture().catch(() => undefined)
  else if (node.webkitPresentationMode === 'picture-in-picture')
    node.webkitSetPresentationMode?.('inline')
  // Neither is waited for: with no source, no window has a frame of it.
  node.removeAttribute('src')
  node.load()
}

/**
 * An opened video in a browser: a `<video>` on its Blob URL, with the
 * browser's own controls. The phones' twin plays a cache file through
 * `react-native-video`.
 */
export function ChatVideo(props: ChatVideoProps): React.ReactElement | null {
  const theme = useTheme()
  // A screen pushed over the chat leaves no control in reach. It picks up as
  // it stood: a video the person had paused stays paused.
  const covered = !useSceneShown()
  // Hidden while the chat is read again, or closed, it is taken out: a fade
  // reaches neither its sound nor a window of its own.
  const out = !useHeldShown() || props.stopped === true
  const video = useRef<HTMLVideoElement>(null)
  // How it stood when it was last stopped: until it first plays, it is to.
  const stood = useRef({ playing: true, at: 0 })
  const begun = useRef(false)
  // Covered, whether it is to play on once it is on show.
  const resume = useRef(false)
  const [player, setPlayer] = useState(!out)
  if (!out && !player) setPlayer(true)

  useLayoutEffect(() => {
    const node = video.current
    if (!out || node == null) return
    stood.current = {
      playing: resume.current || !node.paused || !begun.current,
      at: node.currentTime
    }
    resume.current = false
    takeOut(node)
    setPlayer(false)
  }, [out])
  // A player made again goes on from where the last one was stopped.
  useLayoutEffect(() => {
    const node = video.current
    const { playing, at } = stood.current
    if (!player || node == null || !begun.current) return
    if (at > 0) node.currentTime = at
    if (covered) resume.current = playing
    else if (playing) node.play().catch(() => undefined)
  }, [player])

  useEffect(() => {
    const node = video.current
    if (node == null) return
    if (covered) {
      resume.current = !node.paused
      node.pause()
    } else {
      if (resume.current) node.play().catch(() => undefined)
      resume.current = false
    }
  }, [covered])
  if (!player) return null
  return (
    <video
      ref={video}
      aria-label={props.label}
      src={props.uri}
      controls
      autoPlay={!begun.current}
      onPlay={() => {
        begun.current = true
      }}
      playsInline
      style={{
        width: props.width,
        height: props.height,
        borderRadius: theme.rem(theme.radiusRem),
        backgroundColor: theme.videoBackgroundColor
      }}
    />
  )
}
