/**
 * UI MOCKUP ONLY: step 2's season list for one league. The Auto-Scheduler
 * works inside one season per league, so tapping a season picks it and goes
 * back; the run's divisions are then that season's.
 */
import React from 'react'
import { Text, View } from 'react-native'

import { ListCard, ListRow, Screen } from '../../components'
import { CardThemeScope } from '../../components/ActionRow'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { chooseSeason, leagueOf, useMock } from './mockStore'

export function SeasonPickScreen({
  leagueId,
  onDone
}: {
  leagueId: string
  onDone: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const mock = useMock()
  const league = leagueOf(mock, leagueId)
  if (league == null)
    return (
      <Screen>
        <Text style={styles.meta}>This league isn’t in the schedule.</Text>
      </Screen>
    )
  const chosen = mock.seasonByLeague[league.id]
  return (
    <Screen wide>
      <View style={styles.page}>
        <View>
          <Text accessibilityRole="header" style={styles.title}>
            Select season
          </Text>
          <Text style={styles.meta}>{league.name}</Text>
        </View>
        <Text style={styles.meta}>
          The Auto-Scheduler works inside one season. Only this season’s
          divisions are grouped and scheduled.
        </Text>
        <CardThemeScope>
          <ListCard>
            {league.seasons.map(season => {
              const count = league.divisions.filter(d => d.seasonId === season.id).length
              return (
                <ListRow
                  key={season.id}
                  title={season.name}
                  subtitle={`${season.dates} · ${count} ${count === 1 ? 'division' : 'divisions'}`}
                  emblemIcon="event"
                  selected={season.id === chosen}
                  badgeLabel={season.id === chosen ? 'Selected' : undefined}
                  accessibilityLabel={`${season.name}${season.id === chosen ? ', selected' : ''}`}
                  onPress={() => {
                    chooseSeason(league.id, season.id)
                    onDone()
                  }}
                />
              )
            })}
          </ListCard>
        </CardThemeScope>
      </View>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1), paddingBottom: theme.rem(4) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
