import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Pressable,
  type StyleProp,
  StyleSheet,
  Switch,
  Text,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import type {
  GameDetail,
  GameDivision,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { EventType } from '../../common/eventInfo'
import type { ReopenOffer } from '../../common/gameApprovals'
import {
  allowsForfeit,
  type ForfeitAnswer,
  type GameForfeit
} from '../../common/officialResult'
import type { PublicGroup } from '../../common/publicGroups'
import {
  playsLostText,
  resetWarning,
  SWAP_SCORED_ELSEWHERE
} from '../../common/scoring/playsLost'
import { type FieldSize, fieldSizeLabel, placeLabel } from '../../common/venues'
import { Button, Card, Screen, TextField } from '../components'
import { CancelAction } from '../components/CancelAction'
import { EasedHolds, useEasedOpacity } from '../components/EasedHolds'
import { EventArrivalField } from '../components/EventArrivalField'
import { EventScheduleFields } from '../components/EventScheduleFields'
import { EventTypeRow } from '../components/EventTypeRow'
import { EventVenueFields } from '../components/EventVenueFields'
import { useBackOverride } from '../components/headerSlot'
import { InPlaceFade } from '../components/InPlaceFade'
import { ListRow } from '../components/ListRow'
import { RadioMark } from '../components/RadioMark'
import { Reveal } from '../components/Reveal'
import { useEasedPill } from '../components/useEased'
import { OpenedInView, useOpensInView } from '../components/useOpensInView'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings, sprintf } from '../locales/strings'
import { HeldSheet } from '../scoring/useHeldSheet'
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
  type LoadedGame,
  loadedGameDraft,
  newGameDraft,
  replaceableSides,
  selectorAnchor,
  type Side,
  sourceTeamId,
  swapSides,
  TEAM_GAME_NOTE
} from './gameDraft'
import {
  afterForfeit,
  FORFEIT_SWAP_MS,
  GameForfeitCard
} from './GameForfeitCard'
import { GameForfeitOnly } from './GameForfeitOnly'
import { GameRulesSection } from './GameRulesSection'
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

/** Whether two reads hold the same game, field for field, in any order. */
function sameGame(a: LoadedGame['game'], b: LoadedGame['game']): boolean {
  const fields = (game: LoadedGame['game']): string =>
    JSON.stringify(
      Object.entries(game)
        .filter(([, value]) => value !== undefined)
        .sort(([x], [y]) => (x < y ? -1 : 1))
    )
  return fields(a) === fields(b)
}

/** The teams of a game's divisions whose schedule the caller runs. */
async function consentTeams(
  client: TeamStationClient,
  state: LoadedGame
): Promise<{ host: string[]; cross: string[] }> {
  const teams = async (id?: string | null): Promise<string[]> => {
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
  if (state.game.divisionId == null) return { host: [], cross: [] }
  const [host, cross] = await Promise.all([
    teams(state.game.divisionId),
    teams(state.crossDivisionId)
  ])
  return { host, cross }
}

/** What goes faint while it is held, easing there and back. */
function Faint({
  held,
  style,
  children,
  ...group
}: {
  held: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
  accessibilityRole?: 'radiogroup'
  accessibilityLabel?: string
}): React.ReactElement {
  const eased = useEasedOpacity(held ? 0.5 : 1)
  return (
    <Animated.View {...group} style={[style, eased]}>
      {children}
    </Animated.View>
  )
}

/**
 * The longest division name two Counts in choices still show side by side,
 * in characters: about half the capsule's 27rem on a narrow phone.
 */
const COUNTS_SHARED_NAME = 16

/** The gap between the page's cards. */
const PAGE_GAP_REM = 1.25

/** The confirmation that reopens the game; a team's id is its withdrawal's. */
const REOPEN = 'reopen'

const retryKey = (): string =>
  `game-${Date.now()}-${Math.random().toString(36).slice(2)}`

const titles: Record<EventType, string> = {
  game: 'Create Game',
  practice: 'Create Practice',
  other: 'Create Event'
}

/** What somebody who cannot schedule the game is told of what they can do. */
function limitedHint(
  { game }: LoadedGame,
  swaps: boolean,
  reopens: boolean
): string {
  if (reopens)
    return swaps ? lstrings.game_reopen_swap_hint : lstrings.game_reopen_hint
  if (swaps) return "As this game's scorekeeper you can swap home and away."
  return game.status === 'cancelled'
    ? 'This canceled game cannot be changed. Create a new game.'
    : 'You need administrator access to change this game.'
}

/** What a reopen asks to have confirmed: all that it takes away. */
function reopenQuestion(offer: ReopenOffer): string {
  return [
    lstrings.game_reopen_question,
    ...(offer.effect === 'undo' ? [] : [lstrings.game_reopen_totals]),
    ...(offer.effect === 'deletePlays'
      ? [
          offer.atBats > 0
            ? sprintf(lstrings.game_reopen_deletes, playsLostText(offer))
            : lstrings.game_reopen_deletes_all
        ]
      : [])
  ].join(' ')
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
  onReopened,
  onEventCreated,
  onCancel
}: {
  client: TeamStationClient
  mode: GameFormMode
  onSaved: (result: GameSettingsResult) => void
  /** The finished game is under way again. */
  onReopened?: (gameId: string) => void
  onEventCreated?: (id: string) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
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
  const [choosing, setChoosing] = useState<Side>()
  const [choosingField, setChoosingField] = useState(false)
  // The groups this person administers, once; `failed` when they could not
  // load, which is not the same as having none.
  const [administered, setAdministered] = useState<
    PublicGroup[] | 'loading' | 'failed'
  >('loading')
  const [keepersAsked, setKeepersAsked] = useState(0)
  const [dismissedRange, setDismissedRange] = useState('')
  /** The one confirmation open: `REOPEN`, or the team it withdraws. */
  const [confirmation, setConfirmation] = useState<string>()
  /** What a reopen sent again, from the same confirmation, is known by. */
  const reopenKey = useRef('')
  /** The draft as it loaded: a Save that only swaps its sides is a swap. */
  const loadedDraft = useRef<GameDraft | undefined>(undefined)
  /** `loadedDraft`'s game as Save would send it, built once per load. */
  const loadedFields = useRef<string | undefined>(undefined)
  /** Reset and Swap is asked for: the game has plays a swap deletes. */
  const [resetAsked, setResetAsked] = useState(false)
  /** Where the game counts, and where it could; none when it did not load. */
  const [counts, setCounts] = useState<GameDivision>()
  /** What this person may do about the game's forfeit; none when unread. */
  const [forfeit, setForfeit] = useState<GameForfeit>()
  /** The form is read again in place, after a forfeit or its undo. */
  const [refreshing, setRefreshing] = useState(false)
  /** For somebody who may forfeit the game and open nothing else of it. */
  const [forfeitOnly, setForfeitOnly] = useState<{
    game: GameDetail
    read: GameForfeit
  }>()
  /**
   * A saved swap whose new home team plays in another division: whether
   * the game moves there too, and what closing the form says either way.
   */
  const [movePrompt, setMovePrompt] = useState<{
    team: string
    division: GameDivision['options'][number]
    notice: string
  }>()
  /** A move from Counts in on its way: the division it goes to. */
  const [moving, setMoving] = useState<string>()
  /** Why the last move failed, shown beside where it was asked for. */
  const [moveError, setMoveError] = useState('')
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
    setDivisionConsentTeams([])
    setCrossConsentTeams([])
    setForfeitOnly(undefined)
    setRefreshing(false)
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
      // Started first, as it needs only the game's id. Without it the form
      // shows no Counts in, and nothing else changes.
      const division = client.gameDivision(gameId!).catch(() => undefined)
      // Nor does a server without this read, or one that failed: no section.
      const forfeitRead = client.gameForfeit(gameId!).catch(() => undefined)
      let state: LoadedGame
      try {
        state = await client.gameScheduling(gameId!)
      } catch (caught) {
        if (!(caught instanceof HttpError) || caught.code !== 'forbidden')
          throw caught
        const read = await forfeitRead
        if (read == null || !allowsForfeit(read)) throw caught
        const game = await client.game(gameId!)
        if (current()) setForfeitOnly({ game, read })
        return
      }
      const team = async (id: string): Promise<TeamChoice> => {
        const read = await client.group({ kind: 'team', id })
        return {
          group: read.group,
          canManage: read.canManage || read.canManagePeople === true
        }
      }
      const [home, away, read, mayForfeit] = await Promise.all([
        team(state.game.homeTeamId),
        team(state.game.awayTeamId),
        division,
        forfeitRead
      ])
      if (!current()) return
      setLoaded(state)
      setCounts(read)
      setForfeit(mayForfeit)
      setMovePrompt(undefined)
      setMoveError('')
      const consents = await consentTeams(client, state)
      if (!current()) return
      setDivisionConsentTeams(consents.host)
      setCrossConsentTeams(consents.cross)
      setPermitted(state.canPropose)
      setOriginalNames({
        [home.group.id]: home.group.name,
        [away.group.id]: away.group.name
      })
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
          setForfeit(undefined)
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
  const homeId = draft?.home?.group.id
  const awayId = draft?.away?.group.id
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
  const createPlaceholder = async (choice: TeamChoice): Promise<TeamChoice> => {
    if (choice.placeholder == null) return choice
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
   * exchanged: what the caller may save as a swap, with no proposal.
   */
  const onlySwapped = (): boolean => {
    const opened = loadedDraft.current
    if (draft == null || opened == null || loaded?.canSwap !== true)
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
  /**
   * Reads the game again under the form after a forfeit or its undo, which
   * change what a swap and Counts in may do, or after a move from Counts in,
   * given its answer: the draft, its edits and the page's place stay. A game somebody else changed meanwhile keeps the
   * version it loaded with, so the next Save is refused rather than putting
   * their change back.
   */
  const refresh = async (moved?: GameDivision): Promise<void> => {
    if (gameId == null || loaded == null) return
    const current = begin()
    setRefreshing(true)
    setError('')
    try {
      const [state, division, read] = await Promise.all([
        client.gameScheduling(gameId),
        moved ?? client.gameDivision(gameId).catch(() => undefined),
        // A move goes through on a server without this read.
        moved == null
          ? client.gameForfeit(gameId)
          : client.gameForfeit(gameId).catch(() => undefined),
        // The section above moves first, and the form's own notes after it.
        moved == null
          ? new Promise(resolve => setTimeout(resolve, FORFEIT_SWAP_MS))
          : undefined
      ])
      const consents =
        moved == null ? undefined : await consentTeams(client, state)
      if (!current() || !mounted.current) return
      // The division is the one thing a move changes of the game.
      const same = sameGame(
        moved == null
          ? loaded.game
          : { ...loaded.game, divisionId: state.game.divisionId },
        state.game
      )
      const next: LoadedGame = same
        ? state
        : {
            ...loaded,
            plays: state.plays,
            canSwap: state.canSwap,
            reopen: state.reopen
          }
      setLoaded(next)
      if (same) setPermitted(state.canPropose)
      if (loadedDraft.current != null)
        loadedFields.current = draftFields(loadedDraft.current, next)
      // Asked of the plays as they were.
      setResetAsked(false)
      setConfirmation(asked => (asked === REOPEN ? undefined : asked))
      setCounts(division)
      setForfeit(read)
      if (consents != null) {
        setDivisionConsentTeams(consents.host)
        setCrossConsentTeams(consents.cross)
      }
    } catch (caught) {
      if (current() && mounted.current)
        setError(
          caught instanceof Error
            ? caught.message
            : 'Game settings could not load.'
        )
    } finally {
      if (current() && mounted.current) setRefreshing(false)
    }
  }
  const forfeitChanged = (answer: ForfeitAnswer): void => {
    // The held line follows the answer, though the refresh may fail.
    setForfeit(read => (read == null ? read : afterForfeit(read, answer)))
    refresh().catch(() => undefined)
  }
  // One function for the card, which draws again only for its own changes.
  const latestForfeit = useRef(forfeitChanged)
  latestForfeit.current = forfeitChanged
  const onForfeit = useCallback((answer: ForfeitAnswer): void => {
    latestForfeit.current(answer)
  }, [])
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
    await client.swapGameSides(gameId, {
      homeTeamId: loaded.game.homeTeamId,
      awayTeamId: loaded.game.awayTeamId,
      ...(plays == null
        ? {}
        : { generation: plays.generation, playsDigest: plays.playsDigest })
    })
    const notice = `Home and away swapped: ${draft.home!.group.name} vs ${draft.away!.group.name}`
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
      setMovePrompt({ team: draft.home!.group.name, division: newHome, notice })
      return
    }
    onSaved({ id: gameId, status: 'accepted', gameId, notice })
  }
  /**
   * Moves the game to another of its teams' divisions: from Counts in,
   * reading again the game, whose version covers the division; from the swap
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
        setCounts(answer)
        await refresh(answer)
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
      const problem = draftProblem(draft, formMode, sourceName)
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
          notice: `${result.status === 'accepted' ? (creating ? 'Game scheduled' : 'Game changes saved') : 'Game proposal sent'}: ${home.group.name} vs ${away.group.name}${draft.division == null ? '' : ` in ${draft.division.name}`}`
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
    // The card stays open, and what it was last refused for stays with it
    // until this is answered: taken away first, it would close and open again
    // around a second refusal, the page sliding with it.
    setBusy(true)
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

  const reopen = async (): Promise<void> => {
    if (gameId == null || sending.current) return
    if (loaded?.reopen == null || loaded.plays == null) return
    sending.current = true
    // As in `withdraw`: a refusal stays until this is answered.
    setBusy(true)
    try {
      await client.reopenGame(
        gameId,
        {
          effect: loaded.reopen.effect,
          playsDigest: loaded.plays.playsDigest,
          generation: loaded.plays.generation
        },
        reopenKey.current
      )
      if (mounted.current) onReopened?.(gameId)
    } catch (caught) {
      if (mounted.current)
        setError(
          offlineCreateFailure(client, caught) ??
            (caught instanceof Error
              ? caught.message
              : lstrings.game_reopen_failed)
        )
    } finally {
      sending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const eventMode = eventType !== 'game'
  const title = creating ? titles[eventType] : 'Game Settings'
  const handoff = useTitleHandoff(title)
  // The swap is saved while its prompt is open, so the header's Back answers
  // it as Not now does, closing with the swap's notice. A move on its way
  // holds Back until it answers.
  useBackOverride(movePrompt != null, () => {
    if (movePrompt != null && !sending.current) keepDivision(movePrompt.notice)
  })
  const page = useOpensInView()
  const heading = (
    <View ref={handoff.ref} collapsable={false}>
      <InPlaceFade id={title}>
        <Text style={styles.title} accessibilityRole="header">
          {title}
        </Text>
      </InPlaceFade>
    </View>
  )
  // The loading line, a failed load, the form and the page of somebody who
  // may only forfeit take each other's place through one fade.
  const scene = (
    id: string,
    body: React.ReactNode,
    over?: React.ReactNode
  ): React.ReactElement => (
    <Screen
      onScroll={handoff.handleScroll}
      scrollRef={page.scroll}
      onScrollBeginDrag={page.handleScrollBeginDrag}
    >
      <View style={styles.page}>
        {heading}
        <InPlaceFade id={id}>
          <EasedHolds>
            <View style={styles.page}>{body}</View>
          </EasedHolds>
        </InPlaceFade>
      </View>
      {over}
    </Screen>
  )
  if (loading)
    return scene(
      'loading',
      <Text style={styles.hint}>
        {creating ? 'Loading game…' : 'Loading game settings…'}
      </Text>
    )
  if (forfeitOnly != null && gameId != null)
    return scene(
      'forfeitOnly',
      <GameForfeitOnly
        client={client}
        gameId={gameId}
        game={forfeitOnly.game}
        read={forfeitOnly.read}
        onBack={onCancel}
      />
    )
  if (draft == null)
    return scene(
      'failed',
      <>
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
      </>
    )

  // A saved swap waits for its answer: only the prompt's buttons act.
  const prompting = movePrompt != null
  const inert = busy || !permitted || prompting
  // A scorekeeper who schedules neither team: of the draft, the swap only.
  const swapOnly =
    loaded != null && !loaded.canPropose && loaded.canSwap === true
  // Offered to whoever may score the finished game, with the plays it confirms.
  const reopening = loaded?.plays == null ? undefined : loaded.reopen
  const withdrawable = loaded?.canPropose === true ? loaded.withdrawTeamIds : []
  const limited =
    loaded == null || loaded.canPropose
      ? undefined
      : limitedHint(loaded, swapOnly, reopening != null)
  // A game scored outside TeamStation keeps its sides.
  const scoredElsewhere = loaded?.plays?.swap === 'scoredElsewhere'
  const swapInert =
    busy || prompting || scoredElsewhere || (!permitted && !swapOnly)
  // Asked for, and the draft still only swaps the sides: Save resets.
  const resetShown = resetAsked && onlySwapped()
  const replaceable = replaceableSides(draft, formMode, loaded)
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
  const anchor =
    choosing == null
      ? undefined
      : selectorAnchor(draft, choosing, formMode, divisionId)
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
  const problem = draftProblem(draft, formMode, sourceName)
  // `divisionGameConsent`'s rule: a crossover that keeps its teams takes an
  // administrator of both its divisions, whichever side each team is on.
  const consents = (choice: TeamChoice | undefined, teams: string[]): boolean =>
    choice != null &&
    choice.placeholder == null &&
    teams.includes(choice.group.id)
  const crossover =
    loaded?.crossDivisionId != null &&
    [draft.away, draft.home].every(
      choice =>
        choice?.group.id === loaded.game.homeTeamId ||
        choice?.group.id === loaded.game.awayTeamId
    )
  const awayTeams = crossover ? crossConsentTeams : divisionConsentTeams
  const divisionApproves =
    (consents(draft.home, divisionConsentTeams) &&
      consents(draft.away, awayTeams)) ||
    (consents(draft.away, divisionConsentTeams) &&
      consents(draft.home, awayTeams))
  const missing = [draft.away, draft.home]
    .filter(choice => choice != null && !choice.canManage && !divisionApproves)
    .map(choice => choice!.group.name)
  const teamRow = (side: Side): React.ReactElement => {
    const choice = draft[side]
    const label = side === 'home' ? 'Home' : 'Away'
    // Who may never replace a team gets a plain row; a row held for a while
    // stays a button, faint, so that its chevron does not come and go.
    const open =
      replaceable.includes(side) && (permitted || swapOnly)
        ? () => {
            // Opening the selector again asks again after a failure.
            if (administered === 'failed') setKeepersAsked(value => value + 1)
            setChoosing(side)
          }
        : undefined
    const row =
      choice == null ? (
        <ListRow
          title={`Choose ${label} Team`}
          subtitle={label}
          emblemIcon="groups"
          disabled={inert}
          onPress={open}
        />
      ) : (
        <ListRow
          disabled={inert}
          title={choice.group.name}
          subtitle={`${label}${choice.group.external ? ' · Placeholder' : ''}`}
          group={{
            kind: 'team',
            id: choice.group.id,
            name: choice.group.name,
            uri: choice.group.imageUrl
          }}
          onPress={open}
        />
      )
    return (
      <Reveal eases resizes swaps>
        <InPlaceFade id={choice?.group.id ?? 'none'}>{row}</InPlaceFade>
      </Reveal>
    )
  }
  /** One of the form's confirmations, which grows in as another gives way. */
  const confirmationCard = (
    name: string,
    card:
      | {
          question: string
          confirm: string
          keep: string
          onConfirm: () => Promise<void>
        }
      | undefined
  ): React.ReactElement => (
    <Reveal
      key={name}
      eases
      shown={card != null && confirmation === name}
      gapBefore={theme.rem(PAGE_GAP_REM)}
    >
      {card != null && (
        <Card ref={page.view(name)} style={styles.card}>
          <Text style={styles.hint}>{card.question}</Text>
          <SendButton
            label={card.confirm}
            busy={busy}
            disabled={prompting || refreshing}
            onPress={() => {
              card.onConfirm().catch(() => undefined)
            }}
          />
          <Button
            label={card.keep}
            kind="secondary"
            disabled={busy}
            onPress={() => {
              setConfirmation(undefined)
            }}
          />
        </Card>
      )}
    </Reveal>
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
  const fieldWords =
    draft.field == null
      ? 'Choose a field from the registry'
      : `${fieldPlace} · ${fieldSize}`
  const gap = theme.rem(PAGE_GAP_REM)
  // The game's own sides, whatever the draft has swapped or chosen since.
  const opened = loadedDraft.current
  const forfeitSides =
    creating || opened?.home == null || opened.away == null
      ? undefined
      : { home: opened.home.group, away: opened.away.group }
  return scene(
    'form',
    <>
      {creating && sourceKind === 'team' && (
        <EventTypeRow
          value={eventType}
          disabled={inert || eventTeam == null || eventBusy}
          onChange={type => {
            setEventType(type)
            if (!arrivalTouched.current)
              change({ arrival: type === 'game' ? '45' : '0' })
          }}
        />
      )}
      <Reveal eases resizes swaps>
        <InPlaceFade id={eventMode && eventTeam != null ? 'event' : 'game'}>
          {eventMode && eventTeam != null ? (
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
                if (next.arrival !== draft.arrival)
                  arrivalTouched.current = true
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
            <View style={styles.page}>
              <Card flush>
                {teamRow('home')}
                <View style={styles.divider} />
                {teamRow('away')}
                <Faint held={swapInert}>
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
                      pressed && styles.pressed
                    ]}
                  >
                    <Text style={styles.swapLabel}>Swap home and away</Text>
                  </Pressable>
                </Faint>
                {countsShown && (
                  <View testID="counts-in" style={styles.counts}>
                    <Text style={styles.countsLabel}>COUNTS IN</Text>
                    <View style={styles.choicesRow}>
                      {/* PlayerForm's radio pill, one filled capsule, for two
                        names that share its line; rows, the chosen one
                        marked, for names too long to. */}
                      <Faint
                        held={!countsEditable}
                        accessibilityRole="radiogroup"
                        accessibilityLabel="Counts in"
                        style={countsRows ? styles.choiceRows : styles.choices}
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
                                      !chosen && pressed && styles.choicePressed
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
                                <PillChoice
                                  name={option.name}
                                  chosen={chosen}
                                />
                              )}
                            </Pressable>
                          )
                        })}
                      </Faint>
                      <View style={styles.spinner}>
                        <Reveal still shown={moving != null}>
                          <ActivityIndicator
                            accessibilityLabel="Moving the game"
                            color={theme.activeColor}
                          />
                        </Reveal>
                      </View>
                    </View>
                    <Reveal
                      eases
                      resizes
                      shown={!prompting && moveError !== ''}
                      gapBefore={theme.rem(COUNTS_GAP_REM)}
                    >
                      <Text accessibilityRole="alert" style={styles.error}>
                        {moveError}
                      </Text>
                    </Reveal>
                    <Reveal
                      eases
                      resizes
                      shown={countsHint != null}
                      gapBefore={theme.rem(COUNTS_GAP_REM)}
                    >
                      <InPlaceFade id={countsHint ?? ''} hold>
                        <Text style={styles.hint}>{countsHint}</Text>
                      </InPlaceFade>
                    </Reveal>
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
                <Faint held={inert}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      draft.field == null
                        ? 'Field: none chosen'
                        : `Field: ${fieldPlace}, ${fieldSize}`
                    }
                    disabled={inert}
                    onPress={() => {
                      setChoosingField(true)
                    }}
                    style={({ pressed }) => [
                      styles.fieldRow,
                      pressed && styles.pressed
                    ]}
                  >
                    <Text style={styles.fieldLabel}>FIELD (OPTIONAL)</Text>
                    <Reveal eases resizes swaps>
                      <InPlaceFade id={fieldWords}>
                        <Text style={styles.fieldValue}>{fieldWords}</Text>
                      </InPlaceFade>
                    </Reveal>
                  </Pressable>
                </Faint>
                <Reveal
                  eases
                  shown={draft.field != null}
                  gapBefore={theme.rem(CARD_GAP_REM)}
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
                      <Text style={styles.hint}>
                        Does not count in standings
                      </Text>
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
                    {division != null && (
                      <Text style={styles.hint}>
                        In {division.name}.{' '}
                        {divisionApproves
                          ? 'You can schedule this game for both division participants.'
                          : 'Each team must approve unless you can approve for it.'}
                      </Text>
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
                      eases
                      shown={outsideRange && dismissedRange !== rangeWarning}
                      gapBefore={theme.rem(CARD_GAP_REM)}
                      style={styles.warning}
                    >
                      <Text style={styles.hint}>
                        This date is outside the division’s reference time
                        frame. You may still send and schedule this game.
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
              {gameId != null && loaded != null && (
                <GameRulesSection
                  client={client}
                  gameId={gameId}
                  revision={`${loaded.game.homeTeamId}:${loaded.game.awayTeamId}:${loaded.game.divisionId ?? ''}`}
                  gap={gap}
                />
              )}
              {forfeitSides != null && gameId != null && (
                <GameForfeitCard
                  client={client}
                  gameId={gameId}
                  read={forfeit}
                  home={forfeitSides.home}
                  away={forfeitSides.away}
                  startAt={loaded?.game.startAt}
                  disabled={busy || prompting || refreshing}
                  gapBefore={gap}
                  onChanged={onForfeit}
                />
              )}
              {creating && !permitted && (
                <Text style={styles.hint}>
                  You need administrator access to create a game here.
                </Text>
              )}
              <Reveal
                eases
                waitsForSwap
                shown={scoredElsewhere}
                gapBefore={gap}
              >
                <Text style={styles.hint}>{SWAP_SCORED_ELSEWHERE}</Text>
              </Reveal>
              {limited != null && (
                <Reveal eases resizes>
                  <InPlaceFade id={limited}>
                    <Text style={styles.hint}>{limited}</Text>
                  </InPlaceFade>
                </Reveal>
              )}
              <Reveal
                eases
                shown={
                  resetShown && loaded?.plays != null && draft.home != null
                }
                gapBefore={gap}
              >
                {loaded?.plays != null && (
                  <Text accessibilityRole="alert" style={styles.hint}>
                    {resetWarning(loaded.plays)} {draft.away?.group.name} will
                    bat first, and {draft.home?.group.name} will be at home.
                    Lineups, guests and unavailable players move with their
                    teams. Lineups go back to how they were at the first pitch.
                  </Text>
                )}
              </Reveal>
              <Reveal
                eases
                resizes
                shown={problem == null && missing.length > 0}
                gapBefore={gap}
              >
                <InPlaceFade id={missing.join(' and ')}>
                  <Text style={styles.hint}>
                    An administrator, coach or assistant of{' '}
                    {missing.join(' and ')} must approve
                    {creating ? ' this game.' : ' changes.'}
                  </Text>
                </InPlaceFade>
              </Reveal>
              <Reveal eases shown={error !== ''} gapBefore={gap}>
                <View
                  ref={page.failure}
                  collapsable={false}
                  style={styles.page}
                >
                  <Reveal eases resizes>
                    <InPlaceFade id={error}>
                      <Text accessibilityRole="alert" style={styles.error}>
                        {error}
                      </Text>
                    </InPlaceFade>
                  </Reveal>
                  {!creating && (
                    <Button
                      label="Reload game settings"
                      kind="secondary"
                      disabled={busy || refreshing}
                      onPress={() => {
                        setRetry(value => value + 1)
                      }}
                    />
                  )}
                </View>
              </Reveal>
              {creating && sourceKind === 'team' && (
                <Text style={styles.note}>{TEAM_GAME_NOTE}</Text>
              )}
              {/* The prompt's Move is the form's one filled button while it
                asks: the swap is saved already. */}
              <Reveal eases resizes swaps>
                <InPlaceFade
                  id={
                    movePrompt != null
                      ? 'prompt'
                      : resetShown
                        ? 'reset'
                        : 'save'
                  }
                >
                  {movePrompt != null ? (
                    <Card style={styles.card}>
                      {/* useConfirmedAction's shape: a titled question, its
                        error above the action, and a quiet way out. */}
                      <Text style={styles.section}>
                        Move this game to {movePrompt.team}'s division too?
                      </Text>
                      <Reveal
                        eases
                        resizes
                        shown={moveError !== ''}
                        gapBefore={theme.rem(CARD_GAP_REM)}
                      >
                        <Text accessibilityRole="alert" style={styles.error}>
                          {moveError}
                        </Text>
                      </Reveal>
                      <SendButton
                        label={`Move to ${movePrompt.division.name}`}
                        busy={busy}
                        onPress={() => {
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
                          keepDivision(movePrompt.notice)
                        }}
                      />
                    </Card>
                  ) : (
                    <SendButton
                      label={resetShown ? 'Reset and Swap' : 'Save'}
                      block
                      // A move beside Counts in spins there, not here.
                      busy={busy && moving == null}
                      color={
                        resetShown ? theme.dangerColor : theme.successColor
                      }
                      disabled={
                        (!permitted && !(swapOnly && onlySwapped())) ||
                        problem != null ||
                        moving != null
                      }
                      onPress={() => {
                        submitGame().catch(() => undefined)
                      }}
                    />
                  )}
                </InPlaceFade>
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
              {!creating && (
                <Reveal eases shown={reopening != null} gapBefore={gap}>
                  <Button
                    label={lstrings.game_reopen}
                    kind="text"
                    small
                    textColor={theme.dangerColor}
                    disabled={busy || prompting || refreshing}
                    onPress={() => {
                      if (confirmation === REOPEN) return
                      reopenKey.current = retryKey()
                      setConfirmation(REOPEN)
                    }}
                  />
                </Reveal>
              )}
              {withdrawable.map(id => (
                <Button
                  key={id}
                  label={`Withdraw ${originalNames[id] ?? 'team'}`}
                  kind="text"
                  small
                  textColor={theme.dangerColor}
                  disabled={busy || prompting}
                  onPress={() => {
                    setConfirmation(id)
                  }}
                />
              ))}
              {!creating &&
                confirmationCard(
                  REOPEN,
                  reopening == null
                    ? undefined
                    : {
                        question: reopenQuestion(reopening),
                        confirm: lstrings.game_reopen_confirm,
                        keep: lstrings.game_reopen_keep,
                        onConfirm: reopen
                      }
                )}
              {withdrawable.map(id =>
                confirmationCard(id, {
                  question: sprintf(
                    lstrings.game_withdraw_question,
                    originalNames[id] ?? 'this team'
                  ),
                  confirm: lstrings.game_withdraw_confirm,
                  keep: lstrings.game_withdraw_keep,
                  onConfirm: withdraw
                })
              )}
              <OpenedInView page={page} open={confirmation} failure={error} />
            </View>
          )}
        </InPlaceFade>
      </Reveal>
    </>,
    <>
      <HeldSheet>
        {choosingField && (
          <FieldPickerScene
            forGames
            client={client}
            onChoose={field => {
              setChoosingField(false)
              change({
                field,
                venue: field.venueName,
                address: field.address
              })
            }}
            onClose={() => {
              setChoosingField(false)
            }}
          />
        )}
      </HeldSheet>
      <HeldSheet>
        {choosing != null && (
          <TeamSelectorScene
            client={client}
            title={`Choose ${choosing === 'home' ? 'Home' : 'Away'} Team`}
            anchor={anchor!}
            excludeIds={[
              draft[choosing === 'home' ? 'away' : 'home']?.group.id,
              anchor?.teamId
            ].filter((id): id is string => id != null)}
            currentId={draft[choosing]?.group.id}
            custodians={custodians}
            custodianNote={custodianNote}
            onChoose={choice => {
              try {
                setDraft(chooseTeam(draft, choosing, choice, formMode))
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
      </HeldSheet>
    </>
  )
}

/** A choice of Counts in's capsule: its fill, easing on and off, and name. */
function PillChoice({
  name,
  chosen
}: {
  name: string
  chosen: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { fill, label } = useEasedPill(
    chosen,
    ['transparent', theme.pillActiveBackground],
    [theme.pillTextColor, theme.pillActiveTextColor]
  )
  return (
    <>
      <Animated.View style={[styles.choiceFill, fill]} />
      <Animated.Text style={[styles.choiceLabel, label]}>{name}</Animated.Text>
    </>
  )
}

/** A button that sends its write, crossing to its busy look and back. */
function SendButton(
  props: React.ComponentProps<typeof Button>
): React.ReactElement {
  return (
    <InPlaceFade id={props.busy === true ? 'busy' : 'ready'}>
      <Button {...props} />
    </InPlaceFade>
  )
}

/** The space between Counts in's label, choices and lines, in rem. */
const COUNTS_GAP_REM = 0.375

/** The space between a card's fields, in rem. */
const CARD_GAP_REM = 1

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(PAGE_GAP_REM) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  card: { gap: theme.rem(CARD_GAP_REM) },
  warning: { gap: theme.rem(CARD_GAP_REM) },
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
    gap: theme.rem(COUNTS_GAP_REM),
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
  // The spinner's place, kept while it is not there.
  spinner: { width: 20, height: 20 },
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
  choiceFill: {
    ...StyleSheet.absoluteFill,
    borderRadius: theme.rem(1.125)
  },
  choicePressed: { backgroundColor: theme.pillPressedBackground },
  choiceLabel: {
    maxWidth: '100%',
    textAlign: 'center',
    fontSize: theme.rem(0.875),
    color: theme.pillTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  pressed: { backgroundColor: theme.highlightRowActiveBackground },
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
