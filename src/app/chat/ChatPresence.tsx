import React, { useEffect, useRef } from 'react'
import { View } from 'react-native'

import { Reveal, type RevealProps, useStill } from '../components/Reveal'
import { OutOfLanes } from './BubbleFrame'
import { useDrawn } from './chatMotion'

type HostView = React.ComponentRef<typeof View>

/** Longer than a fade out takes. */
const FADED_MS = 200

/**
 * A `Reveal` made only once there is something to show: what is on show when
 * this first draws stands there, and later it comes and goes.
 */
export function ChatPresence(props: PresenceProps): React.ReactElement | null {
  if (!useStill()) return <Coming {...props} />
  return props.shown ? <Reveal brisk {...props} /> : null
}

interface PresenceProps extends RevealProps {
  shown: boolean
  /**
   * While it goes it keeps the width it had and asks its parent for none, for
   * a parent as wide as what it holds.
   */
  outgoing?: boolean
}

function Coming({
  shown,
  outgoing = false,
  onGone,
  gapBefore = 0,
  children,
  ...rest
}: PresenceProps): React.ReactElement | null {
  const { drawn, gone } = useDrawn(shown)
  const first = useRef(true)
  useEffect(() => {
    first.current = false
  }, [])
  const box = useRef<HostView>(null)
  const width = useRef<number | undefined>(undefined)
  if (shown) width.current = undefined
  else if (outgoing)
    width.current ??= box.current?.getBoundingClientRect().width
  // Fading in place, it plays its exit in a copy put where it was: taken away
  // with the box around it, the copy would go at once.
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(leaving.current)
    },
    []
  )
  if (!drawn) return null
  const piece = (
    <Reveal
      brisk
      {...rest}
      // Around an outgoing piece the gap is its box's to take back.
      gapBefore={outgoing ? 0 : gapBefore}
      shown={shown}
      appear={!first.current}
      onGone={() => {
        if (outgoing) leaving.current = setTimeout(gone, FADED_MS)
        else gone()
        onGone?.()
      }}
    >
      {outgoing && gapBefore > 0 ? (
        <View style={{ paddingTop: gapBefore }}>{children}</View>
      ) : (
        children
      )}
    </Reveal>
  )
  if (!outgoing) return piece
  return (
    <View
      ref={box}
      style={[
        gapBefore > 0 && { marginTop: -gapBefore },
        width.current != null &&
          width.current > 0 && {
            width: width.current,
            marginRight: -width.current
          }
      ]}
    >
      <OutOfLanes out={!shown}>{piece}</OutOfLanes>
    </View>
  )
}
