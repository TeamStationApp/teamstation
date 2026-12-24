import React from 'react'
import { View } from 'react-native'

/**
 * Where each base's square sits, in tenths of a square: first on the right,
 * second at the top, third on the left, as the infield reads from behind
 * the plate.
 */
const PLACES = [
  { left: 27, top: 17 },
  { left: 15, top: 3 },
  { left: 3, top: 17 }
] as const
/** Home, below the others: drawn only for a play with an out there. */
const HOME = { left: 15, top: 31 } as const

/**
 * The three bases as a small diamond: a square turned on its corner for
 * each, outlined, and filled for each base in `filled` (0 first, 1 second,
 * 2 third). A fourth, home, is drawn only when `filled` has it (3). `square`
 * is each base's side; the diamond is four squares wide and three tall, or
 * 4.4 with home. The lineup rows show where a runner stands; the Double
 * Play rows show the bases the play tags. Plain views, so it draws the same
 * on the web and on a phone.
 */
export function BaseDiamond({
  filled,
  color,
  outline = color,
  square = 10,
  accessibilityLabel
}: {
  filled: readonly number[]
  /** The filled bases' fill and outline. */
  color: string
  /** The empty bases' outline. */
  outline?: string
  square?: number
  accessibilityLabel?: string
}): React.ReactElement {
  const home = filled.includes(3)
  return (
    <View
      testID="base-diamond"
      accessibilityLabel={accessibilityLabel}
      accessibilityElementsHidden={accessibilityLabel == null}
      importantForAccessibility={
        accessibilityLabel == null ? 'no-hide-descendants' : 'auto'
      }
      style={{ width: square * 4, height: square * (home ? 4.4 : 3) }}
    >
      {(home ? [...PLACES, HOME] : PLACES).map((place, base) => {
        const on = filled.includes(base)
        return (
          <View
            key={base}
            testID={on ? 'base-filled' : 'base-empty'}
            style={{
              position: 'absolute',
              left: (place.left * square) / 10,
              top: (place.top * square) / 10,
              width: square,
              height: square,
              transform: [{ rotate: '45deg' }],
              borderWidth: 1,
              borderColor: on ? color : outline,
              backgroundColor: on ? color : 'transparent'
            }}
          />
        )
      })}
    </View>
  )
}
