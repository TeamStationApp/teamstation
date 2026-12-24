import React, { createContext, useContext, useRef } from 'react'
import { View } from 'react-native'

const Widths = createContext<Map<string, number> | null>(null)

/**
 * Keeps the widths its `HeldWidth`s measured, by `name`, while what it holds
 * is mounted anew: a list's row that starts to collapse (`EasingRow`) draws
 * its card in another view, and a button still held there would otherwise
 * have no width to keep.
 */
export function HeldWidths(props: {
  children: React.ReactNode
}): React.ReactElement {
  const widths = useRef(new Map<string, number>())
  return (
    <Widths.Provider value={widths.current}>{props.children}</Widths.Provider>
  )
}

/**
 * Around one `Button` in a row of them: while `held`, it is no narrower than
 * it was at rest. A busy button shows a spinner in place of its label, and
 * its neighbours would otherwise jump beside the finger that pressed it.
 */
export function HeldWidth(props: {
  held: boolean
  /** Tells it from the others under one `HeldWidths`. */
  name: string
  children: React.ReactNode
}): React.ReactElement {
  const { held, name, children } = props
  const own = useRef(new Map<string, number>())
  const widths = useContext(Widths) ?? own.current
  return (
    <View
      style={held && { minWidth: widths.get(name) }}
      onLayout={event => {
        if (!held) widths.set(name, event.nativeEvent.layout.width)
      }}
    >
      {children}
    </View>
  )
}
