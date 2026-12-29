import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { View } from 'react-native'

import { useSceneShown } from '../components/sceneShown'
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
export function ChatVideo(props: ChatVideoProps): React.ReactElement {
  const { uri, label } = props
  // A screen pushed over the chat leaves no control in reach. It picks up as
  // it stood: a video the person had paused stays paused.
  const covered = !useSceneShown()
  // Hidden while the chat is read again, or closed, it is taken out: a fade
  // reaches neither its sound nor a window of its own.
  const out = !useHeldShown() || props.stopped === true
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const latest = useRef(props)
  latest.current = props
  // The element outlives its player, so that one the tap has unlocked is there
  // for the next.
  const [node] = useState<HTMLVideoElement & WebkitVideo>(
    () => props.element ?? document.createElement('video')
  )
  // How it stood when it was last stopped: until it first plays, it is to.
  const stood = useRef({ playing: true, at: 0 })
  const begun = useRef(false)
  // Covered, whether it is to play on once it is on show.
  const resume = useRef(false)
  const coveredNow = useRef(covered)
  coveredNow.current = covered
  const play = useCallback((): void => {
    const own = node.src
    const started: Promise<void> | undefined = node.play()
    started?.catch((error: unknown) => {
      // One stopped before it began is no failure.
      const refused = (error as { name?: string } | null)?.name
      if (refused === 'AbortError' || node.src !== own) return
      latest.current.onError?.()
    })
  }, [node])

  useLayoutEffect(() => {
    const events: Array<[string, () => void]> = [
      [
        'play',
        () => {
          begun.current = true
        }
      ],
      ['loadeddata', () => latest.current.onShows?.()],
      [
        'error',
        () => {
          if (node.hasAttribute('src')) latest.current.onError?.()
        }
      ]
    ]
    for (const [name, hear] of events) node.addEventListener(name, hear)
    return () => {
      for (const [name, hear] of events) node.removeEventListener(name, hear)
    }
  }, [node])
  useLayoutEffect(() => {
    const place = box.current as unknown as HTMLElement | null
    if (out || place == null) return
    node.controls = true
    node.playsInline = true
    node.tabIndex = 0
    Object.assign(node.style, {
      width: '100%',
      height: '100%',
      display: 'block'
    })
    node.src = uri
    place.append(node)
    // One made again goes on from where the last one was stopped.
    const { playing, at } = stood.current
    if (at > 0) node.currentTime = at
    if (coveredNow.current) resume.current = playing
    else if (playing) play()
    return () => {
      stood.current = {
        playing: resume.current || !node.paused || !begun.current,
        at: node.currentTime
      }
      resume.current = false
      takeOut(node)
      node.remove()
    }
  }, [out, uri, node, play])
  useEffect(() => {
    node.setAttribute('aria-label', label)
  }, [node, label])

  const was = useRef(covered)
  useEffect(() => {
    if (was.current === covered) return
    was.current = covered
    if (!node.isConnected) return
    if (covered) {
      resume.current = !node.paused
      node.pause()
    } else {
      if (resume.current) play()
      resume.current = false
    }
  }, [covered, node, play])
  useImperativeHandle(
    props.player,
    () => ({
      pause: () => {
        resume.current = false
        begun.current = true
        node.pause()
      },
      // A browser's viewer has no share sheet.
      pauseForSheet: () => undefined,
      sheetClosed: () => undefined
    }),
    [node]
  )
  return <View ref={box} style={{ width: props.width, height: props.height }} />
}
