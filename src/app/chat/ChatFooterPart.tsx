import React from 'react'
import {
  Platform,
  type StyleProp,
  Text,
  type TextStyle,
  type View
} from 'react-native'
import Animated from 'react-native-reanimated'

import { useRevealAtRest } from '../components/Reveal'
import { useLaneStands } from './BubbleFrame'
import { useSlide } from './chatMotion'
import { ChatSlide } from './ChatSlide'

/**
 * A part of a bubble's footer that stays as one beside it comes or goes: it
 * slides to its new place. The footer stands at the bubble's right edge, so
 * its parts are placed from there (`end`): the bubble easing to a new width
 * moves none of them by itself.
 */
export function ChatFooterPart(props: {
  end: React.RefObject<React.ComponentRef<typeof View> | null>
  /** Names what it stands beside. */
  beside: string
  style: StyleProp<TextStyle>
  children: string
}): React.ReactElement {
  const slide = useSlide(props.beside)
  const rest = useRevealAtRest()
  // Until the lane has its lasting width, a new place in it is no move.
  const stands = useLaneStands()
  if (Platform.OS === 'web')
    return (
      <ChatSlide container={props.end}>
        <Text style={props.style}>{props.children}</Text>
      </ChatSlide>
    )
  return (
    <Animated.Text
      style={props.style}
      layout={stands && !rest ? slide : undefined}
    >
      {props.children}
    </Animated.Text>
  )
}
