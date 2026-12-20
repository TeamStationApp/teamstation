import React from 'react'
import { View } from 'react-native'

import type { SeasonRef } from '../../common/seasons'
import { ListCard, ListRow, SectionHeader } from '../components'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** A league as an Orgs row draws it. */
export interface OrgsLeague {
  id: string
  name: string
  imageUrl: string | null
}

/** A division on a team's Orgs tab, with what it belongs to. */
export interface OrgsDivision {
  id: string
  name: string
  imageUrl: string | null
  leagueId: string | null
  leagueName: string | null
  leaguePictureUrl: string | null
  season: SeasonRef | null
  startsOn: string | null
}

/**
 * A division's Orgs tab: its parent league, then its parent season, in the
 * Season screen's Parent League format. A division with no season shows its
 * league alone.
 */
export function DivisionOrgs(props: {
  league: OrgsLeague
  season: SeasonRef | null
  onOpenLeague?: (leagueId: string) => void
  onOpenSeason?: (seasonId: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { league, season } = props
  return (
    <View style={styles.page}>
      <LeagueSection {...props} />
      {season != null && (
        <View style={styles.section}>
          <SectionHeader title="Parent Season" />
          <ListCard>
            <ListRow
              title={season.name}
              subtitle="Season"
              group={{
                kind: 'league',
                id: league.id,
                name: league.name,
                uri: league.imageUrl
              }}
              onPress={
                props.onOpenSeason == null
                  ? undefined
                  : () => {
                      props.onOpenSeason?.(season.id)
                    }
              }
            />
          </ListCard>
        </View>
      )}
    </View>
  )
}

function LeagueSection(props: {
  league: OrgsLeague
  onOpenLeague?: (leagueId: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { league } = props
  return (
    <View style={styles.section}>
      <SectionHeader title="Parent League" />
      <ListCard>
        <ListRow
          title={league.name}
          group={{
            kind: 'league',
            id: league.id,
            name: league.name,
            uri: league.imageUrl
          }}
          onPress={
            props.onOpenLeague == null
              ? undefined
              : () => {
                  props.onOpenLeague?.(league.id)
                }
          }
        />
      </ListCard>
    </View>
  )
}

/** "Spring 2027 • Season · Riverside LL", or the league alone. */
export function orgsDivisionLine(division: OrgsDivision): string | undefined {
  const parts = [
    division.season == null ? null : `${division.season.name} • Season`,
    division.leagueName
  ].filter((part): part is string => part != null && part !== '')
  return parts.length === 0 ? undefined : parts.join(' · ')
}

/** Most recent first: by start date, newest at the top, oldest at the bottom. */
export function orderOrgsDivisions(divisions: OrgsDivision[]): OrgsDivision[] {
  return [...divisions].sort((a, b) => {
    const aStart = a.startsOn ?? ''
    const bStart = b.startsOn ?? ''
    if (aStart !== bStart) return aStart < bStart ? 1 : -1
    return a.name.localeCompare(b.name)
  })
}

/**
 * A team's Orgs tab: its own parent league, when it has one, then every
 * division it is in, most recent first, each with its season and league.
 */
export function TeamOrgs(props: {
  league: OrgsLeague | null
  divisions: OrgsDivision[]
  onOpenLeague?: (leagueId: string) => void
  onOpenDivision?: (divisionId: string) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const divisions = orderOrgsDivisions(props.divisions)
  return (
    <View style={styles.page}>
      {props.league != null && (
        <LeagueSection
          league={props.league}
          onOpenLeague={props.onOpenLeague}
        />
      )}
      {divisions.length > 0 && (
        <View style={styles.section}>
          <SectionHeader title="Divisions" note={String(divisions.length)} />
          <ListCard>
            {divisions.map(division => (
              <ListRow
                key={division.id}
                title={division.name}
                subtitle={orgsDivisionLine(division)}
                group={{
                  kind: 'division',
                  id: division.id,
                  leagueId: division.leagueId,
                  name: division.name,
                  uri: division.imageUrl,
                  leagueUri: division.leaguePictureUrl
                }}
                onPress={
                  props.onOpenDivision == null
                    ? undefined
                    : () => {
                        props.onOpenDivision?.(division.id)
                      }
                }
              />
            ))}
          </ListCard>
        </View>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(theme.spaceLgRem) },
  section: { gap: theme.rem(theme.spaceXsRem) }
}))
