import React, { useEffect, useState } from 'react'
import { Text, View } from 'react-native'

import type {
  LevelPeople,
  RosterSection,
  TeamStationClient
} from '../../common/api'
import { Card } from '../components'
import { peopleAdds, PeopleList } from '../components/PeopleList'
import { useSceneReveals } from '../components/sceneShown'
import { StateCrossFade } from '../components/StateCrossFade'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface LevelPeopleTabProps {
  client: TeamStationClient
  kind: 'league' | 'division'
  id: string
  /** A player, opened on their page, narrowed to the division it was. */
  onOpenPlayer?: (
    userId: string,
    name: string,
    from?: { divisionId?: string }
  ) => void
  /** Anybody else, as a profile, for whoever manages the level's people. */
  onOpenPerson?: (userId: string, name: string) => void
  /** The level's name, for the adds' accessible labels. */
  name?: string
  /**
   * The level's Add People screen, which Add Staff and Add Spectator open
   * for its administrators.
   */
  onAddPeople?: (role?: 'admin') => void
}

/**
 * A division's or league's People tab: its people in the roster's sections,
 * with no Players (the server lists nobody for playing). A league shows only
 * its Admins and Staff, and its administrators get Add Admin and Add Staff. A
 * division's Admins, Staff and Spectators show their header and count even
 * when empty, and its administrators get Add Staff and Add Spectator beside
 * them. Your own row
 * opens your profile here, including when you also play on a team the level
 * reaches, because that player page has no section for this level. Anyone
 * else's player row opens their page. Every other row opens a profile for
 * the level's administrators, coaches and assistants.
 */
export function LevelPeopleTab(props: LevelPeopleTabProps): React.ReactElement {
  const { client, kind, id, onOpenPlayer, onOpenPerson, onAddPeople } = props
  const styles = getStyles(useTheme())
  const [answer, setAnswer] = useState<LevelPeople | undefined>()
  const [error, setError] = useState<string | undefined>()

  // A role, a player's settings or a removal, on a screen pushed over this.
  const reveals = useSceneReveals()
  useEffect(() => {
    let live = true
    client
      .levelPeople(kind, id)
      .then(found => {
        if (live) {
          setAnswer(found)
          setError(undefined)
        }
      })
      .catch((caught: unknown) => {
        if (live)
          setError(
            caught instanceof Error ? caught.message : 'People could not load'
          )
      })
    return () => {
      live = false
    }
  }, [client, id, kind, reveals])

  // A league lists its admins and staff only: no family or spectators.
  const people =
    kind === 'league'
      ? answer?.people.filter(person => LEAGUE_KEPT.includes(person.section))
      : answer?.people

  // The people take the place of what the tab said while they were read, and
  // of the people before them when somebody has joined, left or changed role.
  return (
    <StateCrossFade
      id={
        people != null
          ? `filled ${people.map(person => `${person.section}:${person.userId}`).join(' ')}`
          : error != null
            ? 'failed'
            : 'loading'
      }
      sequential
    >
      {answer == null || people == null ? (
        <Card>
          <Text style={styles.muted}>{error ?? lstrings.common_loading}</Text>
        </Card>
      ) : (
        <View style={styles.sections}>
          <PeopleList
            people={people}
            kept={kind === 'league' ? LEAGUE_KEPT : KEPT}
            adds={
              answer.admin && onAddPeople != null
                ? leagueAdds(kind, peopleAdds(props.name ?? '', onAddPeople))
                : undefined
            }
            onOpen={person => {
              if (person.self && onOpenPerson != null)
                return () => {
                  onOpenPerson(person.userId, person.shortName)
                }
              if (person.isPlayer && onOpenPlayer != null)
                return () => {
                  onOpenPlayer(
                    person.userId,
                    person.shortName,
                    kind === 'division' ? { divisionId: id } : undefined
                  )
                }
              if (answer.manages && onOpenPerson != null)
                return () => {
                  onOpenPerson(person.userId, person.shortName)
                }
              return undefined
            }}
          />
        </View>
      )}
    </StateCrossFade>
  )
}

const KEPT: readonly RosterSection[] = ['admin', 'staff', 'spectator']
const LEAGUE_KEPT: readonly RosterSection[] = ['admin', 'staff']

/** A league adds admins and staff; a division spectators too. */
function leagueAdds(
  kind: 'league' | 'division',
  adds: ReturnType<typeof peopleAdds>
): ReturnType<typeof peopleAdds> {
  if (kind !== 'league') return adds
  return { admin: adds.admin, staff: adds.staff }
}

const getStyles = cacheStyles((theme: Theme) => ({
  // As the page spaces them.
  sections: { gap: theme.rem(theme.spaceLgRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
