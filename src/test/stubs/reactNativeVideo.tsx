/**
 * `react-native-video` for the player's native specs
 * (`scripts/build-player-native-tests.mjs`), which render `VideoView.native`
 * in a browser bundle: the real package resolves there to its web component,
 * which takes none of the props the phone players are given.
 *
 * `Video` draws a `<div data-video-props>` holding the props it was handed,
 * functions left out, so a spec reads what `VideoView.native` asked the
 * player for. Its ref answers the calls the handle makes and records them.
 */
import React, { forwardRef, useImperativeHandle, useRef } from 'react'

export enum BufferingStrategyType {
  DEFAULT = 'Default',
  DISABLE_BUFFERING = 'DisableBuffering',
  DEPENDING_ON_MEMORY = 'DependingOnMemory'
}

export enum ViewType {
  TEXTURE = 0,
  SURFACE = 1,
  SURFACE_SECURE = 2
}

export interface VideoRef {
  seek: (time: number, tolerance?: number) => void
  pause: () => void
  resume: () => void
  setSource: (source: unknown) => void
  calls: Array<{ name: string; args: unknown[] }>
}

/**
 * Every `Video` drawn, with the props it was last given and the calls its
 * ref received, so a spec can fire its events (`onLoad`, `onProgress`, …).
 */
export const drawnVideos: Array<{
  props: Record<string, unknown>
  calls: VideoRef['calls']
}> = []

const Video = forwardRef<VideoRef, Record<string, unknown>>(
  function Video(props, ref) {
    const entry = useRef<(typeof drawnVideos)[number] | null>(null)
    if (entry.current == null) {
      entry.current = { props, calls: [] }
      drawnVideos.push(entry.current)
    }
    entry.current.props = props
    const calls = entry.current.calls
    useImperativeHandle(
      ref,
      () => ({
        calls,
        seek: (...args: unknown[]) => calls.push({ name: 'seek', args }),
        pause: () => calls.push({ name: 'pause', args: [] }),
        resume: () => calls.push({ name: 'resume', args: [] }),
        setSource: (...args: unknown[]) =>
          calls.push({ name: 'setSource', args })
        // One ref for as long as it is drawn, as the package's: the handle takes
        // a new one for a new player.
      }),
      [calls]
    )
    const shown = Object.fromEntries(
      Object.entries(props).filter(
        ([key, value]) =>
          key !== 'children' && key !== 'style' && typeof value !== 'function'
      )
    )
    return (
      <div data-video-props={JSON.stringify(shown)}>
        {props.children as React.ReactNode}
      </div>
    )
  }
)

export default Video
