import React, { useRef, useState } from 'react'
import { type StyleProp, View, type ViewStyle } from 'react-native'

import { FadeView } from './FadeView'

/** What was drawn before a change, fading out over what replaced it. */
interface Outgoing {
  id: number
  children: React.ReactNode
}

/** What is shown spans the view, as its words did before it. */
const INCOMING: ViewStyle = { alignSelf: 'stretch' }

/** An outgoing layer lies exactly over the place its words were drawn in. */
const OUTGOING: ViewStyle = {
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0
}

/**
 * Its children, drawn anew whenever `value` changes: what was drawn fades out
 * in the place it stood, a layer over the new, as what replaces it fades in
 * (`FadeView`), a cross-fade with or without Reduce Motion. Drawn first, they
 * stand at once: only a change on a screen already showing moves. Its layers
 * are its own views, so when it goes with everything around it, nothing of it
 * is left behind to fade.
 */
export function FadeOnChange({
  value,
  style,
  children
}: {
  /** What its children say: a change of it is what cross-fades. */
  value: string
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const [drawn, setDrawn] = useState(value)
  const [generation, setGeneration] = useState(0)
  const [outgoing, setOutgoing] = useState<Outgoing[]>([])
  // Its children as last drawn: what fades out when the value changes.
  const last = useRef(children)
  if (value !== drawn) {
    const was = last.current
    const id = generation + 1
    setDrawn(value)
    setGeneration(id)
    setOutgoing(list => [...list, { id, children: was }])
  }
  last.current = children
  // Until its value first changes there is nothing to fade: one plain view,
  // so a face drawn on every screen update (a pitch button's) costs next to
  // nothing more than its words.
  if (generation === 0)
    return (
      <View style={style}>
        <View style={INCOMING}>{children}</View>
      </View>
    )
  return (
    <View style={style}>
      <FadeView key={generation} shown from={0} style={INCOMING}>
        {children}
      </FadeView>
      {outgoing.map(layer => (
        <FadeView
          key={`was-${layer.id}`}
          shown={false}
          from={1}
          style={OUTGOING}
          onHidden={() => {
            setOutgoing(list => list.filter(each => each.id !== layer.id))
          }}
        >
          {layer.children}
        </FadeView>
      ))}
    </View>
  )
}
