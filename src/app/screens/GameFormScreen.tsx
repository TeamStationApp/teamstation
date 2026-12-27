import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View
} from 'react-native'
import Animated, {
  LinearTransition,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type { GameDivision, TeamStationClient } from '../../common/api'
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
import { useBackOverride } from '../components/headerSlot'
import { ListRow } from '../components/ListRow'
import { useKeptModal } from '../components/Modal'
import { EASE_OUT } from '../components/presenceMotion'
import { RadioMark } from '../components/RadioMark'
import { Reveal, useSettling } from '../components/Reveal'
import { useBreakpoint } from '../components/useBreakpoint'
import { useMotionPreference } from '../components/useMotionPreference'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cardGapRem } from '../layout/margins'
import { offlineCreateFailure } from '../sync/useOffline'
import { pillPadding } from '../theme/pill'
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
 * A draft's game as Save would send it, to compare two drafts by; none when
 * the draft builds no game.
 */
function draftFields(value: GameDraft, loaded: LoadedGame): string | undefined {
  try {
    return JSON.stringify(editedGame(value, value.home!, value.away!, loaded))
  } catch {
    return undefined
  }
}

/**
 * The longest division name two Counts in choices still show side by side,
 * in characters: about half the capsule's 27rem on a narrow phone.
 */
const COUNTS_SHARED_NAME = 16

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
  const [divisionConsentTeams, setDivisionConsentTeams] = useState<string[]>([])
  /** The teams of a crossover's other division, when administered here. */
  const [crossConsentTeams, setCrossConsentTeams] = useState<string[]>([])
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
  /** `loadedDraft`'s game as Save would send it, built once per load. */
  const loadedFields = useRef<string | undefined>(undefined)
  /** Reset and Swap is asked for: the game has plays a swap deletes. */
  const [resetAsked, setResetAsked] = useState(false)
  /** Where the game counts, and where it could; none when it did not load. */
  const [counts, setCounts] = useState<GameDivision>()
  /**
   * A saved swap whose new home team plays in another division: whether
   * the game moves there too, and what closing the form says either way.
   */
  const [movePrompt, setMovePrompt] = useState<{
    team: string
    division: GameDivision['options'][number]
    notice: string
  }>()
  // What the prompt asked last, which it still says as it leaves.
  const shownPrompt = useRef(movePrompt)
  if (movePrompt != null) shownPrompt.current = movePrompt
  /** A move from Counts in on its way: the division it goes to. */
  const [moving, setMoving] = useState<string>()
  /** Why the last move failed, shown beside where it was asked for. */
  const [moveError, setMoveError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  /**
   * A move from Counts in reloads the game, and only what the move changes:
   * `movedTo` holds the move's own answer for that reload.
   */
  const [moved, setMoved] = useState(0)
  const movedTo = useRef<GameDivision | undefined>(undefined)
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
    setDivisionConsentTeams([])
    setCrossConsentTeams([])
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
        if (sourceKind === 'division' && own.canManage)
          setDivisionConsentTeams(own.competingTeams.map(team => team.id))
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
      // After a move: where the game counts is the move's answer, and its
      // teams are the ones that loaded, which a move does not change.
      const after = movedTo.current
      movedTo.current = undefined
      const kept = after == null ? undefined : loadedDraft.current
      // Started first, as it needs only the game's id. Without it the form
      // shows no Counts in, and nothing else changes.
      const division =
        after ?? client.gameDivision(gameId!).catch(() => undefined)
      const state = await client.gameScheduling(gameId!)
      // An open side loads as TBD: only a named side has a team to read.
      const sideOf = async (
        id: string | null,
        held?: SideChoice
      ): Promise<SideChoice> => {
        if (id == null) return TBD
        if (held != null && sideTeamId(held) === id) return held
        const read = await client.group({ kind: 'team', id })
        return {
          group: read.group,
          canManage: read.canManage || read.canManagePeople === true,
          custodian: read.custodian
        }
      }
      const [home, away, read] = await Promise.all([
        sideOf(state.game.homeTeamId, kept?.home),
        sideOf(state.game.awayTeamId, kept?.away),
        division
      ])
      if (!current()) return
      setLoaded(state)
      setCounts(read)
      setMovePrompt(undefined)
      setMoveError('')
      if (state.game.divisionId != null) {
        const consentTeams = async (id?: string): Promise<string[]> => {
          if (id == null) return []
          const read = await client
            .group({ kind: 'division', id })
            .catch(() => undefined)
          return read?.canManage === true &&
            read.group.kind === 'division' &&
            read.group.id === id
            ? read.competingTeams.map(team => team.id)
            : []
        }
        const [host, cross] = await Promise.all([
          consentTeams(state.game.divisionId),
          consentTeams(state.crossDivisionId)
        ])
        if (!current()) return
        setDivisionConsentTeams(host)
        setCrossConsentTeams(cross)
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
      loadedFields.current = draftFields(opened, state)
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
          setCounts(undefined)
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
  }, [client, sourceKind, sourceId, gameId, creating, retry, moved, begin])

  // Who may keep a placeholder made here, best first.
  const homeId = sideTeamId(draft?.home)
  const awayId = sideTeamId(draft?.away)
  const divisionId = draft?.division?.id ?? loaded?.game.divisionId ?? undefined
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
            divisionIds: divisionId == null ? [] : [divisionId]
          }),
    [administered, formSource, homeId, awayId, divisionId]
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
  /** Whether the draft still holds the game as it loaded. */
  const untouched = (value: GameDraft): boolean => {
    const opened = loadedFields.current
    if (opened == null || loaded == null) return false
    return draftFields(value, loaded) === opened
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
    const notice = `Home and away swapped: ${sideName(draft.home!)} vs ${sideName(draft.away!)}`
    // The new home team is the one that loaded away: when it plays in
    // another division, ask whether the game moves there too. A swap changes
    // neither the options nor who may move the game to each, so the answer
    // as it loaded rules the prompt out without another read.
    const loadedHome = counts?.options.find(
      option => option.teamId === loaded.game.awayTeamId
    )
    const mayAsk =
      counts == null ||
      (loadedHome?.canMove === true &&
        loadedHome.divisionId !== counts.divisionId)
    const fresh = mayAsk
      ? await client.gameDivision(gameId).catch(() => undefined)
      : undefined
    const newHome = fresh?.options.find(
      option => option.teamId === loaded.game.awayTeamId
    )
    if (!mounted.current) return
    if (
      fresh?.movable === true &&
      newHome?.canMove === true &&
      newHome.divisionId !== fresh.divisionId
    ) {
      // The prompt opens clean, as useConfirmedAction's does: a refusal
      // left by an earlier move from Counts in is not this question's.
      setMoveError('')
      setMovePrompt({ team: sideName(draft.home!), division: newHome, notice })
      return
    }
    onSaved({ id: gameId, status: 'accepted', gameId, notice })
  }
  /**
   * Moves the game to another of its teams' divisions: from Counts in,
   * reloading the form, whose version covers the division; from the swap
   * prompt, closing it with the swap's notice and where the game counts now.
   * Its progress and its failure show where it was asked for.
   */
  const moveDivision = async (
    division: GameDivision['options'][number],
    closing?: string
  ): Promise<void> => {
    if (gameId == null || sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    setMoveError('')
    if (closing == null) setMoving(division.divisionId)
    try {
      const answer = await client.moveGameDivision(gameId, division.divisionId)
      if (!mounted.current) return
      if (closing == null) {
        movedTo.current = answer
        setMoved(value => value + 1)
      } else
        onSaved({
          id: gameId,
          status: 'accepted',
          gameId,
          notice: `${closing}. Counts in ${division.name}.`
        })
    } catch (caught) {
      if (mounted.current)
        setMoveError(
          caught instanceof Error
            ? caught.message
            : 'The game could not move. Retry.'
        )
    } finally {
      sending.current = false
      if (mounted.current) {
        setBusy(false)
        setMoving(undefined)
      }
    }
  }
  /**
   * Leaves the swap prompt without moving the game: the swap is saved, so
   * the form closes with its notice, from Not now and from Cancel alike.
   */
  const keepDivision = (notice: string): void => {
    if (gameId != null)
      onSaved({ id: gameId, status: 'accepted', gameId, notice })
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
        draft.division != null &&
        !(await client.group({ kind: 'division', id: draft.division.id }))
          .canManage
      )
        throw new Error(
          'You need administrator access to host this game in that division.'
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
          notice: `${result.status === 'accepted' ? (creating ? 'Game scheduled' : 'Game changes saved') : 'Game proposal sent'}: ${sideName(home)} vs ${sideName(away)}${draft.division == null ? '' : ` in ${draft.division.name}`}`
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

  const sideRows = useSideRows(draft)

  const eventMode = eventType !== 'game'
  const title = creating ? titles[eventType] : 'Game Settings'
  const handoff = useTitleHandoff(title)
  // The swap is saved while its prompt is open, so the header's Back answers
  // it as Not now does, closing with the swap's notice. A move on its way
  // holds Back until it answers.
  useBackOverride(movePrompt != null, () => {
    if (movePrompt != null && !sending.current) keepDivision(movePrompt.notice)
  })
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
    // A saved swap waits for its answer: only the prompt's buttons act.
    const prompting = movePrompt != null
    const inert = busy || !permitted || prompting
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
    const swapInert =
      busy || prompting || scoredElsewhere || (!permitted && !swapOnly)
    // Asked for, and the draft still only swaps the sides: Save resets.
    const resetShown = resetAsked && onlySwapped()
    const replaceable = replaceableSides(draft, formMode, loaded)
    const pickingSide = teamPicker.kept?.side
    const anchor =
      pickingSide == null
        ? undefined
        : selectorAnchor(draft, pickingSide, formMode, divisionId)
    const { division } = draft
    const outsideRange =
      creating &&
      division?.startsOn != null &&
      division.endsOn != null &&
      (draft.schedule.date < division.startsOn ||
        draft.schedule.date > division.endsOn)
    const rangeWarning = JSON.stringify([
      division?.id,
      division?.startsOn,
      division?.endsOn,
      draft.schedule.date
    ])
    const problem = draftProblem(draft, formMode, sourceName, loaded)
    // Only a named side asks consent: TBD has no team to approve.
    const named = [draft.away, draft.home].flatMap(choice => {
      const team = sideTeam(choice)
      return team == null ? [] : [team]
    })
    // `divisionGameConsent`'s rule: a crossover that keeps its teams takes an
    // administrator of both its divisions, whichever side each team is on.
    // A side not chosen yet is no team the division may answer for.
    const consents = (
      choice: SideChoice | undefined,
      teams: string[]
    ): boolean => {
      const team = sideTeam(choice)
      return team == null
        ? choice != null
        : team.placeholder == null && teams.includes(team.group.id)
    }
    const crossover =
      loaded?.crossDivisionId != null &&
      named.length === 2 &&
      named.every(
        choice =>
          choice.group.id === loaded.game.homeTeamId ||
          choice.group.id === loaded.game.awayTeamId
      )
    const awayTeams = crossover ? crossConsentTeams : divisionConsentTeams
    const divisionApproves =
      (consents(draft.home, divisionConsentTeams) &&
        consents(draft.away, awayTeams)) ||
      (consents(draft.away, divisionConsentTeams) &&
        consents(draft.home, awayTeams))
    const askers = approversOf(
      named.filter(choice => !choice.canManage && !divisionApproves)
    )
    // Counts in: shown when the teams' divisions for the game differ, and
    // changeable only while the form holds the game as it loaded.
    const countsShown =
      counts?.options.length === 2 &&
      counts.options[0].divisionId !== counts.options[1].divisionId
    // Two names too long to share the capsule's line are a list of rows, one
    // choice a row, so neither is cut short; a name longer than a row wraps.
    const countsRows =
      countsShown &&
      counts.options.some(option => option.name.length > COUNTS_SHARED_NAME)
    const countsMovable = counts?.canMove === true && counts.movable
    // Built once a render, and only where Counts in could act on it.
    const countsUntouched = countsShown && countsMovable && untouched(draft)
    const countsEditable = countsUntouched && !busy && !prompting
    // The swap prompt asks for itself while it is open.
    const countsHint =
      counts?.canMove !== true || prompting
        ? undefined
        : !counts.movable
          ? 'Counts in can change only before the first pitch.'
          : !countsUntouched
            ? 'Save or cancel your changes before changing where this game counts.'
            : undefined
    const allowTbd = tbdSides(draft, formMode, loaded)
    const teamRow = (side: Side): React.ReactElement => {
      const choice = draft[side]
      const label = side === 'home' ? 'Home' : 'Away'
      // Saving only disables the row: it keeps what it opens, and its chevron.
      const row = {
        fadesText: true,
        disabled: busy || prompting,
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
    // With Reduce Motion on nothing travels: on a swap the whole of each row
    // gives way, in its own layout, to what its place holds next. The words of
    // a row that stood would be laid out anew as its chevron comes or goes.
    const sideRow = (side: Side): React.ReactElement =>
      reduced ? (
        <View key={side} testID={`game-side-${side}`}>
          <Fading id={sideRows[side]}>{teamRow(side)}</Fading>
        </View>
      ) : (
        <SwappedRow
          key={sideRows[side]}
          testID={`game-side-${side}`}
          side={side}
        >
          {teamRow(side)}
        </SwappedRow>
      )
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
              {countsShown && (
                <View testID="counts-in" style={styles.counts}>
                  <Text style={styles.countsLabel}>COUNTS IN</Text>
                  <View style={styles.choicesRow}>
                    {/* PlayerForm's radio pill, one filled capsule, for two
                        names that share its line; rows, the chosen one
                        marked, for names too long to. */}
                    <View
                      accessibilityRole="radiogroup"
                      accessibilityLabel="Counts in"
                      style={[
                        countsRows ? styles.choiceRows : styles.choices,
                        !countsEditable && styles.inert
                      ]}
                    >
                      {counts.options.map((option, index) => {
                        const chosen = option.divisionId === counts.divisionId
                        // The one it counts in, or one the caller may move
                        // it to.
                        const disabled =
                          !countsEditable || (!chosen && !option.canMove)
                        return (
                          <Pressable
                            key={option.divisionId}
                            accessibilityRole="radio"
                            accessibilityLabel={`Counts in ${option.name}`}
                            accessibilityState={{
                              checked: chosen,
                              disabled
                            }}
                            // react-native-web renders no `aria-checked` from
                            // the state above.
                            aria-checked={chosen}
                            disabled={disabled}
                            onPress={() => {
                              if (!chosen)
                                moveDivision(option).catch(() => undefined)
                            }}
                            style={({ pressed }) =>
                              countsRows
                                ? [
                                    styles.choiceRow,
                                    index > 0 && styles.choiceRowDivider,
                                    pressed && styles.pressed
                                  ]
                                : [
                                    styles.choice,
                                    chosen
                                      ? styles.chosen
                                      : pressed && styles.choicePressed
                                  ]
                            }
                          >
                            {countsRows ? (
                              <>
                                <Text style={styles.choiceRowLabel}>
                                  {option.name}
                                </Text>
                                <RadioMark
                                  testID={
                                    chosen ? 'counts-mark-on' : 'counts-mark'
                                  }
                                  on={chosen}
                                />
                              </>
                            ) : (
                              <Text
                                style={[
                                  styles.choiceLabel,
                                  chosen && styles.chosenLabel
                                ]}
                              >
                                {option.name}
                              </Text>
                            )}
                          </Pressable>
                        )
                      })}
                    </View>
                    {moving != null && (
                      <ActivityIndicator
                        accessibilityLabel="Moving the game"
                        color={theme.activeColor}
                      />
                    )}
                  </View>
                  <FadingReveal
                    testID="counts-error"
                    id={moveError}
                    shown={!prompting && moveError !== ''}
                    gapBefore={theme.rem(0.5)}
                  >
                    <Text accessibilityRole="alert" style={styles.error}>
                      {moveError}
                    </Text>
                  </FadingReveal>
                  <FadingReveal
                    testID="counts-hint"
                    id={countsHint ?? ''}
                    shown={countsHint != null}
                    gapBefore={theme.rem(0.5)}
                  >
                    <Text style={styles.hint}>{countsHint}</Text>
                  </FadingReveal>
                </View>
              )}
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
                    'game-division-line',
                    division != null,
                    <>
                      In {division?.name}.{' '}
                      {divisionApproves
                        ? 'You can schedule this game for both division participants.'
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
                      This date is outside the division’s reference time frame.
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
            {/* useConfirmedAction's shape: a titled question, its error
                above the action, and a quiet way out. */}
            <Reveal testID="game-move-prompt" shown={prompting} gapBefore={gap}>
              {shownPrompt.current != null && (
                <Card style={styles.card}>
                  <Text style={styles.section}>
                    Move this game to {shownPrompt.current.team}'s division too?
                  </Text>
                  <FadingReveal
                    testID="game-move-error"
                    id={moveError}
                    shown={prompting && moveError !== ''}
                    gapBefore={cardGap}
                  >
                    <Text accessibilityRole="alert" style={styles.error}>
                      {moveError}
                    </Text>
                  </FadingReveal>
                  <Button
                    label={`Move to ${shownPrompt.current.division.name}`}
                    busy={busy}
                    onPress={() => {
                      if (movePrompt != null)
                        moveDivision(
                          movePrompt.division,
                          movePrompt.notice
                        ).catch(() => undefined)
                    }}
                  />
                  <CancelAction
                    label="Not now"
                    disabled={busy}
                    onPress={() => {
                      if (movePrompt != null) keepDivision(movePrompt.notice)
                    }}
                  />
                </Card>
              )}
            </Reveal>
            {/* The prompt's Move is the form's one filled button while it
                asks: the swap is saved already. */}
            <Reveal testID="game-save" shown={!prompting} gapBefore={gap}>
              <Fading id={resetShown ? 'Reset and Swap' : 'Save'}>
                <Button
                  label={resetShown ? 'Reset and Swap' : 'Save'}
                  block
                  // A move beside Counts in spins there, not here.
                  busy={busy && moving == null}
                  color={resetShown ? theme.dangerColor : theme.successColor}
                  disabled={
                    (!permitted && !(swapOnly && onlySwapped())) ||
                    problem != null ||
                    moving != null
                  }
                  onPress={() => {
                    submitGame().catch(() => undefined)
                  }}
                />
              </Fading>
            </Reveal>
            <CancelAction
              label="Cancel"
              disabled={busy}
              onPress={() => {
                // The swap is saved: Cancel answers the prompt as Not now.
                if (movePrompt != null) keepDivision(movePrompt.notice)
                else onCancel()
              }}
            />
            {loaded?.canPropose === true &&
              loaded.withdrawTeamIds.map(id => (
                <Reveal key={id} testID={`game-withdraw-${id}`} gapBefore={gap}>
                  <Button
                    label={`Withdraw ${originalNames[id] ?? 'team'}`}
                    kind="text"
                    small
                    textColor={theme.dangerColor}
                    disabled={busy || prompting}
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

/** What a side holds, by name: a team, TBD, or nothing chosen yet. */
const heldBy = (choice: SideChoice | undefined): string =>
  choice == null ? 'unchosen' : (sideTeamId(choice) ?? 'tbd')

/**
 * Which of the form's two rows each side has. A side keeps its row as its team
 * is chosen, so the focus its selector gives back is still on it; the rows
 * change sides only when the two sides exchange what they hold, so that a swap
 * moves them, or fades them with Reduce Motion on. Two sides that hold the
 * same exchange nothing.
 */
function useSideRows(draft: GameDraft | undefined): Record<Side, string> {
  const home = heldBy(draft?.home)
  const away = heldBy(draft?.away)
  const [last, setLast] = useState({ home, away, crossed: false })
  let now = last
  if (last.home !== home || last.away !== away) {
    const exchanged = last.home === away && last.away === home
    now = { home, away, crossed: last.crossed !== exchanged }
    setLast(now)
  }
  return now.crossed
    ? { home: 'second', away: 'first' }
    : { home: 'first', away: 'second' }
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
  // The form's label-to-control gap (`fieldRow`), inset as the card's team
  // rows are.
  counts: {
    gap: theme.rem(0.375),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingVertical: theme.rem(theme.cardContentInsetRem),
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor
  },
  countsLabel: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(0.75),
    letterSpacing: 0.5,
    color: theme.primaryTextColor
  },
  choicesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.5)
  },
  // PlayerForm's Bats and Throws capsule: a 40-point track, 36-point
  // choices sharing it, on one line. Their ends are fixed arcs, half the
  // one-line height, so a label that wraps stays clear of them.
  choices: {
    flexDirection: 'row',
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: theme.rem(27),
    minHeight: theme.rem(2.5),
    padding: 2,
    borderRadius: theme.rem(1.25),
    backgroundColor: theme.pillBackground
  },
  // A picker's rows (ui-rules, Pickers): at least 48 points, a hairline
  // between them, a mark on the chosen one and no filled background.
  choiceRows: { flexGrow: 1, flexShrink: 1 },
  choiceRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.75),
    paddingVertical: theme.rem(0.5)
  },
  choiceRowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.defaultBorderColor
  },
  choiceRowLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  choice: {
    flex: 1,
    minWidth: 0,
    minHeight: theme.rem(2.25),
    paddingHorizontal: pillPadding(theme.rem(2.25)),
    paddingVertical: theme.rem(0.375),
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.rem(1.125)
  },
  chosen: { backgroundColor: theme.pillActiveBackground },
  choicePressed: { backgroundColor: theme.pillPressedBackground },
  choiceLabel: {
    maxWidth: '100%',
    textAlign: 'center',
    fontSize: theme.rem(0.875),
    color: theme.pillTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  chosenLabel: { color: theme.pillActiveTextColor },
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
