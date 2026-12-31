import React, {
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import type {
  ExistingPlayerAnswer,
  RosterCandidate,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import type { GamePlan } from '../../common/gamePlan'
import { emptySpotIsOut } from '../../common/gameRules/play'
import { playerAddToldWords } from '../../common/notifications'
import {
  type ExistingRosterPlayer,
  STORED_PLAYER_POSITIONS as STORED_POSITIONS
} from '../../common/playerSettings'
import { rulesOf } from '../../common/scoring/gameRules'
import { pitchThrown } from '../../common/scoring/lineup'
import { withoutReaderNames } from '../../common/scoring/readerNames'
import { gameRosterEntries } from '../../common/scoring/rosterAvailability'
import {
  type ChosenRosterCommand,
  ROSTER_TAB,
  type RosterQuestion,
  type RosterTab,
  type StagedRunner
} from '../../common/scoring/rosterCommands'
import { rosterError } from '../../common/scoring/rules'
import { withNewcomer } from '../../common/scoring/session'
import {
  appearedIn,
  reconcileRoster,
  type ScoringRosterEntry
} from '../../common/scoring/startingSetup'
import {
  EMPTY_SPOT,
  isEmptySpot,
  isSelfPitch,
  setupOf
} from '../../common/scoring/state'
import type { Unrostered } from '../../common/unroster'
import { userIdOfGumbo } from '../../common/userId'
import { ButtonIcon } from '../components/ButtonIcon'
import { FadeLayers, KeptLayer } from '../components/FadeLayers'
import { useHoldVisible } from '../components/Modal'
import { SIZE_EASE } from '../components/presenceMotion'
import { Reveal, type ToLose } from '../components/Reveal'
import { CrossFade, Swapped } from '../components/Swapped'
import { useEasedPill } from '../components/useEased'
import { useEasedNumber } from '../components/useEasedNumber'
import { useMotionPreference } from '../components/useMotionPreference'
import { forgetFound } from '../hooks/useRosterCandidates'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, plural, sprintf } from '../locales/strings'
import type { Insets } from '../platform/insets'
import { useInsets } from '../platform/safeArea'
import { type Theme, useTheme } from '../theme/ThemeContext'
import {
  followedSides,
  heldSides,
  shortPlayerNames,
  withRosterDetails
} from './currentSetup'
import { EasedMessage } from './EasedMessage'
import { EditRosterList } from './EditRosterList'
import { ExistingPlayerSheet } from './ExistingPlayerSheet'
import { GameRosterHeader } from './GameRosterHeader'
import { HelpSheet } from './HelpSheet'
import type { LineupQrResult } from './lineupQrImport'
import { LineupShareSheet } from './LineupShareSheet'
import { addPlaceholderPlayers } from './placeholderPlayers'
import { PlaceholderPlayersSheet } from './PlaceholderPlayersSheet'
import { type PlanContext, PlanTab } from './plan/PlanTab'
import {
  addPlayerDraft,
  addRosteredPlayer,
  draftOfLocalPlayer,
  editLocalPlayerDraft,
  type PlayerDraft
} from './playerDraft'
import {
  type ExistingChoice,
  type ExistingOutcome,
  PlayerEntrySheet
} from './PlayerEntrySheet'
import type { QrScannerProps } from './qrScannerProps'
import type { ChatTurn } from './RosterChat'
import {
  type RosterDictationOptions,
  useRosterDictation
} from './rosterDictation'
import { planLineup, rosterDirty, rosterSavable } from './rosterDirty'
import { RosterFooterBar } from './RosterFooterBar'
import { LeavingCards, RosterLists, type RosterMoves } from './RosterLists'
import { RosterConflictBanner } from './rosterLive'
import { RosterSelector } from './RosterSelector'
import { CONTROL_COLORS } from './scoringControlStyle'
import { copyState } from './scoringMachine'
import { ScoringPlayerCard, scoringPlayerCardText } from './ScoringPlayerCard'
import { editRosterRows, lineupQrOffer } from './scoringRosterEdit'
import { baseIds, battingSide } from './scoringSelectors'
import {
  ScoringError,
  ScoringNoticeBand,
  ScoringSheetHeight
} from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import {
  ALL_POSITIONS,
  positionsFor,
  type ScoringSessionState,
  type ScoringState,
  type Side
} from './scoringTypes'
import { SettledItem, SettledList, SettledWidth } from './SettledList'
import { HeldSheet } from './useHeldSheet'

/**
 * The roster screen's modes: a coach's begins with the game's box score,
 * which is a pill of its own above the tabs, and ends with his game plan.
 */
export type RosterMode = 'boxScore' | RosterTab | 'plan'
/**
 * Who the roster screen is for. A scorekeeper edits either team's roster for
 * the scoring screen, and leaves by Save or Back; a coach edits his own
 * team's, saves without leaving, and leaves by the screen's back chevron.
 * Cancel discards what is staged and stays, for both.
 */
export type RosterAudience = 'scorekeeper' | 'coach'
/** Each tab's label, which is also its accessible name. */
export const ROSTER_MODE_LABELS: Record<RosterMode, string> = {
  boxScore: lstrings.coach_box_score,
  editRoster: lstrings.scoring_roster_tab,
  lineup: 'Lineup',
  defense: 'Defense',
  plan: lstrings.coach_plan_tab
}
/** The modes an audience may be in, in order. */
export const rosterModes = (audience: RosterAudience): RosterMode[] =>
  audience === 'coach'
    ? ['boxScore', 'editRoster', 'lineup', 'defense', 'plan']
    : ['editRoster', 'lineup', 'defense']
/** The tabs the mode slider offers: the box score is its own pill. */
export const rosterPillModes = (audience: RosterAudience): RosterMode[] =>
  rosterModes(audience).filter(mode => mode !== 'boxScore')
/**
 * The bottom bar's sizes: Save Rosters' height, which a crowded Defense tab
 * shrinks, and the round microphone's diameter, twelve points more.
 */
export function rosterFooterSizes(
  dense: boolean,
  defense: boolean
): { save: number; mic: number } {
  const save = dense && defense ? 28 : 36
  return { save, mic: save + 12 }
}
/**
 * How far the bottom bar lowers into the bottom safe area: ten points, or
 * the whole inset when it is smaller, so nothing moves on the web.
 */
export const rosterFooterDrop = (insets: Pick<Insets, 'bottom'>): number =>
  Math.min(10, insets.bottom)
/**
 * The gap between the bar and a sheet's notice band under it: the margin a
 * page's last card keeps above the floating bar on a phone (one rem,
 * `screenBottomFor`), since the strip floats over the sheet's bottom as the
 * bar floats over a page's.
 */
export const rosterBandGap = (theme: Theme): number =>
  theme.rem(edgeMarginRem(theme, 'phone'))
export interface RosterEditorDraft {
  draft: ScoringSessionState
  side: Side
  mode: RosterMode
  scrollOffsets?: Partial<Record<Side, number>>
  nextBatter?: number
  /** Pinch runners staged by dictation, saved with the draft. */
  runners?: StagedRunner[]
  /**
   * The chat's turns as the sheet opens: a substitution said on the scoring
   * screen opens the sheet with it staged and its words shown.
   */
  chat?: ChatTurn[]
  /**
   * What the chat asks as the sheet opens: which player a substitution said
   * on the scoring screen means, when the player said fits two or more.
   */
  question?: RosterQuestion
  /** Named creations from the scoring screen await the roster API here. */
  pending?: ChosenRosterCommand[]
  /**
   * The game the draft was opened over, when it is not the screen's own
   * session: Save Rosters lights when the draft differs from it.
   */
  base?: ScoringSessionState
}
/** What a screen asks about before its editor is left. */
export interface RosterEditorState {
  /** There is something to save or discard. */
  edited: boolean
  /** Why the draft cannot be saved as it stands. */
  problem?: string
  /** A dictated sentence is being worked out. */
  busy: boolean
  /** Why the draft, as it still stands, was not saved the last time. */
  refusal?: string
}
/** Save Rosters, for the question a screen asks before it is left. */
export interface RosterEditorHandle {
  /** Whether it was saved. A refusal is said on the editor. */
  save: () => Promise<boolean>
}
/** What the question about leaving says of Save, over an editor in this state. */
export function rosterQuestion(state: RosterEditorState | undefined): {
  problem?: string
  saveDisabled: boolean
} {
  const blocked =
    state?.problem ??
    (state?.busy === true ? lstrings.dictation_working : undefined)
  // What was refused may be saved the next time.
  return { problem: blocked ?? state?.refusal, saveDisabled: blocked != null }
}
/**
 * What a screen's editor last said of itself (`onStateChange`), for the
 * question asked before it is left. The screen is drawn again for it only
 * while that question is `asked`.
 */
export function useRosterEditorState(asked: boolean): {
  now: React.RefObject<RosterEditorState | undefined>
  onState: (state: RosterEditorState | undefined) => void
  question: ReturnType<typeof rosterQuestion>
} {
  const now = useRef<RosterEditorState>(undefined)
  const asking = useRef(asked)
  asking.current = asked
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const onState = useCallback((state: RosterEditorState | undefined): void => {
    now.current = state
    if (asking.current) redraw()
  }, [])
  return { now, onState, question: rosterQuestion(now.current) }
}
/** The heights under which the Defense tab, and any other, is crowded. */
const CROWDED_DEFENSE = 440
const CROWDED = 330
/**
 * Whether the editor is laid out the same in two heights, so that a box which
 * eases between them need not tell it each one on the way.
 */
export const sameRosterRoom = (one: number, other: number): boolean =>
  [1, CROWDED, CROWDED_DEFENSE].every(least => one < least === other < least)
export function RosterEditor({
  handle,
  state,
  audience = 'scorekeeper',
  fixedSide,
  renderBoxScore,
  dictation,
  dictate,
  dictationAvailable = false,
  practice = false,
  lineupScanner,
  initialDraft,
  defaultSide,
  scorekeeperSide,
  rosters,
  hiddenTeams,
  guests = [],
  defaultWaiting = false,
  redraws = 0,
  aboveToLose,
  conflict = false,
  onDraftChange,
  onDirtyChange,
  onStateChange,
  onHeldChange,
  onEditPlayer,
  unrostered,
  onRosteredChange,
  rosterLoading,
  rosterError: editError,
  onRetryRoster,
  canEditTeams,
  onCreatePlayer,
  onCreateGuest,
  client,
  onAddExistingRosterPlayer,
  onAddExistingGuest,
  onClose,
  onReload,
  bottomInset,
  plan,
  planMessage,
  planContext,
  planChanged = false,
  onPlanChange,
  onSave
}: {
  handle?: React.Ref<RosterEditorHandle>
  /** A coach's state is never read-only, so his game's own players stay editable. */
  state: ScoringState
  audience?: RosterAudience
  /** A coach's team: the screen shows that side alone, with no Away/Home slider. */
  fixedSide?: Side
  /** The Box Score tab's content, offered to a coach. */
  renderBoxScore?: () => ReactNode
  /**
   * Dictation's round control, drawn in the bottom bar's centre, and its
   * chat, drawn above the tabs.
   */
  dictation?: { control: ReactNode; chat: ReactNode }
  /**
   * Dictation's server and the scorer's choices: the screen draws its own
   * round control and chat, and stages what is said on the draft.
   */
  dictate?: RosterDictationOptions
  /**
   * Whether the server dictates. Without a control, the bar shows the
   * microphone's glyph only when it does.
   */
  dictationAvailable?: boolean
  /**
   * A practice game: everybody in it, the players added here too, belongs
   * to this game alone, so each is edited in this sheet, name and hands too.
   */
  practice?: boolean
  /**
   * The camera Share Lineup's scan step uses, and whether it can scan: the
   * platform's own by default (none on the web).
   */
  lineupScanner?: {
    component: React.ComponentType<QrScannerProps>
    supported: boolean
    devBuild?: boolean
  }
  /**
   * A scorekeeper's Back, offered while there is nothing to cancel: the
   * screen closes the sheet.
   */
  onClose?: () => void
  /**
   * The bottom safe-area inset the bar lowers into: the safe area around
   * the editor (the scoring sheet's own, on a scorekeeper's) by default.
   */
  bottomInset?: number
  /**
   * A coach's game plan as it is being edited, which the Plan tab shows
   * over his side's batting order, and what its warnings are judged by.
   * Without them the tab says the plan could not be read.
   */
  plan?: GamePlan
  /** Why the Plan tab holds no plan, in place of saying it failed to load. */
  planMessage?: string
  planContext?: PlanContext
  /** Whether the plan differs from the one saved: Save Rosters lights. */
  planChanged?: boolean
  onPlanChange?: (plan: GamePlan) => void
  /**
   * Cancel, after every staged change is discarded and the draft is `base`
   * again: the screen brings the editor up to the latest copy of the game.
   */
  onReload?: (base: ScoringSessionState) => void
  initialDraft?: RosterEditorDraft
  /**
   * Counts the redraws of the open editor: with a new number it starts over
   * from `initialDraft` where it stands, with nothing staged but what that
   * holds, its sheets closing and its lists easing to their new places.
   */
  redraws?: number
  /** As `Reveal`'s, of what the screen draws over the editor. */
  aboveToLose?: ToLose
  defaultSide?: Side
  /**
   * The one side this scorekeeper keeps score for. His roster row shares that
   * lineup and scans the other. Absent when he keeps score for both teams,
   * or for neither, and the row still offers the choice.
   */
  scorekeeperSide?: Side
  /** Current labels only; roster edits retain the game's saved player details. */
  rosters?: Readonly<Record<string, readonly RosterEntry[]>>
  /**
   * The teams whose players the game names in full for a reader who may no
   * longer read them: the sheet draws their public label.
   */
  hiddenTeams?: readonly string[]
  /**
   * A coach is shown a default lineup the game does not hold, which only
   * saving applies: Save Rosters is lit with no change.
   */
  defaultWaiting?: boolean
  /**
   * Another device changed the lineups under this draft's unsaved changes:
   * the warning shows at the top while the draft stays dirty.
   */
  conflict?: boolean
  onDraftChange?: (draft: RosterEditorDraft) => void
  /** The game's guests: a pool player among them keeps their own name. */
  guests?: readonly RosterEntry[]
  /** Whether the draft differs from the game it was opened over, as it changes. */
  onDirtyChange?: (dirty: boolean) => void
  /** What leaving would ask about, said in the commit that changes it. */
  onStateChange?: (state: RosterEditorState) => void
  /**
   * Whether the editor holds something of the scorer's that a fresh copy of
   * it would lose: a staged change, or one of its sheets open (a player being
   * made, found, edited or shared, or the help). Said in the commit that
   * changes it, before anything else can run.
   */
  onHeldChange?: (held: boolean) => void
  onEditPlayer?: (userId: string, name: string, teamId: string) => void
  unrostered?: Unrostered
  onRosteredChange?: (
    side: Side,
    userId: string,
    rostered: boolean
  ) => Promise<Unrostered>
  rosterLoading?: boolean
  rosterError?: string
  onRetryRoster?: () => void
  canEditTeams?: Readonly<Record<string, boolean>>
  /**
   * Create Player on this team: a real roster player, returned as the roster
   * entry the editor lists. Absent, the sheet reports that it could not add
   * the player.
   */
  onCreatePlayer?: (teamId: string, player: PlayerDraft) => Promise<RosterEntry>
  onCreateGuest?: (side: Side, player: PlayerDraft) => Promise<RosterEntry>
  /** Searches the players Add Existing Player offers; without it the row is off. */
  client?: TeamStationClient
  /**
   * Add to Roster for an existing player, on a team the caller manages.
   * `candidate` is the person as the search found him.
   */
  onAddExistingRosterPlayer?: (
    teamId: string,
    body: ExistingRosterPlayer,
    candidate?: RosterCandidate
  ) => Promise<ExistingPlayerAnswer>
  /** Add as Pool Player: this game only, on this side. */
  onAddExistingGuest?: (
    side: Side,
    body: ExistingRosterPlayer,
    candidate?: RosterCandidate
  ) => Promise<ExistingPlayerAnswer>
  /**
   * Save Rosters, lit when the draft validates and has changed or is
   * `defaultWaiting`. A scorekeeper's screen applies the draft and closes
   * the sheet; a coach's saves it and stays, answering a promise of false,
   * and saying itself why, when it was not saved. One that rejects is
   * refused, and the footer says why until the draft changes. The chat closes
   * as a coach's save is sent, and once a scorekeeper's is saved: over his
   * save refused it stays, to say what was staged.
   * `openedOver` is the game the draft was opened over (`base`), not the one
   * shown behind the sheet since: what the draft changes is told from it.
   */
  onSave: (
    draft: ScoringSessionState,
    nextBatter: number | undefined,
    runners: StagedRunner[] | undefined,
    openedOver: ScoringSessionState
  ) => unknown
}): React.ReactElement {
  const coach = audience === 'coach'
  const theme = useTheme()
  const insets = useInsets()
  // Under a sheet's notice band the inset lies under its strip: the bar
  // lowers into nothing and stands a rem clear of the band, whether or not
  // a notice shows, so no notice ever touches its buttons.
  const noticeBand = useContext(ScoringNoticeBand)
  const footerDrop =
    noticeBand > 0
      ? 0
      : rosterFooterDrop({ bottom: bottomInset ?? insets.bottom })
  const footerGap = noticeBand > 0 ? rosterBandGap(theme) : 0
  const { height, width } = useWindowDimensions()
  const measuredHeight = useContext(ScoringSheetHeight)
  const availableHeight =
    measuredHeight != null && measuredHeight > 0 ? measuredHeight : height
  // Leaving with its sheet, it says nothing more of its draft.
  const visible = useHoldVisible()
  const [draft, setDraft] = useState(() =>
    copyState(initialDraft?.draft ?? state.session)
  )
  const [side, setSide] = useState<Side>(
    fixedSide ?? initialDraft?.side ?? defaultSide ?? battingSide(state.session)
  )
  const sideChosen = useRef(
    fixedSide != null || initialDraft != null || rosterLoading !== true
  )
  useEffect(() => {
    if (sideChosen.current || rosterLoading === true) return
    sideChosen.current = true
    if (defaultSide != null) setSide(defaultSide)
  }, [defaultSide, rosterLoading])
  const modes = rosterModes(audience)
  const pillModes = rosterPillModes(audience)
  // The roster first: who is on the team and how to add somebody, then the
  // lineup. A draft reopened on another tab keeps it.
  const [mode, setMode] = useState<RosterMode>(
    initialDraft != null && modes.includes(initialDraft.mode)
      ? initialDraft.mode
      : 'editRoster'
  )
  const boxScore = mode === 'boxScore'
  const planning = mode === 'plan'
  const [scrollOffsets, setScrollOffsets] = useState(
    initialDraft?.scrollOffsets ?? {}
  )
  const defense = mode === 'defense'
  const dense =
    availableHeight > 0 &&
    availableHeight < (defense ? CROWDED_DEFENSE : CROWDED)
  const crowdable = availableHeight > 0 && availableHeight < CROWDED_DEFENSE
  // On the phones a box that eases its height follows a `Reveal` growing in it
  // a frame late, so there what comes and goes in a crowdable header takes its
  // full height at once, and the header alone eases (`Reveal`'s `resizes`).
  const headerEases = crowdable && Platform.OS !== 'web'
  const HintSwap = headerEases ? CrossFade : Swapped
  const narrowDefense = dense && defense && width < 600
  const inlineValidation = dense && defense && !narrowDefense
  const [helping, setHelping] = useState(false)
  // The phone's plan picker's close while it is open: a tap on the tabs or
  // the bar around the sheet closes it rather than acting.
  const [closePlanPicker, setClosePlanPicker] = useState<() => void>()
  /** The footer's height, eased or not: only the chat's overlay reads it. */
  const footerHeight = useSharedValue(0)
  const [adding, setAdding] = useState(false)
  const [searching, setSearching] = useState(false)
  const [chosen, setChosen] = useState<RosterCandidate>()
  const [sharing, setSharing] = useState(false)
  // The line under the lists after an import, held with the draft and side
  // it describes, so the next change or a switch of team clears it.
  /** The line an existing-player add leaves, until its draft lands. */
  const addedNote = useRef<{ side: Side; text: string } | undefined>(undefined)
  const [importNote, setImportNote] = useState<{
    draft: ScoringSessionState
    side: Side
    text: string
  }>()
  // The add's line names the draft it landed in, so the next change clears
  // it as an import's does.
  useEffect(() => {
    const held = addedNote.current
    if (held == null) return
    addedNote.current = undefined
    setImportNote({ draft, ...held })
  }, [draft])
  const [created, setCreated] = useState<Record<string, RosterEntry[]>>({})
  /** Lists a player added here; practice reads them from the game itself. */
  const listCreated = (teamId: string, entry: RosterEntry): void => {
    if (practice) return
    setCreated(held => ({
      ...held,
      [teamId]: [...(held[teamId] ?? []), entry]
    }))
  }
  // The game-only player whose sheet is open, with the draft it opened on
  // and, if that was his public label, that label: the sheet keeps what
  // it opened on, though his name may be read in full or hidden since.
  const [editingLocal, setEditingLocal] = useState<{
    id: number
    opened: PlayerDraft
    shownAs?: PlayerDraft
  }>()
  // People added here through Add Existing Player, by user id: on the
  // roster or in the game now, though their ids may still be the phone's.
  const [joined, setJoined] = useState<ReadonlySet<string>>(new Set())
  // Pool players added here, whom the game's guests do not list yet.
  const [pooled, setPooled] = useState<
    ReadonlyMap<number, RosterEntry['bats']>
  >(new Map())
  const [nextBatter, setNextBatter] = useState<number | undefined>(
    initialDraft?.nextBatter
  )
  const [runners, setRunners] = useState<StagedRunner[]>(
    initialDraft?.runners ?? []
  )
  // The game as the editor opened: a newer one shown behind the sheet (the
  // scoring screen following another device) leaves the draft clean until
  // the screen opens the editor again over it.
  const [base, setBase] = useState(() => initialDraft?.base ?? state.session)
  const openedOver = base
  const [exclusions, setExclusions] = useState(
    unrostered ?? { away: [], home: [] }
  )
  // The lists as last set, between renders: a second change made while the
  // first is still out builds on the first.
  const exclusionsNow = useRef(exclusions)
  exclusionsNow.current = exclusions
  /** Counts availability changes: only the latest one's answer is whole. */
  const rosterRequests = useRef(0)
  const [rosterProblem, setRosterProblem] = useState<string>()
  /** Why the draft as it stood was not saved, until it changes. */
  const [refused, setRefused] = useState<{
    draft: ScoringSessionState
    nextBatter: number | undefined
    runners: StagedRunner[]
    text: string
  }>()
  /** The sheets this opens go, and what names the players they added. */
  const startOver = (): void => {
    setAdding(false)
    setSearching(false)
    setChosen(undefined)
    setSharing(false)
    setEditingLocal(undefined)
    setHelping(false)
    setImportNote(undefined)
    setRefused(undefined)
    setCreated({})
    setJoined(new Set())
    setPooled(new Map())
  }
  // What a request sent before a redraw, or a Cancel, answers is about a
  // draft that has gone. It is a new object for each new draft.
  const drafts = useRef({ redraws, discards: 0 })
  const [drawn, setDrawn] = useState(redraws)
  /** Unsaved changes have been made to what was last drawn. */
  const strayed = useRef(false)
  if (drawn !== redraws) {
    setDrawn(redraws)
    strayed.current = false
    drafts.current = { ...drafts.current, redraws }
    addedNote.current = undefined
    setDraft(copyState(initialDraft?.draft ?? state.session))
    setBase(initialDraft?.base ?? state.session)
    setNextBatter(initialDraft?.nextBatter)
    setRunners(initialDraft?.runners ?? [])
    if (initialDraft != null) {
      if (modes.includes(initialDraft.mode)) setMode(initialDraft.mode)
      if (fixedSide == null) {
        sideChosen.current = true
        setSide(initialDraft.side)
      }
    }
    // An availability change still out answers for the lists before these.
    setExclusions(unrostered ?? { away: [], home: [] })
    setRosterProblem(undefined)
    startOver()
  }
  useEffect(() => {
    if (unrostered != null) setExclusions(unrostered)
  }, [unrostered])
  const applyAvailability = (
    previous: ScoringSessionState,
    lists: Unrostered
  ): ScoringSessionState => {
    const next = copyState(previous)
    const entries = (of: Side, local: boolean): ScoringRosterEntry[] =>
      gameRosterEntries(next, of, local)
    const roster = (of: Side): readonly ScoringRosterEntry[] =>
      rosters?.[next.gameData.teams[of].id] ?? entries(of, false)
    const setup = reconcileRoster(
      setupOf(next),
      next.gameData.teams,
      { away: roster('away'), home: roster('home') },
      { away: entries('away', true), home: entries('home', true) },
      lists,
      appearedIn(next)
    )
    next.gameData.players = setup.players
    next.liveData.boxscore.teams[side] = setup.sides[side]
    next.meta.tagOrder = setup.tagOrder
    return next
  }
  const toggleRostered = async (
    userId: string,
    rostered: boolean
  ): Promise<void> => {
    if (onRosteredChange == null) return
    setRosterProblem(undefined)
    const gumboId = rosters?.[draft.gameData.teams[side].id]?.find(
      row => row.userId === userId
    )?.gumboId
    const apply = (lists: Unrostered): void => {
      exclusionsNow.current = lists
      setExclusions(lists)
      setDraft(previous => applyAvailability(previous, lists))
      setBase(previous => applyAvailability(previous, lists))
    }
    /** The lists now, with `gumboId` left off (`off`) or put back. */
    const toggled = (lists: Unrostered, off: boolean): Unrostered => {
      if (gumboId == null) return lists
      const others = lists[side].filter(id => id !== gumboId)
      return { ...lists, [side]: off ? [...others, gumboId] : others }
    }
    // Shown at once, as the server will answer; its answer replaces it. A
    // refusal undoes only this change, so one made meanwhile stays.
    const wasOff =
      gumboId != null && exclusionsNow.current[side].includes(gumboId)
    const before = { draft, base, nextBatter, runners }
    if (gumboId != null) apply(toggled(exclusionsNow.current, !rostered))
    if (!rostered) {
      setNextBatter(previous => (previous === gumboId ? undefined : previous))
      setRunners(previous =>
        previous.filter(runner => runner.player !== gumboId)
      )
    }
    const request = ++rosterRequests.current
    const { redraws: under, discards } = drafts.current
    try {
      const answer = await onRosteredChange(side, userId, rostered)
      if (under !== drafts.current.redraws) return
      // A change made since has an answer of its own, which may come first:
      // this one says only where its own player stands.
      if (request === rosterRequests.current) apply(answer)
      else if (gumboId != null)
        apply(toggled(exclusionsNow.current, answer[side].includes(gumboId)))
    } catch (error) {
      if (under !== drafts.current.redraws) return
      if (gumboId != null) {
        apply(toggled(exclusionsNow.current, wasOff))
        if (!wasOff) {
          // Put back where he was: his slot, his position, on base, due up.
          const restore = (
            now: ScoringSessionState,
            was: ScoringSessionState | undefined
          ): ScoringSessionState => {
            if (was == null) return now
            const next = copyState(now)
            const team = next.liveData.boxscore.teams[side]
            const old = was.liveData.boxscore.teams[side]
            const at = old.battingOrder.indexOf(gumboId)
            if (at >= 0 && !team.battingOrder.includes(gumboId))
              team.battingOrder.splice(
                Math.min(at, team.battingOrder.length),
                0,
                gumboId
              )
            for (const position of ALL_POSITIONS)
              if (
                old.defense[position] === gumboId &&
                team.defense[position] == null
              )
                team.defense[position] = gumboId
            return next
          }
          // What a Cancel since has discarded does not come back with him.
          const kept = discards === drafts.current.discards
          setDraft(previous =>
            restore(previous, kept ? before.draft : before.base)
          )
          setBase(previous => restore(previous, before.base))
          if (kept) {
            setNextBatter(previous =>
              previous == null && before.nextBatter === gumboId
                ? gumboId
                : previous
            )
            setRunners(previous => [
              ...previous,
              ...before.runners.filter(
                runner =>
                  runner.player === gumboId &&
                  !previous.some(
                    held => held.player === gumboId || held.base === runner.base
                  )
              )
            ])
          }
        }
      }
      setRosterProblem(
        error instanceof Error
          ? error.message
          : 'Could not change game availability'
      )
    }
  }
  const reported = useMemo<RosterEditorDraft>(
    () => ({
      draft,
      side,
      mode,
      nextBatter,
      scrollOffsets,
      ...(runners.length === 0 ? {} : { runners }),
      ...(openedOver == null ? {} : { base: openedOver })
    }),
    [draft, side, mode, nextBatter, runners, scrollOffsets, openedOver]
  )
  /** What the screen was told in the commit itself, and is not told again. */
  const told = useRef<RosterEditorDraft | undefined>(undefined)
  // Once painted: the screen draws itself and the editor again for it.
  useEffect(() => {
    if (visible && told.current !== reported) onDraftChange?.(reported)
  }, [visible, reported, onDraftChange])
  /** The drafts a drop made, whose lists settle at once. */
  const dropped = useRef(new WeakSet<ScoringSessionState>()).current
  const edit = (
    change: (next: ScoringSessionState) => void,
    isDrop = false
  ): void => {
    setDraft(previous => {
      const next = copyState(previous)
      change(next)
      if (isDrop) dropped.add(next)
      return next
    })
  }
  const team = draft.liveData.boxscore.teams[side]
  // Game-only players belong to this game's setup, including the opponent's
  // placeholders. Their edits use scoring permission, unlike team players.
  const canEditLocal = rosterLoading !== true && state.readOnly !== true
  const canCreateRosterPlayer =
    canEditTeams == null || canEditTeams[draft.gameData.teams[side].id]
  /**
   * Puts an existing player the server took into the draft, with the
   * candidate's short name and hands and the jersey and positions chosen,
   * and says so under the list. A pending add changes nothing.
   */
  const joinExisting =
    (
      candidate: RosterCandidate,
      send: (body: ExistingRosterPlayer) => Promise<ExistingPlayerAnswer>,
      pool: boolean
    ) =>
    async (choice: ExistingChoice): Promise<ExistingOutcome> => {
      const under = drafts.current
      const answer = await send({
        userId: candidate.userId,
        jersey: choice.jersey === '' ? null : choice.jersey,
        positions: STORED_POSITIONS.filter(position =>
          choice.positions.includes(position)
        )
      })
      if ('pendingRequestId' in answer) return 'pending'
      if (under.redraws !== drafts.current.redraws) return 'added'
      const { entry } = answer
      setJoined(held => new Set(held).add(candidate.userId))
      if (client != null)
        forgetFound(client, draft.gameData.teams[side].id, candidate.userId)
      // Somebody on the roster already plays as it holds them, not as typed.
      const held = answer.unchanged === true
      const player: PlayerDraft = {
        firstName: candidate.shortParts.first,
        lastName: candidate.shortParts.last,
        jersey: held ? (entry.jersey ?? '') : choice.jersey,
        bats: candidate.bats ?? 'right',
        throws: candidate.throws,
        positions: held ? [...entry.positions] : choice.positions
      }
      const teamId = draft.gameData.teams[side].id
      if (pool && entry.gumboId != null) {
        const { gumboId } = entry
        setPooled(held => new Map(held).set(gumboId, candidate.bats))
      }
      if (!pool) listCreated(teamId, entry)
      // Asked for before a Cancel: a row on the roster, and not on the draft.
      if (under !== drafts.current) return 'added'
      // Onto the draft as it stands now, not as it was before the request:
      // anything that changed meanwhile stays.
      addedNote.current = {
        side,
        text:
          answer.unchanged === true
            ? `${candidate.shortName} is already on the roster.`
            : answer.noticeId == null
              ? `${candidate.shortName} was added.`
              : `${candidate.shortName} was added. ${playerAddToldWords(answer.told)}`
      }
      edit(next => {
        if (pool) addPlayerDraft(next, side, player, entry.gumboId!)
        else addRosteredPlayer(next, side, entry, player, { local: practice })
      })
      return 'added'
    }
  const addPlaceholders = async (count: number): Promise<void> => {
    if (onCreateGuest == null) throw new Error('Unable to create a guest')
    const next = copyState(draft)
    const under = drafts.current
    try {
      await addPlaceholderPlayers(next, side, count, onCreateGuest)
    } finally {
      // Merge only acknowledged additions, preserving intervening draft edits
      // and successes even when a later request fails.
      const added = next.liveData.boxscore.teams[side].players.filter(
        id => !draft.liveData.boxscore.teams[side].players.includes(id)
      )
      if (under === drafts.current)
        edit(current => {
          for (const id of added) {
            current.gameData.players[id] = next.gameData.players[id]
            const players = current.liveData.boxscore.teams[side].players
            if (!players.includes(id)) players.push(id)
            if (!current.meta.tagOrder.includes(id))
              current.meta.tagOrder.push(id)
          }
        })
    }
  }
  // Everybody already in the game, either side or a guest, by user id: Add
  // Existing Player lists nobody of them.
  const inGame = useMemo(() => {
    const ids = new Set(joined)
    for (const id of Object.keys(draft.gameData.players))
      try {
        ids.add(userIdOfGumbo(Number(id)))
      } catch {
        // Not a gumbo id: nobody a search lists.
      }
    return ids
  }, [draft.gameData.players, joined])
  // The draft as its reader may read it now, for what the sheet draws.
  const readable = useMemo(
    () =>
      hiddenTeams == null || hiddenTeams.length === 0
        ? draft
        : withoutReaderNames(draft, teamId => hiddenTeams.includes(teamId)),
    [draft, hiddenTeams]
  )
  const names = useMemo(
    () =>
      rosters == null
        ? readable.gameData.players
        : withRosterDetails(readable, rosters).gameData.players,
    [readable, rosters]
  )
  const onBase = useMemo(() => baseIds(draft), [draft])
  // The field's cards name each player as the scoring screen's field does.
  const fieldNames = useMemo(
    () => shortPlayerNames(Object.values(names)),
    [names]
  )
  const fieldName = (id: number): string =>
    fieldNames.get(id) ?? names[id].fullName
  // The plan's rows: his side's batting order, each batter by who he is.
  const planBatters = useMemo(() => {
    const players = planLineup(draft, side)
    return team.battingOrder
      .filter(id => draft.gameData.players[id] != null)
      .map((id, at) => ({
        id,
        player: players[at],
        name: names[id].fullName,
        jersey: names[id].jersey
      }))
  }, [draft, side, team.battingOrder, names])
  const place: RosterMoves['place'] = (
    id,
    index,
    { boundary = false, dropped: isDrop } = {}
  ) => {
    if (!team.players.includes(id)) return
    if (!team.battingOrder.includes(id)) {
      // He takes up an empty spot, if there is one.
      const { order } = withNewcomer(
        team.battingOrder,
        id,
        Math.max(0, Math.min(index, team.battingOrder.length))
      )
      edit(next => {
        next.liveData.boxscore.teams[side].battingOrder = order
      }, isDrop)
      return
    }
    edit(next => {
      const order = next.liveData.boxscore.teams[side].battingOrder
      const old = order.indexOf(id)
      if (old >= 0) order.splice(old, 1)
      order.splice(
        Math.max(
          0,
          Math.min(
            index - (boundary && old >= 0 && old < index ? 1 : 0),
            order.length
          )
        ),
        0,
        id
      )
    }, isDrop)
  }
  const remove: RosterMoves['remove'] = (id, isDrop) => {
    edit(next => {
      const list = next.liveData.boxscore.teams[side]
      list.battingOrder = list.battingOrder.filter(player => player !== id)
    }, isDrop)
  }
  /**
   * A batter leaves the game with no substitute: his slot is an out each time
   * it comes up, and his position is empty, for the field to ask for.
   */
  const leaveGame: RosterMoves['leaveGame'] = index => {
    edit(next => {
      const list = next.liveData.boxscore.teams[side]
      const id = list.battingOrder[index]
      list.battingOrder[index] = EMPTY_SPOT
      for (const position of ALL_POSITIONS)
        if (list.defense[position] === id) list.defense[position] = null
    })
  }
  const removeSpot: RosterMoves['removeSpot'] = index => {
    edit(next => {
      next.liveData.boxscore.teams[side].battingOrder.splice(index, 1)
    })
  }
  const emptySpots = emptySpotIsOut(rulesOf(draft).rules)
  // From the first pitch the lineup can't be reordered by insertion or have
  // players removed (no Clear and no X): a player dropped on a row replaces
  // the batter in that slot, and a late arrival can still be added at the end.
  const locked = pitchThrown(state.session)
  /**
   * Puts `id` in slot `index`: a bench player replaces the man there, who
   * goes back to the roster; a man already in the order swaps slots with him.
   */
  const replace: RosterMoves['replace'] = (id, index, isDrop = true) => {
    if (!team.players.includes(id)) return
    edit(next => {
      const order = next.liveData.boxscore.teams[side].battingOrder
      if (index < 0 || index >= order.length) return
      const old = order.indexOf(id)
      if (old >= 0) order[old] = order[index]
      order[index] = id
    }, isDrop)
  }
  /**
   * The first empty spot takes a player who is added, coming in as it goes;
   * else he goes at the order's end.
   */
  const add: RosterMoves['add'] = (id, isDrop) => {
    const empty = team.battingOrder.findIndex(isEmptySpot)
    if (empty >= 0) replace(id, empty, false)
    else
      place(id, team.battingOrder.length, {
        boundary: isDrop,
        dropped: isDrop
      })
  }
  /** Clear: the side bats nobody; every player stays on the roster. */
  const clearLineup = (): void => {
    const cleared = team.battingOrder
    setNextBatter(previous =>
      previous != null && cleared.includes(previous) ? undefined : previous
    )
    edit(next => {
      next.liveData.boxscore.teams[side].battingOrder = []
    })
  }
  /** Clear: every position, the pitcher's too, is empty. */
  const clearDefense = (): void => {
    edit(next => {
      const field = next.liveData.boxscore.teams[side].defense
      for (const position of positionsFor(rulesOf(next).rules))
        field[position] = null
    })
  }
  const moves: RosterMoves = {
    place,
    replace,
    add,
    remove,
    leaveGame,
    removeSpot,
    clearLineup,
    field: (player, position) => {
      if (!team.players.includes(player)) return
      edit(next => {
        const field = next.liveData.boxscore.teams[side].defense
        const from = ALL_POSITIONS.find(p => field[p] === player)
        if (from === position) return
        // A fielder dropped on another position swaps with the man there; a
        // roster card replaces him. A team pitching to itself is nobody to
        // swap with: it plays no position but P.
        const there = field[position] ?? null
        if (from != null) field[from] = isSelfPitch(there) ? null : there
        field[position] = player
      }, true)
    },
    unfield: position => {
      edit(next => {
        next.liveData.boxscore.teams[side].defense[position] = null
      })
    },
    clearDefense
  }
  // It copies the whole game to try the draft on, so once for each draft.
  const validation = useMemo(
    () => rosterError(state.session, setupOf(draft), nextBatter, locked),
    [state.session, draft, nextBatter, locked]
  )
  const dirty = rosterDirty(base, draft, runners, nextBatter)
  // In the commit itself: a game read meanwhile would otherwise find the
  // editor clean and redraw it over the scorer's change.
  useLayoutEffect(() => {
    if (visible) onDirtyChange?.(dirty)
  }, [visible, dirty, onDirtyChange])
  useEffect(() => {
    if (dirty) strayed.current = true
  }, [dirty, redraws])
  const sheetOpen =
    adding ||
    searching ||
    chosen != null ||
    sharing ||
    editingLocal != null ||
    helping
  const holding = dirty || sheetOpen
  // As it stops holding anything, its draft is told in the commit itself, and
  // before `onHeldChange`: a screen that then draws a read it had put off
  // would otherwise get this draft after its own.
  const wasHolding = useRef(holding)
  useLayoutEffect(() => {
    if (visible && wasHolding.current && !holding) {
      told.current = reported
      onDraftChange?.(reported)
    }
    wasHolding.current = holding
  }, [visible, holding, reported, onDraftChange])
  useLayoutEffect(() => {
    if (visible) onHeldChange?.(holding)
  }, [visible, holding, onHeldChange])
  const sizes = rosterFooterSizes(dense, defense)
  // A dictated sentence is staged whole: the draft, its runners and next
  // batter, and the tab, and for a scorekeeper the team, that show it.
  const spoken = useRosterDictation({
    onCreateGuest,
    options: dictate,
    practice,
    game: state.session,
    draft,
    fixedSide,
    runners,
    nextBatter,
    size: sizes.mic,
    chat: initialDraft?.chat,
    question: initialDraft?.question,
    pending: initialDraft?.pending,
    redraws,
    onCreatePlayer:
      onCreatePlayer == null
        ? undefined
        : async (teamId, player) => {
            const under = drafts.current.redraws
            const entry = await onCreatePlayer(teamId, player)
            if (under !== drafts.current.redraws) return entry
            listCreated(teamId, entry)
            return entry
          },
    onStage: staged => {
      setDraft(staged.draft)
      setRunners(staged.runners)
      setNextBatter(staged.nextBatter)
      setMode(ROSTER_TAB[staged.category])
      if (fixedSide == null) {
        sideChosen.current = true
        setSide(staged.side)
      }
    }
  })
  // While a scorekeeper has unsaved changes, each team he has not changed
  // follows the game shown behind the editor, in the draft and in what it is
  // compared with: another device's save for that team shows here, and an
  // edit of it starts from there. Not while a sheet of the editor's or a
  // sentence creating players works from the draft as it stood, nor as the
  // editor leaves with its sheet. A practice game is on this device alone.
  const waits = coach || practice || !visible || sheetOpen || spoken.busy
  const behind = useMemo(
    () =>
      // Clean, it is the screen that draws it over, but for a change just
      // put back by hand: the screen has read the game by then.
      waits || !(dirty || strayed.current)
        ? undefined
        : followedSides(
            draft,
            base,
            state.session,
            heldSides(base, draft, runners, nextBatter)
          ),
    [waits, dirty, draft, base, state.session, runners, nextBatter]
  )
  // Nor while a card is held, whose drop lands on the order he sees, or is on
  // its way back to its place there.
  const cardHeld = useRef(false)
  const [letGo, setLetGo] = useState(0)
  const behindNow = useRef(behind)
  behindNow.current = behind
  const onCardHeld = useCallback((held: boolean): void => {
    cardHeld.current = held
    // With nothing waiting for the card, its release draws nothing again.
    if (!held && behindNow.current != null) setLetGo(count => count + 1)
  }, [])
  // Asked for once what it follows is drawn, so a drop has settled in its
  // place first, and made in the next render, over any edit made meanwhile.
  const [following, setFollowing] = useState(false)
  useEffect(() => {
    if (behind != null && !cardHeld.current) setFollowing(true)
  }, [behind, letGo])
  if (following) {
    setFollowing(false)
    if (behind != null && drawn === redraws && !cardHeld.current) {
      setDraft(behind.draft)
      setBase(behind.base)
      // What the footer says of the draft it still says of this one.
      if (importNote?.draft === draft)
        setImportNote({ ...importNote, draft: behind.draft })
      if (refused?.draft === draft)
        setRefused({ ...refused, draft: behind.draft })
    }
  }
  const shown =
    dictation ??
    (dictate == null || spoken.control == null ? undefined : spoken)
  const text = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: 14
  }
  const teamId = draft.gameData.teams[side].id
  const heldRoster = rosters?.[teamId]
  const createdHere = created[teamId]
  // The team's roster as the editor shows it: what was read, and the players
  // created here since. Scan matches against the same list.
  const teamRoster = useMemo(() => {
    const read = heldRoster ?? []
    return [
      ...read,
      ...(createdHere ?? []).filter(
        entry => !read.some(held => held.userId === entry.userId)
      )
    ]
  }, [heldRoster, createdHere])
  const rosterRows = useMemo(
    () => editRosterRows(teamRoster, readable, side),
    [teamRoster, readable, side]
  )
  // A scan can answer after its sheet was closed, and the draft it was read
  // into cancelled or drawn again.
  const scannedInto = drafts.current
  const imported = (result: LineupQrResult): void => {
    if (scannedInto !== drafts.current) return
    const count = result.added.length + result.reused.length
    setDraft(result.draft)
    // As Cancel does: a chosen next batter or a staged runner may name a
    // player the import benched; the scorer chooses again on the new lineup.
    setNextBatter(undefined)
    setRunners([])
    setMode('lineup')
    setSharing(false)
    setImportNote({
      draft: result.draft,
      side,
      text:
        plural(
          count,
          lstrings.lineupQr_imported_one,
          lstrings.lineupQr_imported_other
        ) +
        (result.benched.length === 0
          ? ''
          : ' · ' + sprintf(lstrings.lineupQr_benched, result.benched.length))
    })
  }
  const note =
    importNote?.draft === draft && importNote.side === side
      ? importNote.text
      : undefined
  const refusal =
    refused?.draft === draft &&
    refused.nextBatter === nextBatter &&
    refused.runners === runners
      ? refused.text
      : undefined
  const problem = validation ?? refusal
  const edited = dirty || planChanged
  const { busy, working } = spoken
  useLayoutEffect(() => {
    onStateChange?.({ edited, problem: validation, busy: working, refusal })
  }, [edited, validation, working, refusal, onStateChange])
  const savable =
    !busy && rosterSavable(dirty, defaultWaiting, validation, planChanged)
  const cancel = (): void => {
    drafts.current = {
      ...drafts.current,
      discards: drafts.current.discards + 1
    }
    setDraft(copyState(base))
    setNextBatter(undefined)
    setRunners([])
    startOver()
    spoken.discard(lstrings.dictation_changes_discarded)
    onReload?.(base)
  }
  const save = async (): Promise<boolean> => {
    if (!savable) return false
    setRefused(undefined)
    const under = drafts.current.redraws
    try {
      const saving = onSave(
        draft,
        nextBatter,
        runners.length === 0 ? undefined : runners,
        openedOver
      )
      // A coach's is shown as saved at once.
      if (coach || !(saving instanceof Promise)) spoken.clear()
      const saved = await saving
      if (!coach && saving instanceof Promise) spoken.clear()
      return saved !== false
    } catch (error) {
      const text = error instanceof Error ? error.message : ''
      if (text !== '' && under === drafts.current.redraws)
        setRefused({ draft, nextBatter, runners, text })
      return false
    }
  }
  useImperativeHandle(handle, () => ({ save }))
  // The window's own size: what it changes does not ease.
  const frame = `${width}x${height}:${availableHeight}`
  const gap = dense && defense ? 2 : dense ? 4 : 8
  /** The game's positions: the field's cards and what the entry sheets offer. */
  const fielding = positionsFor(rulesOf(state.session).rules)
  const footerSpace = dense && defense ? 2 : 6
  const easedGap = useEasedNumber(gap, frame)
  const spaced = useAnimatedStyle(() => ({ gap: easedGap.value }))
  const headerInset = dense && defense ? -6 : 0
  // Beside each other or one over the other, which moves and narrows them.
  const arrangement = dense ? 'row' : 'column'
  const topHeight = dense ? (defense ? 28 : 48) : height < 500 ? 113 : 230
  const headerBox = useRef<React.ComponentRef<typeof View>>(null)
  const headerTop = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const hintBox = useRef<React.ComponentRef<typeof View>>(null)
  const { crossing, stood, scrolled } = useCrossing(topHeight, headerTop)
  const inset = useEasedInset(headerInset, frame, {
    view: headerTop,
    going: hintBox,
    height: topHeight,
    stood,
    was: scrolled
  })
  const onDefense = useRef(defense)
  onDefense.current = defense
  const bannerToLose = useRef<ToLose>(null)
  const problemToLose = useRef<ToLose>(null)
  const noteToLose = useRef<ToLose>(null)
  const inlineToLose = useRef<ToLose>(null)
  const barToLose = useRef<ToLose>(null)
  // How much taller what is under the header will be once the header, the
  // gaps, the conflict's banner and the footer stand at this tab's sizes, the
  // footer's messages and the notices over the editor come or gone: the field
  // is drawn for that height from its first frame, not for each on the way.
  const roomToCome = (): number | undefined => {
    // The field of the tab just left keeps its look as it fades.
    if (!onDefense.current) return undefined
    const heightOf = (view: unknown): number =>
      (view as HTMLElement | null)?.getBoundingClientRect?.().height ?? 0
    return [
      bannerToLose,
      problemToLose,
      noteToLose,
      inlineToLose,
      barToLose
    ].reduce(
      (sum, toLose) => sum + (toLose.current?.() ?? 0),
      heightOf(headerBox.current) -
        Math.min(heightOf(headerTop.current), topHeight) +
        2 * (easedGap.value - gap) +
        (aboveToLose?.() ?? 0)
    )
  }
  const hint =
    mode === 'editRoster' ? 'roster' : mode === 'lineup' ? mode : null
  const lastHint = useRef(hint)
  if (hint != null) lastHint.current = hint
  const choosing = state.phase === 'awaitingBatter' && !boxScore && !planning
  const planShown = plan != null && planContext != null
  return (
    <Animated.View
      pointerEvents={spoken.busy ? 'none' : undefined}
      style={[{ flex: 1, minHeight: 0 }, spaced]}
    >
      <Reveal shown={conflict && dirty} gapAfter={gap} toLose={bannerToLose}>
        <RosterConflictBanner />
      </Reveal>
      {/* A crowded tab's header is shorter than another's, which this
          eases: on the phones only where a tab can be crowded. */}
      <View
        ref={headerBox}
        // A browser's header is drawn past its box until the change is over
        // (`useCrossing`). The box cuts it only while its height eases, so
        // what is around it goes on cutting it, at the same edge.
        style={
          crossing && Platform.OS === 'web' ? { overflow: 'hidden' } : undefined
        }
      >
        <Reveal resizes={crowdable}>
          <ScrolledHeight height={topHeight} stood={stood} frame={frame}>
            <ScrollView
              ref={headerTop}
              testID="Roster editor top"
              // Browser chrome can leave much less room than the screen height.
              // Instructions remain reachable by scrolling this compact header.
              // A scroll bar that takes room would come and go as the header's
              // height eases, and move what is in it each time.
              showsVerticalScrollIndicator={Platform.OS !== 'web'}
              style={{
                // One that is scrolled fills the box whose height eases.
                flexGrow: stood == null ? 0 : 1,
                maxHeight: stood == null ? topHeight : undefined,
                // What moves into a shorter header is cut by the box around it,
                // whose height eases, and not at the new height at once. Not
                // one that is scrolled: a browser draws it from its top while
                // its overflow is visible.
                overflow: crossing && stood == null ? 'visible' : undefined
              }}
              keyboardShouldPersistTaps="handled"
            >
              <Animated.View
                ref={inset.box}
                style={[{ marginTop: headerInset }, inset.style]}
              >
                {/* What a crowded tab, or a hint, moves in the header eases. */}
                <SettledList>
                  <View
                    style={{ flexDirection: dense ? 'row' : 'column', gap: 4 }}
                  >
                    {fixedSide == null && (
                      <SettledItem
                        style={{ flex: dense ? 1 : undefined, minWidth: 0 }}
                      >
                        <SettledWidth arrangement={arrangement}>
                          <RosterSelector
                            labels={[
                              draft.gameData.teams.away.name,
                              draft.gameData.teams.home.name
                            ]}
                            captions={['Away', 'Home']}
                            captioned={!dense}
                            compact={height < 500}
                            accessibilityLabels={['Away Team', 'Home Team']}
                            value={side === 'away' ? 0 : 1}
                            onChange={index => {
                              sideChosen.current = true
                              setSide(index === 0 ? 'away' : 'home')
                              setImportNote(undefined)
                            }}
                          />
                        </SettledWidth>
                      </SettledItem>
                    )}
                    <SettledItem
                      style={{ flex: dense ? 1 : undefined, minWidth: 0 }}
                    >
                      <SettledWidth arrangement={arrangement}>
                        {modes.includes('boxScore') && (
                          <BoxScorePill
                            selected={boxScore}
                            compact={narrowDefense}
                            onPress={() => {
                              setMode('boxScore')
                            }}
                          />
                        )}
                        <RosterSelector
                          fitContent
                          filled={narrowDefense}
                          labels={pillModes.map(
                            each => ROSTER_MODE_LABELS[each]
                          )}
                          // On the box score no tab is chosen.
                          value={pillModes.indexOf(mode)}
                          onChange={index => {
                            setMode(pillModes[index])
                          }}
                        />
                      </SettledWidth>
                    </SettledItem>
                  </View>
                  {/* Defense has a Help button on its field instead, and Plan one above
            its sheet. */}
                  <SettledItem>
                    <View ref={hintBox}>
                      <Reveal
                        shown={hint != null}
                        still={headerEases}
                        style={{ paddingTop: 4 }}
                      >
                        <HintSwap swapKey={lastHint.current ?? ''}>
                          {lastHint.current === 'roster' ? (
                            <GameRosterHeader information={coach} />
                          ) : (
                            <Text style={text}>
                              Tap to add to lineup. Hold briefly, then drag to
                              reorder.
                            </Text>
                          )}
                        </HintSwap>
                      </Reveal>
                    </View>
                  </SettledItem>
                  {/* Its gap is its own, so none is left with nobody to choose. */}
                  <SettledItem testID="Roster next batter">
                    <Reveal
                      shown={choosing}
                      still={headerEases}
                      style={{ paddingTop: 4 }}
                    >
                      <NextBatter
                        order={
                          draft.liveData.boxscore.teams[battingSide(draft)]
                            .battingOrder
                        }
                        onBase={onBase}
                        names={names}
                        chosen={nextBatter}
                        onChoose={setNextBatter}
                      />
                    </Reveal>
                  </SettledItem>
                </SettledList>
              </Animated.View>
            </ScrollView>
          </ScrolledHeight>
        </Reveal>
      </View>
      {/* One box for every tab: with a new tab or team the old contents fade
          out as the new fade in over the same place. */}
      <View
        testID="Roster content"
        style={{
          flex: 1,
          minHeight: 0,
          zIndex: planning && closePlanPicker != null ? 2 : undefined
        }}
      >
        <KeptLayer shown={mode === 'editRoster'} testID="Roster pane">
          <FadeLayers layerKey={side} style={{ flex: 1 }}>
            <EditRosterList
              key={side}
              visible={mode === 'editRoster'}
              initialScrollOffset={scrollOffsets[side]}
              onScrollOffset={offset => {
                setScrollOffsets(held =>
                  held[side] === offset ? held : { ...held, [side]: offset }
                )
              }}
              rows={rosterRows}
              loading={rosterLoading}
              error={rosterProblem ?? editError}
              unrostered={exclusions[side]}
              onRosteredChange={
                coach && onRosteredChange != null
                  ? (userId, rostered) => {
                      toggleRostered(userId, rostered).catch(() => undefined)
                    }
                  : undefined
              }
              onRetry={onRetryRoster}
              adding={
                state.readOnly === true || rosterLoading === true
                  ? 'disabled'
                  : 'enabled'
              }
              onCreatePlayer={() => {
                setAdding(true)
              }}
              {...(client == null || onAddExistingGuest == null
                ? {}
                : {
                    onAddExisting: () => {
                      // Nobody pressed as the sheet last left.
                      setChosen(undefined)
                      setSearching(true)
                    }
                  })}
              {...(coach
                ? {}
                : {
                    lineupOffer: lineupQrOffer(scorekeeperSide, side),
                    onShareLineup: () => {
                      setSharing(true)
                    }
                  })}
              onEditLocal={
                canEditLocal
                  ? id => {
                      const opened = draftOfLocalPlayer(
                        readable.gameData.players[id]
                      )
                      setEditingLocal({
                        id,
                        opened,
                        // Drawn by his public label: left so, his name stays his.
                        ...(readable.gameData.players[id] ===
                        draft.gameData.players[id]
                          ? {}
                          : { shownAs: opened })
                      })
                    }
                  : undefined
              }
              onEdit={
                onEditPlayer == null ||
                (canEditTeams != null &&
                  !canEditTeams[draft.gameData.teams[side].id]) ||
                rosterLoading === true
                  ? undefined
                  : (userId, name) => {
                      onEditPlayer(userId, name, draft.gameData.teams[side].id)
                    }
              }
            />
          </FadeLayers>
        </KeptLayer>
        <FadeLayers
          layerKey={
            mode === 'editRoster'
              ? null
              : `${side}:${mode}:${planning && !planShown ? 'none' : ''}`
          }
          layerTestID="Roster pane"
          style={{ flex: 1 }}
        >
          {boxScore ? (
            <View testID="Roster box score" style={{ flex: 1, minHeight: 0 }}>
              {renderBoxScore?.()}
            </View>
          ) : planning ? (
            plan == null || planContext == null ? (
              <ScoringError
                message={planMessage ?? lstrings.coach_plan_load_failed}
              />
            ) : (
              <PlanTab
                plan={plan}
                batters={planBatters}
                context={planContext}
                onChange={next => {
                  onPlanChange?.(next)
                }}
                onDrop={(player, index, edge) => {
                  // The plan has no row for an empty spot.
                  const slot = team.battingOrder.indexOf(planBatters[index]?.id)
                  const at = slot < 0 ? index : slot
                  if (locked) replace(player, at)
                  else
                    place(player, at + (edge === 'after' ? 1 : 0), {
                      boundary: true,
                      dropped: true
                    })
                }}
                onReorder={(id, delta) => {
                  // Past any empty spots, which the plan does not show.
                  const batters = planBatters.map(batter => batter.id)
                  const to = batters.at(
                    Math.max(
                      0,
                      Math.min(batters.length - 1, batters.indexOf(id) + delta)
                    )
                  )
                  if (to != null) place(id, team.battingOrder.indexOf(to))
                }}
                locked={locked}
                redraws={redraws}
                onPicker={close => {
                  setClosePlanPicker(() => close)
                }}
              />
            )
          ) : mode === 'editRoster' ? null : (
            <RosterLists
              defense={defense}
              team={team}
              names={names}
              fieldName={fieldName}
              locked={locked}
              dense={dense}
              compact={height < 500}
              roomToCome={roomToCome}
              atOnce={dropped.has(draft)}
              moves={moves}
              emptySpots={emptySpots}
              batting={side === battingSide(draft)}
              positions={fielding}
              onHelp={() => {
                setHelping(true)
              }}
              onBusyChange={onCardHeld}
            />
          )}
        </FadeLayers>
      </View>
      {planning && closePlanPicker != null && (
        <Pressable
          testID="Plan picker screen backdrop"
          accessibilityLabel={lstrings.plan_close_picker}
          onPress={closePlanPicker}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 1
          }}
        />
      )}
      <HeldSheet>
        {searching && client != null && onAddExistingGuest != null && (
          <ExistingPlayerSheet
            client={client}
            teamId={draft.gameData.teams[side].id}
            gameId={draft.gamePk}
            excluded={inGame}
            onChoose={setChosen}
            onClose={() => {
              setSearching(false)
            }}
          >
            {chosen != null && (
              <PlayerEntrySheet
                key={chosen.userId}
                existing={{
                  candidate: chosen,
                  ...(canCreateRosterPlayer && onAddExistingRosterPlayer != null
                    ? {
                        onAddToRoster: joinExisting(
                          chosen,
                          async body =>
                            await onAddExistingRosterPlayer(
                              draft.gameData.teams[side].id,
                              body,
                              chosen
                            ),
                          false
                        )
                      }
                    : {}),
                  onAddAsPool: joinExisting(
                    chosen,
                    async body => await onAddExistingGuest(side, body, chosen),
                    true
                  )
                }}
                onAddPlaceholders={addPlaceholders}
                offeredPositions={fielding}
                onCancel={() => {
                  setChosen(undefined)
                }}
                onClose={() => {
                  setChosen(undefined)
                  setSearching(false)
                }}
              />
            )}
          </ExistingPlayerSheet>
        )}
      </HeldSheet>
      <HeldSheet>
        {!adding ? null : !canCreateRosterPlayer ? (
          <PlaceholderPlayersSheet
            key="placeholders"
            onClose={() => {
              setAdding(false)
            }}
            onAdd={addPlaceholders}
          />
        ) : (
          <PlayerEntrySheet
            key="player"
            onClose={() => {
              setAdding(false)
            }}
            onAddPlaceholders={addPlaceholders}
            offeredPositions={fielding}
            onAdd={async player => {
              if (onCreatePlayer == null) {
                throw new Error('Unable to create the player.')
              }
              const teamId = draft.gameData.teams[side].id
              const under = drafts.current
              const entry = await onCreatePlayer(teamId, player)
              if (under.redraws !== drafts.current.redraws) return
              listCreated(teamId, entry)
              // Cancelled since: on the roster, and not on the draft.
              if (under !== drafts.current) return
              edit(next => {
                addRosteredPlayer(next, side, entry, player, {
                  local: practice
                })
              })
            }}
          />
        )}
      </HeldSheet>
      <HeldSheet>
        {editingLocal != null && state.readOnly !== true && (
          <PlayerEntrySheet
            key={`edit:${side}:${editingLocal.id}`}
            ownIdentity={
              !practice &&
              (pooled.has(editingLocal.id) ||
                guests.some(
                  guest =>
                    guest.pool === true && guest.gumboId === editingLocal.id
                ))
            }
            ownBats={
              pooled.get(editingLocal.id) ??
              guests.find(guest => guest.gumboId === editingLocal.id)?.bats ??
              null
            }
            initialDraft={editingLocal.opened}
            offeredPositions={fielding}
            onClose={() => {
              setEditingLocal(undefined)
            }}
            onAdd={player => {
              const { id, shownAs } = editingLocal
              edit(next => {
                editLocalPlayerDraft(next, side, id, player, shownAs)
              })
            }}
          />
        )}
      </HeldSheet>
      <HeldSheet>
        {sharing && (
          <LineupShareSheet
            side={side}
            offer={lineupQrOffer(scorekeeperSide, side)}
            draft={draft}
            game={state.session}
            nextBatter={nextBatter}
            roster={teamRoster}
            rosterLoading={rosterLoading}
            rosterError={editError}
            {...(lineupScanner == null
              ? {}
              : {
                  scanner: lineupScanner.component,
                  scannerSupported: lineupScanner.supported,
                  devBuild: lineupScanner.devBuild
                })}
            {...(onCreateGuest == null ? {} : { onCreateGuest })}
            onImport={imported}
            onClose={() => {
              setSharing(false)
            }}
          />
        )}
      </HeldSheet>
      <HeldSheet>
        {helping && (
          <HelpSheet
            text={lstrings.roster_defense_help}
            onClose={() => {
              setHelping(false)
            }}
          />
        )}
      </HeldSheet>
      <View
        testID="Roster footer"
        onLayout={event => {
          footerHeight.value = event.nativeEvent.layout.height
        }}
        style={{ gap: footerSpace }}
      >
        <EasedMessage
          message={inlineValidation ? undefined : problem}
          gapAfter={footerSpace}
          toLose={problemToLose}
        />
        <EasedMessage
          message={note}
          gapAfter={footerSpace}
          toLose={noteToLose}
          draw={words => (
            <Text
              accessibilityRole="text"
              numberOfLines={1}
              style={{
                color: theme.successColor,
                fontFamily: theme.regularTextFont,
                fontSize: 13
              }}
            >
              {words}
            </Text>
          )}
        />
        {/* A crowded Defense tab's problem, on one line of its own: the bar
            has no room for it beside two buttons and the microphone. */}
        <EasedMessage
          message={inlineValidation ? problem : undefined}
          gapAfter={footerSpace}
          toLose={inlineToLose}
          draw={words => (
            <Text
              testID="Roster footer problem"
              accessibilityRole="alert"
              accessibilityLabel={words}
              numberOfLines={1}
              ellipsizeMode="tail"
              style={{ color: theme.dangerColor, fontSize: 11 }}
            >
              {words}
            </Text>
          )}
        />
        <RosterFooterBar
          edited={edited}
          coach={coach}
          savable={savable}
          sizes={sizes}
          frame={frame}
          dictates={dictate != null || dictation != null || dictationAvailable}
          mic={
            shown != null ? (
              <View
                testID="Roster mic"
                style={{
                  width: sizes.mic,
                  height: sizes.mic,
                  borderRadius: sizes.mic / 2,
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {shown.control}
              </View>
            ) : dictationAvailable ? (
              <RosterMicGlyph size={sizes.mic} />
            ) : undefined
          }
          toLose={barToLose}
          drop={footerDrop}
          gap={footerGap}
          onBack={onClose}
          onCancel={cancel}
          onSave={() => {
            save().catch(() => undefined)
          }}
        />
      </View>
      <ChatOverlay footer={footerHeight} gap={gap}>
        {shown?.chat}
      </ChatOverlay>
    </Animated.View>
  )
}

/**
 * The dictation chat's place, over the top of the screen rather than pushing
 * it down, and never over the footer, whose height it follows as that eases.
 * It is always there, so that only the chat itself comes and goes.
 */
function ChatOverlay({
  footer,
  gap,
  children
}: {
  footer: SharedValue<number>
  gap: number
  children: ReactNode
}): React.ReactElement {
  const above = useAnimatedStyle(() => ({ bottom: footer.value + gap }))
  return (
    <Animated.View
      testID="Roster chat overlay"
      pointerEvents="box-none"
      style={[
        { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
        above
      ]}
    >
      {children}
    </Animated.View>
  )
}

/**
 * Eases a margin over what is laid out at its new one at once: it is drawn
 * from its old place, in the same frame, and moves to its new one. So does
 * what is scrolled back because the new contents of its scroller are shorter:
 * `was` is where that stood as its `height` began to change from the one it
 * `stood` at. In a scroller that gets shorter it is all scrolled back at once,
 * what its contents lose as `going` shrinks included: a browser would scroll
 * that back later, against the way the margin moves.
 */
function useEasedInset(
  value: number,
  frame: string,
  scroller: {
    view: React.RefObject<unknown>
    going: React.RefObject<unknown>
    height: number
    stood?: number
    was?: number
  }
): {
  box: React.RefObject<React.ComponentRef<typeof View> | null>
  style: ReturnType<typeof useAnimatedStyle>
} {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const eased = useEasedNumber(value, frame)
  const reduced = useMotionPreference(true)
  const motion = useRef(reduced)
  motion.current = reduced
  /** How far what was scrolled back is still drawn from its new place. */
  const back = useSharedValue(0)
  // In a browser the style reads the new margin here, given in the same
  // commit as `back`: what `back` is given is drawn at once, by a style that
  // still holds the last render's margin.
  const stands = useSharedValue(value)
  const { view, going, height, stood, was } = scroller
  useLayoutEffect(() => {
    const node = view.current as HTMLElement | null
    if (was == null || node == null || motion.current) return
    if (stood != null && stood > height) {
      const tall = (of: unknown): number =>
        (of as HTMLElement | null)?.offsetHeight ?? 0
      const end = tall(box.current) + value - tall(going.current) - height
      if (node.scrollTop > end) node.scrollTop = Math.max(0, end)
    }
    const now = node.scrollTop
    if (now < was) back.value += now - was
  }, [back, view, going, height, stood, was, value])
  useLayoutEffect(() => {
    // On the web, what Reanimated is given now it draws in its next frame.
    const node = box.current as unknown as HTMLElement | null
    if (Platform.OS === 'web') stands.value = value
    if (Platform.OS === 'web' && node != null)
      node.style.transform = `translateY(${eased.value - value + back.value}px)`
    if (back.value !== 0) back.value = withTiming(0, INSET)
  }, [eased, value, back, stands, height, was])
  const web = Platform.OS === 'web'
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: eased.value - (web ? stands.value : value) + back.value }
    ]
  }))
  return { box, style }
}

/** As `useEasedNumber` eases, beside which it moves. */
const INSET = {
  duration: 220,
  easing: SIZE_EASE,
  reduceMotion: ReduceMotion.Never
}

/** How long the header's height and what is in it take to move. */
const CROSSING_MS = 260

/**
 * Around a scroller that is scrolled as its height changes, in a browser: its
 * height eases from the one it `stood` at, beside its contents, so that the
 * browser finds nothing to scroll back on the way. Else it is as tall as what
 * is in it.
 */
function ScrolledHeight({
  height,
  stood,
  frame,
  children
}: {
  height: number
  stood?: number
  frame: string
  children: React.ReactNode
}): React.ReactNode {
  const box = useRef<React.ComponentRef<typeof View>>(null)
  const eased = useEasedNumber(height, frame)
  const eases = stood != null
  const shrinks = eases && stood > height
  const at = useSharedValue<'own' | 'most' | 'whole'>('own')
  // Before the box around it reads its height (`Reveal`), in this commit:
  // what Reanimated is given now it draws in its next frame.
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return
    // Contents that are shorter at once would cut what is still on its way.
    at.value = shrinks ? 'whole' : eases ? 'most' : 'own'
    const node = box.current as unknown as HTMLElement | null
    if (node == null) return
    node.style.maxHeight = eases ? `${eased.value}px` : 'none'
    node.style.minHeight = shrinks ? `${eased.value}px` : '0px'
  }, [at, eased, eases, shrinks, height])
  const style = useAnimatedStyle(() => ({
    maxHeight: at.value === 'own' ? 'none' : eased.value,
    minHeight: at.value === 'whole' ? eased.value : 0
  }))
  if (Platform.OS !== 'web') return children
  return (
    <Animated.View
      ref={box}
      // As it stood, from the commit itself: a layout asked for before the
      // effect above would let the browser scroll the contents back.
      style={[style, eases && { maxHeight: stood }]}
    >
      {children}
    </Animated.View>
  )
}

/**
 * Whether the header's height has changed so lately that the change is still
 * drawn, and, where a browser had the header scrolled as it began to change,
 * the height it `stood` at and how far it was `scrolled`.
 */
function useCrossing(
  height: number,
  header: React.RefObject<unknown>
): { crossing: boolean; stood?: number; scrolled?: number } {
  const [state, set] = useState<{
    last: number
    crossing: boolean
    stood?: number
    scrolled?: number
  }>({ last: height, crossing: false })
  const { last, crossing } = state
  if (last !== height) {
    const top =
      Platform.OS === 'web'
        ? ((header.current as HTMLElement | null)?.scrollTop ?? 0)
        : 0
    const scrolled = top > 0 ? top : undefined
    set({
      last: height,
      crossing: true,
      stood: scrolled == null ? undefined : last,
      scrolled
    })
  }
  useEffect(() => {
    if (!crossing) return
    const timer = setTimeout(() => {
      set({ last: height, crossing: false })
    }, CROSSING_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [crossing, height])
  return state
}

/**
 * The coach's Box Score: a pill of its own on the row above the tabs,
 * styled as one of their segments, and lit while the box score is shown.
 */
function BoxScorePill({
  selected,
  compact,
  onPress
}: {
  selected: boolean
  compact: boolean
  onPress: () => void
}): React.ReactElement {
  const theme = useTheme()
  const window = useWindowDimensions()
  const height = useEasedNumber(
    compact ? 40 : 36,
    `${window.width}x${window.height}`
  )
  const shell = useAnimatedStyle(() => ({
    minHeight: height.value,
    // Clears the pill's rounded ends (docs/ui-rules.md). Each side by its own
    // name: a browser drops an animated `paddingHorizontal`.
    paddingLeft: height.value / 2,
    paddingRight: height.value / 2
  }))
  const { fill, label } = useEasedPill(
    selected,
    [theme.scoringSelectorIdle, theme.scoringMenuActiveBackground],
    [theme.primaryTextColor, theme.scoringMenuActiveText]
  )
  return (
    // Straight under the screen's header, whose gap above it is seven
    // points: half the fourteen it had.
    <View style={{ alignSelf: 'center' }}>
      <Pressable
        testID="Box Score pill"
        accessibilityRole="tab"
        accessibilityLabel={lstrings.coach_box_score}
        accessibilityState={{ selected }}
        aria-selected={selected}
        hitSlop={{ top: 6, bottom: 6 }}
        onPress={onPress}
      >
        <Animated.View
          testID="Box Score pill fill"
          style={[
            {
              justifyContent: 'center',
              alignItems: 'center',
              borderRadius: theme.radiusPill,
              borderWidth: theme.scoringSheet === true ? 1 : 0,
              borderColor: theme.scoringSurface.badges.green.border,
              shadowColor: theme.buttonShadowColor,
              shadowOpacity: 1,
              shadowRadius: 8,
              shadowOffset: { width: 0, height: 3 },
              elevation: 3
            },
            shell,
            fill
          ]}
        >
          <Animated.Text
            selectable={false}
            numberOfLines={1}
            style={[{ fontFamily: theme.semiBoldTextFont }, label]}
          >
            {lstrings.coach_box_score}
          </Animated.Text>
        </Animated.View>
      </Pressable>
    </View>
  )
}

/**
 * The batters the next at bat may be given to, over the lists while the
 * game waits for one. Its props hold while nothing of it changes, so a list
 * that scrolls, which draws the editor again, draws none of these cards.
 */
const NextBatter = memo(function NextBatter({
  order,
  onBase,
  names,
  chosen,
  onChoose
}: {
  order: readonly number[]
  onBase: ReadonlyArray<number | null>
  names: ScoringSessionState['gameData']['players']
  chosen: number | undefined
  onChoose: (id: number) => void
}): React.ReactElement {
  const theme = useTheme()
  const words = scoringPlayerCardText(useScoringSheetTheme())
  return (
    <View style={{ gap: 6 }}>
      <Text
        style={{
          color: theme.primaryTextColor,
          fontFamily: theme.regularTextFont,
          fontSize: 14
        }}
      >
        Choose Next Batter
      </Text>
      {/* A drop eases here too: the card dropped is one of the Lineup tab's. */}
      <SettledList>
        <LeavingCards
          ids={order.filter(id => !isEmptySpot(id))}
          atOnce={false}
          gap={6}
        >
          {id => (
            <SettledItem>
              <ScoringPlayerCard
                label={`Next batter ${names[id].fullName}`}
                disabled={onBase.includes(id)}
                selected={chosen === id}
                onPress={() => {
                  onChoose(id)
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Swapped swapKey={names[id].fullName}>
                    <Text style={words}>{names[id].fullName}</Text>
                  </Swapped>
                </View>
              </ScoringPlayerCard>
            </SettledItem>
          )}
        </LeavingCards>
      </SettledList>
    </View>
  )
})

/**
 * The scoring microphone's glyph, round, for a screen whose dictation is not
 * wired to the bar: it shows that the server dictates, and presses nothing.
 */
function RosterMicGlyph({ size }: { size: number }): React.ReactElement {
  return (
    <View
      testID="Roster mic"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: 1,
        borderColor: CONTROL_COLORS.micOff.border,
        backgroundColor: CONTROL_COLORS.micOff.bottom,
        alignItems: 'center',
        justifyContent: 'center'
      }}
    >
      <ButtonIcon
        name="mic_off"
        size={1.5}
        color={CONTROL_COLORS.micOff.text}
      />
    </View>
  )
}
