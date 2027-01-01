import React, { useEffect, useState } from 'react'
import { View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameRulesForGame } from '../../common/gameRules/forGame'
import { isSoftball, type SoftballRules } from '../../common/gameRules/types'
import { ListCard, ListRow, SectionHeader } from '../components'
import { FadeOnChange } from '../components/FadeOnChange'
import { Reveal } from '../components/Reveal'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  GAME_RULE_ROWS,
  type GameRuleRow,
  ruleSetName,
  settingText
} from './gameRuleRows'

/** A game's value for a setting: each team's own home run limit where they differ. */
function gameSettingText(
  row: GameRuleRow,
  rules: SoftballRules,
  { homeRunLimit, pending }: GameRulesForGame
): string {
  if (row.key !== 'homeRunLimit') return settingText(row, rules)
  if (pending.includes('homeRuns')) return lstrings.game_rules_between_choose
  const [home, away] = [homeRunLimit.home, homeRunLimit.away].map(limit =>
    settingText(row, { ...rules, homeRunLimit: limit })
  )
  return home === away
    ? home
    : sprintf(lstrings.game_rules_limits_by_side, home, away)
}

/**
 * A softball game's rules, read only, in its Game Settings: the set and the
 * six settings as the game is scored by them. It grows in with their read;
 * a Baseball game has no such section. `revision` reads them again, once the
 * game's teams or division moved. Memoized: its page draws again on every
 * keystroke.
 */
export const GameRulesSection = React.memo(function GameRulesSection({
  client,
  gameId,
  revision,
  gap
}: {
  client: TeamStationClient
  gameId: string
  revision: string
  /** The gap its page leaves before it. */
  gap: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [game, setGame] = useState<GameRulesForGame>()
  useEffect(() => {
    let live = true
    client.gameRules(gameId).then(
      answer => {
        if (live) setGame(answer.rules)
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, gameId, revision])
  const rows = (
    current: GameRulesForGame,
    rules: SoftballRules
  ): React.ReactElement[] =>
    [
      { label: lstrings.game_rules_rule_set, text: ruleSetName(rules) },
      ...GAME_RULE_ROWS.map(row => ({
        label: row.label,
        text: gameSettingText(row, rules, current)
      }))
    ].map(({ label, text }) => (
      <FadeOnChange key={label} value={text}>
        <ListRow
          title={label}
          titleNumberOfLines={0}
          subtitle={text}
          subtitleNumberOfLines={0}
        />
      </FadeOnChange>
    ))
  const rules = game?.rules
  const shown = rules != null && isSoftball(rules)
  return (
    <Reveal shown={shown} gapBefore={gap}>
      {shown && (
        <View style={styles.section}>
          <SectionHeader title={lstrings.game_rules_title} />
          <ListCard>{rows(game!, rules)}</ListCard>
        </View>
      )}
    </Reveal>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) }
}))
