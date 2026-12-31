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
  Pressable,
  ScrollView,
  Text,
  View
} from 'react-native'

import type {
  BoxScore as BoxScoreData,
  GameDetail,
  GameLineupsResponse,
  RosterEntry,
  SaveLineupsBody,
  SidePlan,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import {
  alignPlan,
  DEFAULT_PLAN_INNINGS,
  type GamePlan,
  inningDefense,
  planHasPositions
} from '../../common/gamePlan'
import { planDocumentInfo } from '../../common/planPdf'
import { planWarnings, warningSummary } from '../../common/planWarnings'
import { rulesOf } from '../../common/scoring/gameRules'
import { begun } from '../../common/scoring/lineup'
import type { Lineup } from '../../common/scoring/lineupHistory'
import type { StagedRunner } from '../../common/scoring/rosterCommands'
import type { ScoringSession } from '../../common/scoring/session'
import {
  defaultPending,
  lineupIn,
  shownWithDefault,
  unsavedLineups
} from '../../common/scoring/startingSetup'
import {
  ALL_POSITIONS,
  copyState,
  EMPTY_SPOT,
  type GameState,
  isEmptySpot,
  isSelfPitch,
  setupOf,
  type Side
} from '../../common/scoring/state'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { useModalPresence } from '../components/modalPresence'
import { noticeCovers } from '../components/noticeCovers'
import { Reveal, type ToLose } from '../components/Reveal'
import { type SuccessNotice, SuccessToast } from '../components/SuccessToast'
import { Swapped } from '../components/Swapped'
import { UnsavedChangesModal } from '../components/UnsavedChangesModal'
import { useBreakpoint } from '../components/useBreakpoint'
import { useHardwareBack } from '../hooks/useHardwareBack'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, sprintf } from '../locales/strings'
import type { Route } from '../navigation/routes'
import { useInsets } from '../platform/safeArea'
import { candidateNames } from '../scoring/candidateNames'
import { EasedMessage } from '../scoring/EasedMessage'
import { guestRenames, sendGuestRenames } from '../scoring/guestRenames'
import { changesKey, lineupKey } from '../scoring/heardLineups'
import { HeldGameNotice } from '../scoring/HeldGameNotice'
import { HeldLayers } from '../scoring/HeldLayers'
import type { PlanContext } from '../scoring/plan/PlanTab'
import { rosterPlayerBody } from '../scoring/playerDraft'
import type { RosterDictationOptions } from '../scoring/rosterDictation'
import {
  planDirty,
  planLineup,
  planOrderStale,
  sameValue
} from '../scoring/rosterDirty'
import {
  RosterEditor,
  type RosterEditorDraft,
  type RosterEditorHandle,
  rosterFooterSizes,
  sameRosterRoom,
  useRosterEditorState
} from '../scoring/RosterEditor'
import {
  type GameChanges,
  listen,
  type RosterLineups,
  useRosterLive
} from '../scoring/rosterLive'
import { resumedScoringState } from '../scoring/scoringMachine'
import { scoringPreferences } from '../scoring/scoringPreferences'
import { withoutPrivateNames } from '../scoring/scoringRosterCache'
import { ScoringSheet, ScoringSheetHeight } from '../scoring/ScoringSheet'
import { useScoringSheetTheme } from '../scoring/scoringSheetTheme'
import {
  type ScoringSource,
  ServerScoringSource
} from '../scoring/scoringSource'
import type { ScoringState } from '../scoring/scoringTypes'
import { type GameReplaced, useGameReplaced } from '../scoring/sidesSwapped'
import { dictationUrl } from '../scoring/useDictation'
import { HeldSheet, HeldSheets } from '../scoring/useHeldSheet'
import { useScoringExit } from '../scoring/useScoringExit'
import {
  heldLineup,
  OFFLINE_BANNER,
  SERVER_COPY_PENDING,
  useGameSent,
  useHeldGameControl,
  useOutboxNotice,
  usePhoneOffline
} from '../sync/useOffline'
import { whenBack } from '../sync/whenBack'
import { ScopedThemeProvider, useTheme } from '../theme/ThemeContext'
import { BoxScore, type LineupBatter } from './BoxScore'
import { PlayerSettingsTab } from './PlayerSettingsTab'

/** The screen's opening reads: from the phone at once while no signal is known. */
const OFFLINE_FIRST = { offlineFirst: true } as const

/** What the screen keeps under its last row, over the safe area. */
const EDGE = 8
/** The line the editor says things on over its buttons, and the gap there. */
const FOOTER_WORDS = 23

/** How often, at most, the box score is read again as plays arrive. */
export const BOX_SCORE_EVERY_MS = 5000

export interface CoachGameScreenProps {
  client: TeamStationClient
  gameId: string
  /** The coach's team in the game. */
  teamId: string
  /** Whose dictation model is used. */
  userId?: string | number
  /**
   * The app's game socket: another device's lineups, plays and score reach
   * the screen as they are saved.
   */
  socket?: GameChanges
  /** Where the game is read from: the server's copy, but for tests. */
  source?: ScoringSource
  /** Dictation's socket, microphone and timings, for tests. */
  dictation?: Pick<
    RosterDictationOptions,
    'openSocket' | 'openMicrophone' | 'tapMs' | 'tailMs'
  >
  /** How often, at most, the box score is read again: shorter in tests. */
  boxScoreEveryMs?: number
  /** Leaves for the game's Box score tab. */
  onExit: () => void
}

/**
 * One side's players, batting order and defence as `POST
 * /games/:gameId/lineups` takes them: each player by who he is, and every
 * other number an index into those players. A pinch hitter (`nextBatter`)
 * or runner of the other side's is not this side's to save, and is left out.
 */
export function lineupsBody(
  draft: GameState,
  side: Side,
  base: string,
  nextBatter?: number,
  runners: readonly StagedRunner[] = []
): SaveLineupsBody {
  const team = draft.liveData.boxscore.teams[side]
  const players = team.players.map(id => {
    const player = draft.gameData.players[id]
    return {
      gumboId: player.id,
      fullName: player.fullName,
      jersey: player.jersey
    }
  })
  const index = (id: number): number => team.players.indexOf(id)
  const defense: SaveLineupsBody['defense'] = {}
  for (const position of ALL_POSITIONS) {
    const id = team.defense[position]
    if (id != null && index(id) >= 0) defense[position] = index(id)
  }
  const staged = runners
    .filter(runner => index(runner.player) >= 0)
    .map(runner => ({ base: runner.base, player: index(runner.player) }))
  return {
    side,
    base,
    players,
    battingOrder: team.battingOrder
      .filter(id => isEmptySpot(id) || index(id) >= 0)
      .map(id => (isEmptySpot(id) ? EMPTY_SPOT : index(id))),
    defense,
    selfPitch: isSelfPitch(team.defense.P),
    ...(nextBatter == null || index(nextBatter) < 0
      ? {}
      : { nextBatter: index(nextBatter) }),
    ...(staged.length === 0 ? {} : { runners: staged })
  }
}

/**
 * The batting orders as they stand of `sides`, for the box score: the
 * coach's own, and the opponent's once the game holds it. Before then the
 * session's order for a team whose default lineup he may not read is only
 * its roster.
 */
export function battingOrders(
  game: GameState,
  sides: readonly Side[] = ['away', 'home'],
  accounts: readonly RosterEntry[] = []
): Partial<Record<Side, LineupBatter[]>> {
  return Object.fromEntries(
    sides.map(side => [
      side,
      game.liveData.boxscore.teams[side].battingOrder.flatMap(id => {
        const player = game.gameData.players[id]
        return player == null
          ? []
          : [
              {
                userId:
                  accounts.find(row => row.gumboId === id)?.userId ?? null,
                shortName: player.fullName,
                gumboId: id
              }
            ]
      })
    ])
  )
}

/** The screen's state of the game, as the scoring screen builds its own. */
function scoringStateOf(session: ScoringSession): ScoringState {
  const resumed = session.resumable()
  return resumedScoringState(resumed.state, resumed.actions, false)
}

/**
 * The game the coach is shown. Before the first pitch, his side, when a
 * save left it unseen, comes from the default he may read. Once the game
 * has begun, he sees the lineup being scored. The session underneath stays
 * the stored game, so opening does not write that default into it.
 */
function presented(
  session: ScoringSession,
  side: Side,
  lineup: Lineup | null
): ScoringState {
  const next = scoringStateOf(session)
  if (begun(next.session)) return next
  return {
    ...next,
    session: shownWithDefault(next.session, next.log, side, lineup)
  }
}

/**
 * `game` with only the players `stays` keeps on `side`, at bat and in the
 * field too. A team pitching to itself goes on doing so, and an empty spot in
 * the order stays one while anybody bats: an order of empty spots is none.
 * All but that side's lineup is shared with `game`, not copied.
 */
export function withOnly(
  game: GameState,
  side: Side,
  stays: (id: number) => boolean
): GameState {
  const { boxscore } = game.liveData
  const team = copyState(boxscore.teams[side])
  team.players = team.players.filter(stays)
  team.battingOrder = team.battingOrder.filter(
    id => isEmptySpot(id) || stays(id)
  )
  if (team.battingOrder.every(isEmptySpot)) team.battingOrder = []
  for (const position of ALL_POSITIONS) {
    const id = team.defense[position]
    if (id != null && !isSelfPitch(id) && !stays(id))
      team.defense[position] = null
  }
  return {
    ...game,
    liveData: {
      ...game.liveData,
      boxscore: { ...boxscore, teams: { ...boxscore.teams, [side]: team } }
    }
  }
}

/**
 * The game as `read`, with the coach's saved lineup that the server refused
 * laid over his side as his screen shows it (`own`): the order and the
 * defence, in the batting slot the game is at, of the players the read still
 * has on that side. One switched off for the game or taken off the roster
 * since stays out. A roster player is as read, his number too; a game-only
 * one as the coach corrected him. `made` are the players the phone made: one
 * whose create has landed is on the roster read under the server's id, and
 * stays the one shown.
 */
function withRefused(
  read: ScoringState,
  side: Side,
  own: GameState,
  made: ReadonlyMap<number, number | null>
): ScoringState {
  const session = copyState(read.session)
  const team = session.liveData.boxscore.teams[side]
  const listed = new Set(team.players)
  const mine = withOnly(own, side, id => listed.has(id) || made.has(id))
    .liveData.boxscore.teams[side]
  const kept = mine.players
  const shown = new Set([...kept, ...kept.map(id => made.get(id))])
  team.players = [...kept, ...team.players.filter(id => !shown.has(id))]
  team.battingOrder = mine.battingOrder
  team.defense = mine.defense
  team.battingIndex = Math.min(
    team.battingIndex,
    Math.max(0, team.battingOrder.length - 1)
  )
  for (const id of kept) {
    if (session.gameData.players[id]?.local ?? true)
      session.gameData.players[id] = own.gameData.players[id]
    if (!session.meta.tagOrder.includes(id)) session.meta.tagOrder.push(id)
  }
  return { ...read, session }
}

/**
 * Whether `heard` differs from `held` in the lineup or the announced changes
 * of the side across from `side`, and in neither of `side`'s own. A side
 * `held` has no lineup for, as before the game's first save, is compared with
 * those a save that left it alone gives it (`unsavedLineups`); the other side
 * also differs when the server says a save `arranged` it, as no save had.
 *
 * `opened` is the game his draft was made over. `side` also equals `held` in
 * the lineup it has there: a save blind to his default leaves roster order,
 * and the next one, by somebody shown that default, puts it back. His draft
 * starts from it, so his save replaces nobody's change.
 *
 * Anything else the digest counts (a bench, a pinch runner who keeps the
 * order, a chosen next batter, a lineup held until the play ends) shows in
 * neither side. The server says whether any of it changed for `side`, and not
 * which, and then `side` has changed whatever came with it. A player who only
 * joined `side` is no such change: his save loses nothing by him. An older
 * server says nothing of it.
 */
export function onlyOtherSideChanged(
  heard: RosterLineups,
  held: RosterLineups,
  opened: GameState,
  side: Side
): boolean {
  const other = side === 'home' ? 'away' : 'home'
  const same = (of: Side): boolean => {
    const [now, before] = [heard[of], held[of]]
    if (changesKey(now.changes) !== changesKey(before.changes)) return false
    if (
      of === side &&
      now.unshown !== undefined &&
      before.unshown !== undefined &&
      now.unshown !== before.unshown
    )
      return false
    if (now.current == null) return before.current == null
    if (before.current == null && of === other && now.arranged === true)
      return false
    const key = lineupKey(now.current)
    return (
      before.current == null
        ? unsavedLineups(opened, of, now.arranged)
        : of === side
          ? [before.current, lineupIn(opened, of)]
          : [before.current]
    ).some(lineup => lineupKey(lineup) === key)
  }
  return same(side) && !same(other)
}

/**
 * Whether `heard` has `side`'s lineup as `held` has it, leaving out of both
 * the players `switched` on or off for the game here.
 */
function sameButSwitched(
  heard: RosterLineups,
  held: RosterLineups,
  side: Side,
  switched: ReadonlySet<number>
): boolean {
  const key = ({ current }: RosterLineups[Side]): string | undefined => {
    if (current == null) return undefined
    const stays = ({ gumboId }: Lineup['batters'][number]): boolean =>
      gumboId == null || !switched.has(gumboId)
    const defense = { ...current.defense }
    for (const position of ALL_POSITIONS) {
      const fielder = defense[position]
      if (fielder != null && !stays(fielder)) defense[position] = null
    }
    return lineupKey({ batters: current.batters.filter(stays), defense })
  }
  return key(heard[side]) === key(held[side])
}

/** A question about leaving over changes not saved, until it is answered. */
interface Leaving {
  answer: Promise<boolean>
  settle: (leave: boolean) => void
}

interface Opened {
  game: GameDetail
  side: Side
  session: ScoringSession
  rosters: Record<string, RosterEntry[]>
}

/** A side with no plan saved yet: five blank innings, not followed. */
const NO_PLAN: GamePlan = {
  enabled: false,
  innings: DEFAULT_PLAN_INNINGS,
  rows: []
}

/**
 * What the Plan tab's warnings are judged by: the side's rules and
 * same-day load as the server read them, and the game as the screen holds
 * it, final or not, and the innings it reached.
 */
export function planContextOf(side: SidePlan, session: GameState): PlanContext {
  const started = begun(session)
  return {
    rules: side.rules,
    // The rules this team fields under in this game.
    gameRules: rulesOf(session).rules,
    sameDay: side.sameDay,
    status: session.final ? 'final' : started ? 'inProgress' : 'scheduled',
    ...(started
      ? { playedInnings: session.liveData.linescore.currentInning }
      : {})
  }
}

/**
 * Coach Game: a coach's or assistant's own team in a game, on a screen of its
 * own — the box score, and the roster screen's Roster, Lineup, Defense and Plan,
 * with its bar and dictation. Save Rosters saves his side's lineup through
 * `client.saveLineups` when it changed, then his game plan through
 * `client.saveGamePlan` when that changed, and stays; before the first
 * pitch, a plan he follows sets the lineup's defence to its inning 1.
 * Cancel discards what is staged, the plan's edits too, and reads the game
 * again. The game is never scored here: the session is read, and read again
 * after each save.
 *
 * It leaves by its own back chevron, the browser's Back or Android's, each
 * first asking to save or discard changes, for the game's Box score tab.
 */
export function CoachGameScreen(
  props: CoachGameScreenProps
): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <ScopedThemeProvider theme={theme}>
      <HeldSheets>
        <CoachGame {...props} />
      </HeldSheets>
    </ScopedThemeProvider>
  )
}

/** Whether the generation read is another than the one the screen opened. */
function replacedGeneration(
  read: number | undefined,
  opened: number | undefined
): boolean {
  return read != null && opened != null && read !== opened
}

/** Shown over a staged change when the game was swapped or reset under it. */
function replacedBanner(change: GameReplaced): string {
  if (!change.reset)
    return 'Home and away were swapped. Your unsaved changes are for your old side and are dropped when the game is read again.'
  return `${change.swapped ? 'Home and away were swapped and the game was reset.' : 'This game was reset.'} Your unsaved changes are for the plays it deleted and are dropped when the game is read again.`
}

function CoachGame(props: CoachGameScreenProps): React.ReactElement {
  const { client, gameId, teamId, socket, onExit } = props
  const theme = useTheme()
  const phone = useBreakpoint() === 'phone'
  const insets = useInsets()
  const fallback = useMemo(() => new ServerScoringSource(client), [client])
  const source = props.source ?? fallback
  const [opened, setOpened] = useState<Opened>()
  const [editingPlayer, setEditingPlayer] = useState<{
    userId: string
    name: string
    teamId: string
  }>()
  const [failed, setFailed] = useState<string>()
  const [state, setState] = useState<ScoringState>()
  // The editor is drawn again from the game when the game's lineups change
  // under a clean draft, after a save, and after Cancel takes another
  // device's change; the tab shown is kept.
  const [read, setRead] = useState(0)
  /** Counts the editors: a game read again draws a new one. */
  const [openings, setOpenings] = useState(0)
  const [held, setHeld] = useState<RosterEditorDraft>()
  /** Guests made on this screen, whose accounts a rename finds too. */
  const createdGuests = useRef<RosterEntry[]>([])
  const mountedOn = useRef<GameState | undefined>(undefined)
  const [dirty, setDirty] = useState(false)
  const [defaultWaiting, setDefaultWaiting] = useState(false)
  // Whether the game holds the opponent's lineup, which the box score lists.
  const [theirsHeld, setTheirsHeld] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [detail, setDetail] = useState<GameDetail>()
  const [box, setBox] = useState<BoxScoreData>()
  const [asking, setAsking] = useState(false)
  /** The question asked, and, once hidden, the save it started. */
  const asked = useRef<Leaving | undefined>(undefined)
  /** The question whose save has been stored, to be judged once drawn. */
  const [landed, setLanded] = useState<Leaving>()
  const editor = useRef<RosterEditorHandle | null>(null)
  // One editor fades out as the next is drawn: it lets go of its own alone.
  const holdEditor = useCallback((handle: RosterEditorHandle | null) => {
    editor.current = handle
    return () => {
      if (editor.current === handle) editor.current = null
    }
  }, [])
  const {
    now: editorNow,
    onState: onEditorState,
    question: editorQuestion
  } = useRosterEditorState(asking)
  const answer = useCallback((leave: boolean): void => {
    const question = asked.current
    asked.current = undefined
    setAsking(false)
    question?.settle(leave)
  }, [])
  // Gone with the question open, or its save still out: it does not leave.
  useEffect(
    () => () => {
      asked.current?.settle(false)
      asked.current = undefined
    },
    []
  )
  const [height, setHeight] = useState<number>()
  // His side's game plan as the server answered it (undefined until read,
  // or when it could not be), the plan being edited and the one saved.
  const [sidePlan, setSidePlan] = useState<SidePlan>()
  /** The plan was read, and this side was not answered: not this team's coach. */
  const [planRefused, setPlanRefused] = useState(false)
  const [plan, setPlan] = useState<GamePlan>()
  const [savedPlan, setSavedPlan] = useState<GamePlan>()
  const [planNotice, setPlanNotice] = useState<SuccessNotice>()
  // The lineups digest last read or saved, which a save names as its base.
  const digest = useRef('')
  // The lineups of that digest: what another device's are told apart from.
  const heldLineups = useRef<RosterLineups | undefined>(undefined)
  // The game his draft was made over, as opened, read again or saved: his
  // own lineup in it, and the other side's while they have none.
  const openedGame = useRef<GameState | undefined>(undefined)
  // Lineups known here that the editor is not drawn from, whose read is put
  // off or failed: what he is compared with stays the lineup he sees, and a
  // staged change is judged by these (`useRosterLive`).
  const [undrawn, setUndrawn] = useState<RosterLineups>()
  // The lineups another device's change brought last, until the server's own
  // answer is drawn or his save replaces them. They become `undrawn` when the
  // read they called for fails, or the phone's stored copy stands in for it.
  const unread = useRef<RosterLineups | undefined>(undefined)
  /** The players whose availability he switched on this screen. */
  const switched = useRef(new Set<number>())
  /** A switch's lineups could not be read: its own notice is still to come. */
  const switchUnread = useRef(false)
  // His team's default, for a side a save left unseen. Null when he has
  // none or it could not be read.
  const ownDefault = useRef<Lineup | null>(null)
  // The stored game, so a side still unseen can light Save on his default.
  const sessionRef = useRef<ScoringSession | undefined>(undefined)
  const side = opened?.side
  // A save offline is queued on the phone; a queue the server stopped says
  // why.
  const phoneOffline = usePhoneOffline(client)
  const heldGame = useHeldGameControl(client, gameId)
  // "Unsent Changes" can outlast its notice, as using the server's copy ends
  // the hold: the notice stays, as it last was, until that sheet has gone.
  const [heldSheetDrawn, setHeldSheetDrawn] = useState(false)
  const shownHeld = useRef(heldGame)
  if (heldGame != null) shownHeld.current = heldGame
  const noticeHeld = heldGame != null || heldSheetDrawn
  // What each notice over the editor has still to ease.
  const problemToLose = useRef<ToLose>(null)
  const replacedToLose = useRef<ToLose>(null)
  const heldToLose = useRef<ToLose>(null)
  const offlineToLose = useRef<ToLose>(null)
  // Read the game again once the phone gave its held edits up.
  const [reopened, setReopened] = useState(0)
  /** The phone gave up its edits, and the server's copy has not come. */
  const copyPending = useRef(false)
  /** Counts lineup saves: only the latest one's refusal is put back. */
  const saves = useRef(0)
  /** Settles once the latest lineup save is queued, or could not be. */
  const queuedSave = useRef<Promise<unknown> | undefined>(undefined)
  /**
   * The game with the lineup the coach saved here, until the server's copy
   * holds it: refused, it stays on screen until Try Again lands or the
   * server's copy is chosen.
   */
  const ownLineup = useRef<GameState | undefined>(undefined)
  const gameSent = useGameSent(client, gameId)
  /** The game is to be read again once no edit is staged. */
  const playRefreshPending = useRef(false)
  /** Counts availability changes: only the latest answer is the game's. */
  const rosteredRequests = useRef(0)
  // A save already shown that the server would not take once it was sent
  // (another device changed that lineup later), or an add that waits on
  // approval: said here, and the game read again to show the server's. An
  // add that landed is a confirmation, and reads nothing again: what the
  // coach has staged stays.
  const teams = state?.session.gameData.teams
  const modals = useModalPresence()
  const covers = useMemo(() => noticeCovers(modals), [modals])
  const outboxNotice = useOutboxNotice(
    client,
    gameId,
    teams == null ? undefined : [teams.away.id, teams.home.id],
    covers,
    planNotice
  )
  useEffect(() => {
    if (outboxNotice == null) return
    const put = { id: Date.now(), message: outboxNotice.text }
    if (outboxNotice.added) setPlanNotice(put)
    else {
      setProblem(outboxNotice.text)
      setReopened(value => value + 1)
    }
    outboxNotice.dismiss(put)
  }, [outboxNotice])

  /**
   * While a save that could not see his side left it the roster order, before
   * the first pitch, Save Rosters is lit on the default he is shown, if that
   * differs: saving is the only way to apply it. After the game has begun,
   * that order is the one being scored, and Save waits for an edit. A lineup
   * of his own on screen is no default, sent or not.
   */
  const judgeDefault = useCallback((of: Side): void => {
    const resumed = sessionRef.current?.resumable()
    setDefaultWaiting(
      ownLineup.current == null &&
        resumed != null &&
        !begun(resumed.state) &&
        defaultPending(resumed.state, resumed.actions, of, ownDefault.current)
    )
  }, [])
  /**
   * His draft is over these now, and his next save names their digest: those
   * his editor is drawn from, or that differ from them for the opponent alone.
   */
  const holdLineups = useCallback((lineups: RosterLineups): void => {
    digest.current = lineups.digest
    heldLineups.current = lineups
  }, [])
  /**
   * What the server's lineups say of the screen: whether his side waits on
   * his default, and whether the opponent's is held.
   */
  const heard = useCallback(
    (lineups: GameLineupsResponse, of: Side): void => {
      judgeDefault(of)
      setTheirsHeld(lineups[of === 'home' ? 'away' : 'home'].current != null)
    },
    [judgeDefault]
  )
  const sideRef = useRef<Side | undefined>(undefined)
  sideRef.current = side

  // Home and away swapped, or the plays reset, under the open game: it is
  // read again, so his side, and the side his saves and guests go to, is his
  // team's new one. Over a staged change he is asked first, since it names
  // his old side or the deleted plays.
  const [replaced, setReplaced] = useState<GameReplaced>()
  const shownSession = state?.session
  const planChanged = useMemo(
    () =>
      side != null &&
      shownSession != null &&
      planDirty(plan, savedPlan, planLineup(held?.draft ?? shownSession, side)),
    [plan, savedPlan, held, shownSession, side]
  )
  const planContext = useMemo(
    () =>
      sidePlan == null || shownSession == null
        ? undefined
        : {
            ...planContextOf(sidePlan, shownSession),
            ...(opened == null || side == null
              ? {}
              : { document: planDocumentInfo(opened.game, side) })
          },
    [sidePlan, shownSession, opened, side]
  )
  const unsaved = dirty || planChanged
  const dirtyNow = useRef(unsaved)
  dirtyNow.current = unsaved
  // Whether his lineup alone is.
  const lineupDirty = useRef(dirty)
  lineupDirty.current = dirty
  // Whether the editor holds a staged change or a sheet of its own, as it
  // says in the commit that changes it: a read draws it again only while it
  // holds nothing, and one put off meanwhile is drawn once it holds nothing.
  const editorHeld = useRef(false)
  const heldRedraw = useRef<(() => void) | undefined>(undefined)
  const onEditorHeld = useCallback((holding: boolean) => {
    editorHeld.current = holding
    if (holding) return
    const redraw = heldRedraw.current
    heldRedraw.current = undefined
    redraw?.()
  }, [])
  const readSides = useCallback(
    async (): Promise<GameDetail> => await client.game(gameId),
    [client, gameId]
  )
  // Once for each opened game: the swap's notice, a resync's read and a
  // lineup reload can each find it.
  const openedNow = useRef(opened)
  openedNow.current = opened
  const reopenedFrom = useRef<Opened | undefined>(undefined)
  const reopenSwapped = useCallback((change: GameReplaced): void => {
    if (dirtyNow.current) {
      setReplaced(change)
      return
    }
    if (reopenedFrom.current === openedNow.current) return
    reopenedFrom.current = openedNow.current
    setReopened(value => value + 1)
  }, [])
  /**
   * Reads the open game again, once its queue is sent; `reading` hears that
   * the wait is over. Answers false for a read `canAdopt` turned down, or one
   * older than a save made since: the game is still to be read.
   */
  const readAgain = useCallback(
    async (
      canAdopt: () => boolean,
      reading: () => void = () => undefined
    ): Promise<boolean> => {
      const session = opened?.session
      if (session == null) return true
      // A player added, or a switch flipped, makes another `opened` of the
      // same game: the session tells which game is open.
      const here = (): boolean => openedNow.current?.session === session
      // A save is answered as it is queued, before the server has it: read
      // now, the game would come back as it was before that save.
      let savedBefore: number
      try {
        do {
          savedBefore = saves.current
          await queuedSave.current?.catch(() => undefined)
          if (!(await gameSent())) return true
        } while (savedBefore !== saves.current)
      } finally {
        reading()
      }
      if (!here()) return true
      if (!canAdopt()) return false
      const { side } = opened!
      const asked = unread.current
      /** Not read in: judged once he stages a change, but for newer ones. */
      const keepUnread = (): void => {
        if (here() && unread.current === asked) setUndrawn(asked)
      }
      // Refused, his lineup is on screen and not in the game read.
      const made =
        ownLineup.current == null
          ? undefined
          : await heldLineup(client, gameId, side)
      // And whether the game holds his side's lineup now, which somebody
      // else's save may have given it.
      const [, lineups] = await Promise.all([
        session.reload(canAdopt),
        client.gameLineups(gameId)
      ]).catch((caught: unknown): never => {
        keepUnread()
        throw caught
      })
      const fromServer =
        !client.answeredFromStore(gameId, 'lineups') &&
        !client.answeredFromStore(gameId, 'events')
      // The screen moved on to another read of the game meanwhile.
      if (!here()) return true
      // Asked before a save made since, it may answer with what that save
      // replaced: it is not drawn, and the game is read again.
      if (savedBefore !== saves.current || !canAdopt()) return false
      sessionRef.current = session
      // Home and away swapped under it: the session now replays on the new
      // teams, and his side is no longer the one the screen opened on.
      const teams = session.state.gameData.teams
      if (
        teams.home.id !== opened!.game.homeTeamId ||
        teams.away.id !== opened!.game.awayTeamId
      ) {
        reopenSwapped({
          swapped: true,
          reset: replacedGeneration(lineups.generation, opened!.game.generation)
        })
        return true
      }
      // A reset that left the sides as they were.
      if (replacedGeneration(lineups.generation, opened!.game.generation)) {
        reopenSwapped({ swapped: false, reset: true })
        return true
      }
      if (made == null) ownLineup.current = undefined
      heard(lineups, side)
      const read = presented(session, side, ownDefault.current)
      if (!fromServer) keepUnread()
      // Lineups heard since this was asked wait for a read of their own.
      else if (
        unread.current === asked ||
        unread.current?.digest === lineups.digest
      )
        unread.current = lineups
      // What he is compared with from here on, once the editor stands on it.
      // The phone's own copy is drawn, and is no news of the server's.
      const hold = (): void => {
        if (!fromServer) return
        holdLineups(lineups)
        openedGame.current = read.session
        switchUnread.current = false
        if (unread.current === lineups) unread.current = undefined
        const newer = unread.current
        setUndrawn(now => (now === newer ? now : undefined))
      }
      const next =
        made == null || ownLineup.current == null
          ? read
          : withRefused(read, side, ownLineup.current, made)
      setState(next)
      // A reload that leaves the setup as the editor was drawn from leaves
      // the editor, so its scroll and gestures stay. The state prop above
      // still updates validation for the current batter and runners.
      const shown = mountedOn.current
      if (shown != null && sameValue(setupOf(shown), setupOf(next.session))) {
        // It stands on this read already, and not on one still to be drawn.
        hold()
        if (fromServer) heldRedraw.current = undefined
        return true
      }
      const redraw = (): void => {
        hold()
        mountedOn.current = next.session
        setHeld(last => ({
          draft: next.session,
          side,
          mode: last?.mode ?? 'boxScore',
          ...(last?.scrollOffsets == null
            ? {}
            : { scrollOffsets: last.scrollOffsets })
        }))
        setRead(value => value + 1)
      }
      if (!editorHeld.current) {
        heldRedraw.current = undefined
        redraw()
      } else if (fromServer) {
        heldRedraw.current = redraw
        setUndrawn(lineups)
      } else heldRedraw.current ??= redraw
      return true
    },
    [opened, client, gameId, gameSent, heard, holdLineups, reopenSwapped]
  )
  /** The reload waiting for the queue, whom everybody who asks then shares. */
  const waitingReload = useRef<{
    session: ScoringSession
    /** One for each who asked: it is drawn for any of them. */
    asked: Array<() => boolean>
    done: Promise<void>
  }>(undefined)
  const reload = useCallback(
    async (canAdopt: () => boolean = () => true): Promise<void> => {
      const session = opened?.session
      if (session == null) return
      const waiting = waitingReload.current
      if (waiting?.session === session) {
        waiting.asked.push(canAdopt)
        await waiting.done
        return
      }
      const asked = [canAdopt]
      const done = readAgain(
        () => asked.some(ask => ask()),
        () => {
          if (waitingReload.current?.asked === asked)
            waitingReload.current = undefined
        }
      ).then(
        // Read again as the next play or the next clean draft comes.
        adopted => {
          if (!adopted) playRefreshPending.current = true
        },
        (caught: unknown) => {
          playRefreshPending.current = true
          throw caught
        }
      )
      waitingReload.current = { session, asked, done }
      await done
    },
    [opened, readAgain]
  )

  // Plays change who may bat or run even when the lineup digest is unchanged.
  // Keep clean validation current, but never adopt a read over a staged edit.
  useEffect(() => {
    if (socket == null || opened == null) return
    let live = true
    let reading = false
    let retry: (() => void) | undefined
    const canAdopt = (): boolean =>
      live && !dirtyNow.current && openedNow.current === opened
    const refresh = async (): Promise<void> => {
      if (reading || !canAdopt() || !playRefreshPending.current) return
      reading = true
      playRefreshPending.current = false
      // Once replaced, its read is the replacement's to make (see the
      // cleanup below).
      try {
        const adopted = await readAgain(canAdopt)
        if (live && !adopted) playRefreshPending.current = true
      } catch {
        // Asked again once the network or the app comes back, or on the
        // next play frame; never on a timer.
        if (live) {
          playRefreshPending.current = true
          retry = whenBack(() => {
            retry = undefined
            refresh().catch(() => undefined)
          })
        }
      } finally {
        reading = false
      }
      if (live && retry == null && playRefreshPending.current)
        refresh().catch(() => undefined)
    }
    const stop = listen(socket, gameId, event => {
      if (
        event.type !== 'resync' &&
        !(event.type === 'change' && event.kind === 'playEdits')
      )
        return
      playRefreshPending.current = true
      refresh().catch(() => undefined)
    })
    refresh().catch(() => undefined)
    return () => {
      // Hand a read invalidated by a draft change to the next clean effect.
      // Its completion may arrive after that replacement has already started.
      if (reading) playRefreshPending.current = true
      live = false
      stop()
      retry?.()
    }
  }, [socket, gameId, opened, unsaved, readAgain])

  const concernsHim = (lineups: RosterLineups): boolean => {
    const held = heldLineups.current
    const over = openedGame.current
    if (opened == null || held == null || over == null) return true
    const { game, side } = opened
    if (
      lineups.generation == null ||
      lineups.generation !== game.generation ||
      lineups.home.teamId !== game.homeTeamId ||
      lineups.away.teamId !== game.awayTeamId
    )
      return true
    if (lineups.digest === held.digest) return false
    const available = withOnly(
      over,
      side,
      id => !game.unrostered[side].includes(id)
    )
    if (
      !onlyOtherSideChanged(lineups, held, available, side) &&
      !(
        switchUnread.current &&
        sameButSwitched(lineups, held, side, switched.current)
      )
    )
      return true
    holdLineups(lineups)
    return false
  }
  const live = useRosterLive({
    socket,
    gameId,
    dirty,
    read: async () => {
      const lineups = await client.gameLineups(gameId)
      const of = sideRef.current
      if (of != null) heard(lineups, of)
      // The phone's copy is no news over what was heard since it was stored.
      if (unread.current != null && client.answeredFromStore(gameId, 'lineups'))
        throw new Error('The server gave no lineups')
      return lineups
    },
    // A change of the opponent's lineup alone overwrites nothing of his: his
    // next save is made on it, and nothing on the screen changes. One the
    // lineups cannot tell a team for, or of another game than he opened (its
    // sides swapped, its plays reset), concerns him. Those his editor is
    // drawn from already do not.
    concerns: lineups => {
      const his = concernsHim(lineups)
      // Those `undrawn` may be older than the last heard.
      if (lineups !== undrawn || lineups === unread.current)
        unread.current = his ? lineups : undefined
      return his
    },
    undrawn,
    onReload: lineups => {
      unread.current = lineups
      reload().catch(() => undefined)
    }
  })
  const { start: startLive, stop: stopLive } = live

  // The game, both rosters and the lineups, read once as the screen opens.
  useEffect(() => {
    let current = true
    setOpened(undefined)
    setFailed(undefined)
    // The editor goes, and its draft with it: nothing is left to ask about.
    answer(false)
    onEditorState(undefined)
    setDirty(false)
    unread.current = undefined
    switchUnread.current = false
    const load = async (): Promise<void> => {
      // With no signal known, each read answers what the phone stored at
      // once, rather than after its deadline.
      const game = await client.game(gameId, OFFLINE_FIRST)
      const of: Side | undefined =
        teamId === game.homeTeamId
          ? 'home'
          : teamId === game.awayTeamId
            ? 'away'
            : undefined
      if (of == null || !game.coachSides.includes(of)) {
        if (current) setFailed(lstrings.coach_not_coach)
        return
      }
      sideRef.current = of
      // Before the game is read, so a change saved meanwhile is heard.
      startLive()
      const roster = async (id: string): Promise<RosterEntry[]> =>
        id === teamId
          ? await client
              .roster(id, { includeFullNames: true, ...OFFLINE_FIRST })
              .catch(async () =>
                withoutPrivateNames(await client.roster(id, OFFLINE_FIRST))
              )
          : withoutPrivateNames(
              await client.roster(id, OFFLINE_FIRST).catch(() => [])
            )
      const [away, home, lineups, kept, plans] = await Promise.all([
        roster(game.awayTeamId),
        roster(game.homeTeamId),
        client.gameLineups(gameId, OFFLINE_FIRST),
        client
          .defaultLineup(teamId, OFFLINE_FIRST)
          .then(found => found.lineup)
          .catch(() => null),
        // A plan that cannot be read leaves the Plan tab saying so, and
        // nothing of it is saved over the server's. A side the server does
        // not answer is a team this person does not coach.
        client
          .gamePlans(gameId, OFFLINE_FIRST)
          .then(both => both[of] ?? null)
          .catch(() => undefined)
      ])
      ownDefault.current = kept
      const session = await source.open(
        game,
        away,
        home,
        undefined,
        OFFLINE_FIRST
      )
      if (!current) return
      sessionRef.current = session
      ownLineup.current = undefined
      holdLineups(lineups)
      heard(lineups, of)
      const next = presented(session, of, kept)
      openedGame.current = next.session
      mountedOn.current = next.session
      // A read put off for the editor before is not drawn on this one.
      heldRedraw.current = undefined
      if (unread.current?.digest === lineups.digest) unread.current = undefined
      setUndrawn(unread.current)
      setState(next)
      setHeld({ draft: next.session, side: of, mode: 'boxScore' })
      const stored = plans == null ? undefined : (plans.plan ?? NO_PLAN)
      setSidePlan(plans ?? undefined)
      setPlanRefused(plans === null)
      setPlan(stored)
      setSavedPlan(stored)
      setDetail(game)
      copyPending.current = false
      setOpenings(value => value + 1)
      setOpened({
        game,
        side: of,
        session,
        rosters: { [game.awayTeamId]: away, [game.homeTeamId]: home }
      })
    }
    load().catch(() => {
      if (current)
        setFailed(
          copyPending.current ? SERVER_COPY_PENDING : lstrings.coach_load_failed
        )
    })
    return () => {
      current = false
      stopLive()
    }
  }, [
    client,
    gameId,
    teamId,
    source,
    startLive,
    stopLive,
    heard,
    holdLineups,
    reopened,
    answer,
    onEditorState
  ])

  // The box score, read as the screen opens and again as plays and the
  // score change, at most once every five seconds.
  const lastRead = useRef(0)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  const every = props.boxScoreEveryMs ?? BOX_SCORE_EVERY_MS
  const refreshBox = useCallback((): void => {
    if (pending.current != null) return
    const wait = Math.max(0, lastRead.current + every - Date.now())
    pending.current = setTimeout(() => {
      pending.current = null
      // Only the read as the screen opens may be the phone's copy: a later
      // one follows a notice, whose news is the server's.
      const opening = lastRead.current === 0 ? OFFLINE_FIRST : {}
      lastRead.current = Date.now()
      Promise.all([
        client.game(gameId, opening),
        client.boxScore(gameId, opening)
      ])
        .then(([game, rows]) => {
          setDetail(game)
          setBox(rows)
        })
        .catch(() => {
          setBox(
            shown => shown ?? { batting: [], pitching: [], stats: undefined }
          )
        })
    }, wait)
  }, [client, gameId, every])
  useEffect(() => {
    refreshBox()
    return () => {
      if (pending.current != null) clearTimeout(pending.current)
      pending.current = null
    }
  }, [refreshBox])
  // His side's plan, read again when a save of it is announced and after the
  // socket was down, since a notice missed then is never sent again. Only a
  // save that changes the inning in play of a started game is announced: a
  // co-coach's, or his other device's, save of a later inning is not, and
  // reaches this screen when it opens again. The saved plan is replaced, so
  // Cancel goes back to the newer one; the plan being edited too, unless it
  // has changes not saved. Those are kept, and his next Save stores them
  // over the newer plan, as the last save of a plan always wins.
  const planReads = useRef(0)
  const planChangedNow = useRef(planChanged)
  planChangedNow.current = planChanged
  /** Fails as the read failed, for a read again after no signal. */
  const rereadPlan = useCallback(async (): Promise<void> => {
    const of = sideRef.current
    if (of == null) return
    const read = ++planReads.current
    const both = await client.gamePlans(gameId)
    const answer = both[of]
    if (read !== planReads.current || answer == null) return
    const stored = answer.plan ?? NO_PLAN
    setSidePlan(answer)
    setSavedPlan(stored)
    if (!planChangedNow.current) setPlan(stored)
  }, [client, gameId])
  useEffect(() => {
    if (socket == null) return
    return listen(socket, gameId, event => {
      if (
        event.type === 'resync' ||
        (event.type === 'change' &&
          (event.kind === 'playEdits' || event.kind === 'game'))
      )
        refreshBox()
      if (
        event.type === 'resync' ||
        (event.type === 'change' &&
          event.kind === 'plans' &&
          event.data.teamId === teamId)
      )
        rereadPlan().catch(() => undefined)
    })
  }, [socket, gameId, teamId, refreshBox, rereadPlan])
  useGameReplaced(socket, gameId, opened?.game, readSides, reopenSwapped)
  // What the phone answered from its copies, as the scoring screen's own
  // reads, the client reads again from the server once it can, and says
  // when the answer differs (`onStoredChanged`): then the lineups, the plan
  // and the box score are read again from it. A plan or lineup being edited
  // is kept.
  useEffect(() => {
    if (opened == null) return
    return client.onStoredChanged(gameId, () => {
      refreshBox()
      rereadPlan().catch(() => undefined)
      reload(() => !dirtyNow.current).catch(() => undefined)
    })
  }, [client, gameId, opened, refreshBox, rereadPlan, reload])
  // A refused lineup sent again, or given up: the game is read once the queue
  // is done with it.
  const stopped = heldGame != null
  useEffect(() => {
    if (!stopped && ownLineup.current != null)
      reload(() => !dirtyNow.current).catch(() => undefined)
  }, [stopped, reload])

  // The dictation model the coach chose in the scoring screen's Settings.
  const [model, setModel] = useState<RosterDictationOptions['model']>()
  useEffect(() => {
    let current = true
    scoringPreferences
      .read(String(props.userId ?? 'local-scorer'))
      .then(value => {
        if (current) setModel(value.dictationModel)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [props.userId])
  const health = useCallback(async () => await client.health(), [client])
  const url = useMemo(() => dictationUrl(client.baseUrl), [client])

  // Leaving with changes not saved asks first. It stays the same function
  // whatever is edited: the browser drops the answer of a guard replaced
  // while its question was open, as a save that cleans the draft would.
  const confirm = useCallback(async (): Promise<boolean> => {
    if (asked.current != null) return await asked.current.answer
    if (!dirtyNow.current) return true
    let settle: Leaving['settle'] = () => undefined
    const question = new Promise<boolean>(resolve => {
      settle = resolve
    })
    asked.current = { answer: question, settle }
    setAsking(true)
    return await question
  }, [])
  const returnTo = useMemo<Route>(
    () => ({ name: 'game', gameId, tab: 'boxScore' }),
    [gameId]
  )
  const exit = useScoringExit(
    gameId,
    unsaved,
    onExit,
    confirm,
    true,
    undefined,
    undefined,
    returnTo
  )
  // Android's Back, over changes not saved, asks as the chevron does; with
  // nothing staged it is the shell's, as for any screen.
  const back = useCallback(() => {
    exit()
    return true
  }, [exit])
  useHardwareBack(unsaved, back)
  const saveAndLeave = (): void => {
    const question = asked.current
    const saving = editor.current?.save()
    setAsking(false)
    const settled = (saved: boolean): void => {
      if (question == null || asked.current !== question) return
      if (saved) setLanded(question)
      else answer(false)
    }
    if (saving == null) settled(false)
    else
      saving.then(settled, () => {
        settled(false)
      })
  }
  // In the commit that draws what was saved: an edit made while it was out
  // is still there, and keeps the screen.
  useLayoutEffect(() => {
    if (landed == null || asked.current !== landed) return
    answer(editorNow.current?.edited !== true)
  }, [landed, answer])

  /**
   * Answers whether what was edited was stored, once every write that holds
   * an edit has been answered. It never rejects: the screen says why one was
   * refused.
   */
  const save = async (
    edited: GameState,
    nextBatter: number | undefined,
    runners: StagedRunner[] | undefined,
    openedOver: GameState
  ): Promise<boolean> => {
    if (opened == null || state == null) return false
    const saving = opened
    setProblem(undefined)
    // Before the game has begun, a plan that holds a position sets the
    // defence his lineup starts in: its first inning's column
    // (`inningDefense`, none while that inning is not planned), saved with
    // the lineup and shown on Defense. A column that leaves nobody pitching
    // is not applied, and the save's notice says so; so does one that
    // changes who plays any position from the Defense tab's, by putting
    // someone else there or by benching its fielder (a blank is the bench).
    // Later innings are the scorekeeper's, at each inning's end.
    // The game may have begun since the editor was drawn from it.
    const first =
      plan != null &&
      planHasPositions(plan, rulesOf(edited).rules) &&
      !begun(edited) &&
      !begun(state.session)
        ? inningDefense(
            plan,
            1,
            edited.liveData.boxscore.teams[saving.side],
            edited.gameData.players,
            rulesOf(edited).rules
          )
        : null
    const noPitcher = first != null && first.P == null
    const applied = first != null && !noPitcher ? first : undefined
    const edits = edited.liveData.boxscore.teams[saving.side].defense
    const overruled =
      applied != null &&
      ALL_POSITIONS.some(
        position => (applied[position] ?? null) !== (edits[position] ?? null)
      )
    const draft = applied == null ? edited : copyState(edited)
    if (applied != null)
      draft.liveData.boxscore.teams[saving.side].defense = applied
    /**
     * The save's notice: the column not applied, or applied over the Defense
     * tab's, and the plan's warnings.
     */
    const notify = (warnings: string): void => {
      const message = noPitcher
        ? warnings === ''
          ? lstrings.coach_plan_saved_no_pitcher
          : sprintf(lstrings.coach_plan_saved_no_pitcher_warnings, warnings)
        : overruled
          ? warnings === ''
            ? lstrings.coach_plan_saved_defense
            : sprintf(lstrings.coach_plan_saved_defense_warnings, warnings)
          : warnings === ''
            ? undefined
            : sprintf(lstrings.coach_plan_saved_warnings, warnings)
      if (message != null) setPlanNotice({ id: Date.now(), message })
    }
    // The plan as saved follows the order being saved with it: a changed
    // plan is saved, and a saved one whose rows bat in another order is
    // saved again with the lineup, so its first row is the leadoff.
    const order = planLineup(draft, saving.side)
    const planned =
      plan != null && (planChanged || planOrderStale(savedPlan, order))
        ? alignPlan(plan, order)
        : undefined
    // One sent only to follow the order holds nothing of the coach's: refused,
    // the saved plan stays in the old order, and the next saved lineup sends
    // it again. So a leave does not wait for its answer.
    const planEdited = planChanged
    const sendPlan = async (): Promise<boolean> => {
      if (planned == null) {
        notify('')
        return true
      }
      const judged = planContext
      // A reread of the plan sent before this save could answer after it
      // with the plan this save replaces: it is dropped.
      planReads.current++
      try {
        const answer = await client.saveGamePlan(gameId, teamId, planned)
        const stored = answer.plan ?? planned
        setSidePlan(answer)
        setSavedPlan(stored)
        // An edit made while the save was out stays to be saved. A Cancel
        // left the plan this save replaced.
        setPlan(shown =>
          shown === plan || shown === savedPlan ? stored : shown
        )
        notify(
          warningSummary(
            planWarnings({
              plan: stored,
              rules: answer.rules,
              gameRules: rulesOf(edited).rules,
              sameDay: answer.sameDay,
              playedInnings: judged?.playedInnings,
              final: judged?.status === 'final'
            })
          ).text
        )
        return true
      } catch {
        setProblem(lstrings.coach_save_failed)
        return !planEdited
      }
    }
    // Only the plan changed, and not the defence it starts: the lineup is
    // not saved with it, unless he is shown a default the game does not hold.
    if (!dirty && !defaultWaiting && applied == null && planned != null)
      return await sendPlan()
    const saveNumber = ++saves.current
    const ownBefore = ownLineup.current
    ownLineup.current = draft
    // When the change was made: the latest change of a side wins.
    const changedAt = new Date().toISOString()
    // A game-only player's corrected name is his account's: renamed first,
    // then the lineup that shows it is saved, both queued behind the
    // screen. The corrections are told against the game the editor was
    // opened over (`mountedOn`).
    const renamed = sendGuestRenames(
      client,
      gameId,
      guestRenames(openedOver, draft),
      [
        ...Object.values((detail ?? saving.game).guestPlayers).flat(),
        ...createdGuests.current
      ],
      undefined,
      { background: true }
    )
    // Made on the plays the screen opened: a reset since refuses it.
    const posted = renamed.then(
      async () =>
        await client.saveLineups(
          gameId,
          {
            ...lineupsBody(
              draft,
              saving.side,
              digest.current,
              nextBatter,
              runners
            ),
            generation: saving.game.generation,
            changedAt
          },
          { background: true }
        )
    )
    queuedSave.current = posted
    live.saving(posted.then(lineups => lineups.digest))
    // Shown at once: the game as saved, and the editor drawn again over it,
    // clean. The server's answer is read in behind it. A refusal puts the
    // game back as it was shown and the change back on the editor, staged,
    // with the server's reason.
    const shownBefore = {
      state,
      mountedOn: mountedOn.current,
      redraw: heldRedraw.current,
      unread: unread.current
    }
    const redraw = (
      next: GameState,
      base?: GameState,
      staged = false
    ): void => {
      // This draw is newer than any put off while the editor held something.
      heldRedraw.current = undefined
      setHeld(last => ({
        draft: next,
        side: saving.side,
        mode: last?.mode ?? 'boxScore',
        ...(last?.scrollOffsets == null
          ? {}
          : { scrollOffsets: last.scrollOffsets }),
        ...(base == null ? {} : { base }),
        ...(staged && nextBatter != null ? { nextBatter } : {}),
        ...(staged && runners != null && runners.length > 0 ? { runners } : {})
      }))
      setRead(value => value + 1)
    }
    mountedOn.current = draft
    unread.current = undefined
    setUndrawn(undefined)
    setState(current =>
      current == null ? current : { ...current, session: draft }
    )
    redraw(draft)
    try {
      const lineups = await posted
      holdLineups(lineups)
      // Written over whatever was known and not drawn before it answered.
      unread.current = undefined
      setUndrawn(undefined)
      // What he edits next starts from this save, not from what he opened.
      if (openedNow.current?.session === saving.session)
        openedGame.current = draft
      heard(lineups, saving.side)
      reload().catch(() => undefined)
      const sent = sendPlan()
      return planEdited ? await sent : true
    } catch (caught) {
      setProblem(
        caught instanceof HttpError
          ? caught.message
          : lstrings.coach_save_failed
      )
      if (openedNow.current !== saving) return false
      // A later save is on screen, and may still land: the server's
      // lineups are read in under it rather than this save's snapshot.
      if (saveNumber !== saves.current) {
        setReopened(value => value + 1)
        return false
      }
      ownLineup.current = ownBefore
      judgeDefault(saving.side)
      mountedOn.current = shownBefore.mountedOn
      setState(shownBefore.state)
      redraw(edited, openedOver, true)
      heldRedraw.current = shownBefore.redraw
      unread.current ??= shownBefore.unread
      setUndrawn(unread.current)
      return false
    }
  }

  /** A player just put on team `id`'s roster joins the rosters this game holds. */
  const holdRosterEntry = (id: string, entry: RosterEntry): void => {
    setOpened(current =>
      current?.game.id !== gameId
        ? current
        : {
            ...current,
            rosters: {
              ...current.rosters,
              [id]: [
                ...(current.rosters[id] ?? []).filter(
                  person => person.userId !== entry.userId
                ),
                entry
              ]
            }
          }
    )
  }

  const team =
    side == null || opened == null
      ? ''
      : side === 'home'
        ? opened.game.homeTeamName
        : opened.game.awayTeamName
  const text = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont
  }
  const noticesToLose = (): number =>
    [problemToLose, replacedToLose, heldToLose, offlineToLose].reduce(
      (sum, toLose) => sum + (toLose.current?.() ?? 0),
      0
    )
  return (
    <View
      testID="Coach game"
      style={{
        flex: 1,
        backgroundColor: theme.backgroundColor,
        paddingTop: insets.top + 8,
        paddingBottom: insets.bottom + EDGE,
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        gap: 8
      }}
    >
      <View
        testID="Coach header"
        // Seven points over the Box Score pill, half the fourteen it had.
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          marginBottom: -1
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={lstrings.common_back}
          hitSlop={8}
          onPress={exit}
          style={{ marginLeft: -8 }}
        >
          <ButtonIcon
            name="chevron_left"
            size={2.5}
            color={theme.primaryTextColor}
          />
        </Pressable>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          style={{
            ...text,
            flex: 1,
            textAlign: 'right',
            fontFamily: theme.boldTextFont,
            fontSize: 20
          }}
        >
          {team}
        </Text>
      </View>
      <EasedMessage message={problem} gapBefore={8} toLose={problemToLose} />
      <Reveal shown={replaced != null} gapBefore={8} toLose={replacedToLose}>
        {replaced != null && (
          <View style={{ padding: 12, gap: 8 }}>
            <Text accessibilityRole="alert" style={text}>
              {replacedBanner(replaced)}
            </Text>
            <Button
              label="Read the game again"
              accessibilityLabel="Read the game again"
              onPress={() => {
                setReplaced(undefined)
                setReopened(value => value + 1)
              }}
            />
          </View>
        )}
      </Reveal>
      <Reveal shown={noticeHeld} gapBefore={8} toLose={heldToLose}>
        {shownHeld.current != null && (
          <HeldGameNotice
            held={shownHeld.current}
            onSheetChange={setHeldSheetDrawn}
            onSettled={arrived => {
              copyPending.current = !arrived
              setReopened(value => value + 1)
            }}
          >
            <Swapped swapKey={shownHeld.current.text}>
              <Text
                accessibilityRole="alert"
                testID="heldGameMessage"
                style={{ ...text, color: theme.dangerColor }}
              >
                {shownHeld.current.text}
              </Text>
            </Swapped>
          </HeldGameNotice>
        )}
      </Reveal>
      <Reveal
        shown={phoneOffline && !noticeHeld}
        gapBefore={8}
        toLose={offlineToLose}
      >
        <Text accessibilityRole="text" testID="coachOffline" style={text}>
          {OFFLINE_BANNER}
        </Text>
      </Reveal>
      {/* The game read again takes the editor away: the three fade into each
          other in one place. */}
      <HeldLayers
        layerKey={
          failed != null
            ? 'failed'
            : opened == null || state == null || side == null
              ? 'loading'
              : `editor:${openings}`
        }
        style={{ flex: 1, minHeight: 0 }}
      >
        {failed != null ? (
          <Text accessibilityRole="alert" style={{ ...text, padding: 16 }}>
            {failed}
          </Text>
        ) : opened == null || state == null || side == null ? (
          <ActivityIndicator
            accessibilityLabel="Loading game"
            color={theme.primaryTextColor}
          />
        ) : (
          <View
            style={{ flex: 1, minHeight: 0 }}
            onLayout={event => {
              // A notice above eases it: kept as it changes the editor.
              const now = event.nativeEvent.layout.height
              setHeight(held =>
                held != null && sameRosterRoom(held, now) ? held : now
              )
            }}
          >
            <ScoringSheetHeight.Provider value={height}>
              <RosterEditor
                handle={holdEditor}
                redraws={read}
                aboveToLose={noticesToLose}
                state={state}
                audience="coach"
                fixedSide={side}
                initialDraft={held}
                onDraftChange={setHeld}
                rosters={opened.rosters}
                guests={[
                  ...Object.values((detail ?? opened.game).guestPlayers).flat(),
                  ...createdGuests.current
                ]}
                unrostered={(detail ?? opened.game).unrostered}
                onRosteredChange={async (side, userId, rostered) => {
                  const posted = client.setRostered(
                    gameId,
                    { side, userId, rostered },
                    { background: true }
                  )
                  const player = opened.rosters[teamId]?.find(
                    row => row.userId === userId
                  )?.gumboId
                  if (player != null) switched.current.add(player)
                  const readBack = async (): Promise<string> => {
                    const lineups = await client.gameLineups(gameId)
                    heard(lineups, side)
                    const held = heldLineups.current
                    const fromServer = !client.answeredFromStore(
                      gameId,
                      'lineups'
                    )
                    // More than his switch changed his team: that is somebody
                    // else's, and his editor is not drawn from it.
                    if (
                      held == null ||
                      sameButSwitched(lineups, held, side, switched.current)
                    )
                      holdLineups(lineups)
                    else if (fromServer) {
                      unread.current = lineups
                      setUndrawn(lineups)
                      if (!lineupDirty.current) reload().catch(() => undefined)
                    }
                    if (!fromServer)
                      throw new Error('The server gave no lineups')
                    switchUnread.current = false
                    return lineups.digest
                  }
                  // Not read, what was heard meanwhile is heard then.
                  live.saving(
                    posted.then(async () => {
                      switchUnread.current = true
                      return await readBack()
                    }),
                    false
                  )
                  const request = ++rosteredRequests.current
                  const unrostered = await posted
                  // He leaves the saved lineup too, as he left the editor's:
                  // switched on again, he is on the bench.
                  if (ownLineup.current != null)
                    ownLineup.current = withOnly(
                      ownLineup.current,
                      side,
                      id => !unrostered[side].includes(id)
                    )
                  // A change made since answers for the game itself: the
                  // editor takes this answer's own player from it.
                  if (request !== rosteredRequests.current) return unrostered
                  setDetail(current => ({
                    ...(current ?? opened.game),
                    unrostered
                  }))
                  setOpened(current =>
                    current == null
                      ? current
                      : { ...current, game: { ...current.game, unrostered } }
                  )
                  return unrostered
                }}
                onEditPlayer={(userId, name, id) => {
                  if (id === teamId)
                    setEditingPlayer({ userId, name, teamId: id })
                }}
                onCreatePlayer={async (id, player) => {
                  const entry = await client.createRosterPlayer(
                    id,
                    rosterPlayerBody(player),
                    { background: true }
                  )
                  holdRosterEntry(id, entry)
                  return entry
                }}
                client={client}
                onAddExistingRosterPlayer={async (id, body, candidate) => {
                  const answer = await client.addExistingRosterPlayer(
                    id,
                    body,
                    {
                      background: true,
                      deviceNames: candidateNames(candidate)
                    }
                  )
                  if ('entry' in answer) holdRosterEntry(id, answer.entry)
                  return answer
                }}
                onAddExistingGuest={async (side, body, candidate) => {
                  const answer = await client.addExistingGuest(
                    gameId,
                    side,
                    body,
                    teamId,
                    { background: true, deviceNames: candidateNames(candidate) }
                  )
                  if ('entry' in answer)
                    createdGuests.current.push(answer.entry)
                  return answer
                }}
                onCreateGuest={async (side, player) => {
                  const entry = await client.createGuestPlayer(
                    gameId,
                    side,
                    rosterPlayerBody(player),
                    teamId,
                    { background: true }
                  )
                  createdGuests.current.push(entry)
                  return entry
                }}
                defaultWaiting={defaultWaiting}
                conflict={live.conflict}
                onDirtyChange={setDirty}
                onStateChange={onEditorState}
                onHeldChange={onEditorHeld}
                renderBoxScore={() => (
                  // No page's end below the pane: its last line keeps the
                  // card margin a page keeps above the tab bar.
                  <ScrollView
                    testID="Coach box score"
                    contentContainerStyle={{
                      paddingBottom: theme.rem(edgeMarginRem(theme, 'phone'))
                    }}
                  >
                    <BoxScore
                      game={detail ?? opened.game}
                      box={box}
                      theme={theme}
                      sideBySide={false}
                      first={side}
                      lineups={battingOrders(
                        state.session,
                        theirsHeld ? ['away', 'home'] : [opened.side],
                        [
                          ...Object.values(opened.rosters).flat(),
                          ...Object.values(
                            (detail ?? opened.game).guestPlayers
                          ).flat()
                        ]
                      )}
                    />
                  </ScrollView>
                )}
                dictate={{
                  health,
                  url,
                  token: client.token,
                  gameId,
                  model,
                  log: state.log,
                  ...props.dictation
                }}
                plan={plan}
                planContext={planContext}
                {...(planRefused
                  ? { planMessage: lstrings.coach_plan_coaches_only }
                  : {})}
                planChanged={planChanged}
                onPlanChange={setPlan}
                onReload={() => {
                  setProblem(undefined)
                  setPlan(savedPlan)
                  live.clear()
                  reload().catch(() => undefined)
                }}
                onSave={save}
              />
            </ScoringSheetHeight.Provider>
          </View>
        )}
      </HeldLayers>
      <HeldSheet>
        {editingPlayer != null && (
          <ScoringSheet
            key={editingPlayer.userId}
            title={`${editingPlayer.name} — Settings`}
            barRoom
            onClose={() => {
              setEditingPlayer(undefined)
            }}
          >
            <PlayerSettingsTab
              client={client}
              userId={String(editingPlayer.userId)}
              teamId={editingPlayer.teamId}
              onSaved={(_hands, entry) => {
                if (entry == null) return
                const id = editingPlayer.teamId
                setOpened(current =>
                  current == null
                    ? current
                    : {
                        ...current,
                        rosters: {
                          ...current.rosters,
                          [id]: current.rosters[id].map(row =>
                            row.userId === entry.userId ? entry : row
                          )
                        }
                      }
                )
              }}
            />
          </ScoringSheet>
        )}
      </HeldSheet>
      <SuccessToast
        notice={planNotice}
        // A phone's stands clear of the editor's footer as it is.
        clear={
          phone
            ? undefined
            : EDGE + rosterFooterSizes(false, false).mic + FOOTER_WORDS
        }
      />
      <UnsavedChangesModal
        visible={asking}
        {...editorQuestion}
        onSave={saveAndLeave}
        onDiscard={() => {
          answer(true)
        }}
        onKeepEditing={() => {
          answer(false)
        }}
      />
    </View>
  )
}
