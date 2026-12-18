import React, { useState } from 'react'
import { Text, View } from 'react-native'

import type { PlayerTeam } from '../../common/api'
import { Card, ListCard, ListRow } from '../components'
import { Reveal, useLeaving } from '../components/Reveal'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { PlayerCannotLoad } from './PlayerCannotLoad'

export interface PlayerTeamsTabProps {
  /** The player's teams, newest division first, as the server orders them. */
  teams?: PlayerTeam[]
  /** The player could not be read: said where the teams would be. */
  failed?: boolean
  /** Try again: reads the player again. */
  onRetry?: () => void
  onOpenTeam?: (teamId: string, name: string) => void
}

/** One card, or the teams, drawn in the tab's place until the next. */
interface Panel {
  key: number
  status: 'loading' | 'failed' | 'loaded'
}

const panelKey = (panel: Panel): string => String(panel.key)

/**
 * Every team a player has played for, one row per team and division: the
 * team with its logo, the division, the number they wore there and the positions they
 * played. A number belongs to a player on a team, so it is only ever shown
 * beside the team it was worn on. Until they are in it says that they are
 * loading, or that they could not be, each giving way to the next as the
 * Settings tab's cards do.
 */
export function PlayerTeamsTab(props: PlayerTeamsTabProps): React.ReactElement {
  const { teams, failed = false, onRetry, onOpenTeam } = props
  const styles = getStyles(useTheme())
  const status = teams != null ? 'loaded' : failed ? 'failed' : 'loading'
  const [panels, setPanels] = useState<Panel[]>([{ key: 0, status }])
  const [panel] = panels
  if (panel.status !== status) setPanels([{ key: panel.key + 1, status }])
  const { entries, gone } = useLeaving(panels, panelKey)

  return (
    <View>
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          onGone={() => {
            gone(key)
          }}
        >
          {item.status === 'failed' ? (
            <PlayerCannotLoad
              message={lstrings.player_cannot_load}
              onRetry={onRetry}
            />
          ) : item.status === 'loading' ? (
            <Card>
              <Text style={styles.muted}>{lstrings.player_loading}</Text>
            </Card>
          ) : (
            <Teams teams={teams ?? []} onOpenTeam={onOpenTeam} />
          )}
        </Reveal>
      ))}
    </View>
  )
}

function Teams(props: {
  teams: PlayerTeam[]
  onOpenTeam?: PlayerTeamsTabProps['onOpenTeam']
}): React.ReactElement {
  const { teams, onOpenTeam } = props
  const styles = getStyles(useTheme())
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
