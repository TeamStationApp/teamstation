import React, { useMemo } from 'react'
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

/** What decides the height of a card of these lines, as `MovedReveal` asks. */
export const linesSize = (lines: readonly WarningLine[]): string =>
  JSON.stringify(lines)

/**
 * The yellow card of warnings, a line each. It grows in with its first and
 * shrinks out, whole, with its last. Draws nothing without one.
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
  return (
    <MovedReveal
      shown={lines.length > 0}
      size={linesSize(lines)}
      gapBefore={gap}
    >
      <WarningCard lines={lines} testID={testID} />
    </MovedReveal>
  )
}

/**
 * The card itself, for a `MovedReveal` whose `size` is its `linesSize`: a line
 * that comes or goes in it moves the ones under it.
 */
export function WarningCard({
  lines,
  testID
}: {
  lines: readonly WarningLine[]
  testID?: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = warningCardStyles(theme)
  // Worked out again on every draw of its host: the same lines are the same
  // list to `useLeaving`.
  const said = linesSize(lines)
  const steady = useMemo(() => JSON.parse(said) as WarningLine[], [said])
  const { entries, gone } = useLeaving(steady, keyOf)
  const first = entries.findIndex(entry => entry.shown)
  // With Reduce Motion on the card moves whole, unless the change resized it:
  // then the lines in it do.
  const { moved, resized } = useMovedAround(new Map([[CARD, said]]))
  return (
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
  )
}
