import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { GroupDetail } from '../../common/publicGroups'
import { readEverySeason, type SeasonSummary } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import {
  Button,
  CardContent,
  HeroCard,
  ListCard,
  ListRow,
  PictureSheet,
  Screen,
  SectionHeader,
  TextField
} from '../components'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DateRangeRow } from '../components/DateRangeRow'
import { LocationRow } from '../components/LocationRow'
import { useSceneReveals } from '../components/sceneShown'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings } from '../locales/strings'
import { SponsorFeaturesCard } from '../sponsors/SponsorFeaturesCard'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  UmpireSettingsCard,
  type UmpireSettingsDestination
} from '../umpires/UmpireSettingsCard'
import { DivisionParticipations } from './DivisionParticipations'
import { GroupGameSchedule } from './GroupGameSchedule'
import { InvitationsWaiting } from './InvitationsWaiting'
import { ManagementCard, type ManagementCardProps } from './ManagementCard'
import { ParentOrganizations } from './ParentOrganizations'
import { ParticipationList } from './ParticipationList'
import { PlayerNamePrivacyRow } from './PlayerNamePrivacyRow'
import { SafesportRow } from './SafesportRow'

export function GroupSettingsScreen({
  client,
  groupRef,
  onChanged,
  onRequest,
  onLocation,
  onOpenPlayingTime,
  onAddPeople,
  onInvites,
  onPromote,
  onUmpires,
  onSponsors,
  onAddPlayer,
  onCreatePlayer
}: {
  client: TeamStationClient
  groupRef: GroupRef
  onChanged?: () => void
  onRequest?: (id: string) => void
  onLocation?: (ref: GroupRef) => void
  /** A division's or team's Playing Time Rules row: opens the rules. */
  onOpenPlayingTime?: (ref: { kind: 'division' | 'team'; id: string }) => void
  onAddPeople?: (ref: GroupRef) => void
  onInvites?: (ref: GroupRef) => void
  onUmpires?: (screen: UmpireSettingsDestination) => void
  /** A managed league's Sponsor features row: opens the sponsor menu. */
  onSponsors?: () => void
  onPromote?: ManagementCardProps['onPromote']
  onAddPlayer?: ManagementCardProps['onAddPlayer']
  onCreatePlayer?: ManagementCardProps['onCreatePlayer']
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const { kind, id } = groupRef
  const [detail, setDetail] = useState<GroupDetail>()
  const [name, setName] = useState('')
  const [photo, setPhoto] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A refused time frame, said under its row rather than at the foot.
  const [frameError, setFrameError] = useState('')
  /** The league's seasons for Add to season; undefined while read. */
  const [seasonChoices, setSeasonChoices] = useState<SeasonSummary[]>()
  const [choosingSeason, setChoosingSeason] = useState(false)
  const [notice, setNotice] = useState('')
  const [revision, setRevision] = useState(0)
  const lastName = useRef<string | undefined>(undefined)
  const lastGroup = useRef<string | undefined>(undefined)
  const working = useRef(false)
  const begin = useLatestRequest()
  const beginSave = useLatestRequest()
  // A team promoted, or a request decided, on a screen pushed over this one.
  // A name being edited is kept: only one left as it was follows the read.
  const reveals = useSceneReveals()
  useEffect(() => {
    const identity = `${kind}:${id}`
    if (lastGroup.current !== identity) {
      lastGroup.current = identity
      lastName.current = undefined
      setName('')
      setDetail(undefined)
      working.current = false
      setBusy(false)
    }
    const current = begin()
    beginSave()
    // A relationship refresh can invalidate a save without changing the group.
    // Release its UI lock; the stale completion cannot update this visit.
    working.current = false
    setBusy(false)
    client.group({ kind, id }).then(
      value => {
        if (!current()) return
        setDetail(value)
        const previousName = lastName.current
        setName(current =>
          previousName == null || current === previousName
            ? value.group.name
            : current
        )
        lastName.current = value.group.name
        setError('')
      },
      (error: unknown) => {
        if (current())
          setError(
            error instanceof Error
              ? error.message
              : 'Settings could not load. Retry.'
          )
      }
    )
  }, [client, kind, id, revision, reveals, begin, beginSave])
  const update = async (
    fields: Parameters<TeamStationClient['updateGroup']>[1],
    refused: (message: string) => void = setError
  ): Promise<void> => {
    if (working.current || detail == null) return
    working.current = true
    const current = beginSave()
    setBusy(true)
    setError('')
    setFrameError('')
    setNotice('')
    try {
      await client.updateGroup(
        { kind: detail.group.kind, id: detail.group.id },
        fields
      )
      if (current()) {
        onChanged?.()
        setRevision(value => value + 1)
        if (fields.name != null) setNotice('Name saved')
      }
    } catch (error) {
      if (current())
        refused(
          error instanceof Error
            ? error.message
            : 'Settings could not be saved. Retry.'
        )
      throw error
    } finally {
      if (current()) {
        working.current = false
        setBusy(false)
      }
    }
  }
  const title = settingsTitle(detail?.group.kind ?? kind)
  const handoff = useTitleHandoff(title)
  const group = detail?.group
  const dates = seasonPeriodLabel(
    group?.startsOn ?? null,
    group?.endsOn ?? null
  )
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
        </View>
        {detail == null ? (
          <Text style={styles.hint}>Loading…</Text>
        ) : !detail.canManage ? (
          <>
            {/* A roster manager who is not an administrator adds and
                creates the team's players, and nothing else here. */}
            <ManagementCard
              detail={detail}
              disabled={busy}
              onAddPlayer={onAddPlayer}
              onCreatePlayer={onCreatePlayer}
            />
            <Text style={styles.hint}>
              Only a current administrator can change these settings.
            </Text>
          </>
        ) : (
          <>
            <HeroCard
              group={{
                kind: detail.group.kind,
                id: detail.group.id,
                leagueId: detail.group.leagueId,
                leagueUri: detail.group.leaguePictureUrl
              }}
              name={detail.group.name}
              uri={detail.group.imageUrl}
              secondary={
                kind === 'division'
                  ? dates
                  : detail.group.locality == null
                    ? 'Location not set'
                    : `${detail.group.locality.city}, ${detail.group.locality.region}`
              }
              disabled={busy}
              onEdit={() => {
                setPhoto(true)
              }}
            />
            {photo && (
              <PictureSheet
                fitInitials
                group={{
                  kind: detail.group.kind,
                  id: detail.group.id,
                  leagueId: detail.group.leagueId
                }}
                client={client}
                name={detail.group.name}
                onSave={async picture => {
                  await update({ picture })
                }}
                onClose={() => {
                  setPhoto(false)
                }}
              />
            )}
            <View style={styles.section}>
              <SectionHeader
                title={`${detail.group.kind[0].toUpperCase()}${detail.group.kind.slice(1)} Details`}
              />
              <ListCard>
                <View style={styles.nameForm}>
                  <TextField
                    label="Name"
                    value={name}
                    onChangeText={setName}
                    disabled={busy}
                  />
                  <Button
                    label="Save name"
                    style={{ alignSelf: 'flex-start' }}
                    disabled={
                      busy ||
                      name.trim() === '' ||
                      name.trim() === detail.group.name
                    }
                    onPress={() => {
                      update({ name }).catch(() => undefined)
                    }}
                  />
                  {notice !== '' && (
                    <Text accessibilityLiveRegion="polite" style={styles.hint}>
                      {notice}
                    </Text>
                  )}
                </View>
                {kind !== 'division' && (
                  <LocationRow
                    value={detail.group.locality}
                    onPress={
                      onLocation == null
                        ? undefined
                        : () => {
                            onLocation({
                              kind: detail.group.kind,
                              id: detail.group.id
                            })
                          }
                    }
                  />
                )}
                {kind === 'division' && detail.group.leagueId != null && (
                  <ListRow
                    title={
                      detail.group.season == null
                        ? 'Add to season'
                        : 'Remove from season'
                    }
                    subtitle={
                      detail.group.season == null
                        ? 'Reports to its league with no season'
                        : `${detail.group.season.name} • Season`
                    }
                    onPress={
                      busy
                        ? undefined
                        : () => {
                            if (detail.group.season != null) {
                              update({ seasonId: null }, setFrameError).catch(
                                () => undefined
                              )
                              return
                            }
                            setSeasonChoices(undefined)
                            setChoosingSeason(true)
                            readEverySeason(
                              client,
                              detail.group.leagueId!
                            ).then(setSeasonChoices, () => {
                              setChoosingSeason(false)
                              setFrameError(
                                'The seasons could not load. Retry.'
                              )
                            })
                          }
                    }
                  />
                )}
                {kind === 'division' && (
                  <>
                    <DateRangeRow
                      title="Time frame"
                      seasons
                      startsOn={detail.group.startsOn}
                      endsOn={detail.group.endsOn}
                      emptyText="Not set"
                      busy={busy}
                      notes={[
                        ...(detail.group.season != null &&
                        detail.group.datesOverridden !== true
                          ? [
                              'From the season. Dates chosen here are this division’s own.'
                            ]
                          : []),
                        'Editing this reference time frame does not move scheduled games.'
                      ]}
                      // A division of a season takes its season's dates until
                      // dates chosen here set its own (the server marks them
                      // overridden).
                      onChoose={range => {
                        update(range, setFrameError).catch(() => undefined)
                      }}
                    />
                    {frameError !== '' && (
                      // The card pads nothing: its content brings its inset.
                      <CardContent>
                        <Text accessibilityRole="alert" style={styles.error}>
                          {frameError}
                        </Text>
                      </CardContent>
                    )}
                    {detail.group.season != null &&
                      detail.group.datesOverridden === true && (
                        <ListRow
                          title="Use the season’s dates"
                          subtitle={detail.group.season.name}
                          onPress={
                            busy
                              ? undefined
                              : () => {
                                  update(
                                    { datesOverridden: false },
                                    setFrameError
                                  ).catch(() => undefined)
                                }
                          }
                        />
                      )}
                  </>
                )}
                <PlayerNamePrivacyRow
                  detail={detail}
                  disabled={busy}
                  onChoose={playerNamePrivacy => {
                    update({ playerNamePrivacy }).catch(() => undefined)
                  }}
                />
                {detail.group.kind !== 'league' && (
                  <ListRow
                    title={lstrings.playing_time_title}
                    subtitle={playingTimeRowDetail(detail)}
                    disabled={busy}
                    onPress={() => {
                      if (detail.group.kind !== 'league')
                        onOpenPlayingTime?.({
                          kind: detail.group.kind,
                          id: detail.group.id
                        })
                    }}
                  />
                )}
              </ListCard>
            </View>
            <ManagementCard
              detail={detail}
              disabled={busy}
              onPromote={onPromote}
              onAddPeople={onAddPeople}
              onInvites={onInvites}
              onAddPlayer={onAddPlayer}
              onCreatePlayer={onCreatePlayer}
            />
            {!detail.group.external && (
              <InvitationsWaiting
                client={client}
                scopeKind={detail.group.kind}
                scopeId={detail.group.id}
                onChanged={onChanged}
              />
            )}
            {kind === 'league' && (
              <SafesportRow client={client} leagueId={id} />
            )}
            {kind === 'league' && onUmpires != null && (
              <UmpireSettingsCard
                client={client}
                league={id}
                onOpen={onUmpires}
                onChanged={onChanged}
              />
            )}
            {kind === 'league' && onSponsors != null && (
              <SponsorFeaturesCard onOpen={onSponsors} />
            )}
            {detail.group.kind === 'team' && onRequest != null && (
              <GroupGameSchedule
                client={client}
                groupRef={{ kind: 'team', id: detail.group.id }}
                onRequest={onRequest}
                disabled={busy}
              />
            )}
            {detail.group.kind === 'team' && (
              <DivisionParticipations
                key={detail.group.id}
                client={client}
                teamId={detail.group.id}
                divisions={detail.participatingDivisions}
                disabled={busy}
                onLeft={() => {
                  setRevision(value => value + 1)
                  onChanged?.()
                }}
              />
            )}
            {detail.group.kind === 'division' && (
              <View style={styles.section}>
                <ParticipationList
                  client={client}
                  owner={{
                    kind: 'division',
                    id: detail.group.id,
                    name: detail.group.name
                  }}
                  groups={detail.competingTeams}
                  disabled={busy}
                  onLeft={() => {
                    setRevision(value => value + 1)
                    onChanged?.()
                  }}
                />
              </View>
            )}
            {detail.group.kind === 'team' && (
              <ParentOrganizations
                client={client}
                teamId={detail.group.id}
                teamName={detail.group.name}
                parents={detail.parents}
                onLeft={() => {
                  setRevision(value => value + 1)
                  onChanged?.()
                }}
              />
            )}
          </>
        )}
        {error !== '' && (
          <>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry settings"
              kind="secondary"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </>
        )}
      </View>
      {choosingSeason && (
        <ChoiceSheet
          title={
            seasonChoices == null
              ? 'Loading seasons…'
              : seasonChoices.length === 0
                ? 'No seasons in this league yet'
                : 'Add to season'
          }
          choices={(seasonChoices ?? []).map(season => ({
            label: season.name,
            id: season.id,
            detail: seasonPeriodLabel(season.startsOn, season.endsOn),
            onPress: () => {
              setChoosingSeason(false)
              update({ seasonId: season.id }, setFrameError).catch(
                () => undefined
              )
            }
          }))}
          onClose={() => {
            setChoosingSeason(false)
          }}
        />
      )}
    </Screen>
  )
}
/** The detail line of the Playing Time Rules row: whose rules apply. */
export function playingTimeRowDetail(detail: GroupDetail): string {
  if (detail.playingTimeRules != null)
    return detail.group.kind === 'division'
      ? lstrings.playing_time_row_division
      : detail.divisionPlayingTimeRules != null
        ? lstrings.playing_time_row_overridden
        : lstrings.playing_time_row_team
  return detail.divisionPlayingTimeRules != null
    ? lstrings.playing_time_row_division
    : lstrings.playing_time_row_off
}

export function settingsTitle(kind: GroupRef['kind']): string {
  return kind === 'league'
    ? 'League Settings'
    : kind === 'division'
      ? 'Division Settings'
      : 'Team Settings'
}
const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  section: { gap: theme.rem(0.75) },
  card: { gap: theme.rem(0.75) },
  nameForm: { gap: theme.rem(0.75), padding: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  name: {
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    padding: theme.rem(0.5),
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
