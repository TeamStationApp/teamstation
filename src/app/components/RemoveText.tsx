import React, { createContext, useContext } from 'react'

import { DangerText } from './DangerText'

/**
 * Whether a write that locks the screen is out, which each control that can't
 * be pressed meanwhile reads itself: the cards they are in are not drawn as
 * one goes out or answers.
 */
export const ControlsBusy = createContext(false)

/** A control that can't be pressed only while a write is out keeps its look. */
export const LIT = { opacity: 1 }

/** A card's Remove, which does nothing while `ControlsBusy` and looks as it did. */
export function RemoveText({
  accessibilityLabel,
  locked,
  onPress
}: {
  accessibilityLabel: string
  /** Dimmed, and does nothing. */
  locked: boolean
  onPress: () => void
}): React.ReactElement {
  const busy = useContext(ControlsBusy)
  return (
    <DangerText
      label="Remove"
      accessibilityLabel={accessibilityLabel}
      disabled={locked || busy}
      style={!locked && busy && LIT}
      onPress={onPress}
    />
  )
}
