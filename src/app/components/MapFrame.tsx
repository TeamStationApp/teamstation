import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'

import { FadeSlot } from './FadeSlot'
import { FADE_IN_MS, InPlaceFade } from './InPlaceFade'
import { MAP_FRAME_READY_MS } from './pinMapDocument'
import { PinMapUnavailable } from './PinMapUnavailable'
import { useSceneSeen } from './sceneShown'

const typeOf = (data: unknown): unknown =>
  data == null || typeof data !== 'object'
    ? undefined
    : (data as { type?: unknown }).type

/** Starts and stops the frame's ready wait. */
export interface ReadyTimer {
  set: (run: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

/** The browser's own timer. */
const realReadyTimer: ReadyTimer = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>)
  }
}

/**
 * Draws a map's document on the web, in `/mapFrame.html` under a sandbox.
 *
 * A document in `srcdoc` would take the page's policy, which refuses inline
 * script. The frame's own URL escapes that, and the sandbox, with no
 * `allow-same-origin`, leaves it an opaque origin, so Google's code reaches
 * none of the app's storage, cookies or page. The popups are its terms links.
 *
 * The frame says when it is ready and is sent the document. One that has not
 * said so within `readyMs` of starting gives way to the panel, but goes on
 * loading beneath it, so a slow connection still gets its map. What a document
 * does after that, as Google's telling its host it cannot draw, is left to it
 * and its host: only a new frame, from Retry in either panel, starts it again.
 *
 * A map on a screen mounted beneath another keeps its space and starts
 * nothing until that screen is first on show, so a page opened by its address
 * loads no map for the one under it. Once started it stays as it stood.
 *
 * A new frame fades in under the old one fading out, and the panel fades over
 * them; the box they are in never moves.
 */
export function MapFrame({
  html,
  title,
  testID,
  point,
  onMessage,
  readyMs = MAP_FRAME_READY_MS,
  readyTimer = realReadyTimer
}: {
  html: string
  title: string
  testID: string
  /** Where the map is, for the panel. */
  point: { latitude: number; longitude: number }
  /** Whatever else the frame posts. */
  onMessage?: (data: unknown) => void
  readyMs?: number
  /** The ready wait's timer, swapped out in tests. */
  readyTimer?: ReadyTimer
}): React.ReactElement {
  const seen = useSceneSeen()
  // The newest frame: one fading out lets go of its ref after the next one
  // has taken it.
  const frame = useRef<HTMLIFrameElement | null>(null)
  const hold = useCallback((node: HTMLIFrameElement | null) => {
    if (node != null) frame.current = node
  }, [])
  const heard = useRef(onMessage)
  heard.current = onMessage
  const [attempt, setAttempt] = useState(0)
  const retry = (): void => {
    setAttempt(value => value + 1)
  }
  // Each start has a number of its own: a document that comes back while its
  // old frame still fades out gets a new frame, for that one has already said
  // it is ready and never says so again.
  const wanted = `${attempt}:${html}`
  const [started, setStarted] = useState({ wanted, start: 0 })
  let { start } = started
  if (started.wanted !== wanted) {
    start++
    setStarted({ wanted, start })
  }
  const [stalled, setStalled] = useState<number>()
  // In the commit that inserts the frame, so its ready can't arrive first.
  useLayoutEffect(() => {
    if (!seen) return
    const wait = readyTimer.set(() => {
      setStalled(start)
    }, readyMs)
    const listen = (event: MessageEvent): void => {
      const target = frame.current?.contentWindow
      if (event.source == null || event.source !== target) return
      const type = typeOf(event.data)
      if (type === 'teamstation:mapFrameReady') {
        readyTimer.clear(wait)
        setStalled(undefined)
        // `*` because an opaque origin has no name; `target` is this frame's.
        target.postMessage({ type: 'teamstation:mapDocument', html }, '*')
      } else if (type === 'teamstation:mapRetry') setAttempt(value => value + 1)
      else heard.current?.(event.data)
    }
    window.addEventListener('message', listen)
    return () => {
      readyTimer.clear(wait)
      window.removeEventListener('message', listen)
    }
  }, [seen, start, html, readyMs, readyTimer])
  const late = stalled === start
  return (
    <View testID={seen ? undefined : `${testID}-held`} style={styles.box}>
      {seen && (
        <InPlaceFade id={String(start)}>
          <iframe
            ref={hold}
            data-testid={testID}
            title={title}
            src="/mapFrame.html"
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
            allow="fullscreen"
            style={late ? BENEATH_PANEL : FRAME}
          />
        </InPlaceFade>
      )}
      <FadeSlot shown={late} style={styles.panel}>
        <PinMapUnavailable
          latitude={point.latitude}
          longitude={point.longitude}
          onRetry={retry}
        />
      </FadeSlot>
    </View>
  )
}

const HEIGHT = 260

/**
 * A frame on show names no `visibility`: a covered screen is hidden by its
 * scene's, which a `visible` in here would draw it through.
 */
const FRAME: React.CSSProperties = {
  display: 'block',
  border: 0,
  width: '100%',
  height: HEIGHT,
  borderRadius: 16
}

/** Goes, and out of the keyboard's reach, once the panel over it is whole. */
const BENEATH_PANEL: React.CSSProperties = {
  ...FRAME,
  visibility: 'hidden',
  transition: `visibility ${FADE_IN_MS + 50}ms`
}

const styles = StyleSheet.create({
  box: { width: '100%', height: HEIGHT },
  panel: { ...StyleSheet.absoluteFill }
})
