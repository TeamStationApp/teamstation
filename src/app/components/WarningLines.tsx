import React, { useMemo, useRef } from 'react'
import { Platform, Text, View } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { useCarriedWords } from './Moved'
import { MovedReveal } from './MovedReveal'
import { Reveal, useLeaving } from './Reveal'
import { warningCardStyles } from './warningCard'

/** One line of the card. */
export interface WarningLine {
  key: string
  text: string
}

const keyOf = (line: WarningLine): string => line.key

/** The same for the same lines. */
const linesSaid = (lines: readonly WarningLine[]): string =>
  JSON.stringify(lines)

/**
 * What decides the height of a card of these lines, as `MovedReveal` asks. On
 * the web not the lines: they ease theirs, so in the render that changes them
 * the card is as tall as it was, and moves whole.
 */
const cardSize = (lines: readonly WarningLine[]): string =>
  Platform.OS !== 'web' ? linesSaid(lines) : lines.length > 0 ? 'card' : ''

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
      size={cardSize(lines)}
      gapBefore={gap}
    >
      <WarningCard lines={lines} testID={testID} />
    </MovedReveal>
  )
}

/**
 * The card itself: a line that comes or goes in it moves the ones under it,
 * the same with Reduce Motion on, once a card that moves too is out of sight.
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
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const said = useCarriedWords(linesSaid(lines), box)
  const steady = useMemo(() => JSON.parse(said) as WarningLine[], [said])
  const { entries, gone } = useLeaving(steady, keyOf)
  const first = entries.findIndex(entry => entry.shown)
  return (
    <View ref={box} style={styles.card} testID={testID}>
      {entries.map(({ key, item, shown, fresh }, index) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          eases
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
