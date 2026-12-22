import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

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
import { ComesIn } from '../components/ComesIn'
import { CrossFade } from '../components/CrossFade'
import { DateRangeRow } from '../components/DateRangeRow'
import { LocationRow } from '../components/LocationRow'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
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
import { HardHitSpeedRow } from './HardHitSpeedRow'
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
  onCreatePlayer,
  onNotice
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
  /**
   * Says a save went through, over the page (`Name saved`), or in the error
   * tone that a hard-hit speed did not, after the page has closed too.
   */
  onNotice?: (message: string, tone?: 'error') => void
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
  // A refused move into or out of a season, or seasons that could not be
  // read for Add to season, said under the season row.
  const [seasonError, setSeasonError] = useState('')
  /** The league's seasons for Add to season; undefined while read. */
  const [seasonChoices, setSeasonChoices] = useState<SeasonSummary[]>()
  const [choosingSeason, setChoosingSeason] = useState(false)
  const beginSeasons = useLatestRequest()
  const [revision, setRevision] = useState(0)
  const lastName = useRef<string | undefined>(undefined)
  const lastGroup = useRef<string | undefined>(undefined)
  const working = useRef(false)
  // Names saved, for a read begun before one not to put the old one back.
  const names = useRef(0)
  // Hard-hit speeds saved, for a read begun before one not to undo it.
  const speeds = useRef(0)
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
    const speedsRead = speeds.current
    const namesRead = names.current
    client.group({ kind, id }).then(
      value => {
        if (!current()) return
        setDetail(shown =>
          shown == null || speeds.current === speedsRead
            ? value
            : { ...value, hardHitMph: shown.hardHitMph }
        )
        if (names.current === namesRead) {
          const previousName = lastName.current
          setName(current =>
            previousName == null || current === previousName
              ? value.group.name
              : current
          )
          lastName.current = value.group.name
        }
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
    setSeasonError('')
    try {
      await client.updateGroup(
        { kind: detail.group.kind, id: detail.group.id },
        fields
      )
      // The name typed from here on is measured against the one saved: the
      // old one typed back is an edit, which the read to come keeps.
      if (
        fields.name != null &&
        lastGroup.current === `${detail.group.kind}:${detail.group.id}`
      ) {
        names.current++
        lastName.current = fields.name
      }
      if (current()) {
        onChanged?.()
        setRevision(value => value + 1)
        if (fields.name != null) onNotice?.('Name saved')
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
  // Each line or row under its own row comes and goes as one entry, so once
  // it has gone it leaves the card, and no two dividers meet.
  // The lists are kept between renders: a new one is news to `useLeaving`.
  const seasonErrors = useLeaving(
    useMemo(() => (seasonError === '' ? [] : [seasonError]), [seasonError]),
    line
  )
  const frameErrors = useLeaving(
    useMemo(() => (frameError === '' ? [] : [frameError]), [frameError]),
    line
  )
  const ownDatesSeason =
    group?.season != null && group.datesOverridden === true
      ? group.season.name
      : undefined
  const takeBack = useLeaving(
    useMemo(
      () => (ownDatesSeason == null ? [] : [ownDatesSeason]),
      [ownDatesSeason]
    ),
    line
  )
  const inSeason = group?.season != null
  const fromSeason = inSeason && group?.datesOverridden !== true
  // The invitations and their error, which stand among the page's sections.
  const [waiting, setWaiting] = useState('')
  // With Reduce Motion on, what comes and goes only fades, and what is below
  // it is moved in the same render. The time frame's row eases its own notes,
  // so only the line above it moves it.
  const movedFrame = useMovedTransition(seasonError)
  const moved = useMovedTransition(
    JSON.stringify([
      seasonError,
      fromSeason,
      frameError,
      ownDatesSeason,
      waiting
    ])
  )
  const chooseSeason = (): void => {
    if (detail?.group.leagueId == null) return
    if (detail.group.season != null) {
      update({ seasonId: null }, setSeasonError).catch(() => undefined)
      return
    }
    const current = beginSeasons()
    setSeasonError('')
    setSeasonChoices(undefined)
    setChoosingSeason(true)
    readEverySeason(client, detail.group.leagueId).then(
      seasons => {
        if (current()) setSeasonChoices(seasons)
      },
      () => {
        if (!current()) return
        setChoosingSeason(false)
        setSeasonError('The seasons could not load. Retry.')
      }
    )
  }
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
        </View>
        <Reveal still shown={detail == null} gapBefore={styles.page.gap}>
          <Text style={styles.hint}>Loading…</Text>
        </Reveal>
        {detail == null ? null : !detail.canManage ? (
          <ComesIn comes style={styles.page}>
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
          </ComesIn>
        ) : (
          <ComesIn comes style={styles.page}>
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
            {
              // Kept while hidden, so it leaves along the path it came by.
              <PictureSheet
                visible={photo}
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
            }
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
                {kind === 'division' && detail.canChangeSeason && (
                  // The row's words cross-fade when the division moves.
                  <CrossFade id={inSeason ? 'remove' : 'add'}>
                    <ListRow
                      title={inSeason ? 'Remove from season' : 'Add to season'}
                      subtitle={
                        detail.group.season == null
                          ? 'Reports to its league with no season'
                          : `${detail.group.season.name} • Season`
                      }
                      disabled={busy}
                      onPress={chooseSeason}
                    />
                  </CrossFade>
                )}
                {kind === 'division' &&
                  seasonErrors.entries.map(entry => (
                    <Reveal
                      key="season-error"
                      shown={entry.shown}
                      appear={entry.fresh}
                      onGone={() => {
                        seasonErrors.gone(entry.key)
                      }}
                    >
                      {/* The card pads nothing: its content brings its inset. */}
                      <CardContent>
                        <Text accessibilityRole="alert" style={styles.error}>
                          {entry.item}
                        </Text>
                      </CardContent>
                    </Reveal>
                  ))}
                {kind === 'division' && (
                  // The season's note grows in and collapses out in the row.
                  <Animated.View layout={movedFrame}>
                    <DateRangeRow
                      title="Time frame"
                      seasons
                      startsOn={detail.group.startsOn}
                      endsOn={detail.group.endsOn}
                      emptyText="Not set"
                      busy={busy}
                      notes={[
                        ...(fromSeason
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
                  </Animated.View>
                )}
                {kind === 'division' &&
                  frameErrors.entries.map(entry => (
                    <Reveal
                      key="frame-error"
                      layout={moved}
                      shown={entry.shown}
                      appear={entry.fresh}
                      onGone={() => {
                        frameErrors.gone(entry.key)
                      }}
                    >
                      <CardContent>
                        <Text accessibilityRole="alert" style={styles.error}>
                          {entry.item}
                        </Text>
                      </CardContent>
                    </Reveal>
                  ))}
                {kind === 'division' &&
                  takeBack.entries.map(entry => (
                    <Reveal
                      key="take-back"
                      layout={moved}
                      shown={entry.shown}
                      appear={entry.fresh}
                      onGone={() => {
                        takeBack.gone(entry.key)
                      }}
                    >
                      <ListRow
                        title="Use the season’s dates"
                        subtitle={entry.item}
                        onPress={
                          busy || !entry.shown
                            ? undefined
                            : () => {
                                update(
                                  { datesOverridden: false },
                                  setFrameError
                                ).catch(() => undefined)
                              }
                        }
                      />
                    </Reveal>
                  ))}
                <Animated.View layout={moved}>
                  <PlayerNamePrivacyRow
                    detail={detail}
                    disabled={busy}
                    onChoose={playerNamePrivacy => {
                      update({ playerNamePrivacy }).catch(() => undefined)
                    }}
                  />
                </Animated.View>
                {detail.group.kind !== 'league' && (
                  <Animated.View layout={moved}>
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
                  </Animated.View>
                )}
                {detail.group.kind === 'division' && (
                  <Animated.View layout={moved}>
                    <HardHitSpeedRow
                      key={detail.group.id}
                      client={client}
                      divisionId={detail.group.id}
                      stored={detail.hardHitMph}
                      onSaved={mph => {
                        speeds.current++
                        setDetail(shown =>
                          shown?.group.id === detail.group.id
                            ? { ...shown, hardHitMph: mph }
                            : shown
                        )
                        onChanged?.()
                      }}
                      onRefused={message => {
                        onNotice?.(message, 'error')
                      }}
                    />
                  </Animated.View>
                )}
              </ListCard>
            </View>
            <Animated.View layout={moved}>
              <ManagementCard
                detail={detail}
                disabled={busy}
                onPromote={onPromote}
                onAddPeople={onAddPeople}
                onInvites={onInvites}
                onAddPlayer={onAddPlayer}
                onCreatePlayer={onCreatePlayer}
              />
            </Animated.View>
            {!detail.group.external && (
              <InvitationsWaiting
                client={client}
                scopeKind={detail.group.kind}
                scopeId={detail.group.id}
                onChanged={onChanged}
                onArranged={setWaiting}
                layout={moved}
              />
            )}
            <Animated.View layout={moved} style={styles.page}>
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
            </Animated.View>
          </ComesIn>
        )}
        <Reveal
          shown={error !== ''}
          gapBefore={styles.page.gap}
          layout={moved}
          style={styles.page}
        >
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
        </Reveal>
      </View>
      {detail?.canChangeSeason === true && (
        // Kept while hidden, so it leaves along the path it came by.
        <ChoiceSheet
          visible={choosingSeason}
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
              update({ seasonId: season.id }, setSeasonError).catch(
                () => undefined
              )
            }
          }))}
          onClose={() => {
            beginSeasons()
            setChoosingSeason(false)
          }}
        />
      )}
    </Screen>
  )
}
/** A line under a row is the only one of its kind there. */
const line = (): string => 'line'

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
