import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  type BaseAnimationBuilder,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import {
  Reveal,
  useLeaving,
  useRevealAtRest,
  useStill
} from '../components/Reveal'
import { useMotionPreference } from '../components/useMotionPreference'
import { eased } from './chatMotion'

const NOTHING: string[] = []
const itself = (id: string): string => id

interface CrossfadeProps {
  id: string | undefined
  style?: StyleProp<ViewStyle>

  children: React.ReactNode
}

/**
 * What `id` names, crossfading in place with what it named before: the old,
 * drawn as it last was, fades out as the new fades in. With no `id` it draws
 * nothing. What it first draws stands there at once. A change of height is
 * its parent's to ease (`Reveal`).
 */
export function ChatCrossfade(props: FadeProps): React.ReactElement | null {
  if (!useStill()) return <Fading {...props} />
  if (props.id == null) return null
  if (props.style == null) return <>{props.children}</>
  return <View style={props.style}>{props.children}</View>
}

interface FadeProps extends CrossfadeProps {
  /**
   * With Reduce Motion on, the new comes once the old has gone: for what
   * holds them cutting off all beyond it, and taking the new one's height at
   * once.
   */
  inTurn?: boolean
  /** On a phone, its own move as what is beside it comes or goes. */
  layout?: BaseAnimationBuilder
}

function Fading({
  inTurn = false,
  layout,
  ...props
}: FadeProps): React.ReactElement {
  const reduced = useMotionPreference(true)
  if (inTurn && reduced) return <InTurn {...props} />
  if (Platform.OS === 'web') return <AtOnce {...props} />
  return <Native {...props} layout={layout} />
}

/**
 * On a phone Reanimated itself fades out what is taken away, where it stood,
 * so what is on show costs no more than a view: a history row has several.
 */
function Native({
  id,
  style,
  layout,
  children
}: CrossfadeProps & { layout?: BaseAnimationBuilder }): React.ReactElement {
  const rest = useRevealAtRest()
  const drawn = useRef(false)
  const last = useRef(id)
  const comes = useRef(false)
  if (last.current !== id) {
    last.current = id
    comes.current = drawn.current && !rest
  }
  useEffect(() => {
    drawn.current = true
  }, [])
  return (
    <>
      {id != null && (
        <Animated.View
          key={id}
          entering={comes.current ? FADE_IN : undefined}
          exiting={rest ? undefined : FADE_OUT}
          layout={layout}
          style={style}
        >
          {children}
        </Animated.View>
      )}
    </>
  )
}

function InTurn({ id, style, children }: CrossfadeProps): React.ReactElement {
  const [held, setHeld] = useState(id)
  const kept = useRef(children)
  if (held === id) kept.current = children
  const opacity = useSharedValue(1)
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const latest = useRef(id)
  latest.current = id
  const swap = useCallback(() => {
    setHeld(latest.current)
  }, [])
  useEffect(() => {
    if (held === id) opacity.value = withTiming(1, eased(160))
    else
      opacity.value = withTiming(0, eased(120), done => {
        if (done === true) scheduleOnRN(swap)
      })
  }, [held, id, opacity, swap])
  return (
    <Animated.View
      style={[held !== id && { pointerEvents: 'none' as const }, animated]}
    >
      {held != null && (
        <View key={held} style={style}>
          {kept.current}
        </View>
      )}
    </Animated.View>
  )
}

function AtOnce({ id, style, children }: CrossfadeProps): React.ReactElement {
  const ids = useMemo(() => (id == null ? NOTHING : [id]), [id])
  const { entries, gone } = useLeaving(ids, itself)
  return (
    <>
      {entries.map(({ key, shown, fresh }) => (
        <Reveal
          brisk
          key={key}
          still
          shown={shown}
          appear={fresh}
          onGone={() => {
            gone(key)
          }}
          style={style}
        >
          {children}
        </Reveal>
      ))}
    </>
  )
}
