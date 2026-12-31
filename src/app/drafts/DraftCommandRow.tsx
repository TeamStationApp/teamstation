import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, View } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'

import { useKept } from '../components/Expanding'
import { useLeavingCopy } from '../components/leavingCopy'
import {
  easeOutCubic,
  ENTER_MS,
  EXIT_MS,
  steadyTiming,
  useStateMotion
} from '../components/stateMotion'
import { useUmpireStyles } from '../umpires/shared'

/** One command of a started draft's row. */
export interface DraftCommand {
  key: string
  /** Whether it slides as one before it comes or goes. */
  slides: boolean
  button: React.ReactElement
}

const keyOf = (command: DraftCommand): string => command.key

/**
 * A started draft's commands, in a row that wraps. With motion on one that
 * comes or goes fades and the others slide beside it; under Reduce Motion the
 * row's host cross-fades it whole.
 */
export function DraftCommandRow({
  commands
}: {
  commands: DraftCommand[]
}): React.ReactElement {
  const s = useUmpireStyles()
  const motion = useStateMotion()
  const kept = useKept(commands, keyOf)
  const eases = motion.reducedMotion ? undefined : motion
  return (
    <View style={s.row}>
      {kept.map(({ key, item, open, appear }) => {
        if (Platform.OS === 'web' && eases != null)
          return (
            <FadingCommand
              key={key}
              open={open}
              appear={appear}
              slides={item.slides}
            >
              {item.button}
            </FadingCommand>
          )
        return open ? (
          <Animated.View
            key={key}
            entering={eases?.entering}
            exiting={eases?.exiting}
            layout={item.slides ? eases?.layout : undefined}
          >
            {item.button}
          </Animated.View>
        ) : null
      })}
    </View>
  )
}

/**
 * One command on the web. It leaves out of the row's flow, over the place in
 * the row where it stands as it goes, and moves with the row. Reanimated's
 * own exit would put it where the page last drew it anew: where it stood
 * before the last pick's rows moved it.
 */
function FadingCommand({
  open,
  appear,
  slides,
  children
}: {
  open: boolean
  appear: boolean
  slides: boolean
  children: React.ReactElement
}): React.ReactElement | null {
  const motion = useStateMotion()
  const view = useRef<React.ComponentRef<typeof Animated.View>>(null)
  const stood = useRef<{ left: number; top: number; width: number } | null>(
    null
  )
  // Read before the render that takes it out of the flow is drawn.
  if (open) stood.current = null
  else if (stood.current == null && view.current != null) {
    const node = view.current as unknown as HTMLElement
    stood.current = {
      left: node.offsetLeft,
      top: node.offsetTop,
      width: node.getBoundingClientRect().width
    }
  }
  const [faded, setFaded] = useState(false)
  if (open && faded) setFaded(false)
  const wanted = useRef(open)
  wanted.current = open
  const opacity = useSharedValue(appear ? 0 : 1)
  const headed = useRef(appear ? 0 : 1)
  const ended = useCallback((): void => {
    if (!wanted.current) setFaded(true)
  }, [])
  useEffect(() => {
    const to = open ? 1 : 0
    if (headed.current === to) return
    headed.current = to
    opacity.value = steadyTiming(
      to,
      { duration: open ? ENTER_MS : EXIT_MS, easing: easeOutCubic },
      finished => {
        'worklet'
        if (finished === true) scheduleOnRN(ended)
      }
    )
  }, [open, opacity, ended])
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }))
  const outOfReach = useLeavingCopy(!open)
  if (!open && faded) return null
  return (
    <Animated.View
      ref={view}
      {...outOfReach}
      aria-hidden={!open}
      layout={open && slides ? motion.layout : undefined}
      style={[
        stood.current != null && {
          position: 'absolute' as const,
          pointerEvents: 'none' as const,
          ...stood.current
        },
        fading
      ]}
    >
      {children}
    </Animated.View>
  )
}
