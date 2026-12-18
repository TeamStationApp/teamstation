import React from 'react'
import { Text } from 'react-native'

import type { PlayerTeam } from '../../common/api'
import { Card, ListCard, ListRow } from '../components'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface PlayerTeamsTabProps {
  /** The player's teams, newest division first, as the server orders them. */
  teams?: PlayerTeam[]
  onOpenTeam?: (teamId: string, name: string) => void
}

/**
 * Every team a player has played for, one row per team and division: the
 * team with its logo, the division, the number they wore there and the positions they
 * played. A number belongs to a player on a team, so it is only ever shown
 * beside the team it was worn on.
 */
export function PlayerTeamsTab(props: PlayerTeamsTabProps): React.ReactElement {
  const { teams, onOpenTeam } = props
  const styles = getStyles(useTheme())

  if (teams == null) {
    return (
      <Card>
        <Text style={styles.muted}>{lstrings.player_loading}</Text>
      </Card>
    )
  }
  if (teams.length === 0) {
    return (
      <Card>
        <Text style={styles.muted}>{lstrings.player_teams_empty}</Text>
      </Card>
    )
  }
  return (
    <ListCard>
      {teams.map(team => {
        const subtitle = [team.divisionName, ...team.positions]
          .filter(part => part != null && part !== '')
          .join(' · ')
        const jersey = team.jersey?.trim() ?? ''
        return (
          <ListRow
            key={`${team.teamId} ${team.divisionId ?? ''}`}
            title={team.teamName}
            subtitle={subtitle === '' ? undefined : subtitle}
            group={{
              kind: 'team',
              id: team.teamId,
              name: team.teamName,
              uri: team.logoUrl
            }}
            trailing={jersey === '' ? undefined : `#${jersey}`}
            onPress={
              onOpenTeam == null
                ? undefined
                : () => {
                    onOpenTeam(team.teamId, team.teamName)
                  }
            }
          />
        )
      })}
    </ListCard>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
