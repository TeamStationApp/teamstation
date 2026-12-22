import React from 'react'
import { Text, View } from 'react-native'

import { BASEBALL_STAT_FLAGS, type StatFlags } from '../../common/statFlags'
import { useTheme } from '../theme/ThemeContext'
import { battingColumnsFor, pitchingColumnsFor } from './statColumns'

const meanings: Record<string, string> = {
  GP: 'Games played',
  PA: 'Plate appearances',
  AB: 'At bats',
  AVG: 'Batting average',
  OBP: 'On-base percentage',
  OPS: 'On-base percentage plus slugging percentage',
  SLG: 'Slugging percentage',
  H: 'Hits',
  E: 'Errors',
  '1B': 'Single',
  '2B': 'Doubles',
  '3B': 'Triples',
  HR: 'Home runs',
  RBI: 'Runs batted in',
  R: 'Runs scored',
  BB: 'Base on balls (walks)',
  SO: 'Strikeouts',
  'K-L': 'Strikeouts Looking',
  HBP: 'Hit by pitch',
  SAC: 'Sacrifice hits & bunts',
  SF: 'Sacrifice flies',
  ROE: 'Reached on error',
  FC: "Hit into fielder's choice",
  SB: 'Stolen bases',
  'SB%': 'Stolen base percentage',
  CS: 'Caught stealing',
  PIK: 'Picked off',
  IP: 'Innings pitched',
  GS: 'Games started',
  BF: 'Batters faced',
  '#P': 'Number of pitches',
  LBFP: 'Pitch count at the first pitch to the last batter faced',
  S: 'Strikes',
  W: 'Wins',
  L: 'Losses',
  SV: 'Saves',
  SVO: 'Save opportunities',
  BS: 'Blown saves',
  'SV%': 'Save percentage',
  ER: 'Earned runs',
  ERA: 'Earned run average',
  WHIP: 'Walks and hits per inning pitched',
  LOB: 'Runners left on base',
  BK: 'Balks',
  WP: 'Wild pitches',
  BAA: 'Opponent batting average',
  ILP: 'Illegal pitches',
  HRX: 'Home runs over the limit (each an at-bat and an out)',
  'SAC-SL': 'Sacrifice slaps',
  MBA: 'Modified batting average: hits plus times reached on error, per at-bat'
}

/**
 * What a label means under these flags: AVG names the slowpitch at-bat rule
 * where a home run over the limit is one.
 */
export function meaningOf(
  label: string,
  flags: StatFlags = BASEBALL_STAT_FLAGS
): string | undefined {
  if (label === 'AVG' && flags.homeRunLimit)
    return `${meanings.AVG}; a home run over the limit is an at-bat and an out`
  return meanings[label]
}

/**
 * What a key of these labels says, as a key of its own: a page cross-fades
 * its stats key when this changes.
 */
export function statsKeyId(
  labels: readonly string[],
  flags: StatFlags
): string {
  return labels.map(label => `${label} ${meaningOf(label, flags)}`).join('|')
}

/**
 * Labels stay beside the first line; wrapped meanings align beneath themselves.
 * TV draws this too, and has no Reanimated: a fade around it is its page's.
 */
export function StatsKey({
  kind,
  color,
  fontSize,
  columns,
  flags = BASEBALL_STAT_FLAGS
}: {
  color?: string
  fontSize?: number
  /** The rules' flags: the columns drawn, and AVG's meaning. */
  flags?: StatFlags
} & (
  | { kind: 'box'; columns: readonly string[] }
  /** The columns drawn beside it; those the flags call for unless given. */
  | { kind: 'batting' | 'pitching'; columns?: readonly string[] }
)): React.ReactElement {
  const theme = useTheme()
  const labels = [
    ...new Set(
      columns ??
        (kind === 'batting'
          ? battingColumnsFor(flags)
          : pitchingColumnsFor(flags)
        ).map(column => column.label)
    )
  ]
  const split = Math.ceil(labels.length / 2)
  return (
    <View
      testID={`${kind}-stats-key`}
      style={{
        flexDirection: 'row',
        gap: theme.rem(0.75),
        padding: theme.rem(0.75)
      }}
    >
      {[labels.slice(0, split), labels.slice(split)].map((column, index) => (
        <View
          key={index}
          style={{ flex: 1, minWidth: 0, gap: theme.rem(0.25) }}
        >
          {column.map(label => (
            <View
              key={label}
              style={{ flexDirection: 'row', alignItems: 'flex-start' }}
            >
              <Text
                style={{
                  color: color ?? theme.primaryTextColor,
                  fontFamily: theme.boldTextFont,
                  fontWeight: '700',
                  fontSize: fontSize ?? theme.rem(0.75)
                }}
              >
                {label}
              </Text>
              <Text
                style={{
                  color: color ?? theme.primaryTextColor,
                  fontFamily: theme.regularTextFont,
                  fontSize: fontSize ?? theme.rem(0.75)
                }}
              >
                {' '}
                -{' '}
              </Text>
              <Text
                style={{
                  flex: 1,
                  color: color ?? theme.primaryTextColor,
                  fontFamily: theme.regularTextFont,
                  fontSize: fontSize ?? theme.rem(0.75)
                }}
              >
                {meaningOf(label, flags)}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  )
}
