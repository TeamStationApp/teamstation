import React, { useCallback, useState } from 'react'
import { Text, View } from 'react-native'

import {
  groupPath,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import type { GroupKind, GroupRef } from '../../common/groupCreation'
import {
  asGroupDetail,
  type GroupDetail,
  type PublicGroup
} from '../../common/publicGroups'
import type { TabCorrection } from '../chat/AgeGate'
import type { ChatLink } from '../chat/ChatLinks'
import { Button, Screen } from '../components'
import { InPlaceFade } from '../components/InPlaceFade'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { StoredFirst } from '../sync/storedFirst'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { DivisionPresentation } from './DivisionPresentation'
import type { GameListOpenOptions } from './gameListOptions'
import { GroupGameSchedule } from './GroupGameSchedule'
import { LeaguePage } from './LeaguePage'
import { TeamPage } from './TeamPage'
import type { TeamScreenProps } from './TeamScreen'
import type { When } from './whenFilter'

export interface GroupLinkChoice {
  subject: GroupRef
  targetKind: GroupKind
  relationship: 'parent' | 'participation'
  direction: 'children' | 'parents'
  /** The league season a division joining the league goes into. */
  seasonId?: string
}
export interface GroupScreenProps {
  client: TeamStationClient
  signedIn?: boolean
  onSignIn?: () => void
  groupRef: GroupRef
  onOpen: (group: GroupRef) => void
  onOpenTeam?: (team: TeamSummary) => void
  onOpenPlayer?: TeamScreenProps['onOpenPlayer']
  /** Somebody on a team's, division's or league's people list, as a profile. */
  onOpenPerson?: (group: GroupRef, userId: string, name: string) => void
  /** The group's Add People screen, from a people section's Add Staff or Add Spectator. */
  onAddPeople?: (group: GroupRef, role?: 'admin') => void
  /** A team's Add Player: an existing player, or a new one. */
  onAddExistingPlayer?: (team: GroupRef) => void
  onCreatePlayer?: (team: GroupRef) => void
  /** `seasonId`: a division made in that season of the league `parent`. */
  onCreate: (
    kind: GroupKind,
    parent: GroupRef,
    locality?: PublicGroup['locality'],
    seasonId?: string
  ) => void
  onSettings: (group: GroupRef) => void
  onLink: (choice: GroupLinkChoice) => void
  onPrivate: (group: GroupRef) => void
  onCreateGame?: (group: GroupRef) => void
  onPromote?: (group: GroupRef) => void
  onCreateExternal?: (custodian: GroupRef) => void
  /** A league's season, from the League page or a division's hero. */
  onOpenSeason?: (seasonId: string) => void
  /** A league's Create Season, for its admins. */
  onCreateSeason?: (league: GroupRef) => void
  /** A league's Auto-Scheduler, for its admins. */
  onAutoScheduler?: (league: GroupRef) => void
  onOpenRequest?: (id: string) => void
  onOpenGame?: (
    gameId: string,
    title: string,
    options?: GameListOpenOptions
  ) => void
  chats?: ChatLink[]
  onOpenChat?: (chat: ChatLink) => void
  onLoadChatPreview?: (ids: string[]) => void
  initialTab?: string
  onTab?: (tab: string, correcting?: TabCorrection) => void
  initialWhen?: When
  onWhen?: (when: When) => void
}

export function GroupScreen(props: GroupScreenProps): React.ReactElement {
  if (props.groupRef.kind === 'team')
    return (
      <TeamPage
        signedIn={props.signedIn}
        onSignIn={props.onSignIn}
        client={props.client}
        id={props.groupRef.id}
        chats={props.chats}
        onOpenChat={props.onOpenChat}
        onLoadChatPreview={props.onLoadChatPreview}
        initialTab={props.initialTab}
        onTab={props.onTab}
        onOpenGame={props.onOpenGame ?? (() => undefined)}
        onOpenGroup={props.onOpen}
        onOpenPlayer={props.onOpenPlayer}
        onCreateGame={
          props.onCreateGame == null
            ? undefined
            : id => {
                props.onCreateGame?.({ kind: 'team', id })
              }
        }
        onOpenPerson={
          props.onOpenPerson == null
            ? undefined
            : (userId, name, teamId) => {
                props.onOpenPerson?.({ kind: 'team', id: teamId }, userId, name)
              }
        }
        onSettings={id => {
          props.onSettings({ kind: 'team', id })
        }}
        onAddPeople={
          props.onAddPeople == null
            ? undefined
            : (id, role) => {
                props.onAddPeople?.({ kind: 'team', id }, role)
              }
        }
        onAddExistingPlayer={
          props.onAddExistingPlayer == null
            ? undefined
            : id => {
                props.onAddExistingPlayer?.({ kind: 'team', id })
              }
        }
        onCreatePlayer={
          props.onCreatePlayer == null
            ? undefined
            : id => {
                props.onCreatePlayer?.({ kind: 'team', id })
              }
        }
      />
    )
  return (
    <GroupContent
      key={`${props.groupRef.kind}:${props.groupRef.id}`}
      {...props}
    />
  )
}

function GroupContent({
  client,
  groupRef,
  signedIn,
  onOpen,
  onOpenTeam,
  onOpenPlayer,
  onOpenPerson,
  onAddPeople,
  onCreate,
  onSettings,
  onLink,
  onPrivate,
  onCreateGame,
  onPromote,
  onCreateExternal,
  onOpenSeason,
  onCreateSeason,
  onAutoScheduler,
  onOpenRequest,
  onOpenGame,
  chats,
  onOpenChat,
  onLoadChatPreview,
  initialTab,
  onTab,
  initialWhen,
  onWhen
}: Omit<
  GroupScreenProps,
  'onSignIn' | 'onAddExistingPlayer' | 'onCreatePlayer'
>): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { kind, id } = groupRef
  const [detail, setDetail] = useState<GroupDetail | undefined>()
  const [error, setError] = useState('')
  const begin = useLatestRequest()
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    // What the phone stored for this page paints at once while nothing is
    // shown: with no signal the read answers the same, but only once its
    // deadline has passed.
    const stored = new StoredFirst()
    stored
      .paint(
        client,
        groupPath({ kind, id }),
        asGroupDetail,
        value => {
          setDetail(shown => shown ?? value)
        },
        current
      )
      .catch(() => undefined)
    try {
      const found = await client.group({ kind, id })
      stored.answered()
      if (!current()) return
      setDetail(found)
      setError('')
    } catch (error) {
      // The server said why: that is shown, not the stored copy.
      stored.answered()
      if (!current()) return
      setDetail(undefined)
      setError(
        error instanceof Error
          ? error.message
          : 'The group could not load. Retry.'
      )
    }
  }, [client, kind, id, begin])
  useNoticedRead(useScreenScope(load, client))
  // The words, a failure and the page give way to each other in place.
  const faded = (state: string, body: React.ReactNode): React.ReactElement => (
    <InPlaceFade id={state} fill>
      {body}
    </InPlaceFade>
  )
  if (detail == null)
    return faded(
      error === '' ? 'loading' : 'failed',
      <Screen>
        {error === '' ? (
          <Text style={styles.hint}>Loading…</Text>
        ) : (
          <>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry group"
              kind="secondary"
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          </>
        )}
      </Screen>
    )
  const { group } = detail
  const canonical: GroupRef = { kind: group.kind, id: group.id }
  const link = (
    targetKind: GroupKind,
    relationship: GroupLinkChoice['relationship'] = 'parent'
  ): void => {
    onLink({
      subject: { kind: group.kind, id: group.id },
      targetKind,
      relationship,
      direction: 'children'
    })
  }
  if (group.kind === 'division') {
    return faded(
      'page',
      <DivisionPresentation
        client={client}
        division={{
          id: group.id,
          name: group.name,
          leagueId:
            detail.parents.find(parent => parent.kind === 'league')?.id ?? null,
          year: Number(group.startsOn?.slice(0, 4) ?? new Date().getFullYear()),
          term: null,
          ageGroup: null,
          logoUrl: group.imageUrl,
          leaguePictureUrl: group.leaguePictureUrl,
          teams: detail.competingTeams.length,
          games: detail.games.length,
          videos: 0,
          season: group.season ?? null
        }}
        publicDetail={detail}
        signedIn={signedIn}
        onOpenSeason={onOpenSeason}
        onOpenLeague={leagueId => {
          onOpen({ kind: 'league', id: leagueId })
        }}
        onOpenPlayer={
          onOpenPlayer == null
            ? undefined
            : (userId, name, from) => {
                onOpenPlayer(userId, name, from)
              }
        }
        onOpenPerson={
          onOpenPerson == null
            ? undefined
            : (userId, name) => {
                onOpenPerson(canonical, userId, name)
              }
        }
        onAddPeople={
          onAddPeople == null
            ? undefined
            : role => {
                onAddPeople(canonical, role)
              }
        }
        onOpenGame={onOpenGame ?? (() => undefined)}
        onOpenTeam={team => {
          if (onOpenTeam != null) onOpenTeam(team)
          else onOpen({ kind: 'team', id: team.id })
        }}
        onSettings={
          detail.canManage
            ? () => {
                onSettings(canonical)
              }
            : undefined
        }
        chats={chats}
        onOpenChat={onOpenChat}
        onLoadChatPreview={onLoadChatPreview}
        initialTab={initialTab}
        onTab={onTab}
        initialWhen={initialWhen}
        onWhen={onWhen}
        management={
          detail.canManage
            ? {
                onAddTeam: relationship => {
                  link('team', relationship)
                },
                onCreateTeam: () => {
                  onCreate('team', canonical, group.locality)
                },
                onCreatePlaceholder:
                  onCreateExternal == null
                    ? undefined
                    : () => {
                        onCreateExternal(canonical)
                      },
                onOpenRequest,
                onChanged: () => {
                  load().catch(() => undefined)
                }
              }
            : undefined
        }
        scheduleActions={
          detail.canManage && (
            <View style={styles.actions}>
              {onCreateGame != null && (
                <Button
                  label="Create Game"
                  onPress={() => {
                    onCreateGame(canonical)
                  }}
                />
              )}
              {onOpenRequest != null && (
                <GroupGameSchedule
                  client={client}
                  groupRef={canonical}
                  onRequest={onOpenRequest}
                  gap={theme.rem(0.75)}
                />
              )}
            </View>
          )
        }
      />
    )
  }
  return faded(
    'page',
    <LeaguePage
      client={client}
      detail={detail}
      signedIn={signedIn}
      onOpen={onOpen}
      onCreate={onCreate}
      onSettings={onSettings}
      onLink={onLink}
      onCreateExternal={onCreateExternal}
      onOpenSeason={onOpenSeason}
      onCreateSeason={onCreateSeason}
      onAutoScheduler={onAutoScheduler}
      onOpenPlayer={
        onOpenPlayer == null
          ? undefined
          : (userId, name) => {
              onOpenPlayer(userId, name)
            }
      }
      onOpenPerson={
        onOpenPerson == null
          ? undefined
          : (userId, name) => {
              onOpenPerson(canonical, userId, name)
            }
      }
      onAddPeople={
        onAddPeople == null
          ? undefined
          : role => {
              onAddPeople(canonical, role)
            }
      }
      onChanged={() => {
        load().catch(() => undefined)
      }}
      chats={chats}
      onOpenChat={onOpenChat}
      onLoadChatPreview={onLoadChatPreview}
      initialTab={initialTab}
      onTab={onTab}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  title: {
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    textAlign: 'center' as const
  },
  name: {
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor },
  hero: {
    padding: theme.rem(1.25),
    alignItems: 'center' as const,
    gap: theme.rem(0.75)
  },
  gear: {
    position: 'absolute',
    top: theme.rem(1),
    right: theme.rem(1),
    width: theme.rem(2),
    height: theme.rem(2),
    borderRadius: theme.rem(1),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.containerBackgroundColor
  },
  row: { padding: theme.rem(1), gap: theme.rem(0.375) },
  section: { gap: theme.rem(0.75) },
  actions: { gap: theme.rem(0.75) }
}))
