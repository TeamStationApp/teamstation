import React, { useMemo, useRef } from 'react'
import { Text, View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { useMovedAround } from './Moved'
import { MovedReveal } from './MovedReveal'
import { Reveal, useLeaving } from './Reveal'
import { warningCardStyles } from './warningCard'

/** One line of the card. */
export interface WarningLine {
  key: string
  text: string
}

const CARD = 'card'
const keyOf = (line: WarningLine): string => line.key

/**
 * The yellow card of warnings, a line each. It grows in with its first and
 * shrinks out, whole, with its last; a line that comes or goes in it moves the
 * ones under it. Draws nothing without one.
 */
export function WarningLines({
  lines,
  gap,
  testID
}: {
  lines: readonly WarningLine[]
  /** The gap the page leaves above it. */
  gap: number
  testID?: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = warningCardStyles(theme)
  // Worked out again on every draw of its host: the same lines are the same
  // list to `useLeaving`.
  const said = JSON.stringify(lines)
  const steady = useMemo(() => JSON.parse(said) as WarningLine[], [said])
  // As the last one goes, the card goes whole, with its lines as they were.
  const kept = useRef(steady)
  if (steady.length > 0) kept.current = steady
  const { entries, gone } = useLeaving(kept.current, keyOf)
  const first = entries.findIndex(entry => entry.shown)
  // With Reduce Motion on the card moves whole, unless the change resized it:
  // then the lines in it do.
  const { moved, resized } = useMovedAround(new Map([[CARD, said]]))
  return (
    <MovedReveal shown={steady.length > 0} size={said} gapBefore={gap}>
      <View style={styles.card} testID={testID}>
        {entries.map(({ key, item, shown, fresh }, index) => (
          <Reveal
            key={key}
            shown={shown}
            appear={fresh}
            layout={shown && resized.has(CARD) ? moved : undefined}
            gapBefore={index > first ? theme.rem(0.5) : 0}
            gapAfter={index < first ? theme.rem(0.5) : 0}
            onGone={() => {
              gone(key)
            }}
          >
            <Text style={styles.text}>{item.text}</Text>
          </Reveal>
        ))}
      </View>
    </MovedReveal>
  )
}
