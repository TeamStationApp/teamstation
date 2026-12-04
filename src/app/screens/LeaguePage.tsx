import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupKind, GroupRef } from '../../common/groupCreation'
import { localityLabel } from '../../common/locality'
import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import type { SeasonSummary } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { type TabCorrection, useChatsTabGate } from '../chat/AgeGate'
import { type ChatLink, ChatLinks } from '../chat/ChatLinks'
import {
  Button,
  Card,
  GroupEmblem,
  HandoffView,
  ListCard,
  ListRow,
  PillTabs,
  SectionHeader,
  SettingsGear,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot
} from '../components'
import { ActionList, CardThemeScope } from '../components/ActionRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { FollowButton } from '../components/FollowButton'
import { PillButton } from '../components/PillTabs'
import { StickySectionLayout } from '../components/StickySectionLayout'
import { TabPages } from '../components/TabPages'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { plural } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import type { GroupLinkChoice } from './GroupScreen'
import { LevelPeopleTab } from './LevelPeopleTab'
import { divisionInSeason } from './seasonNames'
import { useBreakParent } from './useBreakParent'

/** The seasons the Seasons tab reads at a time, and See more adds. */
const SEASON_PAGE = 20
/** The most `GET /seasons` answers at once: a reread's page. */
const SEASON_READ_LIMIT = 50
/** The seasons the Divisions tab shows at first. */
const DIVISION_SEASONS = 2

export interface LeaguePageProps {
  client: TeamStationClient
  detail: GroupDetail
  onOpen: (group: GroupRef) => void
  /** `seasonId`: a division made in that season of the league. */
  onCreate: (
    kind: GroupKind,
    parent: GroupRef,
    locality?: PublicGroup['locality'],
    seasonId?: string
  ) => void
  onSettings: (group: GroupRef) => void
  onLink: (choice: GroupLinkChoice) => void
  onCreateExternal?: (custodian: GroupRef) => void
  /** One of the league's seasons, on its Season screen. */
  onOpenSeason?: (seasonId: string) => void
  /** Create Season, for the league's admins. */
  onCreateSeason?: (league: GroupRef) => void
  /** A player on the People tab, opened on their page. */
  onOpenPlayer?: (userId: string, name: string) => void
  /** Anybody else on the People tab, as their profile. */
  onOpenPerson?: (userId: string, name: string) => void
  /** The group's Add People screen, from Add Staff and Add Spectator. */
  onAddPeople?: (role?: 'admin') => void
  /** Called after a relationship is broken, to load the page again. */
  onChanged: () => void
  chats?: ChatLink[]
  onOpenChat?: (chat: ChatLink) => void
  onLoadChatPreview?: (ids: string[]) => void
  initialTab?: string
  onTab?: (tab: string, correcting?: TabCorrection) => void
}

type TabId = 'seasons' | 'divisions' | 'teams' | 'chats' | 'people'

/**
 * A league: its seasons, its divisions by season, its teams and its people,
 * one tab each; the people for its members and role holders.
 *
 * No schedule: a league outlives many divisions, and their games belong on the
 * division pages. Every division and team here is a child of the league, shown as
 * a card that opens it, with a ⋮ that breaks the link.
 */
export function LeaguePage(props: LeaguePageProps): React.ReactElement {
  const { client, detail, onOpen, onCreate, onLink, initialTab, onTab } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const { group } = detail
  const league: GroupRef = { kind: 'league', id: group.id }
  const tabs = [
    { id: 'seasons' as const, label: 'Seasons' },
    { id: 'divisions' as const, label: 'Divisions' },
    { id: 'teams' as const, label: 'Teams' },
    { id: 'chats' as const, label: 'Chats' },
    // Its members and role holders read the league's people.
    ...(detail.canSeePeople === true
      ? [{ id: 'people' as const, label: 'People' }]
      : [])
  ]
  const allowedTab = (id?: string): TabId =>
    tabs.some(item => item.id === id) ? (id as TabId) : 'seasons'
  const [tab, setTab] = useState<TabId>(allowedTab(initialTab))
  useEffect(() => {
    const next = allowedTab(initialTab)
    setTab(next)
    if (initialTab != null && initialTab !== next) onTab?.(next, true)
    // Tab validity changes when management rights do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, detail.canSeePeople])
  const chooseTab = (next: TabId, correcting?: TabCorrection): void => {
    setTab(next)
    onTab?.(next, correcting)
  }
  // Not Now on the age sheet returns to the tab chosen before Chats.
  useChatsTabGate(tab, 'seasons', chooseTab)
  const [creatingTeam, setCreatingTeam] = useState(false)
  const seasons = useLeagueSeasons(client, detail)
  /** The seasons the Divisions tab shows: two, then five more, then ten. */
  const [shownSeasons, setShownSeasons] = useState(DIVISION_SEASONS)
  /** Create or Add Division, asking for its season first. */
  const [choosingSeason, setChoosingSeason] = useState<
    'create' | 'add' | undefined
  >()
  /** Every season of the league, for that sheet; undefined while read. */
  const [sheetSeasons, setSheetSeasons] = useState<SeasonSummary[]>()
  /** Why the sheet did not open, until the seasons are known again. */
  const [sheetError, setSheetError] = useState('')
  // Each good read of the seasons, the tab's Retry or its next, answers the
  // sheet's error as well.
  useEffect(() => {
    setSheetError('')
  }, [seasons.list])
  const beginSheet = useLatestRequest()
  const breaker = useBreakParent(client, props.onChanged, {
    danger: true,
    cancelLabel: 'Cancel'
  })

  const { headerHeight } = useHeaderSlot()
  const handoff = useHandoff(headerHeight)
  const progress = handoff.progress
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress} style={styles.headerHandoff}>
          <GroupEmblem
            kind="league"
            id={group.id}
            name={group.name}
            uri={group.imageUrl}
            size={1.75}
          />
          <Text style={styles.headerName} numberOfLines={1}>
            {group.name}
          </Text>
        </HandoffView>
      ),
      [
        group.id,
        group.imageUrl,
        group.name,
        progress,
        styles.headerHandoff,
        styles.headerName
      ]
    )
  )

  const divisions = detail.children.filter(child => child.kind === 'division')
  // A team's chips name its divisions with their seasons.
  const divisionNames = new Map(
    divisions.map(division => [
      division.id,
      divisionInSeason(division.name, division.season)
    ])
  )
  const createDivision = (seasonId?: string): void => {
    onCreate('division', league, group.locality, seasonId)
  }
  const addDivision = (seasonId?: string): void => {
    onLink({
      subject: league,
      targetKind: 'division',
      relationship: 'parent',
      direction: 'children',
      ...(seasonId == null ? {} : { seasonId })
    })
  }
  const proceed = (action: 'create' | 'add', seasonId?: string): void => {
    action === 'create' ? createDivision(seasonId) : addDivision(seasonId)
  }
  // The sheet offers every season of the league. In a league the server says
  // has none, as every new league starts, the division makes its own: no
  // season to ask for. Until that is known, nothing is made.
  const seasonFirst = (action: 'create' | 'add'): void => {
    const current = beginSheet()
    setSheetError('')
    const known =
      seasons.error === '' && !seasons.more ? seasons.list : undefined
    if (known?.length === 0) {
      proceed(action)
      return
    }
    setSheetSeasons(known)
    setChoosingSeason(action)
    if (known != null) return
    readEverySeason(client, group.id).then(
      every => {
        if (!current()) return
        if (every.length > 0) {
          setSheetSeasons(every)
          return
        }
        setChoosingSeason(undefined)
        proceed(action)
      },
      () => {
        if (!current()) return
        setChoosingSeason(undefined)
        setSheetError('The seasons could not load. Retry.')
      }
    )
  }
  const seasonsTrouble =
    seasons.error === '' ? null : (
      <View style={styles.trouble}>
        <Text accessibilityRole="alert" style={styles.error}>
          {seasons.error}
        </Text>
        <Button
          label="Retry"
          accessibilityLabel="Retry seasons"
          kind="secondary"
          onPress={() => {
            seasons.retry()
          }}
        />
      </View>
    )
  const leagueEmblem = {
    kind: 'league' as const,
    id: group.id,
    name: group.name,
    uri: group.imageUrl
  }
  const childTeamIds = new Set(
    detail.children.filter(child => child.kind === 'team').map(team => team.id)
  )
  const teams = [
    ...new Map(
      [
        ...detail.children.filter(child => child.kind === 'team'),
        ...detail.keptTeams
      ].map(team => [team.id, team])
    ).values()
  ].sort((a, b) => a.name.localeCompare(b.name))

  return (
    <StickySectionLayout
      onScroll={handoff.handleScroll}
      hero={
        <Card style={styles.identity} ref={handoff.ref}>
          <CardThemeScope>
            <LeagueHeroContent
              client={client}
              detail={detail}
              onSettings={() => {
                props.onSettings(league)
              }}
            />
          </CardThemeScope>
        </Card>
      }
      sections={
        <PillTabs
          tabs={tabs}
          selected={tab}
          onSelect={chooseTab}
          accessibilityLabel="League sections"
        />
      }
    >
      {breaker.error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {breaker.error}
        </Text>
      )}
      <TabPages page={tab} index={tabs.findIndex(item => item.id === tab)}>
        <View key={tab} style={styles.page}>
          {tab === 'seasons' && (
            <View style={styles.section}>
              <SectionHeader
                title="Seasons"
                actions={
                  detail.canManage && props.onCreateSeason != null
                    ? [
                        {
                          label: 'Create',
                          accessibilityLabel: 'Create season',
                          onPress: () => {
                            props.onCreateSeason?.(league)
                          }
                        }
                      ]
                    : undefined
                }
              />
              {seasonsTrouble ??
                (seasons.list?.length === 0 ? (
                  <Card>
                    <Text style={styles.muted}>
                      No seasons in this league yet.
                    </Text>
                  </Card>
                ) : (
                  seasons.list != null && (
                    <ListCard>
                      {seasons.list.map(season => (
                        <ListRow
                          key={season.id}
                          title={season.name}
                          subtitle={seasonPeriodLabel(
                            season.startsOn,
                            season.endsOn
                          )}
                          group={leagueEmblem}
                          onPress={() => {
                            props.onOpenSeason?.(season.id)
                          }}
                        />
                      ))}
                    </ListCard>
                  )
                ))}
              {seasons.error === '' && seasons.more && (
                <Button
                  label="See more"
                  accessibilityLabel="See more seasons"
                  kind="text"
                  busy={seasons.busy}
                  onPress={() => {
                    seasons.more && seasons.loadMore().catch(() => undefined)
                  }}
                />
              )}
            </View>
          )}
          {tab === 'divisions' && (
            <View style={styles.section}>
              <SectionHeader
                title="Divisions"
                note={String(divisions.length)}
                actions={
                  detail.canManage
                    ? [
                        {
                          label: 'Add',
                          accessibilityLabel: 'Add division',
                          onPress: () => {
                            seasonFirst('add')
                          }
                        },
                        {
                          label: 'Create',
                          accessibilityLabel: 'Create division',
                          onPress: () => {
                            seasonFirst('create')
                          }
                        }
                      ]
                    : undefined
                }
              />
              {/* The tab's own alert, when it shows, already says so. */}
              {sheetError !== '' && seasons.error === '' && (
                <Text accessibilityRole="alert" style={styles.error}>
                  {sheetError}
                </Text>
              )}
              {seasonsTrouble ??
                (seasons.list?.length === 0 ? (
                  <Card>
                    <Text style={styles.muted}>
                      No divisions in this league yet.
                    </Text>
                  </Card>
                ) : (
                  (seasons.list ?? []).slice(0, shownSeasons).map(season => (
                    <View key={season.id} style={styles.season}>
                      <View style={styles.seasonPill}>
                        <PillButton
                          label={season.name}
                          accessibilityLabel={`Open season ${season.name}`}
                          selected={false}
                          onPress={() => {
                            props.onOpenSeason?.(season.id)
                          }}
                        />
                      </View>
                      {season.divisions.length === 0 ? (
                        <Card>
                          <Text style={styles.muted}>No divisions yet</Text>
                        </Card>
                      ) : (
                        <ActionList bounded>
                          {season.divisions.map(division => (
                            <GroupRelationshipRow
                              key={division.id}
                              group={{
                                id: division.id,
                                kind: 'division',
                                name: division.name,
                                imageUrl: division.logoUrl,
                                leagueId: group.id,
                                leaguePictureUrl: division.leaguePictureUrl
                              }}
                              detail={plural(
                                division.teams,
                                '%s team',
                                '%s teams'
                              )}
                              onOpen={() => {
                                onOpen({ kind: 'division', id: division.id })
                              }}
                              label={`Leave ${division.name} from ${group.name}`}
                              disabled={breaker.busy}
                              onLeave={
                                !detail.canManage
                                  ? undefined
                                  : () => {
                                      breaker.review(
                                        { kind: 'division', id: division.id },
                                        league
                                      )
                                    }
                              }
                            />
                          ))}
                        </ActionList>
                      )}
                    </View>
                  ))
                ))}
              {seasons.error === '' &&
                seasons.list != null &&
                (shownSeasons < seasons.list.length || seasons.more) && (
                  <Button
                    label="See more"
                    kind="text"
                    busy={seasons.busy}
                    onPress={() => {
                      const next =
                        shownSeasons +
                        (shownSeasons <= DIVISION_SEASONS ? 5 : 10)
                      // Past the loaded seasons, the next page first.
                      const loading =
                        next > (seasons.list ?? []).length && seasons.more
                          ? seasons.loadMore()
                          : Promise.resolve()
                      loading
                        .then(() => {
                          setShownSeasons(next)
                        })
                        .catch(() => undefined)
                    }}
                  />
                )}
            </View>
          )}
          {tab === 'teams' && (
            <View style={styles.section}>
              <SectionHeader
                title="Teams"
                note={String(teams.length)}
                actions={
                  detail.canManage
                    ? [
                        {
                          label: 'Add',
                          accessibilityLabel: 'Add team',
                          onPress: () => {
                            onLink({
                              subject: league,
                              targetKind: 'team',
                              relationship: 'parent',
                              direction: 'children'
                            })
                          }
                        },
                        {
                          label: 'Create',
                          accessibilityLabel: 'Create team',
                          onPress: () => {
                            if (props.onCreateExternal == null)
                              onCreate('team', league, group.locality)
                            else setCreatingTeam(true)
                          }
                        }
                      ]
                    : undefined
                }
              />
              {teams.length === 0 && (
                <Card>
                  <Text style={styles.muted}>No teams in this league yet.</Text>
                </Card>
              )}
              <ActionList
                bounded={teams.length > 0}
                testID={teams.length > 0 ? 'league-teams-card' : undefined}
              >
                {teams.map(team => (
                  <GroupRelationshipRow
                    key={team.id}
                    group={team}
                    // People in a league know where its teams are.
                    detail={team.external ? 'Placeholder team' : undefined}
                    onOpen={() => {
                      onOpen({ kind: 'team', id: team.id })
                    }}
                    links={(
                      detail.teamDivisions.find(row => row.teamId === team.id)
                        ?.divisionIds ?? []
                    )
                      .filter(id => divisionNames.has(id))
                      .map(id => ({
                        label: divisionNames.get(id)!,
                        onPress: () => {
                          onOpen({ kind: 'division', id })
                        }
                      }))}
                    label={`Leave ${team.name} from ${group.name}`}
                    disabled={breaker.busy}
                    onLeave={
                      !detail.canManage || !childTeamIds.has(team.id)
                        ? undefined
                        : () => {
                            breaker.review(
                              { kind: 'team', id: team.id },
                              league
                            )
                          }
                    }
                  />
                ))}
              </ActionList>
            </View>
          )}
          {tab === 'chats' && (
            <ChatLinks
              chats={props.chats ?? []}
              onOpen={props.onOpenChat}
              onLoadPreview={props.onLoadChatPreview}
            />
          )}
          {tab === 'people' && detail.canSeePeople === true && (
            <LevelPeopleTab
              client={client}
              kind="league"
              id={group.id}
              onOpenPlayer={props.onOpenPlayer}
              onOpenPerson={props.onOpenPerson}
              name={group.name}
              onAddPeople={props.onAddPeople}
            />
          )}
        </View>
      </TabPages>
      {breaker.sheet}
      {choosingSeason != null && (
        <ChoiceSheet
          title={sheetSeasons == null ? 'Loading seasons…' : 'Choose a season'}
          choices={(sheetSeasons ?? []).map(season => ({
            label: season.name,
            detail: seasonPeriodLabel(season.startsOn, season.endsOn),
            onPress: () => {
              choosingSeason === 'create'
                ? createDivision(season.id)
                : addDivision(season.id)
            }
          }))}
          onClose={() => {
            beginSheet()
            setChoosingSeason(undefined)
          }}
        />
      )}
      {creatingTeam && (
        <ChoiceSheet
          title="Create"
          choices={[
            {
              label: 'Team',
              detail: `A team managed by ${group.name}.`,
              onPress: () => {
                onCreate('team', league, group.locality)
              }
            },
            {
              label: 'Placeholder team',
              detail: `A stand-in for a team without its own administrator, kept by ${group.name}.`,
              onPress: () => {
                props.onCreateExternal?.(league)
              }
            }
          ]}
          onClose={() => {
            setCreatingTeam(false)
          }}
        />
      )}
    </StickySectionLayout>
  )
}

/** Every season of the league, newest-ending first, a page of 50 at a time. */
async function readEverySeason(
  client: TeamStationClient,
  leagueId: string
): Promise<SeasonSummary[]> {
  const seasons: SeasonSummary[] = []
  for (;;) {
    const page = await client.seasons(leagueId, {
      limit: SEASON_READ_LIMIT,
      offset: seasons.length
    })
    seasons.push(...page.seasons)
    if (!page.more || page.seasons.length === 0) return seasons
  }
}

/** The league's seasons, as far as they are loaded, and how to load more. */
interface LeagueSeasons {
  /** Undefined until the first read answers. */
  list: SeasonSummary[] | undefined
  more: boolean
  busy: boolean
  error: string
  loadMore: () => Promise<void>
  retry: () => void
}

/**
 * The seasons both tabs show, newest-ending first. They are read again with
 * every `detail` GroupScreen hands the page (shown again, or a note naming
 * one of its divisions), as many as are loaded, so each tab keeps its length.
 */
function useLeagueSeasons(
  client: TeamStationClient,
  detail: GroupDetail
): LeagueSeasons {
  const leagueId = detail.group.id
  const [list, setList] = useState<SeasonSummary[] | undefined>()
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const loaded = useRef(0)
  const begin = useLatestRequest()
  const read = useCallback(
    async (count: number): Promise<void> => {
      const current = begin()
      try {
        const seasons: SeasonSummary[] = []
        let remaining = true
        while (remaining && seasons.length < count) {
          const page = await client.seasons(leagueId, {
            limit: Math.min(SEASON_READ_LIMIT, count - seasons.length),
            offset: seasons.length
          })
          seasons.push(...page.seasons)
          remaining = page.more && page.seasons.length > 0
        }
        if (!current()) return
        loaded.current = seasons.length
        setList(seasons)
        setMore(remaining)
        setError('')
      } catch {
        if (current()) setError('The seasons could not load.')
      }
    },
    [begin, client, leagueId]
  )
  useEffect(() => {
    read(Math.max(SEASON_PAGE, loaded.current)).catch(() => undefined)
  }, [detail, read])
  const loadMore = async (): Promise<void> => {
    const current = begin()
    setBusy(true)
    try {
      const page = await client.seasons(leagueId, {
        limit: SEASON_PAGE,
        offset: loaded.current
      })
      if (!current()) return
      const seasons = [...(list ?? []), ...page.seasons]
      loaded.current = seasons.length
      setList(seasons)
      setMore(page.more && page.seasons.length > 0)
      setError('')
    } catch {
      if (current()) setError('The seasons could not load.')
    } finally {
      setBusy(false)
    }
  }
  return {
    list,
    more,
    busy,
    error,
    loadMore,
    retry: () => {
      read(Math.max(SEASON_PAGE, loaded.current)).catch(() => undefined)
    }
  }
}

/** The league's name, place and gear, in colours that read on its card. */
function LeagueHeroContent({
  client,
  detail,
  onSettings
}: {
  client: TeamStationClient
  detail: GroupDetail
  onSettings: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { group } = detail
  const league: GroupRef = { kind: 'league', id: group.id }
  return (
    <>
      <View style={styles.identityTop}>
        <GroupEmblem
          kind="league"
          id={group.id}
          name={group.name}
          uri={group.imageUrl}
          size={2.25}
        />
        <Text style={styles.name}>{group.name}</Text>
        {detail.canManage ? (
          <SettingsGear
            label="League settings"
            onPress={() => {
              onSettings()
            }}
          />
        ) : (
          detail.canSeePeople !== true && (
            // A visitor who neither runs this league nor belongs to it
            // follows it where an administrator has the gear.
            <FollowButton client={client} group={league} name={group.name} />
          )
        )}
      </View>
      <Text style={styles.meta}>
        {group.locality == null
          ? 'Location not set'
          : localityLabel(group.locality)}
      </Text>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // One pill's sections, spaced as the screen spaces them.
  page: {
    gap: theme.rem(theme.spaceLgRem)
  },
  headerHandoff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  headerName: {
    color: theme.headerTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700'
  },
  identity: { gap: theme.rem(theme.spaceMdRem) },
  identityTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceSmRem)
  },
  name: {
    flex: 1,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  gear: {
    width: theme.rem(2),
    height: theme.rem(2),
    borderRadius: theme.rem(1),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.containerBackgroundColor
  },
  pressed: { opacity: 0.6 },
  section: { gap: theme.rem(theme.spaceMdRem) },
  // One season on the Divisions tab: its pill, then its divisions.
  season: { gap: theme.rem(theme.spaceSmRem) },
  seasonPill: { alignItems: 'flex-start' },
  trouble: { gap: theme.rem(theme.spaceSmRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  }
}))
