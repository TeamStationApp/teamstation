import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { isRefusal } from '../../common/errors'
import type { GroupRef } from '../../common/groupCreation'
import type { GroupDetail, PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import {
  Button,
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
import { HeldThroughSwap } from '../components/HeldThroughSwap'
import { LeagueAgeCutoffRow } from '../components/LeagueAgeCutoffRow'
import { LocationRow } from '../components/LocationRow'
import {
  FADE_IN,
  FADE_OUT,
  useMovedTransition
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { RowError } from '../components/RowError'
import { useSceneReveals } from '../components/sceneShown'
import { useReducedSwap } from '../components/useReducedSwap'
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
import { gameRulesRowLabel } from './gameRulesDraft'
import { GroupGameSchedule } from './GroupGameSchedule'
import { HardHitSpeedRow } from './HardHitSpeedRow'
import { InvitationsWaiting } from './InvitationsWaiting'
import { ManagementCard, type ManagementCardProps } from './ManagementCard'
import { ParentOrganizations } from './ParentOrganizations'
import { ParticipationList } from './ParticipationList'
import { PlayerNamePrivacyRow } from './PlayerNamePrivacyRow'
import { SafesportRow } from './SafesportRow'
import { seasonDates, SeasonPicker } from './SeasonPicker'

/** Between the page's sections. */
const PAGE_GAP_REM = 1.25

/** A name as the server stores it: each run of spaces is one. */
const asStored = (name: string): string => name.trim().replace(/\s+/g, ' ')

export function GroupSettingsScreen({
  client,
  groupRef,
  onChanged,
  onRequest,
  onLocation,
  onOpenPlayingTime,
  onOpenGameRules,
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
  /** The Game Rules row, where this level sets rules: opens them. */
  onOpenGameRules?: (ref: GroupRef) => void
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
  const theme = useTheme()
  const styles = getStyles(theme)
  const pageGap = theme.rem(PAGE_GAP_REM)
  const { kind, id } = groupRef
  const [read, setDetail] = useState<GroupDetail>()
  const [name, setName] = useState('')
  const [photo, setPhoto] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A refused name, and why, said under its field.
  const [nameSaid, setNameError] = useState<{ name: string; why: string }>()
  // A name save got no answer, so which name is stored is not known until one
  // is answered: any name can be saved, and a read leaves the field alone. A
  // read settles nothing, as the phone answers with its own copy when offline.
  const [nameInDoubt, setNameInDoubt] = useState(false)
  const doubted = useRef(false)
  // A refused time frame, said under its row rather than at the foot.
  const [frameSaid, setFrameError] = useState('')
  // A refused move into or out of a season, said under the season row.
  const [seasonSaid, setSeasonError] = useState('')
  // A parent's review that could not be read, said under the parents.
  const [parentSaid, setParentError] = useState('')
  // What brings and takes lines under the rows, and the rows of the page's
  // relationships. With Reduce Motion the card and what is below it take them
  // inside one fade, rather than jumping.
  const {
    drawn: { detail, seasonError, frameError, parentError },
    fade
  } = useReducedSwap(
    {
      detail: read,
      seasonError: seasonSaid,
      frameError: frameSaid,
      parentError: parentSaid
    },
    read == null
      ? undefined
      : [
          read.group.id,
          read.group.season?.id,
          read.group.datesOverridden,
          read.group.startsOn,
          read.group.endsOn,
          ...[
            read.participatingDivisions,
            read.competingTeams,
            read.parents
          ].map(groups => groups.map(group => group.id).join()),
          seasonSaid,
          frameSaid,
          parentSaid
        ].join('\n')
  )
  /** Add to season's picker is up. */
  const [choosingSeason, setChoosingSeason] = useState(false)
  /** The Remove from season sheet is up, and the season it names. */
  const [leavingSeason, setLeavingSeason] = useState(false)
  const lastSeason = useRef('')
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
  const doubtName = (doubt: boolean): void => {
    doubted.current = doubt
    setNameInDoubt(doubt)
  }
  // A team promoted, or a request decided, on a screen pushed over this one.
  // A name being edited is kept: only one left as it was follows the read.
  const reveals = useSceneReveals()
  useEffect(() => {
    const identity = `${kind}:${id}`
    if (lastGroup.current !== identity) {
      lastGroup.current = identity
      lastName.current = undefined
      setName('')
      setNameError(undefined)
      doubted.current = false
      setNameInDoubt(false)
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
        setError('')
        if (names.current !== namesRead) return
        const previousName = lastName.current
        if (!doubted.current)
          setName(current =>
            previousName == null || current === previousName
              ? value.group.name
              : current
          )
        lastName.current = value.group.name
        // The name was stored after all: only the save's answer was lost. The
        // name read last time, read again, does not say so.
        if (value.group.name !== previousName)
          setNameError(said =>
            said?.name === value.group.name ? undefined : said
          )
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
    setNameError(undefined)
    setFrameError('')
    setSeasonError('')
    const nameBefore = lastName.current
    const saved = (): void => {
      onChanged?.()
      setRevision(value => value + 1)
      if (fields.name != null) {
        doubtName(false)
        onNotice?.('Name saved')
      }
    }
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
        lastName.current = asStored(fields.name)
      }
      if (current()) saved()
    } catch (error) {
      if (current()) {
        if (fields.name != null && !isRefusal(error)) {
          // A read brought the name while its save was out: it was stored.
          if (
            lastName.current !== nameBefore &&
            lastName.current === asStored(fields.name)
          ) {
            saved()
            return
          }
          doubtName(true)
        }
        refused(
          error instanceof Error
            ? error.message
            : 'Settings could not be saved. Retry.'
        )
      }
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
  // A row that comes and goes does so as one entry, so once it has gone it
  // leaves the card, and no two dividers meet.
  // The list is kept between renders: a new one is news to `useLeaving`.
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
  // Each counts the times the card's error line has come or gone. With Reduce
  // Motion, the cards below it cross-fade to their new place.
  const [safesportMoves, setSafesportMoves] = useState(0)
  const [umpireMoves, setUmpireMoves] = useState(0)
  const umpiresMoved = useMovedTransition(String(safesportMoves))
  const sponsorsMoved = useMovedTransition(`${safesportMoves}:${umpireMoves}`)
  const chooseSeason = (): void => {
    if (detail?.group.leagueId == null) return
    if (detail.group.season != null) {
      lastSeason.current = detail.group.season.name
      setLeavingSeason(true)
      return
    }
    setSeasonError('')
    setChoosingSeason(true)
  }
  // The Game Rules row, where this level has rules of its own to set: a
  // team's comes as it leaves its last division or its league, and goes as it
  // joins one. Its words cross-fade when the set or where it comes from
  // changes.
  const gameRulesLabel =
    detail?.gameRules === undefined || detail.resolvedGameRules == null
      ? undefined
      : gameRulesRowLabel(detail.resolvedGameRules, detail.group.kind)
  const rulesRow = useLeaving(
    useMemo(
      () => (gameRulesLabel == null ? [] : [gameRulesLabel]),
      [gameRulesLabel]
    ),
    gameRulesRowKey
  )
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
        </View>
        <Reveal still shown={detail == null} gapBefore={pageGap}>
          <Text style={styles.hint}>Loading…</Text>
        </Reveal>
        {detail == null ? null : !detail.canManage ? (
          <Reveal still appear style={styles.page}>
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
          </Reveal>
        ) : (
          <Reveal still appear style={styles.page}>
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
            <Animated.View style={[styles.page, fade]}>
              <View style={styles.section}>
                <SectionHeader
                  title={`${detail.group.kind[0].toUpperCase()}${detail.group.kind.slice(1)} Details`}
                />
                <ListCard>
                  <View style={styles.nameForm}>
                    <TextField
                      label="Name"
                      value={name}
                      onChangeText={text => {
                        setName(text)
                        setNameError(undefined)
                      }}
                      error={nameSaid?.why}
                      announceError
                      disabled={busy}
                    />
                    <Button
                      label="Save name"
                      style={{ alignSelf: 'flex-start' }}
                      disabled={
                        busy ||
                        name.trim() === '' ||
                        (name.trim() === detail.group.name && !nameInDoubt)
                      }
                      onPress={() => {
                        update({ name }, why => {
                          // As the server would store it.
                          setNameError({ name: asStored(name), why })
                        }).catch(() => undefined)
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
                    <HeldThroughSwap shows={inSeason ? 'remove' : 'add'}>
                      {/* The row's words cross-fade when the division moves. */}
                      <Animated.View
                        key={inSeason ? 'remove' : 'add'}
                        entering={FADE_IN}
                        exiting={FADE_OUT}
                      >
                        <ListRow
                          title={
                            inSeason ? 'Remove from season' : 'Add to season'
                          }
                          subtitle={
                            detail.group.season == null
                              ? 'Reports to its league with no season'
                              : `${detail.group.season.name} • Season`
                          }
                          disabled={busy}
                          onPress={chooseSeason}
                        />
                      </Animated.View>
                      <RowError message={seasonError} />
                    </HeldThroughSwap>
                  )}
                  {kind === 'division' && (
                    <View>
                      {/* The season's note grows in and collapses out in the row. */}
                      <DateRangeRow
                        title="Time frame"
                        seasons
                        animated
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
                      <RowError message={frameError} />
                    </View>
                  )}
                  {kind === 'division' &&
                    takeBack.entries.map(entry => (
                      <Reveal
                        key="take-back"
                        shown={entry.shown}
                        appear={entry.fresh}
                        onGone={() => {
                          takeBack.gone(entry.key)
                        }}
                      >
                        <ListRow
                          title="Use the season’s dates"
                          subtitle={entry.item}
                          disabled={busy}
                          onPress={() => {
                            update(
                              { datesOverridden: false },
                              setFrameError
                            ).catch(() => undefined)
                          }}
                        />
                      </Reveal>
                    ))}
                  {detail.group.kind === 'league' && (
                    <LeagueAgeCutoffRow
                      key={detail.group.id}
                      value={detail.group.leagueAgeCutoff ?? null}
                      suggestedYear={new Date().getUTCFullYear()}
                      disabled={busy}
                      onSave={async leagueAgeCutoff => {
                        await update({ leagueAgeCutoff })
                      }}
                    />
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
                  {rulesRow.entries.map(entry => (
                    <Reveal
                      key={entry.key}
                      shown={entry.shown}
                      appear={entry.fresh}
                      onGone={() => {
                        rulesRow.gone(entry.key)
                      }}
                    >
                      <HeldThroughSwap shows={entry.item}>
                        <Animated.View
                          key={entry.item}
                          entering={FADE_IN}
                          exiting={FADE_OUT}
                        >
                          <ListRow
                            title={lstrings.game_rules_title}
                            subtitle={entry.item}
                            subtitleNumberOfLines={0}
                            disabled={busy}
                            onPress={() => {
                              onOpenGameRules?.({
                                kind: detail.group.kind,
                                id: detail.group.id
                              })
                            }}
                          />
                        </Animated.View>
                      </HeldThroughSwap>
                    </Reveal>
                  ))}
                  {detail.group.kind === 'division' && (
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
                      }}
                      onRefused={message => {
                        onNotice?.(message, 'error')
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
                <SafesportRow
                  client={client}
                  leagueId={id}
                  onMoves={() => {
                    setSafesportMoves(count => count + 1)
                  }}
                />
              )}
              {kind === 'league' && onUmpires != null && (
                <Animated.View layout={umpiresMoved}>
                  <UmpireSettingsCard
                    client={client}
                    league={id}
                    onOpen={onUmpires}
                    onChanged={onChanged}
                    onMoves={() => {
                      setUmpireMoves(count => count + 1)
                    }}
                  />
                </Animated.View>
              )}
              {kind === 'league' && onSponsors != null && (
                <Animated.View layout={sponsorsMoved}>
                  <SponsorFeaturesCard onOpen={onSponsors} />
                </Animated.View>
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
                  teamName={detail.group.name}
                  divisions={detail.participatingDivisions}
                  managedIds={idsOf(detail.parents)}
                  gapBefore={pageGap}
                  disabled={busy}
                  onLeft={() => {
                    setRevision(value => value + 1)
                    onChanged?.()
                  }}
                />
              )}
              {detail.group.kind === 'division' && (
                <ParticipationList
                  key={detail.group.id}
                  client={client}
                  owner={{
                    kind: 'division',
                    id: detail.group.id,
                    name: detail.group.name
                  }}
                  groups={detail.competingTeams}
                  managedIds={idsOf(detail.children)}
                  gapBefore={pageGap}
                  disabled={busy}
                  onLeft={() => {
                    setRevision(value => value + 1)
                    onChanged?.()
                  }}
                />
              )}
              {detail.group.kind === 'team' && (
                <ParentOrganizations
                  client={client}
                  teamId={detail.group.id}
                  teamName={detail.group.name}
                  parents={detail.parents}
                  gapBefore={pageGap}
                  refused={parentError}
                  onRefused={setParentError}
                  onLeft={() => {
                    setRevision(value => value + 1)
                    onChanged?.()
                  }}
                />
              )}
            </Animated.View>
          </Reveal>
        )}
        <Reveal shown={error !== ''} gapBefore={pageGap} style={styles.page}>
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
          visible={leavingSeason}
          title={`Remove ${detail.group.name} from ${lastSeason.current}?`}
          choices={[
            {
              label: 'Remove from season',
              // Back in a season, it takes that season's dates.
              detail: `${detail.group.name} stays in its league and keeps its dates. Added to a season again, it takes that season’s dates.`,
              destructive: true,
              onPress: () => {
                update({ seasonId: null }, setSeasonError).catch(
                  () => undefined
                )
              }
            }
          ]}
          onClose={() => {
            setLeavingSeason(false)
          }}
        />
      )}
      {detail?.canChangeSeason === true && (
        <SeasonPicker
          client={client}
          leagueId={detail.group.leagueId ?? ''}
          visible={choosingSeason}
          title="Add to season"
          empty="No seasons in this league yet"
          // As the review card says it of a division from outside.
          detailOf={season => {
            const dates = seasonDates(season)
            return `${detail.group.name} takes ${season.name}’s dates${dates == null ? '' : `: ${dates}`}`
          }}
          onChoose={season => {
            if (season == null) return
            update({ seasonId: season.id }, setSeasonError).catch(
              () => undefined
            )
          }}
          onClose={() => {
            setChoosingSeason(false)
          }}
        />
      )}
    </Screen>
  )
}
/** A line under a row is the only one of its kind there. */
const line = (): string => 'line'
/** The Game Rules row, the same one whatever its words. */
const gameRulesRowKey = (): string => 'game-rules'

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
/** The groups on the other side of a relationship, by id. */
const idsOf = (groups: PublicGroup[]): ReadonlySet<string> =>
  new Set(groups.map(group => group.id))

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(PAGE_GAP_REM) },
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
