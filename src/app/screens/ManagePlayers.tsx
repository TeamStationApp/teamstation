import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'

import type { ManagePage, TeamStationClient } from '../../common/api'
import { DangerText, PersonEmblem } from '../components'
import { ActionRow, CardThemeScope } from '../components/ActionRow'
import { EasedHeader } from '../components/EasedHeader'
import { EasedSwap } from '../components/EasedSwap'
import { MotionListCard } from '../components/MotionListCard'
import { StateCrossFade } from '../components/StateCrossFade'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export function ManagePlayers({
  client,
  teamId,
  teamName,
  people,
  onChanged,
  onNotice
}: {
  client: TeamStationClient
  teamId: string
  teamName: string
  people: ManagePage['people']
  onChanged: () => void
  /** Says over the page that a player was removed. */
  onNotice?: (message: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [pictures, setPictures] = useState<Record<string, string | null>>({})
  const players = people
    .filter(person =>
      person.teams.some(team => team.id === teamId && team.isPlayer === true)
    )
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
  const confirmation = useConfirmedAction(
    client,
    `${teamId}:${teamName}:${players.map(p => p.userId).join(',')}`,
    { keepDrawn: true }
  )
  useEffect(() => {
    let live = true
    setPictures({})
    client.roster(teamId).then(
      rows => {
        if (live)
          setPictures(
            Object.fromEntries(
              rows.map(row => [String(row.userId), row.avatarUrl])
            )
          )
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [client, teamId])
  return (
    <View style={styles.section}>
      <EasedHeader title="Manage Players" note={String(players.length)} />
      <EasedSwap id={players.length === 0 ? 'none' : 'listed'}>
        {players.length === 0 ? (
          <Text style={styles.hint}>No players on the roster yet.</Text>
        ) : (
          <CardThemeScope>
            <MotionListCard quiet>
              {players.map(person => (
                <ActionRow
                  key={person.userId}
                  title={person.displayName}
                  detail={person.emails.join(' · ')}
                  leading={
                    <StateCrossFade id={pictures[String(person.userId)] ?? ''}>
                      <PersonEmblem
                        userId={person.userId}
                        name={person.displayName}
                        uri={pictures[String(person.userId)]}
                      />
                    </StateCrossFade>
                  }
                  end={
                    <DangerText
                      label="Remove"
                      accessibilityLabel={`Remove ${person.displayName}`}
                      disabled={confirmation.busy}
                      style={{ minWidth: 48, alignItems: 'center' }}
                      onPress={() => {
                        confirmation.open({
                          title: `Remove ${person.displayName} from ${teamName}?`,
                          detail:
                            "They come off the roster, and the team's roles they hold here go too.",
                          label: `Remove ${person.displayName}`,
                          fallback: 'Player could not be removed. Try again.',
                          run: async current => {
                            await client.removePerson(
                              'team',
                              teamId,
                              person.userId
                            )
                            if (current()) {
                              onNotice?.(
                                `${person.displayName} was removed from ${teamName}`
                              )
                              onChanged()
                            }
                          }
                        })
                      }}
                    />
                  }
                />
              ))}
            </MotionListCard>
          </CardThemeScope>
        )}
      </EasedSwap>
      {confirmation.sheet}
    </View>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  hint: { fontSize: theme.rem(0.875), color: theme.secondaryTextColor }
}))
