import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import {
  type SeasonPaging,
  seasonsPath,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { GroupKind, GroupRef } from '../../common/groupCreation'
import { localityLabel } from '../../common/locality'
import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import {
  asSeasonPage,
  MOST_SEASONS,
  type SeasonPage,
  type SeasonSummary
} from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { type TabCorrection, useChatsTabGate } from '../chat/AgeGate'
import { type ChatLink, ChatLinks } from '../chat/ChatLinks'
import {
  Button,
  Card,
  CardDivider,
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
import { EasedHeader } from '../components/EasedHeader'
import { Expanding } from '../components/Expanding'
import { FollowButton } from '../components/FollowButton'
import { HeroSlug } from '../components/HeroSlug'
import { InPlaceFade } from '../components/InPlaceFade'
import { KindOverFollow, KindPill } from '../components/KindPill'
import { MotionListCard } from '../components/MotionListCard'
import { PillButton } from '../components/PillTabs'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { columnSpace } from '../components/Screen'
import { SteadyButton } from '../components/SteadyButton'
import { StickySectionLayout } from '../components/StickySectionLayout'
import { TabPages } from '../components/TabPages'
import { useMotionPreference } from '../components/useMotionPreference'
import { GROWN_MS } from '../components/useScreenful'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { plural } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import type { GroupLinkChoice } from './GroupScreen'
import { divisionTabEntries, type DivisionTabEntry } from './leagueDivisionRows'
import {
  type LeagueTeam,
  leagueTeamRows,
  TEAMS_FIRST,
  TEAMS_MORE
} from './leagueTeamRows'
import { LevelPeopleTab } from './LevelPeopleTab'
import { SeasonPicker } from './SeasonPicker'
import { useBreakParent } from './useBreakParent'

/** The seasons first read, and the seasons each See more adds. */
const SEASON_PAGE = 20
/**
 * The entries the Divisions tab shows at first, and each See more adds: a
 * season with its divisions is one, and so is each division with no season.
 */
const DIVISION_PAGE = 20

export interface LeaguePageProps {
  client: TeamStationClient
  /** Keeps Follow's room until the reader's follows are read. */
  signedIn?: boolean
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
  /** Create team's Placeholder team, kept by the league. */
  onCreateExternal?: (custodian: GroupRef) => void
  /** One of the league's seasons, on its Season screen. */
  onOpenSeason?: (seasonId: string) => void
  /** Create Season, for the league's admins. */
  onCreateSeason?: (league: GroupRef) => void
  /** The league's Auto-Scheduler, for its admins, below its divisions. */
  onAutoScheduler?: (league: GroupRef) => void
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

const entryKey = (entry: DivisionTabEntry): string =>
  entry.kind === 'season' ? `season:${entry.season.id}` : entry.division.id
const teamKey = (row: LeagueTeam): string => row.team.id
const seasonKey = (season: SeasonSummary): string => season.id
const NO_SEASONS: SeasonSummary[] = []

/**
 * A league: its seasons, its divisions (in their seasons, and those reporting
 * to it with none), its teams and the placeholders it keeps, its chats and its
 * people, one tab each; the people for its members and role holders.
 *
 * No schedule: a league outlives many divisions, and their games belong on the
 * division pages. Every division and team here is a child of the league, or a
 * placeholder it keeps, shown as a row that opens it; a child's Leave breaks
 * the link.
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
  const seasons = useLeagueSeasons(client, detail, tab === 'divisions')
  /** How many entries the Divisions tab shows: a page, one more per See more. */
  const [shownEntries, setShownEntries] = useState(DIVISION_PAGE)
  /** How many teams the Teams tab shows: a few, then more per More. */
  const [shownTeams, setShownTeams] = useState(TEAMS_FIRST)
  /** Create team's sheet, Team or Placeholder team; drawn while down too. */
  const [creatingTeam, setCreatingTeam] = useState(false)
  /**
   * Create or Add Division, asking for its season first: whether that picker
   * is up, and what it goes on to. The picker stays drawn while down, so it
   * leaves the way it came.
   */
  const [choosingSeason, setChoosingSeason] = useState(false)
  const [pickerAction, setPickerAction] = useState<'create' | 'add'>('add')
  /** Every season of the league, if known as it opened; else it reads them. */
  const [pickerSeasons, setPickerSeasons] = useState<SeasonSummary[]>()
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

  const divisions = useMemo(
    () => detail.children.filter(child => child.kind === 'division'),
    [detail.children]
  )
  // A division row of the Divisions tab, in a season or reporting straight
  // to the league.
  const divisionRow = (division: {
    id: string
    name: string
    imageUrl: string | null
    leaguePictureUrl: string | null
    teams: number
  }): React.ReactElement => (
    <GroupRelationshipRow
      key={division.id}
      group={{
        id: division.id,
        kind: 'division',
        name: division.name,
        imageUrl: division.imageUrl,
        leagueId: group.id,
        leaguePictureUrl: division.leaguePictureUrl
      }}
      detail={plural(division.teams, '%s team', '%s teams')}
      onOpen={() => {
        onOpen({ kind: 'division', id: division.id })
      }}
      label={`Leave ${division.name} from ${group.name}`}
      disabled={breaker.busy}
      onLeave={
        !detail.canManage
          ? undefined
          : () => {
              breaker.review({ kind: 'division', id: division.id }, league)
            }
      }
    />
  )
  // Seasons and the divisions with none, most recent first, once every season
  // is read: the server pages them by their end, so a page not yet read could
  // hold one that starts later than those on show. Where they could not be
  // read, the divisions with none, which the page holds already, show alone,
  // or with the seasons read before. Seasons from before this page, as those
  // are and those the phone stored, hold each division where the page says.
  const everySeason = seasons.more ? undefined : seasons.list
  const unread = seasons.error !== ''
  const outdated =
    everySeason != null && (unread || (seasons.stored && 'stored'))
  /** What the Seasons tab shows; one gives way to another in place. */
  const seasonsState = unread
    ? 'failed'
    : seasons.page == null
      ? 'loading'
      : seasons.page.length === 0
        ? 'none'
        : 'seasons'
  const divisionTabRows = useMemo(
    () =>
      divisionTabEntries(
        everySeason ?? (unread ? [] : undefined),
        divisions,
        detail.divisionTeams,
        outdated
      ),
    [everySeason, unread, outdated, divisions, detail.divisionTeams]
  )
  // The entries on show; See more grows the next ones in, and one that leaves
  // (Leave, then the page read again) collapses out.
  const entries = useLeaving(
    useMemo(
      () => divisionTabRows.slice(0, shownEntries),
      [divisionTabRows, shownEntries]
    ),
    entryKey
  )
  const moved = useMovedTransition(
    entries.entries
      .filter(entry => entry.shown)
      .map(entry => entry.key)
      .join(' ')
  )
  // Entries that come with the tab, or with its first answer, stand there;
  // only those joining a list already drawn grow in.
  const listed = tab === 'divisions' && entries.entries.length > 0
  const listedBefore = useRef(listed)
  useEffect(() => {
    listedBefore.current = listed
  })
  // The teams, most recent first, drawn as far as More has gone: a league can
  // have hundreds. More grows the next ones in, and one that leaves collapses.
  const allTeams = useMemo(() => leagueTeamRows(detail), [detail])
  const teams = useLeaving(
    useMemo(() => allTeams.slice(0, shownTeams), [allTeams, shownTeams]),
    teamKey
  )
  const teamsMoved = useMovedTransition(
    teams.entries
      .filter(entry => entry.shown)
      .map(entry => entry.key)
      .join(' ')
  )
  const moreTeams = useMoreUntilGrown(shownTeams < allTeams.length)
  const teamsListed = tab === 'teams' && teams.entries.length > 0
  const teamsListedBefore = useRef(teamsListed)
  useEffect(() => {
    teamsListedBefore.current = teamsListed
  })
  // The seasons on show: See more grows the next page in, and one that leaves
  // collapses. Those that come with the first answer stand.
  const seasonRows = useLeaving(seasons.page ?? NO_SEASONS, seasonKey)
  const seasonsMoved = useMovedTransition(
    seasonRows.entries
      .filter(entry => entry.shown)
      .map(entry => entry.key)
      .join(' ')
  )
  const moreSeasons = useMoreUntilGrown(seasons.pageMore)
  const seasonsListed =
    tab === 'seasons' && !unread && seasonRows.entries.length > 0
  const seasonsListedBefore = useRef(seasonsListed)
  useEffect(() => {
    seasonsListedBefore.current = seasonsListed
  })
  const sectionGap = theme.rem(theme.spaceMdRem)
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
  // The picker offers every season of the league, and No season. A league the
  // server says has no seasons, as every league starts, has none to ask for:
  // the division reports to the league directly. Until that is known, nothing
  // is made: the phone's stored seasons, which may be old, do not say it.
  const seasonFirst = (action: 'create' | 'add'): void => {
    const known =
      seasons.error === '' && !seasons.more && !seasons.stored
        ? seasons.list
        : undefined
    if (known?.length === 0) {
      proceed(action)
      return
    }
    setPickerSeasons(known)
    setPickerAction(action)
    setChoosingSeason(true)
  }
  const seasonsTrouble = (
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
  return (
    <StickySectionLayout
      onScroll={handoff.handleScroll}
      hero={
        <Card style={styles.identity} ref={handoff.ref}>
          <CardThemeScope>
            <LeagueHeroContent
              client={client}
              detail={detail}
              signedIn={props.signedIn}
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
      <Reveal shown={breaker.error !== ''} gapBefore={columnSpace(theme)}>
        <Text accessibilityRole="alert" style={styles.error}>
          {breaker.error}
        </Text>
      </Reveal>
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
              <InPlaceFade id={seasonsState}>
                {seasonsState === 'failed' ? (
                  seasonsTrouble
                ) : seasonsState === 'loading' ? (
                  <Text style={styles.muted}>Loading…</Text>
                ) : seasonsState === 'none' ? (
                  <Card>
                    <Text style={styles.muted}>
                      No seasons in this league yet.
                    </Text>
                  </Card>
                ) : (
                  // See more's rows grow in at the end of the card, each with
                  // the divider above it.
                  <Card testID="league-seasons-card" flush>
                    {seasonRows.entries.map(
                      ({ key, item: season, shown, fresh }, index) => (
                        <Reveal
                          key={key}
                          shown={shown}
                          appear={fresh && seasonsListedBefore.current}
                          layout={seasonsMoved}
                          onGone={() => {
                            seasonRows.gone(key)
                          }}
                        >
                          {index > 0 && <CardDivider />}
                          <ListRow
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
                        </Reveal>
                      )
                    )}
                  </Card>
                )}
              </InPlaceFade>
              {/* See more collapses out once the last seasons have grown in. */}
              <Reveal
                shown={!unread && moreSeasons}
                gapBefore={sectionGap}
                layout={seasonsMoved}
              >
                <SteadyButton
                  label="See more"
                  accessibilityLabel="See more seasons"
                  kind="text"
                  busy={seasons.busy}
                  onPress={() => {
                    seasons.loadMore().catch(() => undefined)
                  }}
                />
              </Reveal>
            </View>
          )}
          {tab === 'divisions' && (
            <View style={styles.section}>
              <EasedHeader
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
              <Reveal shown={unread} gapBefore={sectionGap}>
                {seasonsTrouble}
              </Reveal>
              <Reveal
                shown={everySeason == null && !unread}
                gapBefore={sectionGap}
              >
                <Text style={styles.muted}>Loading…</Text>
              </Reveal>
              <Reveal
                shown={
                  everySeason != null && !unread && divisionTabRows.length === 0
                }
                gapBefore={sectionGap}
              >
                <Card>
                  <Text style={styles.muted}>
                    No divisions in this league yet.
                  </Text>
                </Card>
              </Reveal>
              {entries.entries.map(({ key, item: entry, shown, fresh }) => (
                <Reveal
                  key={key}
                  shown={shown}
                  appear={fresh && listedBefore.current}
                  gapBefore={sectionGap}
                  layout={moved}
                  onGone={() => {
                    entries.gone(key)
                  }}
                >
                  {entry.kind === 'division' ? (
                    <ActionList bounded>
                      {divisionRow(entry.division)}
                    </ActionList>
                  ) : (
                    <View style={styles.season}>
                      <View style={styles.seasonPill}>
                        <PillButton
                          label={entry.season.name}
                          accessibilityLabel={`Open season ${entry.season.name}`}
                          selected={false}
                          onPress={() => {
                            props.onOpenSeason?.(entry.season.id)
                          }}
                        />
                      </View>
                      <Expanding
                        quiet
                        open={entry.season.divisions.length === 0}
                        gap={theme.rem(theme.spaceSmRem)}
                      >
                        <Card>
                          <Text style={styles.muted}>No divisions yet</Text>
                        </Card>
                      </Expanding>
                      {/* A division that leaves closes its row, and the last
                          one the card. */}
                      <Expanding
                        quiet
                        open={entry.season.divisions.length > 0}
                        gap={theme.rem(theme.spaceSmRem)}
                      >
                        <CardThemeScope>
                          <MotionListCard quiet>
                            {entry.season.divisions.map(division =>
                              divisionRow({
                                ...division,
                                imageUrl: division.logoUrl
                              })
                            )}
                          </MotionListCard>
                        </CardThemeScope>
                      </Expanding>
                    </View>
                  )}
                </Reveal>
              ))}
              {/* See more collapses out once the last entries are on show,
                  rather than leaving the Auto-Scheduler to jump up. */}
              <Reveal
                shown={shownEntries < divisionTabRows.length}
                gapBefore={sectionGap}
              >
                <Button
                  label="See more"
                  kind="text"
                  onPress={() => {
                    setShownEntries(shownEntries + DIVISION_PAGE)
                  }}
                />
              </Reveal>
              {detail.canManage && props.onAutoScheduler != null && (
                <View style={styles.autoScheduler}>
                  <CardThemeScope>
                    <ListCard>
                      <ListRow
                        title="Auto-Scheduler"
                        subtitle="Fields, division settings and schedules"
                        emblemIcon="event"
                        onPress={() => {
                          props.onAutoScheduler?.(league)
                        }}
                      />
                    </ListCard>
                  </CardThemeScope>
                </View>
              )}
            </View>
          )}
          {tab === 'teams' && (
            <View style={styles.section}>
              <EasedHeader
                title="Teams"
                note={String(allTeams.length)}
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
              {/* The first team grows the list in as the empty words go, and
                  the last one's leaving brings them back. */}
              <Reveal shown={!teamsListed} gapBefore={sectionGap}>
                <Card>
                  <Text style={styles.muted}>No teams in this league yet.</Text>
                </Card>
              </Reveal>
              <Reveal shown={teamsListed} gapBefore={sectionGap}>
                <ActionList bounded testID="league-teams-card">
                  {teams.entries.map(({ key, item: row, shown, fresh }) => (
                    <Reveal
                      key={key}
                      shown={shown}
                      appear={fresh && teamsListedBefore.current}
                      layout={teamsMoved}
                      onGone={() => {
                        teams.gone(key)
                      }}
                    >
                      <GroupRelationshipRow
                        group={row.team}
                        // People in a league know where its teams are.
                        detail={
                          row.team.external ? 'Placeholder team' : undefined
                        }
                        onOpen={() => {
                          onOpen({ kind: 'team', id: row.team.id })
                        }}
                        links={row.divisions.map(({ id, label }) => ({
                          id,
                          label,
                          onPress: () => {
                            onOpen({ kind: 'division', id })
                          }
                        }))}
                        label={`Leave ${row.team.name} from ${group.name}`}
                        disabled={breaker.busy}
                        onLeave={
                          !detail.canManage || !row.child
                            ? undefined
                            : () => {
                                breaker.review(
                                  { kind: 'team', id: row.team.id },
                                  league
                                )
                              }
                        }
                      />
                    </Reveal>
                  ))}
                </ActionList>
              </Reveal>
              <Reveal
                shown={moreTeams}
                gapBefore={sectionGap}
                layout={teamsMoved}
              >
                <Button
                  label="More"
                  accessibilityLabel="More teams"
                  kind="text"
                  onPress={() => {
                    setShownTeams(shownTeams + TEAMS_MORE)
                  }}
                />
              </Reveal>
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
      {detail.canManage && (
        <SeasonPicker
          client={client}
          leagueId={group.id}
          visible={choosingSeason}
          seasons={pickerSeasons}
          title="Choose a season"
          empty="No seasons in this league yet"
          noSeason={`Reports to ${group.name} directly.`}
          onChoose={season => {
            proceed(pickerAction, season?.id)
          }}
          onNone={() => {
            setChoosingSeason(false)
            proceed(pickerAction)
          }}
          onClose={() => {
            setChoosingSeason(false)
          }}
        />
      )}
      {detail.canManage && props.onCreateExternal != null && (
        <ChoiceSheet
          visible={creatingTeam}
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

/** The league's seasons, as far as they are loaded, and how to load more. */
interface LeagueSeasons {
  /** Undefined until the first read answers, or the phone stored some. */
  list: SeasonSummary[] | undefined
  /**
   * `list` may be older than the page: what the phone stored, or what was read
   * before the signal went.
   */
  stored: boolean
  more: boolean
  /** Those the Seasons tab shows: `list`, as far as See more has gone. */
  page: SeasonSummary[] | undefined
  pageMore: boolean
  busy: boolean
  error: string
  /**
   * Shows a page more, reading it unless it is loaded. False when the read
   * failed or was overtaken.
   */
  loadMore: () => Promise<boolean>
  retry: () => void
}

/** The first seasons of a league, and whether more remain. */
interface SeasonsRead {
  seasons: SeasonSummary[]
  remaining: boolean
}

/**
 * The first `count` seasons, a page at a time from `read`, and whether more
 * remain; nothing where `read` has no answer for one of the pages.
 */
async function seasonsUpTo(
  count: number,
  read: (page: {
    limit: number
    offset: number
  }) => Promise<SeasonPage | undefined>
): Promise<SeasonsRead | undefined> {
  const seasons: SeasonSummary[] = []
  let remaining = true
  while (remaining && seasons.length < count) {
    const page = await read({
      limit: Math.min(MOST_SEASONS, count - seasons.length),
      offset: seasons.length
    })
    if (page == null) return undefined
    seasons.push(...page.seasons)
    remaining = page.more && page.seasons.length > 0
  }
  return { seasons, remaining }
}

/**
 * What the phone stored of the first `count` seasons. The Seasons tab's first
 * page stands in for a longer read where it held every season there was.
 */
async function storedSeasons(
  client: TeamStationClient,
  leagueId: string,
  count: number
): Promise<SeasonsRead | undefined> {
  const cached = async (page: SeasonPaging): Promise<SeasonPage | undefined> =>
    await client.cached(seasonsPath(leagueId, page), asSeasonPage)
  const found = await seasonsUpTo(count, cached)
  if (found != null || count <= SEASON_PAGE) return found
  const first = await seasonsUpTo(SEASON_PAGE, cached)
  return first?.remaining === false ? first : undefined
}

/**
 * The seasons both tabs show, newest-ending first. They are read again with
 * every `detail` GroupScreen hands the page (shown again, or a note naming
 * one of its divisions), as many as are wanted, so each tab keeps its length.
 * See more is one more such read, a page longer, from the first: the latest
 * read always answers with the league as it is, so a refresh and See more
 * never drop each other, and no page lands on a list that has since changed.
 * With `every`, all of them are read, and stay wanted; the Seasons tab still
 * shows its own pages of them.
 *
 * What the phone stored for a read paints at once where it shows more than is
 * shown: with no signal the read answers the same, but only once its deadline
 * has passed.
 */
function useLeagueSeasons(
  client: TeamStationClient,
  detail: GroupDetail,
  every: boolean
): LeagueSeasons {
  const leagueId = detail.group.id
  const [list, setList] = useState<SeasonSummary[] | undefined>()
  const [more, setMore] = useState(false)
  const [stored, setStored] = useState(false)
  /** How many the Seasons tab shows: a page, and one more per See more. */
  const [paged, setPaged] = useState(SEASON_PAGE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** How many the last read answered with, and how many are shown. */
  const loaded = useRef(0)
  const shown = useRef(0)
  /** The last read answered with every season there is. */
  const allRead = useRef(false)
  /** The seasons each read asks for: a page, and one more per See more. */
  const wanted = useRef(SEASON_PAGE)
  const begin = useLatestRequest()
  const read = useCallback(
    async (count: number): Promise<boolean> => {
      const current = begin()
      let answered = false
      const kept = allRead.current
        ? Promise.resolve(undefined)
        : storedSeasons(client, leagueId, count).catch(() => undefined)
      const paint = (found: SeasonsRead | undefined): boolean => {
        if (found == null || !current()) return false
        if (loaded.current > 0 && found.seasons.length <= shown.current)
          return false
        shown.current = found.seasons.length
        setList(found.seasons)
        setMore(found.remaining)
        setStored(true)
        return true
      }
      kept
        .then(found => {
          if (!answered) paint(found)
        })
        .catch(() => undefined)
      try {
        const found = await seasonsUpTo(
          count,
          async page => await client.seasons(leagueId, page)
        )
        answered = true
        if (found == null || !current()) return false
        const { seasons, remaining } = found
        loaded.current = seasons.length
        shown.current = seasons.length
        allRead.current = !remaining
        setList(seasons)
        setMore(remaining)
        // With no signal the client answers with its own copy of this read.
        setStored(client.offline)
        setError('')
        setBusy(false)
        return true
      } catch (error) {
        answered = true
        // With no signal, the seasons stay where all of them were read, and
        // else what the phone stored is the answer.
        if (
          error instanceof HttpError &&
          error.code === 'offline' &&
          (allRead.current || (await kept) != null)
        ) {
          if (!current()) return false
          paint(await kept)
          setStored(true)
          setError('')
          setBusy(false)
          return true
        }
        if (current()) {
          setError('The seasons could not load.')
          setBusy(false)
        }
        return false
      }
    },
    [begin, client, leagueId]
  )
  /** The page read last, so the Divisions tab adds only what is missing. */
  const readFor = useRef<GroupDetail | undefined>(undefined)
  useEffect(() => {
    const whole = wanted.current === Infinity
    if (every) wanted.current = Infinity
    // Asked for them all with none left to read, there is nothing to do.
    if (readFor.current === detail && (!every || whole || allRead.current))
      return
    readFor.current = detail
    read(wanted.current).catch(() => undefined)
  }, [detail, read, every])
  const page = useMemo(() => list?.slice(0, paged), [list, paged])
  return {
    list,
    stored,
    more,
    page,
    pageMore: more || (list != null && paged < list.length),
    busy,
    error,
    loadMore: async () => {
      const next = Math.min(paged, loaded.current) + SEASON_PAGE
      setPaged(next)
      if (allRead.current || next <= loaded.current) return true
      wanted.current = next
      setBusy(true)
      return await read(wanted.current)
    },
    retry: () => {
      read(wanted.current).catch(() => undefined)
    }
  }
}

/**
 * Whether a list's More shows. The last one goes once its rows have grown:
 * with the page at its end, a button shrinking a frame before they grow would
 * move what is on show. With Reduce Motion nothing grows, and it fades out as
 * they fade in.
 */
function useMoreUntilGrown(left: boolean): boolean {
  const reduced = useMotionPreference(true)
  const [kept, setKept] = useState(left)
  if (left && !kept) setKept(true)
  useEffect(() => {
    if (left) return
    const timer = setTimeout(() => {
      setKept(false)
    }, GROWN_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [left])
  return reduced ? left : left || kept
}

/** The league's name, place and gear, in colours that read on its card. */
function LeagueHeroContent({
  client,
  detail,
  signedIn = false,
  onSettings
}: {
  client: TeamStationClient
  detail: GroupDetail
  signedIn?: boolean
  onSettings: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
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
        {!detail.canManage && detail.canSeePeople !== true ? (
          // A visitor who neither runs this league nor belongs to it
          // follows it where an administrator has the gear.
          <KindOverFollow label="League">
            <FollowButton
              client={client}
              group={league}
              name={group.name}
              room={signedIn}
            />
          </KindOverFollow>
        ) : (
          <KindPill label="League" />
        )}
        {detail.canManage && (
          <SettingsGear
            label="League settings"
            onPress={() => {
              onSettings()
            }}
          />
        )}
      </View>
      <Text style={styles.meta}>
        {group.locality == null
          ? 'Location not set'
          : localityLabel(group.locality)}
      </Text>
      <HeroSlug
        of="group"
        name={group.name}
        slug={detail.slug}
        gap={theme.rem(theme.spaceMdRem)}
      />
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
  // Below the divisions, apart from them: the league's own tool.
  autoScheduler: { marginTop: theme.rem(theme.spaceLgRem) },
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
