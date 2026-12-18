import React, { useEffect, useMemo, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupKind, GroupRef } from '../../common/groupCreation'
import { localityLabel } from '../../common/locality'
import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { type TabCorrection, useChatsTabGate } from '../chat/AgeGate'
import { type ChatLink, ChatLinks } from '../chat/ChatLinks'
import {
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
import { StickySectionLayout } from '../components/StickySectionLayout'
import { TabPages } from '../components/TabPages'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import type { GroupLinkChoice } from './GroupScreen'
import { LevelPeopleTab } from './LevelPeopleTab'
import { useBreakParent } from './useBreakParent'

export interface LeaguePageProps {
  client: TeamStationClient
  detail: GroupDetail
  onOpen: (group: GroupRef) => void
  onCreate: (
    kind: GroupKind,
    parent: GroupRef,
    locality?: PublicGroup['locality']
  ) => void
  onSettings: (group: GroupRef) => void
  onLink: (choice: GroupLinkChoice) => void
  onCreateExternal?: (custodian: GroupRef) => void
  onAssessments?: (league: GroupRef) => void
  onDrafts?: (league: GroupRef) => void
  /** Opens the league's Auto-Scheduler; offered to its admins. */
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

type TabId = 'divisions' | 'teams' | 'chats' | 'people'

/**
 * A league: its divisions, its teams and its people, one tab each; the people
 * for its members and role holders.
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
    { id: 'divisions' as const, label: 'Divisions' },
    { id: 'teams' as const, label: 'Teams' },
    { id: 'chats' as const, label: 'Chats' },
    // Its members and role holders read the league's people.
    ...(detail.canSeePeople === true
      ? [{ id: 'people' as const, label: 'People' }]
      : [])
  ]
  const allowedTab = (id?: string): TabId =>
    tabs.some(item => item.id === id) ? (id as TabId) : 'divisions'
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
  useChatsTabGate(tab, 'divisions', chooseTab)
  const [creatingTeam, setCreatingTeam] = useState(false)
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

  const divisions = detail.children
    .filter(child => child.kind === 'division')
    .sort((a, b) => {
      // Most recent start first, whenever it ends; no dates last.
      const start = (b.startsOn ?? '').localeCompare(a.startsOn ?? '')
      return start !== 0 ? start : a.name.localeCompare(b.name)
    })
  const divisionNames = new Map(
    divisions.map(division => [division.id, division.name])
  )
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
                            onLink({
                              subject: league,
                              targetKind: 'division',
                              relationship: 'parent',
                              direction: 'children'
                            })
                          }
                        },
                        {
                          label: 'Create',
                          accessibilityLabel: 'Create division',
                          onPress: () => {
                            onCreate('division', league, group.locality)
                          }
                        }
                      ]
                    : undefined
                }
              />
              {divisions.length === 0 && (
                <Card>
                  <Text style={styles.muted}>
                    No divisions in this league yet.
                  </Text>
                </Card>
              )}
              <ActionList bounded={divisions.length > 0}>
                {divisions.map(division => (
                  <GroupRelationshipRow
                    key={division.id}
                    group={division}
                    detail={seasonPeriodLabel(
                      division.startsOn,
                      division.endsOn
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
              {((props.onAssessments != null &&
                (detail.canOpenAssessments ?? detail.canManage)) ||
                (props.onDrafts != null &&
                  (detail.canOpenDrafts ?? detail.canManage))) && (
                <View style={styles.autoScheduler}>
                  <CardThemeScope>
                    <ListCard>
                      {(detail.canOpenAssessments ?? detail.canManage) &&
                        props.onAssessments != null && (
                          <ListRow
                            title="Player Assessments"
                            emblemIcon="edit"
                            onPress={() => props.onAssessments?.(league)}
                          />
                        )}
                      {(detail.canOpenDrafts ?? detail.canManage) &&
                        props.onDrafts != null && (
                          <ListRow
                            title="Draft"
                            emblemIcon="groups"
                            onPress={() => props.onDrafts?.(league)}
                          />
                        )}
                    </ListCard>
                  </CardThemeScope>
                </View>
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
  // The section's own gap, then a larger one: the last thing on the tab.
  autoScheduler: { marginTop: theme.rem(theme.spaceLgRem) },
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
