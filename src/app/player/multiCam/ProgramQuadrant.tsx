import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import { cutAt, type DirectorCut } from './directorTimeline'
import type { Rect } from './layout'

/**
 * The auto-director's program, in the grid's upper-right quadrant.
 *
 * Nothing is streamed or encoded for it: on every animation frame it draws
 * the `<video>` of the tile on air at the grid's wall time, which is already
 * playing in its own quadrant, into a canvas. So a cut shows the instant the
 * timeline makes it. hls.js plays from a same-origin MediaSource, which a
 * canvas may draw. Should drawing ever fail, the quadrant stays dark and the
 * outline on the tile still shows the choice.
 */

export interface ProgramQuadrantProps {
  rect: Rect
  cuts: DirectorCut[]
  wallNow: () => number | null
  elementOf: (videoId: string) => unknown
  onAir: (videoId: string | null) => void
}

export function ProgramQuadrant(
  props: ProgramQuadrantProps
): React.ReactElement {
  const { rect, cuts, wallNow, elementOf, onAir } = props
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [caption, setCaption] = useState('')

  useEffect(() => {
    let frame = 0
    let shown: string | null | undefined
    let said = ''
    const draw = (): void => {
      const wall = wallNow()
      const cut = wall == null ? null : cutAt(cuts, wall)
      const element =
        cut == null
          ? undefined
          : (elementOf(cut.videoId) as HTMLVideoElement | undefined)
      const target = canvas.current
      if (target != null && element != null && element.videoWidth > 0) {
        if (target.width !== element.videoWidth) {
          target.width = element.videoWidth
          target.height = element.videoHeight
        }
        try {
          target
            .getContext('2d')
            ?.drawImage(element, 0, 0, target.width, target.height)
        } catch {}
      }
      const onAirNow = cut?.videoId ?? null
      if (onAirNow !== shown) {
        shown = onAirNow
        onAir(onAirNow)
      }
      const text =
        cut == null
          ? ''
          : `${cut.rule} · ${cut.confidence.toFixed(2)} · ${cut.at.slice(11, 23)}Z`
      if (text !== said) {
        said = text
        setCaption(text)
      }
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [cuts, wallNow, elementOf, onAir])

  return (
    <View
      pointerEvents="none"
      role="img"
      aria-label="Auto-director program"
      style={{
        position: 'absolute',
        left: rect.x,
        top: rect.y,
        width: rect.w,
        height: rect.h,
        backgroundColor: '#000',
        zIndex: 1
      }}
    >
      <canvas
        ref={canvas}
        style={{ width: '100%', height: '100%', objectFit: 'contain' }}
      />
      <Text
        style={{
          position: 'absolute',
          left: 8,
          top: 6,
          color: '#fff',
          backgroundColor: 'rgba(0,0,0,0.55)',
          paddingHorizontal: 6,
          paddingVertical: 2,
          borderRadius: 4,
          fontSize: 12,
          fontWeight: '600'
        }}
      >
        {caption === '' ? 'Auto' : `Auto · ${caption}`}
      </Text>
    </View>
  )
}
