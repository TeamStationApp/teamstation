import React, { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'

import type { DoublePlayKind } from './doublePlay'
import { OutcomePicker } from './OutcomePicker'
import type { OutcomePickerProps } from './outcomePickerProps'
import type { ContactKind, Outcome } from './scoringContract'
import { CONTROL_DECK_HEIGHT, CONTROL_GAP } from './ScoringControlAppearance'

/** One active picker owns both menus, including delayed pointer releases. */
export function OutcomeControls({
  onActive,
  onChoose,
  onDoublePlay,
  onPanels,
  bunting = true,
  ...props
}: Omit<OutcomePickerProps, 'onChoose' | 'onDoublePlay' | 'contactKind'> & {
  onChoose: (outcome: Outcome, contactKind: ContactKind) => void
  /** A double play from Swing in Play's or Bunt in Play's menu, as that contact. */
  onDoublePlay?: (kind: DoublePlayKind, contactKind: ContactKind) => void
  /** The game's rules allow bunts; without, Swing in Play fills the column. */
  bunting?: boolean
}): React.ReactElement {
  const [active, setActive] = useState<ContactKind>()
  useEffect(() => {
    onActive(active != null)
  }, [active, onActive])
  // One menu's panels may still be leaving as the other's come.
  const [drawn, setDrawn] = useState<readonly ContactKind[]>([])
  const report = useCallback((kind: ContactKind, on: boolean) => {
    setDrawn(kinds =>
      on === kinds.includes(kind)
        ? kinds
        : on
          ? [...kinds, kind]
          : kinds.filter(other => other !== kind)
    )
  }, [])
  const panels = drawn.length > 0
  useEffect(() => {
    if (!panels) return
    onPanels?.(true)
    return () => {
      onPanels?.(false)
    }
  }, [panels, onPanels])
  return (
    <View style={{ gap: CONTROL_GAP, height: CONTROL_DECK_HEIGHT }}>
      {(bunting ? (['bunt', 'swing'] as const) : (['swing'] as const)).map(
        kind => (
          <OutcomePicker
            {...props}
            key={kind}
            contactKind={kind}
            fill={!bunting}
            disabled={props.disabled || (active != null && active !== kind)}
            onActive={value => {
              setActive(current =>
                value ? kind : current === kind ? undefined : current
              )
            }}
            onPanels={on => {
              report(kind, on)
            }}
            onChoose={outcome => {
              onChoose(outcome, kind)
            }}
            onDoublePlay={
              onDoublePlay == null
                ? undefined
                : doublePlay => {
                    onDoublePlay(doublePlay, kind)
                  }
            }
          />
        )
      )}
    </View>
  )
}
