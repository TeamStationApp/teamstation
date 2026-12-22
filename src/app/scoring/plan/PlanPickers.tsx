import React, { useCallback, useRef, useState } from 'react'
import { View } from 'react-native'

import { PlanFieldPicker } from './PlanFieldPicker'

/** The picker for one cell: where its card stands, and the card itself. */
export interface PlanPickerCard {
  /** Names the cell: another's card comes as this one goes. */
  key: string
  top: number
  left: number
  props: React.ComponentProps<typeof PlanFieldPicker>
}

/**
 * The field picker, and each one closed since that has yet to go back to its
 * cell: picking for another cell sends one card home as the next comes.
 */
export function PlanPickers({
  card,
  node
}: {
  card: PlanPickerCard | undefined
  /** The open card's own view, for the web's presses and focus. */
  node: React.RefObject<React.ComponentRef<typeof View> | null>
}): React.ReactElement {
  const [{ key, id, leaving }, setDrawn] = useState<{
    key: string | undefined
    id: number
    leaving: Array<{ id: number; card: PlanPickerCard }>
  }>({ key: card?.key, id: 0, leaving: [] })
  // The card as it was last drawn, for it to leave as.
  const last = useRef(card)
  if (key !== card?.key)
    setDrawn({
      key: card?.key,
      id: id + 1,
      leaving:
        last.current == null
          ? leaving
          : [...leaving, { id, card: last.current }]
    })
  else last.current = card
  const gone = useCallback((which: number) => {
    setDrawn(drawn => ({
      ...drawn,
      leaving: drawn.leaving.filter(each => each.id !== which)
    }))
  }, [])
  return (
    <>
      {[...leaving, ...(card == null ? [] : [{ id, card }])].map(each => {
        const open = card != null && each.id === id
        const { top, left, props } = each.card
        return (
          <View
            key={each.id}
            ref={open ? node : undefined}
            style={{
              position: 'absolute',
              top,
              left,
              zIndex: open ? 20 : 18,
              pointerEvents: open ? undefined : 'none'
            }}
          >
            <PlanFieldPicker
              {...props}
              shown={open}
              onGone={() => {
                gone(each.id)
              }}
            />
          </View>
        )
      })}
    </>
  )
}
