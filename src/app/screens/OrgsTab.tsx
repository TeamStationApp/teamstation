import React, { useMemo, useRef } from 'react'
import { Text, View } from 'react-native'

import { compareNames } from '../../common/nameOrder'
import type { SeasonRef } from '../../common/seasons'
import { Card, ListCard, ListRow, SectionHeader } from '../components'
import { PagedListEmpty } from '../components/PagedListEnd'
import { Reveal, useLeaving } from '../components/Reveal'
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

/** One section of an Orgs tab, as `useLeaving` keeps it. */
type OrgsSection = 'league' | 'season'
const sectionKey = (section: OrgsSection): string => section

/**
 * A division's Orgs tab: its parent league, then its parent season, in the
 * Season screen's Parent League format. A division with no season shows its
 * league alone. The league is drawn only once the read the viewer holds
 * names it (`league` null until then, or when that read failed); with
 * neither row the tab says so. Rows that a re-read brings or takes grow in
 * and collapse out, the empty text giving way to them.
 */
export function DivisionOrgs(props: {
  league: OrgsLeague | null
  season: SeasonRef | null
  onOpenLeague?: (leagueId: string) => void
  onOpenSeason?: (seasonId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { league, season } = props
  const sections = useMemo(
    () =>
      [
        ...(league == null ? [] : ['league' as const]),
        ...(season == null ? [] : ['season' as const])
      ] satisfies OrgsSection[],
    // By presence alone: the host builds the league afresh each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [league == null, season == null]
  )
  const drawn = useLeaving(sections, sectionKey)
  // The last league and season drawn, for a row that is on its way out.
  const kept = useRef({ league, season })
  if (league != null) kept.current.league = league
  if (season != null) kept.current.season = season
  const shownLeague = kept.current.league
  const shownSeason = kept.current.season
  const gap = theme.rem(theme.spaceLgRem)
  return (
    <View style={styles.page}>
      {/* What goes takes the page's gap beside it along. */}
      <Reveal shown={sections.length === 0} gapAfter={gap}>
        <PagedListEmpty
          list={NOTHING_LISTED}
          none={
            <Card>
              <Text style={styles.muted}>No organizations you can see</Text>
            </Card>
          }
        />
      </Reveal>
      {drawn.entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          gapBefore={item === 'season' ? gap : 0}
          gapAfter={item === 'league' ? gap : 0}
          onGone={() => {
            drawn.gone(key)
          }}
        >
          {key === 'league' && shownLeague != null ? (
            <LeagueSection
              league={shownLeague}
              onOpenLeague={props.onOpenLeague}
            />
          ) : (
            shownSeason != null && (
              <View style={styles.section}>
                <SectionHeader title="Parent Season" />
                <ListCard>
                  <ListRow
                    title={shownSeason.name}
                    subtitle="Season"
                    group={{
                      kind: 'league',
                      id: shownLeague?.id ?? null,
                      name: shownLeague?.name ?? '',
                      uri: shownLeague?.imageUrl ?? null
                    }}
                    onPress={
                      props.onOpenSeason == null
                        ? undefined
                        : () => {
                            props.onOpenSeason?.(shownSeason.id)
                          }
                    }
                  />
                </ListCard>
              </View>
            )
          )}
        </Reveal>
      ))}
    </View>
  )
}

/** An Orgs tab's list, which holds what it holds: nothing to load or retry. */
const NOTHING_LISTED = {
  loading: false,
  empty: true,
  error: null,
  refresh: async () => {}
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
    return compareNames(a.name, b.name)
  })
}

/**
 * A team's Orgs tab: its own parent league, when it has one, then every
 * division it is in, most recent first, each with its season and league. A
 * re-read that brings or takes the league or a division grows it in or
 * collapses it out, the rows below moving along.
 */
export function TeamOrgs(props: {
  league: OrgsLeague | null
  divisions: OrgsDivision[]
  onOpenLeague?: (leagueId: string) => void
  onOpenDivision?: (divisionId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const divisions = useMemo(
    () => orderOrgsDivisions(props.divisions),
    [props.divisions]
  )
  const rows = useLeaving(divisions, divisionKey)
  const kept = useRef(props.league)
  if (props.league != null) kept.current = props.league
  const league = kept.current
  const gap = theme.rem(theme.spaceLgRem)
  return (
    <View style={styles.page}>
      <Reveal shown={props.league != null} gapAfter={gap}>
        {league != null && (
          <LeagueSection league={league} onOpenLeague={props.onOpenLeague} />
        )}
      </Reveal>
      <Reveal shown={divisions.length > 0} gapBefore={gap}>
        <View style={styles.section}>
          <SectionHeader title="Divisions" note={String(divisions.length)} />
          <ListCard>
            {rows.entries.map(({ key, item: division, shown, fresh }) => (
              <Reveal
                key={key}
                shown={shown}
                appear={fresh}
                onGone={() => {
                  rows.gone(key)
                }}
              >
                <ListRow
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
              </Reveal>
            ))}
          </ListCard>
        </View>
      </Reveal>
    </View>
  )
}

const divisionKey = (division: OrgsDivision): string => division.id

const getStyles = cacheStyles((theme: Theme) => ({
  page: {
    gap: theme.rem(theme.spaceLgRem),
    // The last card's shadow, which the tab's edge would cut off.
    paddingBottom: theme.rem(theme.spaceSmRem)
  },
  // The section gap of the Season, Division, Team and League screens.
  section: { gap: theme.rem(theme.spaceMdRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  }
}))
