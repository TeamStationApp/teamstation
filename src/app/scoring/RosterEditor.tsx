import React, {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle
} from 'react-native'
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import type {
  ExistingPlayerAnswer,
  RosterCandidate,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import type { GamePlan } from '../../common/gamePlan'
import { playerAddToldWords } from '../../common/notifications'
import {
  type ExistingRosterPlayer,
  PLAYER_POSITIONS as STORED_POSITIONS
} from '../../common/playerSettings'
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
import {
  appearedIn,
  reconcileRoster,
  type ScoringRosterEntry
} from '../../common/scoring/startingSetup'
import { setupOf } from '../../common/scoring/state'
import type { Unrostered } from '../../common/unroster'
import { userIdOfGumbo } from '../../common/userId'
import { Button } from '../components/Button'
import { ButtonIcon } from '../components/ButtonIcon'
import { Expanding } from '../components/Expanding'
import { useSharedFit } from '../components/fittedText'
import { useModalDrawn } from '../components/Modal'
import { FADE_OUT_MS, useEasedOpacity } from '../components/presenceMotion'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  easeOutCubic,
  ENTER_MS,
  REDUCED_MS,
  steadyTiming,
  useLagged,
  useLastDefined,
  usePresence,
  useStateMotion
} from '../components/stateMotion'
import { forgetFound } from '../hooks/useRosterCandidates'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, plural, sprintf } from '../locales/strings'
import type { Insets } from '../platform/insets'
import { useInsets } from '../platform/safeArea'
import { type Theme, useTheme } from '../theme/ThemeContext'
import { BatIcon } from './BatIcon'
import { shortPlayerNames, withRosterDetails } from './currentSetup'
import { DEFENSE_CONTROL_ROW, DefensiveField } from './DefensiveField'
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
import {
  RosterDrag,
  RosterDragGroup,
  RosterGrip,
  RosterScrollArea
} from './RosterDrag'
import {
  ROSTER_CARD_GAP,
  ROSTER_COLUMN_GAP,
  rosterGridColumns
} from './rosterLayout'
import { RosterConflictBanner } from './rosterLive'
import { RosterName } from './RosterName'
import { byJersey } from './rosterOrder'
import { RosterRemoveButton } from './RosterRemoveButton'
import { RosterSelector } from './RosterSelector'
import { CONTROL_COLORS } from './scoringControlStyle'
import { copyState } from './scoringMachine'
import { ScoringPlayerCard, scoringPlayerCardStyle } from './ScoringPlayerCard'
import { editRosterRows, lineupQrOffer } from './scoringRosterEdit'
import { baseIds, battingSide } from './scoringSelectors'
import {
  ScoringError,
  ScoringNoticeBand,
  ScoringSheetHeight
} from './ScoringSheet'
import {
  type Position,
  POSITIONS,
  type ScoringSessionState,
  type ScoringState,
  type Side
} from './scoringTypes'

/**
 * The roster screen's modes: a coach's begins with the game's box score,
 * which is a pill of its own above the tabs, and ends with his game plan.
 */
export type RosterMode = 'boxScore' | RosterTab | 'plan'
/**
 * Who the roster screen is for. A scorekeeper edits either team's roster for
 * the scoring screen, and leaves by Save or Cancel; a coach edits his own
 * team's, saves without leaving, and leaves by the screen's back chevron.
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
 * The smallest share of Cancel's and Save Rosters' 14-point labels they
 * shrink to, together, on a narrow screen: 10.5 points. A 320-point screen
 * fits Save Rosters whole at about 11.5.
 */
export const ROSTER_SAVE_FIT = 0.75
/** The compact buttons' padding, both sides: half their 36-point shell. */
const ROSTER_FOOTER_INSET = 36
/**
 * How far the bottom bar lowers into the bottom safe area: ten points, or
 * the whole inset when it is smaller, so nothing moves on the web.
 */
export const rosterFooterDrop = (insets: Pick<Insets, 'bottom'>): number =>
  Math.min(10, insets.bottom)
/**
 * The gap under the scorekeeper's bar where the screen has no bottom inset,
 * as on the web: his sheet has no padding of its own there, so without it
 * the microphone would touch the bottom edge. The coach's screen pads itself.
 */
export const rosterFooterGap = (
  insets: Pick<Insets, 'bottom'>,
  audience: RosterAudience
): number => (audience === 'scorekeeper' && insets.bottom === 0 ? 8 : 0)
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
/**
 * The complete field takes priority when a wrapping error leaves less list room.
 * The field's least is its 60-point viewport plus the row Help and Clear take
 * above a field that short. On the scoring screen the sheet ends above the
 * notice band, which is always reserved, whether or not a notice shows, so
 * in a short window the roster's scroll area is what gives way: shorter by
 * the band, it ends above Cancel and Save Rosters instead of running under
 * them.
 */
export function defenseRosterMinimum(
  areaHeight: number,
  dense: boolean
): number {
  const preferred = dense ? 64 : 88
  return areaHeight <= 0
    ? preferred
    : Math.min(
        preferred,
        Math.max(0, areaHeight - 60 - DEFENSE_CONTROL_ROW - (dense ? 2 : 8))
      )
}
/**
 * The panel height at and above which `defenseRosterMinimum` gives its
 * preferred value at either density: the editor keeps no taller height, so
 * a panel that grows or shrinks above it on every frame of an ease renders
 * nothing new.
 */
export const AREA_SETTLED = 88 + 60 + DEFENSE_CONTROL_ROW + 8
/**
 * A number that eases to each new `target` from where it is, on the UI
 * thread, for a size that a tab change changes: it starts at its target, so
 * a settled frame is drawn as it was, and only the frames between move.
 */
function useEasedNumber(target: number): SharedValue<number> {
  const motion = useStateMotion()
  const value = useSharedValue(target)
  const last = useRef(target)
  useEffect(() => {
    if (last.current === target) return
    last.current = target
    value.value = steadyTiming(target, {
      duration: motion.reducedMotion ? REDUCED_MS : ENTER_MS,
      easing: easeOutCubic
    })
  }, [target, value, motion.reducedMotion])
  return value
}
/**
 * A tab's view in the panel area: in the flow while it shows; for
 * `FADE_OUT_MS` after, laid over the one that shows, fading out, and
 * untouchable; then not drawn.
 */
function paneStyle(shown: boolean, present: boolean): ViewStyle {
  return shown
    ? { flex: 1, minHeight: 0 }
    : present
      ? LEAVING_PANE
      : { flex: 1, minHeight: 0, display: 'none' }
}
const LEAVING_PANE: ViewStyle = {
  position: 'absolute',
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1,
  pointerEvents: 'none'
}
/** A leaving pane is hidden from assistive technology as it fades. */
function paneHidden(leaving: boolean): {
  'aria-hidden': boolean
  accessibilityElementsHidden: boolean
  importantForAccessibility: 'no-hide-descendants' | 'auto'
} {
  return {
    'aria-hidden': leaving,
    accessibilityElementsHidden: leaving,
    importantForAccessibility: leaving ? 'no-hide-descendants' : 'auto'
  }
}
export function RosterEditor({
  state,
  audience = 'scorekeeper',
  fixedSide,
  renderBoxScore,
  dictation,
  dictate,
  dictationAvailable = false,
  lineupScanner,
  initialDraft,
  defaultSide,
  scorekeeperSide,
  rosters,
  hiddenTeams,
  guests = [],
  unaccepted = false,
  conflict = false,
  onDraftChange,
  onDirtyChange,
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
  onCancel,
  onReload,
  bottomInset,
  plan,
  planMessage,
  planContext,
  planChanged = false,
  onPlanChange,
  onSave
}: {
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
   * The camera Share Lineup's scan step uses, and whether it can scan: the
   * platform's own by default (none on the web).
   */
  lineupScanner?: {
    component: React.ComponentType<QrScannerProps>
    supported: boolean
    devBuild?: boolean
  }
  /** A scorekeeper's Cancel: the screen closes the sheet, dropping the draft. */
  onCancel?: () => void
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
   * A coach's Cancel, after every staged change is discarded: the screen
   * reloads the game, so the draft starts again from the latest copy.
   */
  onReload?: () => void
  initialDraft?: RosterEditorDraft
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
   * The game does not hold this lineup yet: a scorekeeper's game that has
   * recorded nothing, opened on the teams' default lineups or rosters, or a
   * coach's side the game has no lineup for. Save Rosters is lit with no
   * change, as saving the lineup as it stands accepts it.
   */
  unaccepted?: boolean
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
   * `unaccepted`. A scorekeeper's screen applies the draft and closes the
   * sheet; a coach's saves it and stays, answering once it is saved, or
   * failing when the save is refused. The chat closes once the draft is
   * saved, and stays over a save refused, to say what was staged.
   * `openedOver` is the game the draft was opened over (`base`), not the one
   * shown behind the sheet since: what the draft changes is told from it.
   */
  onSave: (
    draft: ScoringSessionState,
    nextBatter: number | undefined,
    runners: StagedRunner[] | undefined,
    openedOver: ScoringSessionState
  ) => void | Promise<void>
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
  const footerGap =
    noticeBand > 0
      ? rosterBandGap(theme)
      : rosterFooterGap({ bottom: bottomInset ?? insets.bottom }, audience)
  const { height, width } = useWindowDimensions()
  const measuredHeight = useContext(ScoringSheetHeight)
  const availableHeight =
    measuredHeight != null && measuredHeight > 0 ? measuredHeight : height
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
  const dense = availableHeight > 0 && availableHeight < (defense ? 440 : 330)
  const narrowDefense = dense && defense && width < 600
  const inlineValidation = dense && defense && !narrowDefense
  const [areaHeight, setAreaHeight] = useState(0)
  const [gridWidth, setGridWidth] = useState(0)
  const [helping, setHelping] = useState(false)
  // The phone's plan picker's close while it is open: a tap on the tabs or
  // the bar around the sheet closes it rather than acting.
  const [closePlanPicker, setClosePlanPicker] = useState<() => void>()
  /**
   * The footer's height, which the dictation chat's overlay stays above: a
   * shared value, as it changes on every frame of a footer line's ease.
   */
  const footerHeight = useSharedValue(0)
  // Each tab's view stays drawn for its fade out after another is chosen.
  const rosterShown = mode === 'editRoster'
  const lineupShown = mode === 'lineup' || mode === 'defense'
  const rosterPresent = usePresence(rosterShown, FADE_OUT_MS)
  const lineupPresent = usePresence(lineupShown, FADE_OUT_MS)
  const boxPresent = usePresence(boxScore, FADE_OUT_MS)
  const planPresent = usePresence(planning, FADE_OUT_MS)
  const rosterOpacity = useEasedOpacity(rosterShown ? 1 : 0)
  const lineupOpacity = useEasedOpacity(lineupShown ? 1 : 0)
  const boxOpacity = useEasedOpacity(boxScore ? 1 : 0)
  const planOpacity = useEasedOpacity(planning ? 1 : 0)
  /**
   * The tab the Lineup/Defense panel draws: the one chosen, held while the
   * panel fades out after another tab is chosen.
   */
  const lineupMode = useLastDefined(lineupShown ? mode : null) ?? 'lineup'
  const panelDefense = lineupMode === 'defense'
  /** How many times the Lineup/Defense panel has been shown. */
  const [lineupShows, setLineupShows] = useState(0)
  const [lineupWasShown, setLineupWasShown] = useState(lineupShown)
  if (lineupWasShown !== lineupShown) {
    setLineupWasShown(lineupShown)
    if (lineupShown) setLineupShows(shows => shows + 1)
  }
  /** What the Lineup/Defense panel shows: a change of it cross-fades. */
  const panelId = `${side}:${lineupMode}`
  /** The panel shown, read by a layer's layout handlers from its render. */
  const shownPanel = useRef(panelId)
  shownPanel.current = panelId
  const rosterMinimum = panelDefense
    ? defenseRosterMinimum(areaHeight, dense)
    : 0
  const [adding, setAdding] = useState(false)
  /** Each opening of Create Player, so one opened as the last slides away is new. */
  const [addOpens, setAddOpens] = useState(0)
  const [searching, setSearching] = useState(false)
  /** Each opening of Add Existing, so one opened as the last slides away is new. */
  const [searchOpens, setSearchOpens] = useState(0)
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
  // The game-only player whose sheet is open, with the draft it opened on
  // and, if that was his public label, that label: the sheet keeps what
  // it opened on, though his name may be read in full or hidden since.
  const [editingLocal, setEditingLocal] = useState<{
    id: number
    opened: PlayerDraft
    shownAs?: PlayerDraft
  }>()
  /** Each opening of Edit Player, so one opened as the last slides away is new. */
  const [editOpens, setEditOpens] = useState(0)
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
    try {
      const answer = await onRosteredChange(side, userId, rostered)
      // A change made since has an answer of its own, which may come first:
      // this one says only where its own player stands.
      if (request === rosterRequests.current) apply(answer)
      else if (gumboId != null)
        apply(toggled(exclusionsNow.current, answer[side].includes(gumboId)))
    } catch (error) {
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
            for (const position of POSITIONS)
              if (
                old.defense[position] === gumboId &&
                team.defense[position] == null
              )
                team.defense[position] = gumboId
            return next
          }
          setDraft(previous => restore(previous, before.draft))
          setBase(previous => restore(previous, before.base))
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
      setRosterProblem(
        error instanceof Error
          ? error.message
          : 'Could not change game availability'
      )
    }
  }
  useEffect(() => {
    onDraftChange?.({
      draft,
      side,
      mode,
      nextBatter,
      scrollOffsets,
      ...(runners.length === 0 ? {} : { runners }),
      ...(openedOver == null ? {} : { base: openedOver })
    })
  }, [
    draft,
    side,
    mode,
    nextBatter,
    runners,
    scrollOffsets,
    onDraftChange,
    openedOver
  ])
  const edit = (change: (next: ScoringSessionState) => void): void => {
    setDraft(previous => {
      const next = copyState(previous)
      change(next)
      return next
    })
  }
  const team = draft.liveData.boxscore.teams[side]
  // Game-only players belong to this game's setup, including the opponent's
  // placeholders. Their edits use scoring permission, unlike team players.
  const canEditLocal = rosterLoading !== true && state.readOnly !== true
  const canCreateRosterPlayer =
    canEditTeams == null || canEditTeams[draft.gameData.teams[side].id]
  // Closed, Create Player slides back down rather than going in one frame.
  const { drawn: createSheetDrawn, onDismiss: handleCreateSheetGone } =
    useModalDrawn(adding && canCreateRosterPlayer)
  const {
    drawn: placeholderSheetDrawn,
    onDismiss: handlePlaceholderSheetGone
  } = useModalDrawn(adding && !canCreateRosterPlayer)
  const searchOpen = searching && client != null && onAddExistingGuest != null
  const { drawn: searchSheetDrawn, onDismiss: handleSearchSheetGone } =
    useModalDrawn(searchOpen)
  // Add to Roster over it, and Edit Player: each subject is held while its
  // sheet slides away.
  const { drawn: chosenSheetDrawn, onDismiss: handleChosenSheetGone } =
    useModalDrawn(chosen != null)
  const chosenShown = useLastDefined(chosen)
  const editOpen = editingLocal != null && state.readOnly !== true
  const { drawn: editSheetDrawn, onDismiss: handleEditSheetGone } =
    useModalDrawn(editOpen)
  const editingShown = useLastDefined(editingLocal)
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
      const answer = await send({
        userId: candidate.userId,
        jersey: choice.jersey === '' ? null : choice.jersey,
        positions: STORED_POSITIONS.filter(position =>
          choice.positions.includes(position)
        )
      })
      if ('pendingRequestId' in answer) return 'pending'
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
      if (!pool)
        setCreated(held => ({
          ...held,
          [teamId]: [...(held[teamId] ?? []), entry]
        }))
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
        else addRosteredPlayer(next, side, entry, player)
      })
      return 'added'
    }
  const addPlaceholders = async (count: number): Promise<void> => {
    if (onCreateGuest == null) throw new Error('Unable to create a guest')
    const next = copyState(draft)
    try {
      await addPlaceholderPlayers(next, side, count, onCreateGuest)
    } finally {
      // Merge only acknowledged additions, preserving intervening draft edits
      // and successes even when a later request fails.
      const added = next.liveData.boxscore.teams[side].players.filter(
        id => !draft.liveData.boxscore.teams[side].players.includes(id)
      )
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
  // The field's cards name each player as the scoring screen's field does.
  const fieldNames = useMemo(
    () => shortPlayerNames(Object.values(names)),
    [names]
  )
  const fieldName = (id: number): string =>
    fieldNames.get(id) ?? names[id].fullName
  const assigned = panelDefense
    ? Object.values(team.defense)
    : team.battingOrder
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
  const place = (id: number, index: number, boundary = false): void => {
    if (!team.players.includes(id)) return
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
    })
  }
  const remove = (id: number): void => {
    edit(next => {
      const list = next.liveData.boxscore.teams[side]
      list.battingOrder = list.battingOrder.filter(player => player !== id)
    })
  }
  // From the first pitch the lineup can't be reordered by insertion or have
  // players removed (no Clear and no X): a player dropped on a row replaces
  // the batter in that slot, and a late arrival can still be added at the end.
  const locked = pitchThrown(state.session)
  /**
   * Puts `id` in slot `index`: a bench player replaces the man there, who
   * goes back to the roster; a man already in the order swaps slots with him.
   */
  const replace = (id: number, index: number): void => {
    if (!team.players.includes(id)) return
    edit(next => {
      const order = next.liveData.boxscore.teams[side].battingOrder
      if (index < 0 || index >= order.length) return
      const old = order.indexOf(id)
      if (old >= 0) order[old] = order[index]
      order[index] = id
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
      for (const position of POSITIONS) field[position] = null
    })
  }
  const validation = rosterError(
    state.session,
    setupOf(draft),
    nextBatter,
    locked
  )
  const dirty = rosterDirty(base, draft, runners, nextBatter)
  // In the commit itself: a game read meanwhile would otherwise find the
  // editor clean and redraw it over the scorer's change.
  useLayoutEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  const holding =
    dirty ||
    adding ||
    searching ||
    chosen != null ||
    sharing ||
    editingLocal != null ||
    helping
  useLayoutEffect(() => {
    onHeldChange?.(holding)
  }, [holding, onHeldChange])
  const sizes = rosterFooterSizes(dense, defense)
  // The footer's sizes ease as a crowded Defense tab comes and goes, so the
  // panels above it move and resize on every frame, never in one.
  const footerGapValue = useEasedNumber(dense && defense ? 2 : 6)
  const saveShell = useEasedNumber(sizes.save)
  const micDiameter = useEasedNumber(sizes.mic)
  const footerStyle = useAnimatedStyle(() => ({ gap: footerGapValue.value }))
  /** Cancel's and Save Rosters' boxes, which a crowded Defense tab shrinks. */
  const shellStyle = useAnimatedStyle(() => ({ height: saveShell.value }))
  const micStyle = useAnimatedStyle(() => ({
    width: micDiameter.value,
    height: micDiameter.value,
    borderRadius: micDiameter.value / 2
  }))
  /** Each button fills its box, `compact`'s 36-point shell overridden. */
  const footerButton = {
    height: '100%',
    minHeight: 0,
    borderRadius: theme.radiusPill
  } as const
  /** Above the bar, a line comes and goes with the footer's gap. */
  const lineGap = dense && defense ? 2 : 6
  // Cancel's label is drawn at Save Rosters' size, not left larger.
  const footerFit = useSharedFit(ROSTER_SAVE_FIT, ROSTER_FOOTER_INSET)
  const footerLabel = { fontSize: 14 * footerFit.scale }
  // A dictated sentence is staged whole: the draft, its runners and next
  // batter, and the tab, and for a scorekeeper the team, that show it.
  const spoken = useRosterDictation({
    onCreateGuest,
    options: dictate,
    game: state.session,
    draft,
    fixedSide,
    runners,
    nextBatter,
    size: sizes.mic,
    diameter: micDiameter,
    chat: initialDraft?.chat,
    question: initialDraft?.question,
    pending: initialDraft?.pending,
    onCreatePlayer:
      onCreatePlayer == null
        ? undefined
        : async (teamId, player) => {
            const entry = await onCreatePlayer(teamId, player)
            setCreated(held => ({
              ...held,
              [teamId]: [...(held[teamId] ?? []), entry]
            }))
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
  const shown =
    dictation ??
    (dictate == null || spoken.control == null ? undefined : spoken)
  /**
   * Whether the bar draws a microphone: dictation's control, or its glyph
   * while the server is known to dictate. It comes once dictation's health
   * check answers and goes when it fails, so the bar eases between Save
   * Rosters' height and the microphone's and the panels above move with it,
   * the microphone fading in and out in its place (`ui-state-animation`).
   */
  const micOn = shown != null || dictationAvailable
  const { reducedMotion } = useStateMotion()
  const micShare = useEasedNumber(micOn ? 1 : 0)
  /**
   * The microphone fades in its place, and the room it takes beside Cancel
   * and Save Rosters (its width and one more gap of the bar's 12) opens with
   * it, so they narrow on every frame, never in one.
   */
  const micArrival = useAnimatedStyle(() => {
    const room = -((micDiameter.value + 12) * (1 - micShare.value)) / 2
    return { opacity: micShare.value, marginLeft: room, marginRight: room }
  })
  const micPresent = usePresence(micOn, reducedMotion ? REDUCED_MS : ENTER_MS)
  const mic =
    shown != null ? (
      <Animated.View
        testID="Roster mic"
        style={[
          { alignItems: 'center', justifyContent: 'center' },
          micStyle,
          micArrival
        ]}
      >
        {shown.control}
      </Animated.View>
    ) : (
      <RosterMicGlyph
        size={sizes.mic}
        diameter={micDiameter}
        style={micArrival}
      />
    )
  /** What the bar last drew for the microphone, kept while it fades out. */
  const lastMic = useRef<React.ReactNode>(null)
  if (micOn) lastMic.current = mic
  /** The bar as tall as Save Rosters, or the microphone as it comes. */
  const barStyle = useAnimatedStyle(() => ({
    height:
      saveShell.value +
      (micDiameter.value - saveShell.value) * micShare.value +
      footerGap
  }))
  const text = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: 14
  }
  const row = scoringPlayerCardStyle(theme)
  const teamId = draft.gameData.teams[side].id
  const heldRoster = rosters?.[teamId] ?? []
  // The team's roster as the editor shows it: what was read, and the players
  // created here since. Scan matches against the same list.
  const teamRoster = [
    ...heldRoster,
    ...(created[teamId] ?? []).filter(
      entry => !heldRoster.some(held => held.userId === entry.userId)
    )
  ]
  const rosterRows = editRosterRows(teamRoster, readable, side)
  const imported = (result: LineupQrResult): void => {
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
  const gap = dense && defense ? 2 : dense ? 4 : 8
  // The header's crowded-sheet sizes and the column's gap ease with the tab,
  // so the panels' box below moves on every frame, never in one.
  const headerMax = useEasedNumber(
    dense ? (defense ? 28 : 48) : height < 500 ? 113 : 230
  )
  const headerTop = useEasedNumber(dense && defense ? -6 : 0)
  const columnGap = useEasedNumber(gap)
  const columnStyle = useAnimatedStyle(() => ({ gap: columnGap.value }))
  const headerStyle = useAnimatedStyle(() => ({ maxHeight: headerMax.value }))
  const headerContentStyle = useAnimatedStyle(() => ({
    marginTop: headerTop.value
  }))
  const chatStyle = useAnimatedStyle(() => ({
    bottom: footerHeight.value + columnGap.value
  }))
  /**
   * The selectors' arrangement: a row on a crowded sheet, with the mode pill
   * compact on a narrow crowded Defense tab. It changes only while the block
   * has faded out, on the same two pills, so each thumb travels from where
   * it is.
   */
  const arrangement = `${dense ? 'row' : 'column'}:${narrowDefense ? 'narrow' : 'fit'}`
  const arranged = useLagged(arrangement, FADE_OUT_MS)
  const arrangedRow = arranged.startsWith('row')
  const arrangedNarrow = arranged.endsWith('narrow')
  const selectorsStyle = useEasedOpacity(arranged === arrangement ? 1 : 0)
  /** The line under the selectors: the Roster's, the Lineup's, or none. */
  const line =
    mode === 'editRoster'
      ? 'editRoster'
      : mode === 'lineup'
        ? 'lineup'
        : undefined
  const lineShown = useLastDefined(line) ?? 'editRoster'
  return (
    <Animated.View
      pointerEvents={spoken.busy ? 'none' : 'auto'}
      style={[{ flex: 1, minHeight: 0 }, columnStyle]}
    >
      {conflict && dirty && <RosterConflictBanner />}
      <Animated.ScrollView
        testID="Roster editor top"
        // Browser chrome can leave much less room than the screen height.
        // Instructions remain reachable by scrolling this compact header.
        style={[{ flexGrow: 0 }, headerStyle]}
        keyboardShouldPersistTaps="handled"
      >
        <Animated.View style={[{ gap: 4 }, headerContentStyle]}>
          <Expanding open resize>
            <Animated.View
              testID="Roster selectors"
              style={[
                { flexDirection: arrangedRow ? 'row' : 'column', gap: 4 },
                selectorsStyle
              ]}
            >
              {fixedSide == null && (
                <View
                  key="team"
                  style={{ flex: arrangedRow ? 1 : undefined, minWidth: 0 }}
                >
                  <RosterSelector
                    labels={[
                      draft.gameData.teams.away.name,
                      draft.gameData.teams.home.name
                    ]}
                    captions={arrangedRow ? undefined : ['Away', 'Home']}
                    compact={height < 500}
                    accessibilityLabels={['Away Team', 'Home Team']}
                    value={side === 'away' ? 0 : 1}
                    onChange={index => {
                      sideChosen.current = true
                      setSide(index === 0 ? 'away' : 'home')
                      setImportNote(undefined)
                    }}
                  />
                </View>
              )}
              <View
                key="mode"
                style={{ flex: arrangedRow ? 1 : undefined, minWidth: 0 }}
              >
                {modes.includes('boxScore') && (
                  <BoxScorePill
                    selected={boxScore}
                    compact={arrangedNarrow}
                    onPress={() => {
                      setMode('boxScore')
                    }}
                  />
                )}
                <RosterSelector
                  fitContent={!arrangedNarrow}
                  compact={arrangedNarrow}
                  labels={pillModes.map(each => ROSTER_MODE_LABELS[each])}
                  // On the box score no tab is chosen.
                  value={pillModes.indexOf(mode)}
                  onChange={index => {
                    setMode(pillModes[index])
                  }}
                />
              </View>
            </Animated.View>
          </Expanding>
          {/* Defense has a Help button on its field instead, and Plan one
              above its sheet. */}
          <Expanding open={line != null} resize gap={4}>
            <StateCrossFade id={lineShown}>
              {lineShown === 'editRoster' ? (
                <GameRosterHeader information={coach} />
              ) : (
                <Text style={text}>
                  Tap to add to lineup. Hold briefly, then drag to reorder.
                </Text>
              )}
            </StateCrossFade>
          </Expanding>
          {state.phase === 'awaitingBatter' && !boxScore && !planning && (
            <View style={{ gap: 6 }}>
              <Text style={text}>Choose Next Batter</Text>
              {draft.liveData.boxscore.teams[
                battingSide(draft)
              ].battingOrder.map(id => (
                <ScoringPlayerCard
                  key={id}
                  label={`Next batter ${names[id].fullName}`}
                  disabled={baseIds(draft).includes(id)}
                  selected={nextBatter === id}
                  name={names[id].fullName}
                  onPress={() => {
                    setNextBatter(id)
                  }}
                />
              ))}
            </View>
          )}
        </Animated.View>
      </Animated.ScrollView>
      {/* Each tab's view, one in the flow at a time; the one left fades out
          laid over the one chosen, which fades in. */}
      <View
        testID="Roster panels"
        style={{
          flex: 1,
          minHeight: 0,
          // Above the plan picker's backdrop, as the open picker must be.
          zIndex: planning && closePlanPicker != null ? 2 : undefined
        }}
      >
        {modes.includes('boxScore') && (
          <Animated.View
            testID="Roster box score"
            {...paneHidden(!boxScore && boxPresent)}
            style={[paneStyle(boxScore, boxPresent), boxOpacity]}
          >
            {boxPresent && renderBoxScore?.()}
          </Animated.View>
        )}
        {modes.includes('plan') && (
          <Animated.View
            testID="Roster plan"
            {...paneHidden(!planning && planPresent)}
            style={[paneStyle(planning, planPresent), planOpacity]}
          >
            {planPresent &&
              (plan == null || planContext == null ? (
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
                    if (locked) replace(player, index)
                    else place(player, index + (edge === 'after' ? 1 : 0), true)
                  }}
                  onReorder={(id, delta) => {
                    place(id, team.battingOrder.indexOf(id) + delta)
                  }}
                  locked={locked}
                  onPicker={close => {
                    setClosePlanPicker(() => close)
                  }}
                />
              ))}
          </Animated.View>
        )}
        <Animated.View
          testID="Roster panel"
          {...paneHidden(!rosterShown && rosterPresent)}
          style={[paneStyle(rosterShown, rosterPresent), rosterOpacity]}
        >
          <StateCrossFade id={side} fill>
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
                setAddOpens(opens => opens + 1)
              }}
              {...(client == null || onAddExistingGuest == null
                ? {}
                : {
                    onAddExisting: () => {
                      setSearching(true)
                      setSearchOpens(opens => opens + 1)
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
                      setEditOpens(opens => opens + 1)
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
          </StateCrossFade>
        </Animated.View>
        <Animated.View
          testID="Lineup panel"
          {...paneHidden(!lineupShown && lineupPresent)}
          style={[paneStyle(lineupShown, lineupPresent), lineupOpacity]}
        >
          {/*
           * Lineup <-> Defense and a team switch cross-fade the panel's
           * content in place, each layer with its own drag group; a fresh
           * fade per showing of the panel, so a visit draws at once.
           */}
          <StateCrossFade key={lineupShows} id={panelId} fill>
            <RosterDragGroup key={panelId}>
              <View
                testID="Roster lineup area"
                onLayout={event => {
                  // A leaving layer's panel no longer sizes the shown one.
                  if (panelId !== shownPanel.current) return
                  // Above this height the Defense grid's minimum is the same,
                  // so a panel easing with the header renders nothing new.
                  setAreaHeight(
                    Math.min(event.nativeEvent.layout.height, AREA_SETTLED)
                  )
                }}
                style={{
                  flex: 1,
                  minHeight: 0,
                  flexDirection: panelDefense ? 'column' : 'row',
                  // Side by side, the Roster and Lineup columns are a rem apart.
                  gap: panelDefense ? (dense ? 2 : 8) : ROSTER_COLUMN_GAP
                }}
              >
                {panelDefense && (
                  <DefensiveField
                    defense={team.defense}
                    compact={height < 500}
                    display={fieldName}
                    // Short on the card, in full to a screen reader.
                    spoken={id =>
                      `${names[id].jersey === '' ? '' : `#${names[id].jersey} `}${names[id].fullName}`
                    }
                    onPlace={(player, position) => {
                      if (!team.players.includes(player)) return
                      edit(next => {
                        const field = next.liveData.boxscore.teams[side].defense
                        const from = POSITIONS.find(p => field[p] === player)
                        if (from === position) return
                        // A fielder dropped on another position swaps with the
                        // man there; a roster card replaces him.
                        if (from != null) field[from] = field[position] ?? null
                        field[position] = player
                      })
                    }}
                    onClear={(position: Position) => {
                      edit(next => {
                        next.liveData.boxscore.teams[side].defense[position] =
                          null
                      })
                    }}
                    onHelp={() => {
                      setHelping(true)
                    }}
                    onClearAll={clearDefense}
                  />
                )}
                <View
                  style={{
                    flex: 1,
                    minHeight: rosterMinimum,
                    gap: 6
                  }}
                >
                  {/* Defense's list needs no title: its Clear is on the field. */}
                  {!panelDefense && (
                    <Text
                      style={{
                        ...text,
                        fontWeight: '700',
                        // Level with the Lineup header beside it.
                        lineHeight: dense ? 20 : 28
                      }}
                    >
                      Roster
                    </Text>
                  )}
                  <RosterScrollArea
                    name="Roster players"
                    // The cards run from the margin, under their header, on
                    // Lineup as on Defense.
                    inset={0}
                  >
                    <RosterDrag
                      targetId="roster"
                      onDropPlayer={panelDefense || locked ? undefined : remove}
                    >
                      <View
                        testID={
                          panelDefense ? 'Defense roster grid' : undefined
                        }
                        onLayout={
                          panelDefense
                            ? event => {
                                if (panelId !== shownPanel.current) return
                                setGridWidth(event.nativeEvent.layout.width)
                              }
                            : undefined
                        }
                        style={
                          panelDefense
                            ? {
                                flexDirection: 'row',
                                flexWrap: 'wrap',
                                columnGap: ROSTER_CARD_GAP,
                                rowGap: 16
                              }
                            : { gap: 16 }
                        }
                      >
                        {byJersey(team.players, names)
                          .filter(id => !assigned.includes(id))
                          .map(id => {
                            const card = (
                              <RosterDrag
                                key={id}
                                playerId={id}
                                label={
                                  panelDefense
                                    ? names[id].fullName
                                    : `Add ${names[id].fullName} to Lineup`
                                }
                                onTap={
                                  panelDefense
                                    ? undefined
                                    : () => {
                                        place(id, team.battingOrder.length)
                                      }
                                }
                              >
                                <View style={row}>
                                  <RosterGrip
                                    label={`Drag ${names[id].fullName}`}
                                    color={text.color}
                                  />
                                  <RosterName player={names[id]} style={text} />
                                </View>
                              </RosterDrag>
                            )
                            return panelDefense ? (
                              <View
                                key={id}
                                style={{
                                  // Two columns of the grid's measured width;
                                  // nearly half until it is measured.
                                  width:
                                    gridWidth > 0
                                      ? rosterGridColumns(
                                          gridWidth,
                                          0,
                                          ROSTER_CARD_GAP
                                        )[0].width
                                      : '47%'
                                }}
                              >
                                {card}
                              </View>
                            ) : (
                              card
                            )
                          })}
                      </View>
                      {!panelDefense && !locked && (
                        <Text
                          style={{
                            ...text,
                            color: theme.secondaryTextColor,
                            padding: 12
                          }}
                        >
                          Drop here to remove
                        </Text>
                      )}
                    </RosterDrag>
                  </RosterScrollArea>
                </View>
                {!panelDefense && (
                  <View style={{ flex: 1, minHeight: 0, gap: 6 }}>
                    <View
                      testID="Lineup header"
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        height: dense ? 20 : 28
                      }}
                    >
                      <Text
                        style={{ ...text, fontWeight: '700', flexShrink: 0 }}
                      >
                        Lineup
                      </Text>
                      {!locked && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="Clear Lineup"
                          hitSlop={8}
                          onPress={clearLineup}
                        >
                          <Text
                            selectable={false}
                            style={{
                              ...text,
                              fontWeight: '700',
                              flexShrink: 0,
                              // The sheet's red, as the Plan and Defense tabs' Clear.
                              color: theme.scoringSurface.danger
                            }}
                          >
                            Clear
                          </Text>
                        </Pressable>
                      )}
                    </View>
                    {/* The cards end at the margin, under Clear and Save Rosters. */}
                    <RosterScrollArea name="Batting lineup" inset={0}>
                      <>
                        {team.battingOrder.map((id, index) => (
                          <RosterDrag
                            key={id}
                            playerId={id}
                            label={`Reorder ${names[id].fullName}`}
                            targetId={`lineup-${index}`}
                            insertion={locked ? undefined : 'row'}
                            onDropPlayer={(player, edge) => {
                              if (locked) replace(player, index)
                              else
                                place(
                                  player,
                                  index + (edge === 'after' ? 1 : 0),
                                  true
                                )
                            }}
                            onReorder={delta => {
                              place(id, index + delta)
                            }}
                          >
                            <View style={row}>
                              <RosterGrip
                                label={`Drag ${names[id].fullName}`}
                                color={text.color}
                              />
                              <RosterName
                                player={names[id]}
                                prefix={`${index + 1}.`}
                                style={text}
                              />
                              {!locked ? (
                                <RosterRemoveButton
                                  label={`Remove ${names[id].fullName}`}
                                  onPress={() => {
                                    remove(id)
                                  }}
                                />
                              ) : index === team.battingIndex ? (
                                <BatIcon
                                  label={`${names[id].fullName} bats`}
                                  color={theme.primaryTextColor}
                                />
                              ) : (
                                <View style={{ width: 32, height: 32 }} />
                              )}
                            </View>
                          </RosterDrag>
                        ))}
                        <RosterDrag
                          targetId="lineup-end"
                          insertion="end"
                          onDropPlayer={id => {
                            place(id, team.battingOrder.length, true)
                          }}
                        >
                          <Text
                            style={{
                              ...text,
                              color: theme.secondaryTextColor,
                              padding: 18
                            }}
                          >
                            Drop at end of lineup
                          </Text>
                        </RosterDrag>
                      </>
                    </RosterScrollArea>
                  </View>
                )}
              </View>
            </RosterDragGroup>
          </StateCrossFade>
        </Animated.View>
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
      {searchSheetDrawn && client != null && onAddExistingGuest != null && (
        <ExistingPlayerSheet
          key={searchOpens}
          visible={searchOpen}
          onDismiss={handleSearchSheetGone}
          client={client}
          teamId={draft.gameData.teams[side].id}
          gameId={draft.gamePk}
          excluded={inGame}
          onChoose={setChosen}
          onClose={() => {
            setSearching(false)
          }}
        >
          {chosenSheetDrawn && chosenShown != null && (
            <PlayerEntrySheet
              key={chosenShown.userId}
              visible={chosen != null}
              onDismiss={handleChosenSheetGone}
              existing={{
                candidate: chosenShown,
                ...(canCreateRosterPlayer && onAddExistingRosterPlayer != null
                  ? {
                      onAddToRoster: joinExisting(
                        chosenShown,
                        async body =>
                          await onAddExistingRosterPlayer(
                            draft.gameData.teams[side].id,
                            body,
                            chosenShown
                          ),
                        false
                      )
                    }
                  : {}),
                onAddAsPool: joinExisting(
                  chosenShown,
                  async body =>
                    await onAddExistingGuest(side, body, chosenShown),
                  true
                )
              }}
              onAddPlaceholders={addPlaceholders}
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
      {placeholderSheetDrawn && !canCreateRosterPlayer && (
        <PlaceholderPlayersSheet
          key={addOpens}
          visible={adding}
          onDismiss={handlePlaceholderSheetGone}
          onClose={() => {
            setAdding(false)
          }}
          onAdd={addPlaceholders}
        />
      )}
      {createSheetDrawn && canCreateRosterPlayer && (
        <PlayerEntrySheet
          key={addOpens}
          visible={adding}
          onDismiss={handleCreateSheetGone}
          onClose={() => {
            setAdding(false)
          }}
          onAddPlaceholders={addPlaceholders}
          onAdd={async player => {
            if (onCreatePlayer == null) {
              throw new Error('Unable to create the player.')
            }
            const teamId = draft.gameData.teams[side].id
            const entry = await onCreatePlayer(teamId, player)
            setCreated(held => ({
              ...held,
              [teamId]: [...(held[teamId] ?? []), entry]
            }))
            edit(next => {
              addRosteredPlayer(next, side, entry, player)
            })
          }}
        />
      )}
      {editSheetDrawn && editingShown != null && state.readOnly !== true && (
        <PlayerEntrySheet
          key={`edit:${side}:${editingShown.id}:${editOpens}`}
          visible={editOpen}
          onDismiss={handleEditSheetGone}
          ownIdentity={
            pooled.has(editingShown.id) ||
            guests.some(
              guest => guest.pool === true && guest.gumboId === editingShown.id
            )
          }
          ownBats={
            pooled.get(editingShown.id) ??
            guests.find(guest => guest.gumboId === editingShown.id)?.bats ??
            null
          }
          initialDraft={editingShown.opened}
          onClose={() => {
            setEditingLocal(undefined)
          }}
          onAdd={player => {
            const { id, shownAs } = editingShown
            edit(next => {
              editLocalPlayerDraft(next, side, id, player, shownAs)
            })
          }}
        />
      )}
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
      {helping && (
        <HelpSheet
          text={lstrings.roster_defense_help}
          onClose={() => {
            setHelping(false)
          }}
        />
      )}
      <Animated.View
        testID="Roster footer"
        onLayout={event => {
          footerHeight.value = event.nativeEvent.layout.height
        }}
        style={footerStyle}
      >
        {/* Each line above the bar grows open and collapses on its own, so
            the bar stands still and nothing clips it. */}
        <Expanding open={!inlineValidation && validation != null} gap={lineGap}>
          <ScoringError message={validation} />
        </Expanding>
        <Expanding open={note != null} gap={lineGap}>
          <Text
            accessibilityRole="text"
            numberOfLines={1}
            style={{
              color: theme.successColor,
              fontFamily: theme.regularTextFont,
              fontSize: 13
            }}
          >
            {note}
          </Text>
        </Expanding>
        {/* A crowded Defense tab's problem, on one line of its own: the bar
            has no room for it beside two buttons and the microphone. */}
        <Expanding open={inlineValidation && validation != null} gap={lineGap}>
          <Text
            testID="Roster footer problem"
            accessibilityRole="alert"
            accessibilityLabel={validation}
            numberOfLines={1}
            ellipsizeMode="tail"
            style={{ color: theme.dangerColor, fontSize: 11 }}
          >
            {validation}
          </Text>
        </Expanding>
        <Animated.View
          testID="Roster footer bar"
          style={[
            {
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              marginBottom: -footerDrop,
              paddingBottom: footerGap
            },
            barStyle
          ]}
        >
          {/* Cancel and Save Rosters, red and green, as wide as each other
              either side of the microphone. */}
          <Animated.View
            testID="Roster cancel box"
            style={[{ flex: 1, minWidth: 0 }, shellStyle]}
            onLayout={footerFit.handleRoom}
          >
            <Button
              testID="Roster cancel"
              textColor={theme.scoringMenuActiveText}
              compact
              labelStyle={footerLabel}
              // Red when pressed too, not the primary's pressed green.
              style={{
                ...footerButton,
                backgroundColor: theme.scoringOutColor
              }}
              accessibilityLabel={lstrings.roster_cancel}
              label={lstrings.roster_cancel}
              onPress={() => {
                if (!coach) {
                  onCancel?.()
                  return
                }
                setDraft(copyState(base))
                setNextBatter(undefined)
                setRunners([])
                setAdding(false)
                setEditingLocal(undefined)
                spoken.note(lstrings.dictation_changes_discarded)
                onReload?.()
              }}
            />
          </Animated.View>
          {/* Leaving, what it last drew fades out where it was. */}
          {micPresent && (micOn ? mic : lastMic.current)}
          <Animated.View
            testID="Roster save box"
            style={[{ flex: 1, minWidth: 0 }, shellStyle]}
          >
            <Button
              color={theme.scoringMenuActiveBackground}
              textColor={theme.scoringMenuActiveText}
              compact
              // Beside Cancel and the microphone on a 320-point screen the
              // label gets smaller type rather than an ellipsis.
              labelStyle={footerLabel}
              style={footerButton}
              accessibilityLabel="Save Rosters"
              label="Save Rosters"
              disabled={
                spoken.busy ||
                !rosterSavable(dirty, unaccepted, validation, planChanged)
              }
              onPress={() => {
                const saving = onSave(
                  draft,
                  nextBatter,
                  runners.length === 0 ? undefined : runners,
                  openedOver
                )
                if (saving instanceof Promise) {
                  saving.then(
                    () => {
                      spoken.clear()
                    },
                    (error: unknown) => {
                      const message =
                        error instanceof Error ? error.message : ''
                      if (message !== '') spoken.problem(message)
                    }
                  )
                } else spoken.clear()
              }}
            />
          </Animated.View>
        </Animated.View>
      </Animated.View>
      {/* The dictation chat, over the top of the screen rather than pushing
          it down, and never over the footer. */}
      {shown?.chat != null && (
        <Animated.View
          testID="Roster chat overlay"
          pointerEvents="box-none"
          style={[
            {
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              zIndex: 1
            },
            chatStyle
          ]}
        >
          {shown.chat}
        </Animated.View>
      )}
      {/* Cancel's and Save Rosters' labels at full size, unseen and
          unbounded, for the size the footer draws both at. */}
      <View
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          position: 'absolute',
          width: 0,
          height: 0,
          overflow: 'hidden'
        }}
      >
        {/* Wide enough that neither wraps; one line of text is bounded by
            nothing here, as `numberOfLines` would bound it on the web. */}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            width: 1000
          }}
        >
          {[lstrings.roster_cancel, 'Save Rosters'].map((label, at) => (
            <Text
              key={label}
              testID={`Roster footer label ${at}`}
              onLayout={footerFit.handleNatural(at)}
              style={{
                fontFamily: theme.semiBoldTextFont,
                fontWeight: '600',
                fontSize: 14
              }}
            >
              {label}
            </Text>
          ))}
        </View>
      </View>
    </Animated.View>
  )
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
  const height = compact ? 40 : 36
  // Its selected look is a layer over it, which fades in as Box Score is
  // chosen and out as a tab is, while the tabs' thumb fades the other way.
  const fill = useEasedOpacity(selected ? 1 : 0)
  const label = {
    fontFamily: theme.semiBoldTextFont,
    color: theme.primaryTextColor
  }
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
        style={{
          minHeight: height,
          // Clears the pill's rounded ends (docs/ui-rules.md).
          paddingHorizontal: height / 2,
          justifyContent: 'center',
          alignItems: 'center',
          borderRadius: theme.radiusPill,
          borderWidth: theme.scoringSheet === true ? 1 : 0,
          borderColor: theme.scoringSurface.badges.green.border,
          backgroundColor: theme.scoringSelectorIdle,
          shadowColor: theme.buttonShadowColor,
          shadowOpacity: 1,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 3 },
          elevation: 3
        }}
      >
        <Text selectable={false} numberOfLines={1} style={label}>
          {lstrings.coach_box_score}
        </Text>
        <Animated.View
          testID="Box Score pill fill"
          pointerEvents="none"
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            {
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              borderRadius: theme.radiusPill,
              backgroundColor: theme.scoringMenuActiveBackground,
              alignItems: 'center',
              justifyContent: 'center'
            },
            fill
          ]}
        >
          <Text
            selectable={false}
            numberOfLines={1}
            style={{ ...label, color: theme.scoringMenuActiveText }}
          >
            {lstrings.coach_box_score}
          </Text>
        </Animated.View>
      </Pressable>
    </View>
  )
}

/**
 * The scoring microphone's glyph, round, for a screen whose dictation is not
 * wired to the bar: it shows that the server dictates, and presses nothing.
 */
function RosterMicGlyph({
  size,
  diameter,
  style
}: {
  size: number
  /** Its diameter as it eases, in place of `size`. */
  diameter?: SharedValue<number>
  /** The bar's fade and room for it as it comes and goes. */
  style?: React.ComponentProps<typeof Animated.View>['style']
}): React.ReactElement {
  const eased = useAnimatedStyle(() =>
    diameter == null
      ? {}
      : {
          width: diameter.value,
          height: diameter.value,
          borderRadius: diameter.value / 2
        }
  )
  return (
    <Animated.View
      testID="Roster mic"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1,
          borderColor: CONTROL_COLORS.micOff.border,
          backgroundColor: CONTROL_COLORS.micOff.bottom,
          alignItems: 'center',
          justifyContent: 'center'
        },
        diameter != null && eased,
        style
      ]}
    >
      <ButtonIcon
        name="mic_off"
        size={1.5}
        color={CONTROL_COLORS.micOff.text}
      />
    </Animated.View>
  )
}
