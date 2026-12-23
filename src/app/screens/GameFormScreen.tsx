import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Switch, Text, View } from 'react-native'
import Animated, {
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { EventType } from '../../common/eventInfo'
import { OPEN_SIDE_NAME, withNamedSides } from '../../common/openSides'
import type { PublicGroup } from '../../common/publicGroups'
import {
  resetWarning,
  SWAP_SCORED_ELSEWHERE
} from '../../common/scoring/playsLost'
import { type FieldSize, fieldSizeLabel, placeLabel } from '../../common/venues'
import { Button, Card, Screen, TextField } from '../components'
import { CancelAction } from '../components/CancelAction'
import { EventArrivalField } from '../components/EventArrivalField'
import { EventScheduleFields } from '../components/EventScheduleFields'
import { EventTypeRow } from '../components/EventTypeRow'
import { EventVenueFields } from '../components/EventVenueFields'
import {
  Fading,
  FadingReveal,
  FadingText,
  textOf
} from '../components/FadingText'
import { ListRow } from '../components/ListRow'
import { useKeptModal } from '../components/Modal'
import { EASE_OUT } from '../components/presenceMotion'
import { Reveal, useSettling } from '../components/Reveal'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cardGapRem } from '../layout/margins'
import { offlineCreateFailure } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { type EventCreationRetry, EventDetailsForm } from './EventDetailsForm'
import { FieldPickerScene } from './FieldPickerScene'
import {
  choosesExhibition,
  chooseTeam,
  draftProblem,
  editedGame,
  type GameDraft,
  type GameFormMode,
  gameProposalFields,
  isTbd,
  type LoadedGame,
  loadedGameDraft,
  newGameDraft,
  replaceableSides,
  selectorAnchor,
  type Side,
  type SideChoice,
  sideName,
  sideTeam,
  sideTeamId,
  sourceTeamId,
  swapSides,
  TBD,
  tbdSides,
  TEAM_GAME_NOTE
} from './gameDraft'
import { orderCustodians, type TeamChoice } from './PlaceholderTeamForm'
import { TeamSelectorScene } from './TeamSelectorScene'

export interface GameSettingsResult {
  id: string
  status: string
  gameId: string | null
  notice?: string
}

/**
 * Who is asked for these teams, to begin a sentence: a team's own
 * administrators, coaches and assistants, and for a placeholder, which has
 * nobody of its own, the administrators of who keeps it. Empty for no team.
 */
function approversOf(teams: TeamChoice[]): string {
  const own = teams.filter(team => team.custodian == null)
  const keepers = new Set(teams.flatMap(team => team.custodian?.name ?? []))
  const asked = [
    ...(own.length === 0
      ? []
      : [
          `administrator, coach or assistant of ${own.map(team => team.group.name).join(' and ')}`
        ]),
    ...[...keepers].map(name => `administrator of ${name}`)
  ]
  return asked.length === 0 ? '' : `An ${asked.join(' and an ')}`
}

const retryKey = (): string =>
  `game-${Date.now()}-${Math.random().toString(36).slice(2)}`

const titles: Record<EventType, string> = {
  game: 'Create Game',
  practice: 'Create Practice',
  other: 'Create Event'
}

/**
 * Create Game and Game Settings: one scene whose mode sets the title, the
 * starting values and what Save sends. Teams are chosen in a scene of their
 * own; a placeholder is made only when the game is saved.
 */
export function GameFormScreen({
  client,
  mode,
  onSaved,
  onEventCreated,
  onCancel
}: {
  client: TeamStationClient
  mode: GameFormMode
  onSaved: (result: GameSettingsResult) => void
  onEventCreated?: (id: string) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const reduced = useMotionPreference(true)
  const creating = mode.kind === 'create'
  const sourceKind = mode.kind === 'create' ? mode.source.kind : undefined
  const sourceId = mode.kind === 'create' ? mode.source.id : undefined
  const gameId = mode.kind === 'edit' ? mode.gameId : undefined
  const [draft, setDraft] = useState<GameDraft>()
  const [loaded, setLoaded] = useState<LoadedGame>()
  const [sourceName, setSourceName] = useState<string>()
  // The source as the server names it: a merged team's address answers with
  // the team it became, and that is the team that must stay in the game.
  const [sourceGroupId, setSourceGroupId] = useState<string>()
  const [seasonConsentTeams, setSeasonConsentTeams] = useState<string[]>([])
  const formMode: GameFormMode =
    mode.kind === 'create' && sourceGroupId != null
      ? {
          kind: 'create',
          source: { kind: mode.source.kind, id: sourceGroupId }
        }
      : mode
  const [permitted, setPermitted] = useState(true)
  const [originalNames, setOriginalNames] = useState<Record<string, string>>({})
  const [eventType, setEventType] = useState<EventType>('game')
  const [eventTeam, setEventTeam] = useState<PublicGroup>()
  const [eventTitle, setEventTitle] = useState('')
  const [eventBusy, setEventBusy] = useState(false)
  const eventRetry = useRef<EventCreationRetry | undefined>(undefined)
  const arrivalTouched = useRef(false)
  // Each opening of a picker is one of its own (`opening`), so that one
  // opened as the last leaves starts empty.
  const openings = useRef(0)
  const [choosing, setChoosing] = useState<{ side: Side; opening: number }>()
  const [choosingField, setChoosingField] = useState<number>()
  const teamPicker = useKeptModal(choosing)
  const fieldPicker = useKeptModal(choosingField)
  // The groups this person administers, once; `failed` when they could not
  // load, which is not the same as having none.
  const [administered, setAdministered] = useState<
    PublicGroup[] | 'loading' | 'failed'
  >('loading')
  const [keepersAsked, setKeepersAsked] = useState(0)
  const [dismissedRange, setDismissedRange] = useState('')
  const [confirmation, setConfirmation] = useState<string>()
  /** The draft as it loaded: a Save that only swaps its sides is a swap. */
  const loadedDraft = useRef<GameDraft | undefined>(undefined)
  /** Reset and Swap is asked for: the game has plays a swap deletes. */
  const [resetAsked, setResetAsked] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const begin = useLatestRequest()
  const submitted = useRef<{ body: string; key: string } | undefined>(undefined)
  const createdPlaceholders = useRef(new Map<string, TeamChoice>())
  const sending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    const current = begin()
    setLoading(true)
    setLoadError('')
    setError('')
    setSeasonConsentTeams([])
    const load = async (): Promise<void> => {
      if (sourceKind != null && sourceId != null) {
        const own = await client.group({ kind: sourceKind, id: sourceId })
        if (!current()) return
        setEventType('game')
        setPermitted(
          own.canManage ||
            (sourceKind === 'team' && own.canManagePeople === true)
        )
        setSourceName(own.group.name)
        setSourceGroupId(own.group.id)
        if (sourceKind === 'season' && own.canManage)
          setSeasonConsentTeams(own.competingTeams.map(team => team.id))
        setEventTeam(
          sourceKind === 'team' && !own.group.external ? own.group : undefined
        )
        setDraft(
          newGameDraft(
            { kind: 'create', source: { kind: sourceKind, id: own.group.id } },
            {
              group: own.group,
              canManage:
                own.canManage ||
                (sourceKind === 'team' && own.canManagePeople === true)
            }
          )
        )
        return
      }
      const state = await client.gameScheduling(gameId!)
      // An open side loads as TBD: only a named side has a team to read.
      const sideOf = async (id: string | null): Promise<SideChoice> => {
        if (id == null) return TBD
        const team = await client.group({ kind: 'team', id })
        return {
          group: team.group,
          canManage: team.canManage || team.canManagePeople === true,
          custodian: team.custodian
        }
      }
      const [home, away] = await Promise.all([
        sideOf(state.game.homeTeamId),
        sideOf(state.game.awayTeamId)
      ])
      if (!current()) return
      setLoaded(state)
      if (state.game.seasonId != null) {
        const host = await client
          .group({ kind: 'season', id: state.game.seasonId })
          .catch(() => undefined)
        if (!current()) return
        if (
          host?.canManage === true &&
          host.group.kind === 'season' &&
          host.group.id === state.game.seasonId
        )
          setSeasonConsentTeams(host.competingTeams.map(team => team.id))
      }
      setPermitted(state.canPropose)
      setOriginalNames(
        Object.fromEntries(
          [home, away].flatMap(side => {
            const team = sideTeam(side)
            return team == null ? [] : [[team.group.id, team.group.name]]
          })
        )
      )
      const opened = loadedGameDraft(state, home, away)
      loadedDraft.current = opened
      setDraft(opened)
      setResetAsked(false)
      setConfirmation(undefined)
      submitted.current = undefined
    }
    load()
      .catch((caught: unknown) => {
        if (current()) {
          // A failed reload leaves nothing current to edit: show the error
          // and its retry, not the stale form.
          setDraft(undefined)
          setLoaded(undefined)
          setPermitted(false)
          setLoadError(
            caught instanceof Error
              ? caught.message
              : creating
                ? 'The game could not load. Retry.'
                : 'Game settings could not load.'
          )
        }
      })
      .finally(() => {
        if (current()) setLoading(false)
      })
  }, [client, sourceKind, sourceId, gameId, creating, retry, begin])

  // Who may keep a placeholder made here, best first.
  const homeId = sideTeamId(draft?.home)
  const awayId = sideTeamId(draft?.away)
  const seasonId = draft?.season?.id ?? loaded?.game.seasonId ?? undefined
  useEffect(() => {
    let active = true
    setAdministered('loading')
    client.ownGroups('admin').then(
      groups => {
        if (active) setAdministered(groups)
      },
      () => {
        if (active) setAdministered('failed')
      }
    )
    return () => {
      active = false
    }
  }, [client, retry, keepersAsked])
  const formSource = sourceTeamId(formMode)
  const custodians = useMemo(
    () =>
      typeof administered === 'string'
        ? []
        : orderCustodians(administered, {
            sourceTeamId: formSource,
            participantIds: [homeId, awayId].filter(
              (id): id is string => id != null
            ),
            seasonIds: seasonId == null ? [] : [seasonId]
          }),
    [administered, formSource, homeId, awayId, seasonId]
  )
  const custodianNote =
    administered === 'loading'
      ? 'Finding who may keep a placeholder…'
      : administered === 'failed'
        ? 'Who may keep a placeholder could not load. Cancel and open this again to retry.'
        : undefined

  const change = (fields: Partial<GameDraft>): void => {
    setDraft(previous =>
      previous == null ? previous : { ...previous, ...fields }
    )
  }
  /** Makes a placeholder the side asked for; a team or TBD is kept as it is. */
  const createPlaceholder = async (choice: SideChoice): Promise<SideChoice> => {
    if (isTbd(choice) || choice.placeholder == null) return choice
    const key = choice.placeholder.idempotencyKey
    const held = createdPlaceholders.current.get(key)
    if (held != null) return held
    const created = await client.createGroup(choice.placeholder)
    const resolved: TeamChoice = {
      group: { ...choice.group, id: created.id, imageUrl: created.imageUrl },
      canManage: true
    }
    createdPlaceholders.current.set(key, resolved)
    return resolved
  }
  /**
   * Whether the draft differs from the game as it loaded only by its sides
   * exchanged: what the caller may save as a swap, with no proposal. A game
   * with an open side is never swapped this way: its swap is a proposal.
   */
  const onlySwapped = (): boolean => {
    const opened = loadedDraft.current
    if (draft == null || opened == null || loaded?.canSwap !== true)
      return false
    if (loaded.game.homeTeamId == null || loaded.game.awayTeamId == null)
      return false
    if (draft.home == null || draft.away == null) return false
    const fields = (value: GameDraft): string =>
      JSON.stringify(editedGame(value, value.home!, value.away!, loaded))
    return (
      fields(swapSides(draft)) === fields(opened) &&
      fields(draft) !== fields(opened)
    )
  }
  /** Swaps the game's sides, resetting its plays once the scorer confirmed. */
  const swapGame = async (): Promise<void> => {
    if (draft == null || loaded == null || gameId == null) return
    const plays = loaded.plays
    // The server's word on whether this swap resets the game; an older
    // server's, whether it loses any at-bat.
    const resets = plays != null && (plays.resets ?? plays.atBats > 0)
    if (resets && !resetAsked) {
      setResetAsked(true)
      return
    }
    const { homeTeamId, awayTeamId } = withNamedSides(loaded.game)
    await client.swapGameSides(gameId, {
      homeTeamId,
      awayTeamId,
      ...(plays == null
        ? {}
        : { generation: plays.generation, playsDigest: plays.playsDigest })
    })
    if (mounted.current)
      onSaved({
        id: gameId,
        status: 'accepted',
        gameId,
        notice: `Home and away swapped: ${sideName(draft.home!)} vs ${sideName(draft.away!)}`
      })
  }
  const submitGame = async (): Promise<void> => {
    if (draft == null || sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      const problem = draftProblem(draft, formMode, sourceName, loaded)
      if (problem != null) throw new Error(`${problem}.`)
      if (
        creating &&
        draft.season != null &&
        !(await client.group({ kind: 'season', id: draft.season.id })).canManage
      )
        throw new Error(
          'You need administrator access to host this game in that season.'
        )
      if (onlySwapped()) {
        await swapGame()
        return
      }
      // Check the date before making even a placeholder somebody asked for.
      gameProposalFields(draft, formMode, draft.home!, draft.away!, loaded)
      const home = await createPlaceholder(draft.home!)
      const away = await createPlaceholder(draft.away!)
      if (mounted.current) change({ home, away })
      const fields = gameProposalFields(draft, formMode, home, away, loaded)
      const body = JSON.stringify(fields)
      if (submitted.current?.body !== body)
        submitted.current = { body, key: retryKey() }
      const result = await client.proposeGame({
        ...fields,
        idempotencyKey: submitted.current.key
      })
      if (result.status !== 'pending' && result.status !== 'accepted')
        throw new Error(
          'This proposal is closed. Review it in your inbox before sending another proposal.'
        )
      if (mounted.current)
        onSaved({
          ...result,
          notice: `${result.status === 'accepted' ? (creating ? 'Game scheduled' : 'Game changes saved') : 'Game proposal sent'}: ${sideName(home)} vs ${sideName(away)}${draft.season == null ? '' : ` in ${draft.season.name}`}`
        })
    } catch (caught) {
      if (mounted.current)
        setError(
          offlineCreateFailure(client, caught) ??
            (caught instanceof Error
              ? caught.message
              : creating
                ? 'The game proposal could not be sent. Retry.'
                : 'Game changes could not be submitted. Retry.')
        )
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const withdraw = useCallback(async (): Promise<void> => {
    if (confirmation == null || gameId == null || sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      await client.withdrawFromGame(gameId, confirmation)
      if (mounted.current) onSaved({ id: gameId, status: 'withdrawn', gameId })
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Withdrawal could not be saved. Retry.'
      )
    } finally {
      sending.current = false
      setBusy(false)
    }
  }, [client, gameId, confirmation, onSaved])

  const eventMode = eventType !== 'game'
  const title = creating ? titles[eventType] : 'Game Settings'
  const handoff = useTitleHandoff(title)
  const heading = (
    <View ref={handoff.ref} collapsable={false}>
      <FadingText style={styles.title} accessibilityRole="header">
        {title}
      </FadingText>
    </View>
  )
  const gap = theme.rem(cardGapRem(theme, useBreakpoint()))
  const page = { gap }
  const cardGap = theme.rem(1)
  /** Once the game has loaded: the Event Type, the form and its pickers. */
  const loadedParts = (
    draft: GameDraft
  ): Record<'types' | 'form' | 'pickers', React.ReactNode> => {
    const inert = busy || !permitted
    // A scorekeeper who schedules neither team: the swap and Save only. A game
    // with an open side has no swap-only path: its swap is a proposal
    // (`onlySwapped`), which only an administrator may send.
    const swapOnly =
      loaded != null &&
      !loaded.canPropose &&
      loaded.canSwap === true &&
      loaded.game.homeTeamId != null &&
      loaded.game.awayTeamId != null
    // A game scored outside TeamStation keeps its sides.
    const scoredElsewhere = loaded?.plays?.swap === 'scoredElsewhere'
    const swapInert = busy || scoredElsewhere || (!permitted && !swapOnly)
    // Asked for, and the draft still only swaps the sides: Save resets.
    const resetShown = resetAsked && onlySwapped()
    const replaceable = replaceableSides(draft, formMode, loaded)
    const pickingSide = teamPicker.kept?.side
    const anchor =
      pickingSide == null
        ? undefined
        : selectorAnchor(draft, pickingSide, formMode, seasonId)
    const { season } = draft
    const outsideRange =
      creating &&
      season?.startsOn != null &&
      season.endsOn != null &&
      (draft.schedule.date < season.startsOn ||
        draft.schedule.date > season.endsOn)
    const rangeWarning = JSON.stringify([
      season?.id,
      season?.startsOn,
      season?.endsOn,
      draft.schedule.date
    ])
    const problem = draftProblem(draft, formMode, sourceName, loaded)
    // Only a named side asks consent: TBD has no team to approve.
    const named = [draft.away, draft.home].flatMap(choice => {
      const team = sideTeam(choice)
      return team == null ? [] : [team]
    })
    // A side not chosen yet is no team the season may answer for.
    const seasonApproves =
      draft.away != null &&
      draft.home != null &&
      named.every(
        choice =>
          choice.placeholder == null &&
          seasonConsentTeams.includes(choice.group.id)
      )
    const askers = approversOf(
      named.filter(choice => !choice.canManage && !seasonApproves)
    )
    const allowTbd = tbdSides(draft, formMode, loaded)
    const teamRow = (side: Side): React.ReactElement => {
      const choice = draft[side]
      const label = side === 'home' ? 'Home' : 'Away'
      // Saving only disables the row: it keeps what it opens, and its chevron.
      const row = {
        fadesText: true,
        disabled: busy,
        onPress:
          replaceable.includes(side) && permitted
            ? () => {
                // Opening the selector again asks again after a failure.
                if (administered === 'failed')
                  setKeepersAsked(value => value + 1)
                setChoosing({ side, opening: ++openings.current })
              }
            : undefined
      }
      return choice == null ? (
        <ListRow
          title={`Choose ${label} Team`}
          subtitle={label}
          emblemIcon="groups"
          {...row}
        />
      ) : isTbd(choice) ? (
        <ListRow
          testID={`game-side-tbd-${side}`}
          title={OPEN_SIDE_NAME}
          subtitle={`${label} · Team to be decided`}
          emblemIcon="groups"
          {...row}
        />
      ) : (
        <ListRow
          title={choice.group.name}
          subtitle={`${label}${choice.group.external ? ' · Placeholder' : ''}`}
          group={{
            kind: 'team',
            id: choice.group.id,
            name: choice.group.name,
            uri: choice.group.imageUrl
          }}
          {...row}
        />
      )
    }
    // A side's row goes by what it holds, so a swap moves it. Two sides that
    // hold the same (both TBD, or both unchosen) go by their side: a swap of
    // them changes nothing. With Reduce Motion on every row stays in its
    // place, and what it holds gives way there to what it holds next.
    const heldKey = (side: Side): string =>
      draft[side] == null ? 'unchosen' : (sideTeamId(draft[side]) ?? 'tbd')
    const sideRow = (side: Side): React.ReactElement => {
      const held = heldKey(side)
      const key = heldKey('home') === heldKey('away') ? `${held} ${side}` : held
      return reduced ? (
        <View key={side} testID={`game-side-${side}`}>
          <Fading id={held}>{teamRow(side)}</Fading>
        </View>
      ) : (
        <SwappedRow key={key} testID={`game-side-${side}`} side={side}>
          {teamRow(side)}
        </SwappedRow>
      )
    }
    // The chosen registry field, named with its venue, and its size.
    const fieldPlace =
      draft.field == null
        ? undefined
        : placeLabel({
            name: draft.field.fieldName,
            venueName: draft.field.venueName,
            byVenue: draft.field.byVenue
          })
    const fieldSize =
      draft.field == null
        ? undefined
        : fieldSizeLabel(draft.field.size as FieldSize)
    /** A line that comes and goes, and fades to new words. */
    const line = (
      testID: string,
      shown: boolean,
      words: React.ReactElement,
      gapBefore = gap,
      role?: 'alert'
    ): React.ReactElement => (
      <FadingReveal
        testID={testID}
        id={textOf(words)}
        shown={shown}
        gapBefore={gapBefore}
      >
        <Text accessibilityRole={role} style={styles.hint}>
          {words}
        </Text>
      </FadingReveal>
    )
    return {
      types: creating && sourceKind === 'team' && (
        <EventTypeRow
          value={eventType}
          disabled={inert || eventTeam == null || eventBusy}
          onChange={type => {
            setEventType(type)
            if (!arrivalTouched.current)
              change({ arrival: type === 'game' ? '45' : '0' })
          }}
        />
      ),
      form:
        eventMode && eventTeam != null ? (
          <EventDetailsForm
            client={client}
            teamId={eventTeam.id}
            eventType={eventType}
            hideType
            hideTitle
            creationRetry={eventRetry}
            onBusyChange={setEventBusy}
            draft={{
              title: eventTitle,
              schedule: draft.schedule,
              venue: draft.venue,
              address: draft.address,
              notes: draft.notes,
              arrival: draft.arrival
            }}
            onDraftChange={next => {
              if (next.arrival !== draft.arrival) arrivalTouched.current = true
              setEventTitle(next.title)
              change({
                schedule: next.schedule,
                venue: next.venue,
                address: next.address,
                notes: next.notes,
                arrival: next.arrival
              })
            }}
            onSaved={id => {
              onEventCreated?.(id)
            }}
            onCancel={onCancel}
          />
        ) : (
          <>
            <Card flush>
              {[
                sideRow('home'),
                <View key="divider" style={styles.divider} />,
                sideRow('away')
              ]}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Swap home and away"
                accessibilityState={{ disabled: swapInert }}
                disabled={swapInert}
                onPress={() => {
                  setResetAsked(false)
                  change(swapSides(draft))
                }}
                style={({ pressed }) => [
                  styles.swap,
                  pressed && styles.pressed,
                  swapInert && styles.inert
                ]}
              >
                <Text style={styles.swapLabel}>Swap home and away</Text>
              </Pressable>
            </Card>
            <Card style={styles.card}>
              <Text style={styles.section}>Details</Text>
              <EventScheduleFields
                client={client}
                value={draft.schedule}
                onChange={schedule => {
                  change({ schedule })
                }}
                disabled={inert}
              />
              <Pressable
                testID="game-field"
                accessibilityRole="button"
                accessibilityLabel={
                  draft.field == null
                    ? 'Field: none chosen'
                    : `Field: ${fieldPlace}, ${fieldSize}`
                }
                disabled={inert}
                onPress={() => {
                  setChoosingField(++openings.current)
                }}
                style={({ pressed }) => [
                  styles.fieldRow,
                  pressed && styles.pressed,
                  inert && styles.inert
                ]}
              >
                <Text style={styles.fieldLabel}>FIELD (OPTIONAL)</Text>
                <FadingText resizes style={styles.fieldValue}>
                  {draft.field == null
                    ? 'Choose a field from the registry'
                    : `${fieldPlace} · ${fieldSize}`}
                </FadingText>
              </Pressable>
              <Reveal
                testID="game-clear-field"
                shown={draft.field != null}
                gapBefore={cardGap}
              >
                <Button
                  label="Clear field"
                  kind="text"
                  small
                  disabled={inert}
                  onPress={() => {
                    change({ field: null })
                  }}
                />
              </Reveal>
              <EventVenueFields
                client={client}
                value={{
                  venue: draft.venue,
                  address: draft.address,
                  notes: draft.notes
                }}
                disabled={inert}
                placeLocked={draft.field != null}
                onChange={value => {
                  change(value)
                }}
              />
            </Card>
            {choosesExhibition(formMode, loaded) && (
              <Card>
                <View style={styles.switchRow}>
                  <View style={styles.switchText}>
                    <Text style={styles.switchLabel}>Exhibition</Text>
                    <Text style={styles.hint}>Does not count in standings</Text>
                  </View>
                  <Switch
                    accessibilityLabel="Exhibition"
                    value={draft.exhibition}
                    disabled={inert}
                    trackColor={{
                      false: theme.defaultBorderColor,
                      true: theme.successColor
                    }}
                    onValueChange={exhibition => {
                      change({ exhibition })
                    }}
                  />
                </View>
              </Card>
            )}
            <Card style={styles.card}>
              <Text style={styles.section}>More</Text>
              <EventArrivalField
                value={draft.arrival}
                disabled={inert}
                onChange={arrival => {
                  arrivalTouched.current = true
                  change({ arrival })
                }}
              />
              {creating && (
                <>
                  {line(
                    'game-season-line',
                    season != null,
                    <>
                      In {season?.name}.{' '}
                      {seasonApproves
                        ? 'You can schedule this game for both season participants.'
                        : 'Each team must approve unless you can approve for it.'}
                    </>,
                    cardGap
                  )}
                  {sourceKind === 'team' && (
                    <TextField
                      label="Outside tournament (optional)"
                      disabled={inert}
                      value={draft.outsideTournament}
                      onChangeText={outsideTournament => {
                        change({ outsideTournament })
                      }}
                    />
                  )}
                  <Reveal
                    testID="game-date-warning"
                    shown={outsideRange && dismissedRange !== rangeWarning}
                    gapBefore={cardGap}
                    style={styles.card}
                  >
                    <Text style={styles.hint}>
                      This date is outside the season’s reference time frame.
                      You may still send and schedule this game.
                    </Text>
                    <Button
                      label="Dismiss date warning"
                      kind="secondary"
                      onPress={() => {
                        setDismissedRange(rangeWarning)
                      }}
                    />
                  </Reveal>
                </>
              )}
            </Card>
            {line(
              'game-create-refused',
              creating && !permitted,
              <>You need administrator access to create a game here.</>
            )}
            {line(
              'game-scored-elsewhere',
              scoredElsewhere,
              <>{SWAP_SCORED_ELSEWHERE}</>
            )}
            {line(
              'game-change-refused',
              loaded != null && !loaded.canPropose,
              <>
                {swapOnly
                  ? "As this game's scorekeeper you can swap home and away."
                  : loaded?.game.status === 'cancelled'
                    ? 'This canceled game cannot be changed. Create a new game.'
                    : 'You need administrator access to change this game.'}
              </>
            )}
            {line(
              'game-reset-warning',
              resetShown && loaded?.plays != null,
              <>
                {loaded?.plays == null ? '' : resetWarning(loaded.plays)}{' '}
                {draft.away == null ? '' : sideName(draft.away)} will bat first,
                and {draft.home == null ? '' : sideName(draft.home)} will be at
                home. Lineups, guests and unavailable players move with their
                teams. Lineups go back to how they were at the first pitch.
              </>,
              gap,
              'alert'
            )}
            {line(
              'game-approval-line',
              problem == null && askers !== '',
              <>
                {askers} must approve{creating ? ' this game.' : ' changes.'}
              </>
            )}
            <FadingReveal
              testID="game-form-error"
              id={error}
              shown={error !== ''}
              gapBefore={gap}
              style={page}
            >
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
              {!creating && (
                <Button
                  label="Reload game settings"
                  kind="secondary"
                  disabled={busy}
                  onPress={() => {
                    setRetry(value => value + 1)
                  }}
                />
              )}
            </FadingReveal>
            {creating && sourceKind === 'team' && (
              <Text style={styles.note}>{TEAM_GAME_NOTE}</Text>
            )}
            <Fading id={resetShown ? 'Reset and Swap' : 'Save'}>
              <Button
                label={resetShown ? 'Reset and Swap' : 'Save'}
                block
                busy={busy}
                color={resetShown ? theme.dangerColor : theme.successColor}
                disabled={
                  (!permitted && !(swapOnly && onlySwapped())) ||
                  problem != null
                }
                onPress={() => {
                  submitGame().catch(() => undefined)
                }}
              />
            </Fading>
            <CancelAction label="Cancel" disabled={busy} onPress={onCancel} />
            {loaded?.canPropose === true &&
              loaded.withdrawTeamIds.map(id => (
                <Reveal key={id} testID={`game-withdraw-${id}`} gapBefore={gap}>
                  <Button
                    label={`Withdraw ${originalNames[id] ?? 'team'}`}
                    kind="text"
                    small
                    textColor={theme.dangerColor}
                    disabled={busy}
                    onPress={() => {
                      setConfirmation(id)
                    }}
                  />
                </Reveal>
              ))}
            <FadingReveal
              testID="game-withdrawal"
              id={confirmation ?? ''}
              shown={confirmation != null}
              gapBefore={gap}
            >
              <Card style={styles.card}>
                <Text style={styles.hint}>
                  Withdraw{' '}
                  {(confirmation == null
                    ? undefined
                    : originalNames[confirmation]) ?? 'this team'}
                  ? The game stays on the schedule as canceled due to
                  withdrawal.
                </Text>
                <Button
                  label="Confirm withdrawal"
                  busy={busy}
                  onPress={() => {
                    withdraw().catch(() => undefined)
                  }}
                />
                <Button
                  label="Keep game"
                  kind="secondary"
                  disabled={busy}
                  onPress={() => {
                    setConfirmation(undefined)
                  }}
                />
              </Card>
            </FadingReveal>
          </>
        ),
      pickers: (
        <>
          {fieldPicker.kept != null && (
            <FieldPickerScene
              key={`field-${fieldPicker.kept}`}
              forGames
              client={client}
              visible={fieldPicker.visible}
              onDismiss={() => {
                fieldPicker.onDismiss()
              }}
              onChoose={field => {
                setChoosingField(undefined)
                change({
                  field,
                  venue: field.venueName,
                  address: field.address
                })
              }}
              onClose={() => {
                setChoosingField(undefined)
              }}
            />
          )}
          {teamPicker.kept != null && pickingSide != null && (
            <TeamSelectorScene
              key={`team-${teamPicker.kept.opening}`}
              client={client}
              visible={teamPicker.visible}
              onDismiss={() => {
                teamPicker.onDismiss()
              }}
              title={`Choose ${pickingSide === 'home' ? 'Home' : 'Away'} Team`}
              anchor={anchor!}
              excludeIds={[
                sideTeamId(draft[pickingSide === 'home' ? 'away' : 'home']),
                anchor?.teamId
              ].filter((id): id is string => id != null)}
              currentId={sideTeamId(draft[pickingSide])}
              currentIsTbd={
                draft[pickingSide] != null && isTbd(draft[pickingSide])
              }
              allowTbd={allowTbd.includes(pickingSide)}
              custodians={custodians}
              custodianNote={custodianNote}
              onChoose={choice => {
                try {
                  setDraft(chooseTeam(draft, pickingSide, choice, formMode))
                  setError('')
                } catch (caught) {
                  setError(
                    caught instanceof Error ? caught.message : String(caught)
                  )
                }
                setChoosing(undefined)
              }}
              onClose={() => {
                setChoosing(undefined)
              }}
            />
          )}
        </>
      )
    }
  }
  const parts = loading || draft == null ? undefined : loadedParts(draft)
  // Loading, a failed load, the game's form and an event's take one place.
  const place = loading
    ? 'loading'
    : draft == null
      ? 'failed'
      : eventMode && eventTeam != null
        ? 'event'
        : 'game'
  // Loading again, the page keeps the height the form had, so that a person
  // scrolled down it stays there as the form goes and comes back.
  const formHeight = useRef<number>(undefined)
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View
        testID="game-form-page"
        style={[page, place === 'loading' && { minHeight: formHeight.current }]}
        onLayout={event => {
          if (place === 'game' || place === 'event')
            formHeight.current = event.nativeEvent.layout.height
        }}
      >
        {heading}
        <Reveal still testID="game-form-types" shown={Boolean(parts?.types)}>
          {parts?.types}
        </Reveal>
        <Reveal still testID="game-form-loading" shown={place === 'loading'}>
          <Text style={styles.hint}>
            {creating ? 'Loading game…' : 'Loading game settings…'}
          </Text>
        </Reveal>
        <Reveal
          still
          testID="game-form-failed"
          shown={place === 'failed'}
          style={page}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {loadError}
          </Text>
          <Button
            label={creating ? 'Retry game' : 'Retry game settings'}
            onPress={() => {
              setRetry(value => value + 1)
            }}
          />
          <CancelAction label="Cancel" onPress={onCancel} />
        </Reveal>
        <Reveal
          still
          testID="game-form-game"
          shown={place === 'game'}
          style={page}
        >
          {parts?.form}
        </Reveal>
        <Reveal
          still
          testID="game-form-event"
          shown={place === 'event'}
          style={page}
        >
          {parts?.form}
        </Reveal>
      </View>
      {parts?.pickers}
    </Screen>
  )
}

/** A swap's rows travel at the pace of what comes and goes (`Reveal`). */
const TRAVEL = {
  duration: 220,
  easing: EASE_OUT,
  // The form has asked `useMotionPreference` itself.
  reduceMotion: ReduceMotion.Never
}
/**
 * On the phones the UI thread moves the row: an offset given in the commit
 * that swaps the rows can reach the screen a frame after it, with the rows
 * drawn already swapped. The web plays a layout transition at a constant
 * rate only, and draws the offset in that commit (`SwappedRow`).
 */
const TRAVELS = LinearTransition.duration(TRAVEL.duration)
  .easing(EASE_OUT)
  .reduceMotion(ReduceMotion.Never)

/**
 * One side's row, which on a swap of home and away travels from the other's
 * place to its own, and takes no tap on the way.
 */
function SwappedRow({
  side,
  testID,
  children
}: {
  side: Side
  testID: string
  children: React.ReactNode
}): React.ReactElement {
  const web = Platform.OS === 'web'
  const row = useRef<React.ComponentRef<typeof View>>(null)
  const offset = useSharedValue(0)
  const settling = useSettling(side)
  // The side it was drawn on last, and where in the card.
  const last = useRef<{ side: Side; top: number } | undefined>(undefined)
  useLayoutEffect(() => {
    if (!web) return
    const box = row.current as unknown as HTMLElement
    const was = last.current
    const top = box.offsetTop
    last.current = { side, top }
    if (was == null || was.side === side) return
    // From where it is drawn now, on its way or not. Reanimated draws an
    // offset in its next frame only, so this one is drawn here.
    const from = was.top + offset.value - top
    box.style.transform = `translateY(${from}px)`
    offset.value = from
    offset.value = withTiming(0, TRAVEL)
  })
  const travelling = useAnimatedStyle(() => ({
    transform: [{ translateY: offset.value }]
  }))
  return (
    <Animated.View
      ref={row}
      testID={testID}
      layout={web ? undefined : TRAVELS}
      style={[web && travelling, settling]}
    >
      {children}
    </Animated.View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  card: { gap: theme.rem(1) },
  fieldRow: {
    gap: theme.rem(0.375),
    minHeight: theme.rem(3),
    justifyContent: 'center' as const
  },
  fieldLabel: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(0.75),
    letterSpacing: 0.5,
    color: theme.primaryTextColor
  },
  fieldValue: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.linkTextColor
  },
  section: {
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
  divider: {
    height: 1,
    backgroundColor: theme.defaultBorderColor,
    marginHorizontal: theme.rem(theme.cardContentInsetRem)
  },
  swap: {
    minHeight: theme.rem(3),
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  swapLabel: {
    fontSize: theme.rem(1),
    color: theme.activeColor,
    fontFamily: theme.semiBoldTextFont
  },
  pressed: { backgroundColor: theme.highlightRowActiveBackground },
  inert: { opacity: 0.5 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem)
  },
  switchText: { flex: 1, gap: theme.rem(0.125) },
  switchLabel: {
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  note: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont
  }
}))
