import React from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextStyle,
  type View
} from 'react-native'
import Animated from 'react-native-reanimated'

import { useRevealAtRest, useStill } from '../components/Reveal'
import { useLaneStands } from './BubbleFrame'
import { ChatCrossfade } from './ChatCrossfade'
import { useSlide } from './chatMotion'
import { ChatSlide } from './ChatSlide'

/**
 * A part of a bubble's footer that stays as one beside it comes or goes: it
 * slides to its new place. The footer stands at the bubble's right edge, so
 * its parts are placed from there (`end`): the bubble easing to a new width
 * moves none of them by itself.
 */
export function ChatFooterPart(props: PartProps): React.ReactElement | null {
  if (!useStill()) return <Sliding {...props} />
  return props.shown === false ? null : (
    <Text style={props.style} accessibilityLabel={props.label}>
      {props.children}
    </Text>
  )
}

interface PartProps {
  end: React.RefObject<React.ComponentRef<typeof View> | null>
  /** Names what it stands beside. */
  beside: string
  style: StyleProp<TextStyle>
  /** Whether it is there, for one that fades in and out; one without always is. */
  shown?: boolean
  /** Said in place of its words by a screen reader. */
  label?: string
  children: string
}

function Sliding(props: PartProps): React.ReactElement {
  const slide = useSlide(props.beside)
  const rest = useRevealAtRest()
  // Until the lane has its lasting width, a new place in it is no move.
  const stands = useLaneStands()
  const words = (
    <Text style={props.style} accessibilityLabel={props.label}>
      {props.children}
    </Text>
  )
  const id = props.shown === true ? 'shown' : undefined
  if (Platform.OS === 'web') {
    const part = <ChatSlide container={props.end}>{words}</ChatSlide>
    return props.shown == null ? (
      part
    ) : (
      <ChatCrossfade id={id}>{part}</ChatCrossfade>
    )
  }
  const layout = stands && !rest ? slide : undefined
  return props.shown == null ? (
    <Animated.Text style={props.style} layout={layout}>
      {props.children}
    </Animated.Text>
  ) : (
    <ChatCrossfade id={id} layout={layout}>
      {words}
    </ChatCrossfade>
  )
}
