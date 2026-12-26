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
  MBA: 'Modified batting average: hits plus times reached on error, per at-bat',
  QAB: 'Quality at bats: 3 or more pitches after 2 strikes, 6 or more pitches, an extra-base hit, a hard hit ball, a walk, a sacrifice bunt or a sacrifice fly',
  'QAB%': 'Quality at bats per plate appearance',
  'PA/BB': 'Plate appearances per walk',
  'BB/K': 'Walks per strikeout',
  'C%': 'Contact percentage: at bats without a strikeout',
  HHB: "Hard hit balls: line drives, ground balls that reach the outfield, and balls a radar read at the division's hard-hit speed or faster",
  'LD%': 'Line drive percentage',
  'FB%': 'Fly ball percentage',
  'GB%': 'Ground ball percentage',
  BABIP: 'Batting average on balls in play',
  'BA/RISP': 'Batting average with runners in scoring position',
  '2OUTRBI': '2-out runs batted in',
  XBH: 'Extra-base hits',
  TB: 'Total bases',
  PS: 'Pitches seen',
  'PS/PA': 'Pitches seen per plate appearance',
  '2S+3': 'Plate appearances with 3 or more pitches after 2 strikes',
  '2S+3%':
    'Percentage of plate appearances with 3 or more pitches after 2 strikes',
  '6+': 'Plate appearances of 6 or more pitches',
  '6+%': 'Percentage of plate appearances of 6 or more pitches',
  'AB/HR': 'At bats per home run',
  GIDP: 'Hit into ground ball double plays',
  GITP: 'Hit into ground ball triple plays',
  CI: "Reached on catcher's interference",
  'P/IP': 'Pitches per inning',
  'P/BF': 'Pitches per batter faced',
  '<3%': 'Percentage of batters on or out in 3 pitches or fewer',
  LOO: 'Lead-off batters put out',
  '1ST2OUT': 'Innings with the first 2 batters put out',
  '123INN': '1-2-3 innings',
  '<13': 'Innings of 13 pitches or fewer',
  'S%': 'Strike percentage',
  'FPS%': 'First-pitch strike percentage',
  'FPSO%': 'Percentage of first-pitch strikes that ended in an out',
  'FPSW%': 'Percentage of first-pitch strikes that ended in a walk',
  'FPSH%': 'Percentage of first-pitch strikes that ended in a hit',
  'BB/INN': 'Walks per inning',
  '0BBINN': 'Innings without a walk',
  BBS: 'Walks that scored',
  LOBB: 'Lead-off walks',
  LOBBS: 'Lead-off walks that scored',
  'SM%': 'Swing and miss percentage of pitches',
  'K/BF': 'Strikeouts per batter faced',
  'K/BB': 'Strikeouts per walk',
  'WEAK%': 'Percentage of batted balls that were not hard hit',
  'HHB%':
    "Percentage of batted balls that were hard hit: line drives, ground balls that reach the outfield, and balls a radar read at the division's hard-hit speed or faster",
  'GO/AO': 'Ground outs per air out',
  SW: 'Pitches swung at',
  SM: 'Swings and misses',
  FPS: 'First-pitch strikes'
}

/** Labels that mean another thing for a batter than for a pitcher. */
const battingMeanings: Record<string, string> = {
  LOB: 'Runners left on base after making an out'
}
const pitchingMeanings: Record<string, string> = {
  BABIP: 'Opponent batting average on balls in play',
  'BA/RISP': 'Opponent batting average with runners in scoring position'
}

type StatsKind = 'batting' | 'pitching' | 'box'

/**
 * What a label means in this kind of table under these flags: AVG names the
 * slowpitch at-bat rule where a home run over the limit is one.
 */
export function meaningOf(
  label: string,
  flags: StatFlags = BASEBALL_STAT_FLAGS,
  kind: StatsKind = 'box'
): string | undefined {
  if (label === 'AVG' && flags.homeRunLimit)
    return `${meanings.AVG}; a home run over the limit is an at-bat and an out`
  const own =
    kind === 'batting'
      ? battingMeanings
      : kind === 'pitching'
        ? pitchingMeanings
        : undefined
  return own?.[label] ?? meanings[label]
}

/**
 * What a key of these labels says, as a key of its own: a page cross-fades
 * its stats key when this changes.
 */
export function statsKeyId(
  kind: StatsKind,
  labels: readonly string[],
  flags: StatFlags
): string {
  return labels
    .map(label => `${label} ${meaningOf(label, flags, kind)}`)
    .join('|')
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
                {meaningOf(label, flags, kind)}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  )
}
