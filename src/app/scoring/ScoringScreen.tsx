import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  Dimensions,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import {
  type DictationModel,
  REQUEST_DEADLINE_MS,
  type RosterEntry,
  type SwapSidesAnswer,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import type { TagTarget } from '../../common/eventTags'
import { fieldersOf } from '../../common/gameRules/play'
import { isSoftball } from '../../common/gameRules/types'
import { gamePlayerNames } from '../../common/replay/replayNames'
import { managesRoster } from '../../common/roles'
import type { ScoringAction } from '../../common/scoring/actions'
import { rulesOf } from '../../common/scoring/gameRules'
import { begun, withEmptySpots } from '../../common/scoring/lineup'
import { undoLength } from '../../common/scoring/lineupHistory'
import {
  type PlaysLost,
  playsLost,
  resetsPlays,
  resetWarning,
  SWAP_SCORED_ELSEWHERE,
  swapEffect,
  WITHDRAWN_GAME
} from '../../common/scoring/playsLost'
import { withoutReaderNames } from '../../common/scoring/readerNames'
import {
  awaitingResult,
  closesAutomatically,
  completesHitOffer,
  forcedFrom,
  groundOfferAt,
  runnerDecisionError as baseOccupiedError,
  undoesHitOffer
} from '../../common/scoring/rules'
import type { ScoringMutation } from '../../common/scoring/scoringMutation'
import {
  samePlayAction,
  type ScoringSession as GameSession
} from '../../common/scoring/session'
import type { DefaultLineups } from '../../common/scoring/startingSetup'
import {
  type GameState,
  isSelfPitch,
  setupOf
} from '../../common/scoring/state'
import type { SwapDocumentsEffect } from '../../common/scoring/swapDocuments'
import type { GameRulesAnswer } from '../../common/servedGameRules'
import type { WalkUpSong } from '../../common/walkUpSong'
import {
  type ModalPresence,
  useModalPresence
} from '../components/modalPresence'
import { type NoticeCovers, noticeCovers } from '../components/noticeCovers'
import { UnsavedChangesModal } from '../components/UnsavedChangesModal'
import { useMotionPreference } from '../components/useMotionPreference'
import type { BallArcState } from '../field/ballArcModel'
import { BaseballScreen, FieldKeeper } from '../field/BaseballScreen'
import type { FieldPlayer } from '../field/fieldModel'
import { createRelay, type Relay, useRelay } from '../field/fieldPropsRelay'
import {
  scoringMenuFrame,
  toastTopBelow,
  WEB_MENU_BUTTON
} from '../field/fieldSafeArea'
import type { BaseProjection } from '../field/fieldTypes'
import { scoringFrame } from '../field/scoringFrame'
import { homeRunKind, homeRunLabel } from '../field/stadiumBoundary'
import {
  scoringBand,
  useFieldInsets,
  useFieldSurface
} from '../field/useFieldSurface'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { lstrings } from '../locales/strings'
import type { Route } from '../navigation/routes'
import { scoringRotation } from '../player/multiCam/orientationLock'
import { CachingClient, type QueuedSwap } from '../sync/cachingClient'
import { supersededTag, type TagAcknowledgment } from '../sync/tagRevisions'
import {
  SERVER_COPY_PENDING,
  useHeldGameControl,
  useOutboxNotice,
  useOutboxSummary,
  usePhoneOffline
} from '../sync/useOffline'
import { whenBack } from '../sync/whenBack'
import { useTheme } from '../theme/ThemeContext'
import {
  NO_WALK_UP_MUSIC,
  useWalkUpNote,
  type WalkUpRosters
} from '../walkup/useWalkUpNote'
import { WalkUpControl } from '../walkup/WalkUpControl'
import type { WalkUpMusic } from '../walkup/walkUpMusicTypes'
import {
  appleMusicIds,
  type ReadinessStore,
  useWalkUpReadiness
} from '../walkup/walkUpReadiness'
import { WalkUpReadinessModals } from '../walkup/WalkUpReadinessModals'
import { startingAngle, trajectoryLabel } from './battedBall'
import {
  battedBallField,
  fieldStageInstruction,
  tagBases
} from './battedBallField'
import { candidateNames } from './candidateNames'
import {
  assignDefender,
  assignSelfPitch,
  battingWarningKey,
  emptyDefensePlayers,
  fielderRefOf,
  lineupCountMessage,
  missingDefense,
  setupEditable,
  shortPlayerNames,
  withRosterDetails,
  withUnchangedSidesFrom,
  withVisibleLineups
} from './currentSetup'
import { DefensiveRosterSheet } from './DefensiveRosterSheet'
import {
  type DictatedRoster,
  openDictatedRosters,
  rosterReply
} from './dictatedRoster'
import { useDictationControls } from './DictationButton'
import { doublePlayRows } from './doublePlay'
import { EasedMessage } from './EasedMessage'
import { EndGameConfirmation } from './EndGameConfirmation'
import { ErrorCreditSheet } from './ErrorCreditSheet'
import { EventTagEditor } from './EventTagEditor'
import { FIELD_SCALE, FieldMotion, FROM_NOTHING } from './FieldMotion'
import { guestRenames, sendGuestRenames } from './guestRenames'
import { useTeamTaken } from './heardLineups'
import { MoreMenu } from './MoreMenu'
import { OutcomeControls } from './OutcomeControls'
import { OverridesEditor } from './OverridesEditor'
import { addPlaceholderPlayers } from './placeholderPlayers'
import { gameSaved, planTeamsOf, usePlanInnings } from './planInning'
import { PlanSyncNotice } from './PlanSyncNotice'
import {
  describeCompletedPlays,
  describeEntryPlays,
  describeLastPlay,
  describePlay
} from './playDescription'
import {
  addRosteredPlayer,
  type PlayerDraft,
  rosterPlayerBody
} from './playerDraft'
import { usePriorRunnerCorrection } from './priorRunnerCorrection'
import { practiceTarget, useDictationHandover } from './rosterDictation'
import { sameValue } from './rosterDirty'
import {
  RosterEditor,
  type RosterEditorDraft,
  type RosterEditorHandle,
  type RosterMode,
  useRosterEditorState
} from './RosterEditor'
import {
  type GameChanges,
  listen,
  type RosterLineups,
  useRosterLive
} from './rosterLive'
import { RotateToPortrait, usePhoneLandscape } from './RotateToPortrait'
import { RuleChoicesSheet } from './RuleChoicesSheet'
import { chainAllowed, chainDropError } from './runnerChain'
import { RunnerControls } from './RunnerControls'
import type { RunnerDragView } from './runnerDrag'
import { RunnerDragTargets } from './RunnerDragTargets'
import { scoringAudio } from './scoringAudio'
import { runnerDecisionError } from './scoringFlow'
import { ScoringFollow } from './scoringFollow'
import {
  actsOnOpening,
  atRest,
  copyState,
  planInningWaits,
  resumedScoringState,
  rosterRefusal,
  type SavedUndone,
  scoringReducer,
  type ScoringScreenModel,
  scoringScreenModel,
  scoringScreenReducer,
  sessionAt
} from './scoringMachine'
import { SCORING_MENU, ScoringMenuButton } from './ScoringMenuAppearance'
import { scoringFieldPlayers } from './scoringMotion'
import {
  outranksEvent,
  type SaveStatus,
  scoringNotice,
  useReconnectSaving,
  useRuleNotice,
  useRuleNoticeTime
} from './scoringNotice'
import { ScoringNoticeBar } from './ScoringNoticeBar'
import { scoringPreferences } from './scoringPreferences'
import type { OpenedReads } from './scoringReads'
import { withoutPrivateNames, withPublicNames } from './scoringRosterCache'
import { rosterStaffSide, scorekeeperSide } from './scoringRosterEdit'
import {
  baseIds,
  battingSide,
  bottomActionsAllowed,
  canSwitchBatter,
  fieldingSide,
  scoreboardFor
} from './scoringSelectors'
import { ScoringSettings } from './ScoringSettings'
import { ScoringButton, ScoringSheet } from './ScoringSheet'
import {
  DEFAULT_LINEUP_WAIT_MS,
  defaultsOf,
  DevelopmentScoringSource,
  type HeldOpening,
  type ScoringSource
} from './scoringSource'
import {
  type HistoryEntry,
  isPosition,
  type Position,
  type ScoringEvent,
  type Side
} from './scoringTypes'
import {
  type GameReplaced,
  type OpenedGame,
  replacedReport,
  useGameReplaced
} from './sidesSwapped'
import { TagBaseLabels } from './TagBaseLabels'
import { TiebreakerBases, TiebreakerSheet } from './TiebreakerSheets'
import { dictationUrl } from './useDictation'
import { HeldSheet, HeldSheets, useDismissalWait } from './useHeldSheet'
import { useHomeRunCelebration } from './useHomeRunCelebration'
import { useMenuEscape } from './useMenuEscape'
import { useScoringClock } from './useScoringClock'
import { useScoringExit } from './useScoringExit'
import { useTiebreakerSetup } from './useTiebreakerSetup'

export interface ScoringScreenProps {
  /** Projected field landmarks in scoring-root points. */
  onBaseProjection?: (value: BaseProjection) => void
  active?: boolean
  onEditPlayer?: (userId: string, name: string, teamId: string) => void
  onSettingsRefresh?: (refresh: () => void) => () => void
  onBeforeLeave?: (check: () => Promise<boolean>) => () => void
  allowNavigation?: (route: Route) => boolean
  onNavigationApproved?: () => void
  client: TeamStationClient
  gameId: string
  userId?: string | number
  onExit: () => void
  source?: ScoringSource
  /**
   * The phone's music, for the batter's walk-up note. The web's has nothing
   * to play, and then the note never shows.
   */
  music?: WalkUpMusic
  /** Finds a walk-up song on this phone, as a handle `music` plays. */
  resolveSong?: (
    song: WalkUpSong,
    owner: { teamId: string; userId: string }
  ) => Promise<string | null>
  /** Whether an Apple Music clip fades on the phone's volume. */
  fadeAppleMusic?: boolean
  /** Where this device remembers what it has said about offline songs. */
  readiness?: ReadinessStore
  /**
   * The app's game socket. A saved game follows it: another device's plays
   * and lineups are read in once the screen is at rest.
   */
  socket?: GameChanges
  /** How long the swap notice stays up once drawn; for tests. */
  swapNoticeMs?: number
  /**
   * A practice game, which the server does not have. It takes voice scoring,
   * everybody in it may be edited here, and the browser's Back lands on
   * `returnTo`.
   */
  practice?: { returnTo: Route }
}
/** How long the notice that home and away were swapped stays up. */
const SWAP_NOTICE_MS = 8000

/**
 * Where the notice bar stands: on the field, in front of Set Team Rosters, or
 * where an add's line would not be seen, the whole screen or the bar itself
 * being taken.
 */
type BarPlace = 'field' | 'rosters' | 'taken'

/**
 * What keeps the notice bar from showing an add's line: `noticeCovers`, Set
 * Team Rosters let off while the bar is in front of it, and the bar being
 * taken, as it is until the panel says where it stands.
 */
function barCovers(
  modals: ModalPresence
): NoticeCovers & { handleBarPlace: (place: BarPlace) => void } {
  let place: BarPlace = 'taken'
  const listeners = new Set<() => void>()
  const covers = noticeCovers(modals, () => (place === 'rosters' ? 1 : 0))
  return {
    covered: () => place === 'taken' || covers.covered(),
    subscribe: listener => {
      listeners.add(listener)
      const stop = covers.subscribe(listener)
      return () => {
        listeners.delete(listener)
        stop()
      }
    },
    handleBarPlace: next => {
      place = next
      for (const listener of [...listeners]) listener()
    }
  }
}
/** What the open game was opened on. */
interface ShownReads extends OpenedReads {
  /**
   * A side opened without its roster, and its lineup has not been filled
   * from it since.
   */
  partial: boolean
}
/** The defaults a late side was filled from, and whether it wants more. */
type FilledFrom = Pick<ShownReads, 'defaults' | 'partial'>
/** What a swap of the screen's own opens the game again on, read from nothing. */
interface SwappedOpening {
  reads: ShownReads
  held: HeldOpening
  away: RosterEntry[]
  home: RosterEntry[]
}
const NOTHING_LOST: PlaysLost = { atBats: 0, innings: 0 }
/** A scoring screen that saves was given a client that queues nothing. */
export const PERSISTENT_NEEDS_QUEUE =
  'Persistent scoring needs the queued client'

export function ScoringScreen(props: ScoringScreenProps): React.ReactElement {
  const reducedMotion = useMotionPreference()
  useEffect(() => {
    if (props.active === false) return
    const rotation = scoringRotation(
      NativeModules.TSOrientation,
      Dimensions.get('screen')
    )
    rotation.allow()
    return rotation.restore
  }, [props.active])
  const theme = useTheme()
  const [opened, setOpened] = useState<GameSession>()
  const [visibleDefaults, setVisibleDefaults] = useState<DefaultLineups>({})
  const [rosters, setRosters] = useState<WalkUpRosters>({})
  /** The game's guests, whose accounts a correction of their names renames. */
  const [guests, setGuests] = useState<RosterEntry[]>([])
  const music = props.music ?? NO_WALK_UP_MUSIC
  // Both teams' Apple Music walk-up songs, once the game and its rosters
  // are read: they go into the phone's library on the way in.
  const walkUpIds = useMemo(
    () =>
      opened == null
        ? null
        : appleMusicIds(
            Object.values(rosters).flatMap(roster =>
              roster.map(entry => entry.walkUpSong)
            )
          ),
    [opened, rosters]
  )
  const [overlay, setOverlay] = useState(false)
  const readiness = useWalkUpReadiness(music, walkUpIds, {
    screen: 'scoring',
    blocked: overlay || props.active === false,
    store: props.readiness
  })
  const [rosterRights, setRosterRights] = useState<Record<string, boolean>>({})
  const [rosterDefaultSide, setRosterDefaultSide] = useState<Side>()
  const [keeperSide, setKeeperSide] = useState<Side>()
  const [detailsLoading, setDetailsLoading] = useState(false)
  const [detailsProblem, setDetailsProblem] = useState<string>()
  const rosterRevision = useRef(0)
  const authorizationRevision = useRef(0)
  const authorizationPending = useRef(false)
  const rightsRef = useRef(rosterRights)
  /**
   * The rights the game was opened with: its players' full names
   * (`withReaderNames`) are theirs, and hidden once they are gone.
   */
  const openedRights = useRef<Record<string, boolean>>({})
  const openedContext = useRef<
    | {
        client: TeamStationClient
        gameId: string
        userId: ScoringScreenProps['userId']
        source: ScoringSource
        session: GameSession
      }
    | undefined
  >(undefined)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  /** The open `opened` came from: the scoring panel is that open's. */
  const [openedAttempt, setOpenedAttempt] = useState(0)
  /**
   * The teams the game was read with as it opened, and its play
   * generation: the rosters, rights and staff side this screen holds are
   * theirs, and its session's plays that generation's.
   */
  const [openedSides, setOpenedSides] = useState<OpenedGame>()
  /** Says, once the game opened again, that its sides were swapped. */
  const [swapNotice, setSwapNotice] =
    useState<ReturnType<typeof replacedReport>>()
  /** The phone gave up its edits, and the server's copy has not come. */
  const [copyPending, setCopyPending] = useState(false)
  // Held edits given up while a page is over the scorer (a player's page
  // shows the banner, whose list can give them up): open the game again,
  // as the scorer's own notice does, once per clear and per game.
  // Open, the game is this screen's: the phone's offline set keeps its
  // documents and leaves its changes to the screen.
  useEffect(() => {
    if (!(props.client instanceof CachingClient)) return
    return props.client.holdGame(props.gameId)
  }, [props.client, props.gameId])
  const heldHere = useHeldGameControl(props.client, props.gameId) != null
  const heldBefore = useRef({ gameId: props.gameId, held: heldHere })
  useEffect(() => {
    const before = heldBefore.current
    if (
      before.gameId === props.gameId &&
      before.held &&
      !heldHere &&
      props.active === false
    )
      setRetry(value => value + 1)
    heldBefore.current = { gameId: props.gameId, held: heldHere }
  }, [props.gameId, heldHere, props.active])
  const surface = useFieldSurface('scoring', props.active !== false)
  const practising = props.practice != null
  const fallback = useMemo(() => new DevelopmentScoringSource(), [])
  const source: ScoringSource = props.source ?? fallback
  // A game that saves goes through the queue, on the web as on the phone.
  if (source.persistent === true && !(props.client instanceof CachingClient))
    throw new Error(PERSISTENT_NEEDS_QUEUE)
  // Every action is stamped on the server's clock, measured while this is open.
  useEffect(() => source.keepTime?.(), [source])
  /** What the open game was opened on: what a swap of its own opens over. */
  const shownReads = useRef<ShownReads | undefined>(undefined)
  /**
   * The teams whose roster was not on the device when scoring opened: their
   * records field them (`standInSides`) until a roster read lists them.
   */
  const standInTeams = useRef(new Set<string>())
  /**
   * The rosters the session last filled a late side from, by team: a swap of
   * the screen's own opens on them where its own read has listed nobody.
   */
  const filledRosters = useRef<WalkUpRosters>({})
  /**
   * Keeps the defaults a late side of `session` was filled from, while it is
   * the game on screen: a swap of the screen's own opens on them, and a side
   * a save left unseen is shown from them, as from those of the open.
   */
  const keepDefaults = useCallback(
    (
      session: GameSession | undefined,
      filled: FilledFrom,
      from: WalkUpRosters
    ): void => {
      if (
        session == null ||
        shownReads.current == null ||
        openedContext.current?.session !== session
      )
        return
      shownReads.current = { ...shownReads.current, ...filled }
      filledRosters.current = from
      setVisibleDefaults(filled.defaults)
    },
    []
  )
  const latestDefaults = useCallback(
    (): DefaultLineups => shownReads.current?.defaults ?? {},
    []
  )
  /** The open a swap of this screen's own made already, read from nothing. */
  const adopted = useRef<number | undefined>(undefined)
  const retryRef = useRef(retry)
  retryRef.current = retry
  /** The game the screen opened, on screen from now: the scoring panel's. */
  const showOpened = (
    reads: ShownReads,
    value: GameSession,
    attempt: number
  ): void => {
    const { game, roles, rights, defaults } = reads
    const away = reads.rosters[game.awayTeamId]
    const home = reads.rosters[game.homeTeamId]
    shownReads.current = reads
    setOpenedSides({
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      generation: value.generation ?? game.generation
    })
    rightsRef.current = rights
    openedRights.current = { ...rights }
    setRosterRights(rights)
    setRosterDefaultSide(
      rosterStaffSide(roles, game.awayTeamId, game.homeTeamId)
    )
    setKeeperSide(scorekeeperSide(roles, game.awayTeamId, game.homeTeamId))
    openedContext.current = {
      client: props.client,
      gameId: props.gameId,
      userId: props.userId,
      source,
      session: value
    }
    // A practice game's players are its own from here on: no roster is held
    // that could say otherwise of one the scorer has changed.
    setRosters(
      practising ? {} : { [game.awayTeamId]: away, [game.homeTeamId]: home }
    )
    setGuests([...game.guestPlayers.away, ...game.guestPlayers.home])
    setVisibleDefaults(defaults)
    setCopyPending(false)
    setFailed(false)
    setOpenedAttempt(attempt)
    setOpened(value)
  }
  useEffect(() => {
    let live = true
    const attempt = retry
    // A swap of this screen's own opened the game again already.
    if (adopted.current === attempt) {
      adopted.current = undefined
      return () => {
        live = false
      }
    }
    // The same game opened again (a swap, a reread, a retry): the scorer
    // stays on screen as it was until the game opened again replaces it,
    // with no loading view between them.
    const shown = openedContext.current
    const reopening =
      shown?.client === props.client &&
      shown.gameId === props.gameId &&
      shown.userId === props.userId &&
      shown.source === source
    if (!reopening) {
      setOpened(undefined)
      setVisibleDefaults({})
      setRosters({})
      filledRosters.current = {}
      setGuests([])
      authorizationPending.current = false
      rightsRef.current = {}
      openedRights.current = {}
      setRosterRights({})
      setRosterDefaultSide(undefined)
      setKeeperSide(undefined)
    }
    setFailed(false)
    const load = async (): Promise<void> => {
      // Every read the screen waits on as it opens is the stored one when
      // there is one (the queue's swapped documents after a swap), read from
      // the server behind it. Beside the game itself, none waits on the
      // network: with nothing stored it opens on a stand-in, and hears of
      // the server's answer once it is stored (#358).
      // With nothing stored, the server's answer is waited for a moment:
      // on a working connection it comes first, so a new game starts from
      // its rosters and defaults; a stalled server costs no more than that.
      const alone = { gameId: props.gameId, waitMs: DEFAULT_LINEUP_WAIT_MS }
      const game = await props.client.game(props.gameId, { storedFirst: true })
      // A practice game is anybody's to change: no role is read for it.
      const roles = practising
        ? undefined
        : await props.client
            .myRoles({ storedOrNothing: alone })
            .catch(() => undefined)
      const standInSides: Side[] = []
      const notStored = (caught: unknown): boolean =>
        caught instanceof HttpError && caught.code === 'notStored'
      const rights = {
        [game.awayTeamId]: managesRoster(roles, game.awayTeamId),
        [game.homeTeamId]: managesRoster(roles, game.homeTeamId)
      }
      // The rosters wait one wait between them: a full-name roster refused
      // within it falls back to the plain one for what is left of it.
      const rostersBy = Date.now() + DEFAULT_LINEUP_WAIT_MS
      const plainRoster = async (
        teamId: string,
        side: Side,
        /** Waited for already, as the full-name roster: what is stored only. */
        waited = false
      ): Promise<RosterEntry[]> => {
        try {
          return await props.client.roster(teamId, {
            storedOrNothing: waited
              ? { gameId: props.gameId }
              : {
                  gameId: props.gameId,
                  waitMs: Math.max(0, rostersBy - Date.now())
                }
          })
        } catch (caught: unknown) {
          if (!notStored(caught)) throw caught
          // Not on this device yet: its records field the side until it is.
          standInSides.push(side)
          return []
        }
      }
      const loadRoster = async (
        teamId: string,
        side: Side
      ): Promise<RosterEntry[]> => {
        try {
          return await props.client.roster(teamId, {
            includeFullNames: rights[teamId],
            storedOrNothing: alone
          })
        } catch (caught: unknown) {
          if (notStored(caught)) {
            // Its full names are read behind; the plain roster stands in.
            if (rights[teamId]) {
              rights[teamId] = false
              return withoutPrivateNames(await plainRoster(teamId, side, true))
            }
            standInSides.push(side)
            return []
          }
          if (
            rights[teamId] &&
            caught instanceof HttpError &&
            ['unauthorized', 'forbidden', 'notFound'].includes(caught.code)
          ) {
            rights[teamId] = false
            return withoutPrivateNames(await plainRoster(teamId, side))
          }
          // An unavailable roster is not an empty team: reconciliation would
          // otherwise remove the saved lineup and defense. Offer load retry.
          throw caught
        }
      }
      const [away, home, defaults] = await Promise.all([
        loadRoster(game.awayTeamId, 'away'),
        loadRoster(game.homeTeamId, 'home'),
        defaultsOf(props.client, game, true, false, alone)
      ])
      // The open itself may read the game again (plays an older build kept,
      // refused as stale), and fill the side before there is a session.
      const late: {
        session?: GameSession
        filled?: FilledFrom
        from?: WalkUpRosters
      } = {}
      const value: GameSession = await source.open(
        game,
        away,
        home,
        undefined,
        {
          storedFirst: true,
          storedOrNothing: alone,
          standInSides,
          defaults,
          onDefaults: (filledFrom, partial, from) => {
            late.filled = { defaults: filledFrom, partial }
            late.from = from
            keepDefaults(late.session, late.filled, from)
          }
        }
      )
      late.session = value
      if (!live) return
      filledRosters.current = late.from ?? {}
      standInTeams.current = new Set(
        standInSides.map(side =>
          side === 'away' ? game.awayTeamId : game.homeTeamId
        )
      )
      showOpened(
        {
          game,
          roles,
          rights,
          rosters: { [game.awayTeamId]: away, [game.homeTeamId]: home },
          defaults,
          partial: standInSides.length > 0,
          ...late.filled
        },
        value,
        attempt
      )
    }
    load().catch(() => {
      if (!live) return
      // What was on screen is not this game any more: the failure shows.
      openedContext.current = undefined
      setOpened(undefined)
      setFailed(true)
    })
    return () => {
      live = false
    }
    // `showOpened` sets state and reads refs, the same each draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.client, props.gameId, props.userId, source, retry, practising])
  /**
   * Reads the person's roles and both teams' rosters again. `quiet`, behind
   * a roster sheet that already lists them: what is shown stays, with the
   * rights it was read with, until the new read replaces it.
   */
  const refreshDetails = useCallback(
    async (quiet = false): Promise<void> => {
      if (opened == null || practising) return
      let revision = ++rosterRevision.current
      const authorization = ++authorizationRevision.current
      const teams = Object.values(opened.resumable().state.gameData.teams).map(
        team => team.id
      )
      const keep =
        quiet &&
        !authorizationPending.current &&
        teams.every(id => rightsRef.current[id] != null)
      setDetailsProblem(undefined)
      if (!keep) {
        setDetailsLoading(true)
        authorizationPending.current = true
        rightsRef.current = {}
        setRosterRights({})
        setRosterDefaultSide(undefined)
      }
      let rolesRead = false
      try {
        const roles = await props.client.myRoles()
        rolesRead = true
        if (authorization !== authorizationRevision.current) return
        authorizationPending.current = false
        const rights = Object.fromEntries(
          teams.map(id => [id, managesRoster(roles, id)])
        )
        rightsRef.current = rights
        setRosterRights(rights)
        const { away, home } = opened.resumable().state.gameData.teams
        setRosterDefaultSide(rosterStaffSide(roles, away.id, home.id))
        setKeeperSide(scorekeeperSide(roles, away.id, home.id))
        setRosters(held =>
          Object.fromEntries(
            Object.entries(held).map(([id, rows]) => [
              id,
              rights[id] ? rows : withPublicNames(rows)
            ])
          )
        )
        // A save may finish while roles are pending. Start this data read after
        // that acknowledgment, without discarding the current permission proof.
        revision = rosterRevision.current
        const entries = await Promise.allSettled(
          teams.map(
            async id =>
              await props.client.roster(id, { includeFullNames: rights[id] })
          )
        )
        if (authorization !== authorizationRevision.current) return
        if (revision === rosterRevision.current) {
          const refused = entries.map(
            entry =>
              entry.status === 'rejected' &&
              entry.reason instanceof HttpError &&
              ['unauthorized', 'forbidden', 'notFound'].includes(
                entry.reason.code
              )
          )
          const currentRights = Object.fromEntries(
            teams.map((id, index) => [id, rights[id] && !refused[index]])
          )
          rightsRef.current = currentRights
          setRosterRights(currentRights)
          // A roster read lists its side: its records stand in no longer.
          teams.forEach((id, index) => {
            if (entries[index].status === 'fulfilled')
              standInTeams.current.delete(id)
          })
          setRosters(held =>
            Object.fromEntries(
              teams.map((id, index) => {
                const entry = entries[index]
                // A fresh read names its reader; held rows, whose reader
                // may no longer read them, take the public label.
                if (entry.status === 'fulfilled')
                  return [
                    id,
                    currentRights[id]
                      ? entry.value
                      : withoutPrivateNames(entry.value)
                  ]
                const rows = held[id] ?? []
                return [id, currentRights[id] ? rows : withPublicNames(rows)]
              })
            )
          )
          // Behind a sheet that lists them, rosters that could not be read
          // again stay as they were, unsaid.
          if (
            entries.some(
              (entry, index) =>
                entry.status === 'rejected' &&
                (keep
                  ? refused[index]
                  : !refused[index] || rights[teams[index]])
            )
          )
            setDetailsProblem('Unable to refresh the roster. Please try again.')
        } else {
          // A successful save invalidated this captured read. Reconcile fresh
          // data so every team's authorized names return with the current values.
          await refreshDetails()
        }
      } catch (caught: unknown) {
        if (authorization === authorizationRevision.current) {
          const refusedNow =
            caught instanceof HttpError &&
            ['unauthorized', 'forbidden', 'notFound'].includes(caught.code)
          // A quiet read the network kept from answering keeps what it had.
          if (keep && !refusedNow && !rolesRead) {
            authorizationPending.current = false
            return
          }
          if (!rolesRead || refusedNow) {
            rightsRef.current = {}
            setRosterRights({})
            setRosters(held =>
              Object.fromEntries(
                Object.entries(held).map(([id, rows]) => [
                  id,
                  withPublicNames(rows)
                ])
              )
            )
          }
          if (rolesRead && revision !== rosterRevision.current) {
            await refreshDetails()
          } else {
            setDetailsProblem('Unable to refresh the roster. Please try again.')
          }
        }
      } finally {
        if (authorization === authorizationRevision.current) {
          authorizationPending.current = false
          setDetailsLoading(false)
        }
      }
    },
    [opened, props.client, practising]
  )
  const wasActive = useRef(props.active !== false)
  const returning = props.active !== false && !wasActive.current
  // The teams whose full names the held game and rosters stop showing: every
  // team while the reader's rights are asked again, and a team whose rights
  // the game was opened with are gone.
  const hiddenKey =
    openedSides == null
      ? ''
      : [openedSides.awayTeamId, openedSides.homeTeamId]
          .filter(
            id =>
              returning ||
              authorizationPending.current ||
              (openedRights.current[id] && !rosterRights[id])
          )
          .join('\n')
  const hiddenTeams = useMemo(
    () => (hiddenKey === '' ? [] : hiddenKey.split('\n')),
    [hiddenKey]
  )
  const { onSettingsRefresh } = props
  useEffect(() => {
    const active = props.active !== false
    if (active && !wasActive.current) refreshDetails().catch(() => undefined)
    wasActive.current = active
  }, [props.active, refreshDetails])
  useEffect(() => {
    let live = true
    const remove = onSettingsRefresh?.(() => {
      // Replies do not establish commit order. Fetch current server values;
      // refresh revisions prevent a captured older read from replacing them.
      if (live) refreshDetails().catch(() => undefined)
    })
    return () => {
      live = false
      remove?.()
    }
  }, [onSettingsRefresh, refreshDetails])
  useEffect(
    () => () => {
      ++rosterRevision.current
      ++authorizationRevision.current
    },
    [props.client, props.gameId, props.userId, source, retry]
  )
  // Home and away swapped under the open game: it is opened again, as a
  // retry opens it, on its new sides with their rosters, and the scorer is
  // told. Another device's swap or reset waits for a save on its way to
  // come back first; a swap of this screen's own opens at once.
  const reopenedFrom = useRef<GameSession>(undefined)
  // A wait for a save on its way, stopped when the screen moves on.
  const waitingForSave = useRef<(() => void) | undefined>(undefined)
  useEffect(
    () => () => {
      waitingForSave.current?.()
      waitingForSave.current = undefined
    },
    [opened]
  )
  // The game on screen is the one last opened: not one kept on screen while
  // it opens again, which nothing reads, saves or reopens any more.
  const reopened = opened != null && openedAttempt === retry
  /** The session a swap replaced, kept on screen until the new one opens. */
  const [closedSession, setClosedSession] = useState<GameSession>()
  /**
   * The game whose panel a swap of this screen's own replaces. Its sheet is
   * drawn empty first, alone, without drawing the panel again: a sheet that
   * went with the panel would be taken down after it, sliding over the
   * swapped game. Before that draw is shown, the swapped game replaces the
   * panel (`OnVanished`, `replaceVanished`).
   */
  const [vanishing] = useState(() =>
    createRelay<GameSession | undefined>(undefined)
  )
  /** The swapped game, opened, that replaces the panel `vanishing` names. */
  const replacing = useRef<{
    reads: ShownReads
    value: GameSession
    attempt: number
    context: (typeof openedContext)['current']
  }>(undefined)
  const replaceVanished = useCallback((): void => {
    const next = replacing.current
    if (next == null) return
    replacing.current = undefined
    // Opened again since, or read again (the server refused the swap): that
    // open stands, and this one is let go.
    if (
      openedContext.current !== next.context ||
      retryRef.current !== next.attempt - 1
    ) {
      next.value.close()
      vanishing.set(undefined)
      return
    }
    adopted.current = next.attempt
    showOpened(next.reads, next.value, next.attempt)
    setRetry(next.attempt)
    // `showOpened` sets state and reads refs, the same each draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vanishing])
  const reopenReplaced = useCallback(
    (change: GameReplaced, own = false, swapped?: SwappedOpening): boolean => {
      const session = opened
      // Once for each opened game, however many callers find the change.
      if (session == null || !reopened || reopenedFrom.current === session)
        return false
      reopenedFrom.current = session
      // Its changes name the old sides, or plays a reset deleted: it saves
      // nothing more. A swap of this screen's own went behind its changes on
      // the queue, which sends the writes ahead of a swap before it.
      session.close()
      setClosedSession(session)
      if (!own) {
        // Another device's swap or reset was accepted first (#260). A save
        // on its way is waited for: one that landed before it went with it,
        // and one refused as stale is lost, with what its rebase dropped
        // and what was not saved. On a phone the queue stops sending the
        // game at once, and once what of it is on its way is answered, the
        // writes it still holds for the game are given up, as Use Server's
        // Copy does, and counted: they name the old sides, or plays the
        // reset deleted, with no swap of this phone's ahead of them.
        const client = props.client
        const given =
          client instanceof CachingClient
            ? client.giveUpGame(props.gameId).catch(() => ({
                lost: 0,
                unsure: 0
              }))
            : Promise.resolve({ lost: 0, unsure: 0 })
        const reopen = (): void => {
          given
            .then(({ lost, unsure }) => {
              // Counted once the queue is through: a save it cut off was
              // handed back to the session, which no longer counts it. One
              // still on its way, waited for no longer, may yet be kept.
              const unsaved = session.lostToSwap + session.pending
              const out = session.saving ? unsaved : 0
              setSwapNotice(
                replacedReport(change, unsaved - out + lost, out + unsure)
              )
              setRetry(value => value + 1)
            })
            .catch(() => undefined)
        }
        if (!session.saving) {
          reopen()
          return false
        }
        // The save on its way is waited for no longer than a request is
        // (#237): past that, what it covers and what is unsaved is counted
        // as lost, and its late answer, or its rebase's reads, are let go.
        const stopWaiting = (): void => {
          unsubscribe()
          clearTimeout(deadline)
          waitingForSave.current = undefined
        }
        const unsubscribe = session.subscribe(() => {
          if (session.saving) return
          stopWaiting()
          reopen()
        })
        const deadline = setTimeout(() => {
          stopWaiting()
          reopen()
        }, REQUEST_DEADLINE_MS)
        waitingForSave.current = stopWaiting
        return false
      }
      setSwapNotice(replacedReport(change, 0))
      if (swapped == null) {
        setRetry(value => value + 1)
        return false
      }
      // A swap of this screen's own opens at once on the copy it swapped,
      // reading nothing: the panel it replaces is gone in the same draw.
      const attempt = retryRef.current + 1
      const context = openedContext.current
      const replacement: {
        session?: GameSession
        filled?: FilledFrom
        from?: WalkUpRosters
      } = {}
      source
        .open(swapped.reads.game, swapped.away, swapped.home, swapped.held, {
          storedFirst: true,
          // A side whose roster is still not on the device keeps what its
          // records field, on its new side.
          standInSides: (['away', 'home'] as const).filter(side => {
            const team =
              side === 'away'
                ? swapped.reads.game.awayTeamId
                : swapped.reads.game.homeTeamId
            return (
              standInTeams.current.has(team) &&
              filledRosters.current[team] == null
            )
          }),
          onDefaults: (filledFrom, partial, from) => {
            replacement.filled = { defaults: filledFrom, partial }
            replacement.from = from
            keepDefaults(replacement.session, replacement.filled, from)
          }
        })
        .then(value => {
          replacement.session = value
          if (openedContext.current !== context) {
            value.close()
            return
          }
          if (replacement.from != null) filledRosters.current = replacement.from
          // First the panel it replaces takes its sheet away, then, before
          // that is drawn, the swapped game replaces the panel.
          replacing.current = {
            reads: { ...swapped.reads, ...replacement.filled },
            value,
            attempt,
            context
          }
          vanishing.set(session)
        })
        .catch(() => {
          if (openedContext.current === context) setRetry(value => value + 1)
        })
      return true
    },
    [
      opened,
      reopened,
      props.client,
      props.gameId,
      source,
      vanishing,
      keepDefaults
    ]
  )
  /**
   * What a swap of this screen's own opens the game again on: the copy the
   * swap wrote, and, from what the screen opened on, the person's roles and
   * rights and the teams' rosters, the defaults by their new sides.
   */
  const swappedOpening = (
    swapped: QueuedSwap['swapped']
  ): SwappedOpening | undefined => {
    const shown = shownReads.current
    const opening: { reads: ShownReads; held: HeldOpening } | undefined =
      swapped == null || shown == null
        ? undefined
        : (() => {
            const defaults = {
              ...(shown.defaults.home === undefined
                ? {}
                : { away: shown.defaults.home }),
              ...(shown.defaults.away === undefined
                ? {}
                : { home: shown.defaults.away })
            }
            return {
              reads: {
                ...shown,
                game: swapped.game,
                rights: rightsRef.current,
                // As the screen holds them now: a player added since is on. A
                // team its own read has not listed yet has those its session
                // was filled from, with no name only its staff may read.
                rosters: Object.fromEntries(
                  Object.entries(rosters).map(([id, rows]) => {
                    const from = standInTeams.current.has(id)
                      ? withoutPrivateNames(filledRosters.current[id] ?? [])
                      : []
                    const known = new Set(from.map(row => row.gumboId))
                    return [
                      id,
                      [...from, ...rows.filter(row => !known.has(row.gumboId))]
                    ]
                  })
                ),
                defaults
              },
              held: {
                events: swapped.events,
                defaults,
                partial: shown.partial
              }
            }
          })()
    if (opening == null) return undefined
    const away = opening.reads.rosters[opening.reads.game.awayTeamId]
    const home = opening.reads.rosters[opening.reads.game.homeTeamId]
    if (away == null || home == null) return undefined
    return { ...opening, away, home }
  }
  const readSides = useCallback(
    async (): Promise<OpenedGame> => await props.client.game(props.gameId),
    [props.client, props.gameId]
  )
  // While the queue still holds a swap of this game, the server's copy has
  // other sides or another play generation than this device's: a notice or
  // a read naming them is the server taking up a swap this device already
  // made, not another device's. Once the swaps are sent (or the
  // queue is held, which says so itself) the game is read again and
  // compared, as when the screen opened.
  const outbox = useOutboxSummary(props.client)
  const ownSwapsOut =
    props.client instanceof CachingClient &&
    (outbox == null ||
      ((outbox.swaps?.[props.gameId] ?? 0) > 0 &&
        outbox.games[props.gameId] == null))
  useGameReplaced(
    props.socket,
    props.gameId,
    reopened && !ownSwapsOut ? openedSides : undefined,
    readSides,
    reopenReplaced
  )
  // A save refused because the plays were reset since the game opened. A
  // reset comes with a swap, so the game is read to say whether it did.
  useEffect(() => {
    if (opened == null || !reopened) return
    let asked = false
    const check = (): void => {
      if (!opened.replaced || asked) return
      asked = true
      readSides()
        .then(game => ({
          swapped:
            openedSides != null &&
            (game.homeTeamId !== openedSides.homeTeamId ||
              game.awayTeamId !== openedSides.awayTeamId)
        }))
        .catch(() => ({ swapped: false }))
        .then(({ swapped }) => {
          reopenReplaced({ swapped, reset: true })
        })
        .catch(() => undefined)
    }
    check()
    return opened.subscribe(check)
  }, [opened, reopened, openedSides, readSides, reopenReplaced])
  // Counted from when the reopened game is drawn: the notice shows over it,
  // not over the game it replaces, kept on screen while it opens.
  const noticeMs = props.swapNoticeMs ?? SWAP_NOTICE_MS
  useEffect(() => {
    if (swapNotice == null || !reopened) return
    const timer = setTimeout(() => {
      setSwapNotice(undefined)
    }, noticeMs)
    return () => {
      clearTimeout(timer)
    }
  }, [swapNotice, reopened, opened, noticeMs])
  // What a write queued behind this screen came to once it was sent (a
  // lineup another device changed later, an add waiting on approval) shows
  // as the swap notice does.
  const modals = useModalPresence()
  const covers = useMemo(() => barCovers(modals), [modals])
  const outboxNotice = useOutboxNotice(
    props.client,
    props.gameId,
    openedSides == null || !reopened
      ? undefined
      : [openedSides.awayTeamId, openedSides.homeTeamId],
    covers,
    swapNotice
  )
  useEffect(() => {
    if (outboxNotice == null) return
    const put = { text: outboxNotice.text }
    setSwapNotice(put)
    // Writes naming a player the server did not take were dropped and the
    // game read again: the session that still holds him opens it again.
    if (outboxNotice.reread) setRetry(value => value + 1)
    outboxNotice.dismiss(put)
  }, [outboxNotice])
  // So does a steal, or another move between pitches, this session could not
  // put back on another scorer's play. Told apart from `problem`: nothing is
  // unsaved, and it must not hold back an event tag or stand until the next
  // play.
  useEffect(() => {
    if (opened == null || !reopened) return
    const take = (): void => {
      const text = opened.takeMoveNotice()
      if (text != null) setSwapNotice({ text })
    }
    take()
    return opened.subscribe(take)
  }, [opened, reopened])
  if (
    failed ||
    opened == null ||
    openedContext.current?.client !== props.client ||
    openedContext.current.gameId !== props.gameId ||
    openedContext.current.userId !== props.userId ||
    openedContext.current.source !== source ||
    openedContext.current.session !== opened
  )
    return (
      <View
        ref={surface.ref}
        testID="scoring-loading"
        style={[
          surface.root,
          scoringBand(theme.backgroundColor),
          {
            backgroundColor: theme.backgroundColor,
            justifyContent: 'center',
            alignItems: 'center'
          }
        ]}
      >
        {failed ? (
          <Text
            style={{
              color: theme.primaryTextColor,
              fontFamily: theme.regularTextFont
            }}
          >
            {copyPending ? SERVER_COPY_PENDING : 'Unable to load scoring.'}
          </Text>
        ) : (
          <ActivityIndicator accessibilityLabel="Loading game" />
        )}
        {failed && (
          <ScoringButton
            label="Retry loading scoring"
            onPress={() => {
              setRetry(value => value + 1)
            }}
          />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Exit Current Game"
          onPress={props.onExit}
          style={{ padding: 20 }}
        >
          <Text
            style={{
              color: theme.primaryTextColor,
              fontFamily: theme.regularTextFont
            }}
          >
            Exit Current Game
          </Text>
        </Pressable>
      </View>
    )
  return (
    // The field stays on screen while a game opened again replaces the
    // panel: a swap's own exchanged sides are drawn on it in the next frame.
    <FieldKeeper rootRef={surface.ref} rootStyle={surface.root}>
      <OnVanished relay={vanishing} onVanished={replaceVanished} />
      <ScoringPanel
        reducedMotion={reducedMotion}
        eventNotice={swapNotice}
        onBarPlace={covers.handleBarPlace}
        heldHere={heldHere}
        key={`${String(props.userId ?? 'local-scorer')}:${props.gameId}:${openedAttempt}`}
        onReopen={arrived => {
          setCopyPending(!arrived)
          setRetry(value => value + 1)
        }}
        accepting={reopened && closedSession !== opened}
        vanishing={vanishing}
        onSwapped={async (answer, swapped) => {
          return reopenReplaced(
            {
              swapped: true,
              reset:
                answer.reset.atBats > 0 ||
                (openedSides?.generation != null &&
                  answer.generation !== openedSides.generation)
            },
            true,
            swappedOpening(swapped)
          )
        }}
        openedSides={openedSides}
        game={opened}
        visibleDefaults={visibleDefaults}
        latestDefaults={latestDefaults}
        client={props.client}
        gameId={props.gameId}
        persistent={source.persistent === true}
        source={source}
        onBaseProjection={props.onBaseProjection}
        onExit={props.onExit}
        userId={String(props.userId ?? 'local-scorer')}
        rosters={
          returning || authorizationPending.current
            ? Object.fromEntries(
                Object.entries(rosters).map(([id, rows]) => [
                  id,
                  withPublicNames(rows)
                ])
              )
            : rosters
        }
        active={props.active !== false}
        onEditPlayer={props.onEditPlayer}
        onBeforeLeave={props.onBeforeLeave}
        allowNavigation={props.allowNavigation}
        onNavigationApproved={props.onNavigationApproved}
        rosterRights={returning ? {} : rosterRights}
        hiddenTeams={hiddenTeams}
        guests={hiddenTeams.length === 0 ? guests : withPublicNames(guests)}
        lookUpGuests={async () => {
          const game = await props.client.game(props.gameId)
          const now = [...game.guestPlayers.away, ...game.guestPlayers.home]
          setGuests(now)
          return now
        }}
        rosterDefaultSide={rosterDefaultSide}
        scorekeeperSide={keeperSide}
        detailsLoading={returning || detailsLoading}
        detailsProblem={detailsProblem}
        onRefreshDetails={quiet => {
          refreshDetails(quiet).catch(() => undefined)
        }}
        music={music}
        resolveSong={props.resolveSong}
        fadeAppleMusic={props.fadeAppleMusic}
        onOverlay={setOverlay}
        walkUpOpen={readiness.covering}
        socket={props.socket}
        practice={props.practice}
      />
      {props.active !== false && (
        <WalkUpReadinessModals readiness={readiness} />
      )}
    </FieldKeeper>
  )
}

/** End Game has exactly one inverse, including when that leaves a batted ball awaiting its result. */
function undoSavedScoring(
  game: GameSession,
  authorship?: ScoringMutation
): SavedUndone['undone'] {
  const wasFinal = game.state.final
  let undone = game.undo(authorship)
  if (!wasFinal)
    while (
      undone.problems.length === 0 &&
      (awaitingResult(game.state) || actsOnOpening(game.state))
    )
      undone = game.undo(authorship)
  if (undone.problems.length > 0) return undefined
  return { session: game.state, log: [...game.actions], following: wasFinal }
}

function statusOf(game: GameSession): SaveStatus {
  return {
    pending: game.pending,
    offline: game.offline,
    readOnly: game.readOnly,
    problem: game.problem
  }
}
/**
 * Whether two logs hold the same actions. One read back from the server lists
 * an action's keys in its cleaner's order (a pinch runner's player before his
 * base), so they compare by key. `names`: `'exact'` compares the players'
 * names too; `'ignored'` leaves out those a read writes back from each
 * player's account (`samePlayAction`), since a read naming the players
 * in another form is not another scorer's play.
 */
export function sameActions(
  a: readonly ScoringAction[],
  b: readonly ScoringAction[],
  names: 'exact' | 'ignored'
): boolean {
  const same =
    names === 'ignored'
      ? samePlayAction
      : (one: ScoringAction, other: ScoringAction): boolean =>
          sameValue(one, other)
  return (
    a.length === b.length &&
    a.every((action, index) => action === b[index] || same(action, b[index]))
  )
}
/**
 * Whether the screen's log is the read it was just reset to (`refreshed`),
 * which the session holds already, so syncing it would save nothing new.
 * Compared exactly: a log that names its players otherwise is synced, so the
 * session never keeps names the screen does not.
 */
export function isRefreshedLog(
  log: readonly ScoringAction[],
  refreshed: readonly ScoringAction[] | undefined
): boolean {
  return refreshed != null && sameActions(log, refreshed, 'exact')
}
export function sameStatus(a: SaveStatus, b: SaveStatus): boolean {
  return (
    a.pending === b.pending &&
    a.offline === b.offline &&
    a.readOnly === b.readOnly &&
    a.problem === b.problem
  )
}
/** A number for each Undo entry, the same for as long as the entry lasts. */
const entryIds = new WeakMap<HistoryEntry, number>()
let nextEntryId = 1
function entryId(entry: HistoryEntry): number {
  let id = entryIds.get(entry)
  if (id == null) {
    id = nextEntryId++
    entryIds.set(entry, id)
  }
  return id
}
/**
 * A reset from the stored game shows the defaults a scorer can read in place
 * of a side that is still an unseen roster order. The log is unchanged, so
 * opening does not write that lineup into the game.
 */
function reduceVisible(
  model: ScoringScreenModel,
  event: ScoringEvent | SavedUndone,
  defaults: DefaultLineups
): ScoringScreenModel {
  const next = scoringScreenReducer(model, event)
  if (
    next === model ||
    (event.type !== 'RESET' && event.type !== 'SAVED_UNDONE')
  )
    return next
  const scoring = withVisibleLineups(next.scoring, defaults)
  return scoring === next.scoring ? next : { ...next, scoring }
}

function ScoringPanel(props: {
  reducedMotion: boolean
  eventNotice?: ReturnType<typeof replacedReport>
  /** The game was held as the panel was drawn: its own `held` is read later. */
  heldHere?: boolean
  /** Where the notice bar stands, as it changes. */
  onBarPlace?: (place: BarPlace) => void
  onBaseProjection?: ScoringScreenProps['onBaseProjection']
  active: boolean
  onEditPlayer?: ScoringScreenProps['onEditPlayer']
  onBeforeLeave?: ScoringScreenProps['onBeforeLeave']
  allowNavigation?: ScoringScreenProps['allowNavigation']
  onNavigationApproved?: ScoringScreenProps['onNavigationApproved']
  rosterRights: Record<string, boolean>
  /**
   * The teams whose players the held game names in full for a reader who may
   * no longer read them: drawn by their public label.
   */
  hiddenTeams: readonly string[]
  /** The game's guests as it opened: whose accounts Save Rosters renames. */
  guests: readonly RosterEntry[]
  /**
   * The game's guests as they are now, read again: for a guest another
   * device added since the game opened, whom Save Rosters renames too.
   */
  lookUpGuests: () => Promise<readonly RosterEntry[]>
  rosterDefaultSide?: Side
  /** The one side this scorekeeper keeps score for, when that is exactly one. */
  scorekeeperSide?: Side
  detailsLoading: boolean
  detailsProblem?: string
  /** `quiet`: behind a sheet already listing the rosters, which stay. */
  onRefreshDetails: (quiet?: boolean) => void
  game: GameSession
  /** Defaults he can read. A side he cannot see is null, and stays the stored order. */
  visibleDefaults: DefaultLineups
  /** The same as they are now, for a read that has just brought them. */
  latestDefaults: () => DefaultLineups
  client: TeamStationClient
  gameId: string
  persistent: boolean
  practice?: ScoringScreenProps['practice']
  source: ScoringSource
  onExit: () => void
  userId: string
  rosters: WalkUpRosters
  music: WalkUpMusic
  resolveSong?: ScoringScreenProps['resolveSong']
  fadeAppleMusic?: boolean
  /** Whether one of the panel's own modals is up, which holds any other. */
  onOverlay?: (open: boolean) => void
  /**
   * The walk-up walkthrough or notice is up over the panel: the clock and
   * any replay pause, and a dictation question waits, since iOS shows one
   * modal at a time.
   */
  walkUpOpen?: boolean
  socket?: GameChanges
  /**
   * The game's stored copy changed under the session: open it again.
   * `arrived` is whether the server's copy came back to the phone.
   */
  onReopen: (arrived: boolean) => void
  /**
   * Home and away were swapped from the menu: open the game again, on a
   * phone on `swapped`, the documents its queue wrote, without reading.
   * True when the game opens on that copy and replaces this panel, which
   * then keeps its sheet until it goes (`vanishing`).
   */
  onSwapped: (
    answer: SwapSidesAnswer,
    swapped?: QueuedSwap['swapped']
  ) => Promise<boolean>
  /**
   * Whether the panel takes input: not while it stays on screen behind the
   * game opening again.
   */
  accepting: boolean
  /**
   * Names this panel's game once the game opened again replaces the panel:
   * its sheet draws nothing from then, so it does not linger over the game
   * that replaces it.
   */
  vanishing: Relay<GameSession | undefined>
  /**
   * The teams the screen opened on. A guest names its side's team from
   * these, never from a later read, so the server refuses one a swap moved.
   */
  openedSides?: OpenedGame
}): React.ReactElement {
  const theme = useTheme()
  // A ball in play saved without its result cannot be shown, because the
  // outcome chosen for it is logged only with the result: the screen picks
  // the game up at the pitch before it, and saves that only once the scorer
  // does something from there.
  const visibleDefaults = props.visibleDefaults
  const follow = useRef(new ScoringFollow())
  const latestInput = useRef<ScoringMutation | undefined>(undefined)
  const followAllowed = useRef(false)
  type FollowModel = ScoringScreenModel & {
    authorship?: ScoringMutation
    /** null means this draft authored scoring and cannot resume observation. */
    observedDraft?: readonly ScoringAction[] | null
    resumeObservation?: number
  }
  const [model, reduceEvent] = useReducer(
    (
      model: FollowModel,
      input: {
        event: ScoringEvent | SavedUndone
        authorship?: ScoringMutation
        observing: boolean
        generation: number
      }
    ): FollowModel => {
      const next = reduceVisible(model, input.event, visibleDefaults)
      if (input.event.type === 'RESET')
        return {
          ...next,
          authorship: undefined,
          observedDraft: undefined,
          resumeObservation: undefined
        }
      const drafting =
        next.scoring.runnerDraft != null ||
        next.scoring.moreDraft != null ||
        next.scoring.dictationQuestion != null ||
        next.scoring.queuedDictation != null ||
        next.scoring.reel != null
      const draftStart =
        model.observedDraft !== undefined
          ? model.observedDraft
          : input.observing && drafting
            ? model.scoring.log
            : undefined
      // A dictation reel can save scoring before its draft ends. Remember
      // that ownership even if Undo restores the starting log mid-reel.
      const observedDraft =
        draftStart != null &&
        !sameActions(draftStart, next.scoring.log, 'exact')
          ? null
          : draftStart
      // An abandoned selection has authored no play. Restore the observer
      // only after the whole draft ends, and only if its log is unchanged.
      const resume =
        (!drafting &&
          observedDraft != null &&
          sameActions(observedDraft, next.scoring.log, 'exact')) ||
        (input.observing &&
          input.authorship != null &&
          (next === model ||
            (!drafting &&
              model.savedUndos === next.savedUndos &&
              // Refusal text and gesture/presentation bookkeeping are not
              // authored scoring. All other fields must remain unchanged.
              sameValue(
                {
                  ...model.scoring,
                  dictation: undefined,
                  generation: undefined,
                  activeGesture: undefined,
                  checkpoints: undefined,
                  celebration: undefined
                },
                {
                  ...next.scoring,
                  dictation: undefined,
                  generation: undefined,
                  activeGesture: undefined,
                  checkpoints: undefined,
                  celebration: undefined
                }
              )))) ||
        // Pointer-up delivers its drop and gesture release in one batch.
        // Passive callbacks must not erase a restoration before its effect.
        (input.authorship == null && model.resumeObservation != null)
      return {
        ...next,
        authorship: input.authorship ?? model.authorship,
        observedDraft: drafting ? observedDraft : undefined,
        resumeObservation: resume ? input.generation : undefined
      }
    },
    props.game,
    (game): FollowModel => {
      const resumed = game.resumable()
      return scoringScreenModel(
        withVisibleLineups(
          resumedScoringState(resumed.state, resumed.actions, true),
          visibleDefaults
        )
      )
    }
  )
  /**
   * A swap of this panel's own, confirmed and not yet opened: from the tap
   * on, the panel takes no input, and the game it opens again replaces it.
   */
  const [swapRequest, setSwapRequest] = useState<SwapDocumentsEffect>()
  // Whether the panel takes input: not once a swap is confirmed, and not
  // while it stays on screen behind the game opening again, whose session
  // saves nothing more. Read as each event comes, so an event in the same
  // tick as the tap is refused, never shown and then dropped.
  const accepting = useRef(true)
  accepting.current = props.accepting && swapRequest == null
  const dispatch = useCallback(
    (event: ScoringEvent | SavedUndone): void => {
      if (!accepting.current) return
      const observing = follow.current.observing
      const authored = follow.current.input(event)
      const authorship =
        authored && event.type !== 'GESTURE'
          ? props.game.captureScoringAction()
          : undefined
      if (authorship != null) latestInput.current = authorship
      reduceEvent({
        event,
        observing,
        generation: follow.current.snapshot(),
        ...(authorship == null ? {} : { authorship })
      })
    },
    [props.game]
  )
  useEffect(() => {
    const owner = follow.current
    owner.mounted = true
    return () => {
      owner.dispose()
    }
  }, [])
  /** What the server says a swap does (`ScoringSession.serverSwap`). */
  const [serverSwap, setServerSwap] = useState(props.game.serverSwap)
  const [tagSnapshot, setTagSnapshot] = useState(
    () => props.game.tagSnapshotVersion
  )
  const [historyActive, setHistoryActive] = useState(false)
  const [tagTarget, setTagTarget] = useState<TagTarget | null>(null)
  // A scoring flush may outlive this editor or the authenticated account.
  const tagSelection = useRef(0)
  const tagMounted = useRef(true)
  const tagAcknowledgments = useRef(new Map<string, TagAcknowledgment>())
  // The screen's count of tag saves, so an answer knows which save it is.
  const tagSaves = useRef(0)
  const tagContext = useRef({
    game: props.game,
    source: props.source,
    userId: props.userId,
    gameId: props.gameId,
    client: props.client
  })
  tagContext.current = {
    game: props.game,
    source: props.source,
    userId: props.userId,
    gameId: props.gameId,
    client: props.client
  }
  useEffect(() => {
    const selection = tagSelection
    const mounted = tagMounted
    mounted.current = true
    return () => {
      selection.current++
      mounted.current = false
    }
  }, [])
  const loadTags = useCallback(
    async () =>
      (await props.source.tagChoices?.(props.userId)) ?? {
        recent: [],
        popular: []
      },
    [props.source, props.userId]
  )
  const state = model.scoring
  const openedLog = useRef(state.log)
  const [openingChangedLog] = useState(
    () => !sameActions(state.log, props.game.actions, 'exact')
  )
  const refreshedLog = useRef<readonly ScoringAction[] | undefined>(undefined)
  const [status, setStatus] = useState(() => statusOf(props.game))
  // On the phone a save offline is queued and answered at once, so the
  // session never says it is offline: the client does. A queue the server
  // stopped says why, over everything else.
  const phoneOffline = usePhoneOffline(props.client)
  const heldGame = useHeldGameControl(props.client, props.gameId)
  const held = heldGame?.text
  // This game's own writes still on the phone: another game's, held or not,
  // keep nothing busy here.
  const queued =
    useOutboxSummary(props.client)?.chains[`game:${props.gameId}`] ?? 0
  const reconnecting = useReconnectSaving(
    phoneOffline || status.offline,
    status.pending > 0 || queued > 0
  )
  // Another device's change heard on the game socket and not yet read in,
  // and a count that asks the screen to look again whether it can be.
  const stale = useRef(false)
  const [staleCheck, setStaleCheck] = useState(0)
  // The setup toast's Select opened the rule choices sheet.
  const [choicesOpen, setChoicesOpen] = useState(false)
  useEffect(() => {
    if (
      model.resumeObservation != null &&
      follow.current.adopt(model.resumeObservation)
    )
      setStaleCheck(value => value + 1)
  }, [model.resumeObservation])
  // The digests of the plays and lineups heard since, or null when what was
  // heard must be read whatever it is (a resync, a notice with no digest).
  // When this screen's session holds every one, they were its own saves'
  // echoes, and there is nothing to read.
  const echoes = useRef<Array<{
    kind: 'plays' | 'lineups'
    digest: string
  }> | null>([])
  useEffect(() => {
    if (!(props.client instanceof CachingClient)) return
    return props.client.subscribeOutboxNotices(notice => {
      if (notice.gameId !== props.gameId || notice.reconcileScoring !== true)
        return
      const rejected = notice.rejectedScoring
      const input = latestInput.current ?? props.game.observedScoringMutation
      if (
        rejected != null &&
        input?.id === rejected.id &&
        input.at === rejected.at
      )
        follow.current.adopt(follow.current.snapshot())
      // A reconnect notice may have read the optimistic cache before the
      // rejected queue drained. Its final landing is a new read opportunity;
      // use the same input and pending-save guards as a peer socket update.
      stale.current = true
      echoes.current = null
      setStaleCheck(value => value + 1)
    })
  }, [props.client, props.gameId, props.game])
  useEffect(() => {
    // What the screen shows of the save is read in a task of its own: the
    // count folds the whole game (`ScoringSession.picture`), which would add
    // to the stall of the tap that changed it, and the save reads the same
    // fold straight after.
    let reading: ReturnType<typeof setTimeout> | null = null
    setTagSnapshot(props.game.tagSnapshotVersion)
    setServerSwap(props.game.serverSwap)
    let rebases = props.game.rebases
    const unsubscribe = props.game.subscribe(() => {
      setTagSnapshot(props.game.tagSnapshotVersion)
      // A reload that finds only this changed draws the menu again too.
      setServerSwap(props.game.serverSwap)
      reading ??= setTimeout(() => {
        reading = null
        // The session tells of every change; the screen draws again only
        // when what it shows of the save changed.
        const next = statusOf(props.game)
        setStatus(shown => (sameStatus(shown, next) ? shown : next))
      }, 0)
      // A change heard while this screen's own save was out is read in once
      // the save has stopped.
      if (stale.current && !props.game.saving && props.game.pending === 0)
        setStaleCheck(value => value + 1)
      // A save built on lineups somebody else had saved over since took
      // theirs up, with this screen's own changes on top: the screen starts
      // again from that log, so its next change is not synced over theirs.
      if (props.game.rebases !== rebases) {
        rebases = props.game.rebases
        const following = props.game.rebaseFollowsPeer
        if (following) follow.current.adopt(follow.current.snapshot())
        dispatch({
          type: 'RESET',
          session: props.game.state,
          log: [...props.game.actions],
          following
        })
      }
      // Refused, the session went back to what the server holds, and so
      // does the screen.
      if (props.game.readOnly)
        dispatch({
          type: 'RESET',
          session: props.game.state,
          log: [...props.game.actions],
          readOnly: true
        })
    })
    return () => {
      unsubscribe()
      if (reading != null) clearTimeout(reading)
    }
  }, [props.game, dispatch])
  // The screen's log is the game: the session saves whatever it says.
  useEffect(() => {
    if (isRefreshedLog(state.log, refreshedLog.current)) {
      refreshedLog.current = undefined
      return
    }
    refreshedLog.current = undefined
    if (state.log !== openedLog.current)
      props.game.sync(state.log, [], false, model.authorship ?? null)
  }, [props.game, state.log, model.authorship])
  // A sync that took back actions behind a read's rosters reconciles them
  // again after the screen's log (`sync`): once the screen is quiet — at
  // rest, no dictated question or sentence waiting — it takes them up too,
  // keeping its history, so its own game holds the player they bring and its
  // next action goes on top of them instead of cutting them again.
  const quiet =
    atRest(state) &&
    state.dictationQuestion == null &&
    state.queuedDictation == null
  useEffect(() => {
    const session = props.game
    if (
      !quiet ||
      session.actions.length <= state.log.length ||
      !sameActions(session.scoredActions, state.log, 'exact')
    )
      return
    const refreshed = withVisibleLineups(
      resumedScoringState(
        session.state,
        [...session.actions],
        state.presentationEnabled
      ),
      props.visibleDefaults
    )
    refreshedLog.current = refreshed.log
    dispatch({
      type: 'RESET',
      following: false,
      session: refreshed.session,
      log: refreshed.log,
      keepHistory: true
    })
  }, [
    quiet,
    props.game,
    state.log,
    state.presentationEnabled,
    props.visibleDefaults,
    dispatch
  ])
  // Defaults read after the screen opened show as those of the open do: a
  // side a save left unseen, drawn from its roster order, is drawn from them.
  const drawnDefaults = useRef(visibleDefaults)
  useEffect(() => {
    if (drawnDefaults.current === visibleDefaults || !quiet) return
    drawnDefaults.current = visibleDefaults
    if (withVisibleLineups(state, visibleDefaults) === state) return
    refreshedLog.current = state.log
    dispatch({
      type: 'RESET',
      following: follow.current.observing,
      session: state.session,
      log: state.log,
      keepHistory: true
    })
  }, [quiet, state, visibleDefaults, dispatch])
  // Undo taps into play scored before this screen opened, one at a time,
  // each from the game the one before it left: the game steps back one
  // action, and on past any step the screen cannot rest on — a ball in play
  // still waiting for its result, or a play that closes by itself, such as
  // a hit by pitch before its close — so each tap shows one step back.
  const takingBack = useRef(-1)
  useEffect(() => {
    if (model.savedUndos === 0 || takingBack.current === model.savedUndone)
      return
    takingBack.current = model.savedUndone
    props.game.sync(state.log, [], false, model.authorship ?? null)
    dispatch({
      type: 'SAVED_UNDONE',
      undone: undoSavedScoring(props.game, model.authorship)
    })
  }, [
    props.game,
    model.savedUndos,
    model.savedUndone,
    model.authorship,
    state.log,
    dispatch
  ])
  const [sound, setSound] = useState(true)
  // Once the scorer has tapped the speaker, the stored setting read as the
  // screen opened no longer decides it.
  const soundTouched = useRef(false)
  const toggleSound = (): void => {
    const next = !sound
    soundTouched.current = true
    setSound(next)
    scoringPreferences
      .update(props.userId, stored => ({ ...stored, sound: next }))
      .catch(() => undefined)
  }
  const [dictationModel, setDictationModel] = useState<DictationModel>()
  useEffect(() => {
    let live = true
    scoringPreferences
      .read(props.userId)
      .then(value => {
        if (live) {
          if (!soundTouched.current) setSound(value.sound !== false)
          setDictationModel(value.dictationModel)
          dispatch({
            type: 'PRESENTATION',
            enabled: value.animations !== false
          })
        }
      })
      .catch(() => undefined)
    return () => {
      live = false
      scoringAudio.stop()
    }
  }, [props.userId, dispatch])
  useEffect(() => {
    scoringAudio.setEnabled(sound)
  }, [sound])
  // The cues are made with the screen, not on the first pitch's tap.
  useEffect(() => {
    scoringAudio.prepare()
  }, [])
  const [gestureActive, setGestureActive] = useState(false)
  // A touch drag. Scoring-screen state stays put until the finger is up,
  // because a redraw from pointer-down drops the rest of that touch. Handlers
  // read this ref for the same latch `gestureActive` gives a pointer.
  const fingerDown = useRef(false)
  const [outcomeMenu, setOutcomeMenu] = useState(false)
  // A menu's panels are still drawn, shrinking away, a moment after it closes.
  const [outcomePanels, setOutcomePanels] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [morePanels, setMorePanels] = useState(false)
  const [baseProjection, setBaseProjection] = useState<BaseProjection>()
  const [angle, setAngle] = useState(45)
  const [landingArc, setLandingArc] = useState<BallArcState | null>(null)
  useEffect(() => {
    setLandingArc(null)
    setLandingPreview(null)
  }, [state.phase, state.generation])
  const [landingPreview, setLandingPreview] = useState<{
    x: number
    z: number
  } | null>(null)
  const [menu, setMenu] = useState(false)
  const [menuButton, setMenuButton] = useState(WEB_MENU_BUTTON)
  const [sheet, setSheet] = useState<
    'exit' | 'settings' | 'overrides' | 'half' | 'rosters' | 'swap' | 'game'
  >()
  useEffect(() => {
    if ((model.appliedOverrides ?? 0) > 0)
      setSheet(current => (current === 'overrides' ? undefined : current))
  }, [model.appliedOverrides])
  const { height: windowHeight, width: windowWidth } = useWindowDimensions()
  const [rootSize, setRootSize] = useState<{ width: number; height: number }>()
  const fieldInsets = useFieldInsets()
  const width = rootSize?.width ?? windowWidth
  const height = rootSize?.height ?? windowHeight
  const frame = useMemo(
    () =>
      scoringFrame({
        width,
        height,
        insets: fieldInsets,
        platform: Platform.OS
      }),
    [width, height, fieldInsets]
  )
  const [swapProblem, setSwapProblem] = useState<string>()
  /** What the open swap sheet says will be lost. */
  const [swapLoses, setSwapLoses] = useState<PlaysLost>(NOTHING_LOST)
  /** Whether the open swap sheet says the swap resets the game. */
  const [swapResets, setSwapResets] = useState(false)
  const swapMounted = useRef(true)
  useEffect(
    () => () => {
      swapMounted.current = false
    },
    []
  )
  const [defensiveSlot, setDefensiveSlot] = useState<{
    position: Position
    side: Side
  }>()
  const [rosterProblem, setRosterProblem] = useState<string>()
  const [rosterInitial, setRosterInitial] = useState<RosterEditorDraft>()
  /** Guests made since the game opened, whose accounts a rename finds too. */
  const createdGuests = useRef<RosterEntry[]>([])
  const [acceptedLineup, setAcceptedLineup] = useState<string>()
  const defensiveOpen = defensiveSlot != null
  const confirmation = useRef<((value: boolean) => void) | null>(null)
  const confirmationReturn = useRef<typeof sheet>(undefined)
  const currentSheet = useRef(sheet)
  currentSheet.current = sheet
  const requestConfirmation = useCallback(
    async () =>
      await new Promise<boolean>(resolve => {
        confirmation.current = resolve
        confirmationReturn.current = currentSheet.current
        setMenu(false)
        setSheet('exit')
      }),
    []
  )
  const closeSheet = (): void => {
    const returning = confirmation.current != null
    confirmation.current?.(false)
    confirmation.current = null
    setSheet(returning ? confirmationReturn.current : undefined)
  }
  useEffect(
    () => () => {
      confirmation.current?.(false)
    },
    []
  )
  useMenuEscape(
    menu && props.active,
    () => {
      setMenu(false)
    },
    'Open scoring menu'
  )
  const [hint, setHint] = useState(false)
  // Read-only takes no input at all, from the pointer or a screen reader.
  const session = state.session
  const currentSetup = useRef(session)
  currentSetup.current = session
  const { hiddenTeams } = props
  /** A game as this reader may read it now: names hidden from him public. */
  const readable = useCallback(
    <T extends GameState>(game: T): T =>
      hiddenTeams.length === 0
        ? game
        : withoutReaderNames(game, teamId => hiddenTeams.includes(teamId)),
    [hiddenTeams]
  )
  // The state as its reader may read it now, for everything that draws a
  // name. What it does still goes through `state`: only the names differ.
  // Named from the session alone, so a change to the rest of the state (a
  // grab's gesture flag) keeps the same game, and the field the same
  // players: a new players array would cancel the grab under the finger.
  const readableSession = useMemo(
    () => readable(state.session),
    [readable, state.session]
  )
  const readableState = useMemo(
    () =>
      readableSession === state.session
        ? state
        : { ...state, session: readableSession },
    [readableSession, state]
  )
  // Words the scoring wrote of a player by the full name the game holds
  // (a step's label, a dictated question), by the label he may be read by.
  const publicText = useMemo(() => {
    const held = state.session.gameData.players
    const shown = readableState.session.gameData.players
    const swaps = Object.keys(held)
      .map(Number)
      .filter(id => shown[id] !== held[id] && held[id].fullName !== '')
      .map(id => [held[id].fullName, shown[id].fullName] as const)
      .filter(([full, label]) => full !== label)
      .sort(([a], [b]) => b.length - a.length)
    return (text: string): string =>
      swaps.reduce((out, [full, label]) => out.split(full).join(label), text)
  }, [state.session, readableState])
  // A rule's notice, for what it did since the screen opened, until dismissed.
  const ruleNotice = useRuleNotice(readableSession)
  const displaySession = useMemo(
    () => withRosterDetails(readableSession, props.rosters),
    [readableSession, props.rosters]
  )
  const missing = missingDefense(session)
  const battingCount =
    session.liveData.boxscore.teams[battingSide(session)].battingOrder.length
  const lineupKey = battingWarningKey(session)
  const lineupAccepted =
    battingCount >= fieldersOf(rulesOf(session).rules) ||
    (battingCount > 0 && acceptedLineup === lineupKey)
  const hasActivePlay =
    session.pending != null ||
    state.pendingPlay != null ||
    awaitingResult(session)
  // A question another device's change brought, read before the game is.
  const [rulesAnswer, setRulesAnswer] = useState<GameRulesAnswer>()
  const questionHeard = (rulesAnswer?.rules.pending.length ?? 0) > 0
  const setupReady =
    hasActivePlay ||
    (missing.length === 0 &&
      lineupAccepted &&
      // The first pitch waits for the choice its league leaves to game start.
      (begun(session) ||
        (rulesOf(session).pending.length === 0 && !questionHeard)))
  const choosingRunnerPitch =
    props.active &&
    state.phase === 'runnerPitchType' &&
    !status.readOnly &&
    setupReady
  const actionsAllowed =
    props.active &&
    bottomActionsAllowed(state) &&
    !status.readOnly &&
    setupReady
  /** The team the screen opened on for this side, else the one read now. */
  const openedTeam = (side: Side, read: string): string =>
    props.openedSides == null
      ? read
      : side === 'home'
        ? props.openedSides.homeTeamId
        : props.openedSides.awayTeamId
  // Home and away swap on the server at any point in the game, the screen
  // at rest. Once the game has plays, the swap resets them.
  const swappable =
    props.persistent &&
    !status.readOnly &&
    (state.phase === 'ready' || state.phase === 'awaitingBatter') &&
    state.presentation == null &&
    state.moreDraft == null
  /**
   * The game as it stands on this screen, for what a reset would delete:
   * read only while the menu or the swap sheet asks.
   */
  const pictured = (): Parameters<typeof playsLost>[0] => {
    const picture = props.game.picture()
    return { plays: [...picture.plays.values()], currentPlay: picture.current }
  }
  /**
   * Why the menu offers no swap, if it offers none: a game withdrawn, or
   * not scored play by play here (scored outside TeamStation, or a forfeit
   * with no plays), by the server's word on the last read. A
   * game it called scored elsewhere only for its status, marked under way
   * with nothing TeamStation scored, is reset as any other once this screen
   * has scored it: plays here, every one TeamStation's, are what the server
   * finds once they are saved. Plays imported from outside, which the
   * session holds apart from its picture, keep the refusal.
   */
  const swapRefusal = (): string | undefined => {
    if (serverSwap === 'withdrawn') return 'game was withdrawn'
    if (serverSwap !== 'scoredElsewhere') return undefined
    if (props.game.holdsImported) return 'scored outside TeamStation'
    return swapEffect(pictured(), { status: 'scheduled', withdrawn: false }) ===
      'reset'
      ? undefined
      : 'not scored play by play in TeamStation'
  }

  /**
   * Swaps at once, from what the sheet shows: the scorer confirmed the swap
   * or the reset it names. From the tap the panel takes no input. Once the
   * screen has drawn what came before the tap, the game's last change goes
   * onto the queue, the swap behind it, both answered from the stored
   * documents, and the game opens again on the documents the swap wrote,
   * read from nothing. The sheet goes with the panel the swapped game
   * replaces. A swap that cannot be queued keeps the sheet open to say why.
   * Nothing waits on the server: its refusal, when it comes, is the held
   * game's notice.
   */
  const confirmSwap = (): void => {
    if (!accepting.current) return
    setSwapProblem(undefined)
    // A game withdrawn, or scored outside TeamStation, as the last read said.
    if (swapRefusal() != null) {
      setSwapProblem(
        serverSwap === 'withdrawn' ? WITHDRAWN_GAME : SWAP_SCORED_ELSEWHERE
      )
      return
    }
    accepting.current = false
    setSwapRequest(swapResets ? 'reset' : 'swap')
  }
  const swapNow = useRef<(effect: SwapDocumentsEffect) => Promise<void>>(
    async () => undefined
  )
  swapNow.current = async effect => {
    try {
      // A screen that saves nothing (the field preview) swaps nothing.
      if (!(props.client instanceof CachingClient))
        throw new Error(PERSISTENT_NEEDS_QUEUE)
      // The session holds every change the screen drew before the tap: its
      // last goes on the queue, then the swap behind it. Neither is sent
      // from here, and neither is waited on: a save already on its way
      // holds its place, and the swap goes behind it.
      await props.game.handedOff().catch(() => undefined)
      const { answer, swapped } = await props.client.queueSwap(
        props.gameId,
        effect
      )
      if (!swapMounted.current) return
      const replacing = await props.onSwapped(answer, swapped)
      // Still here, the game opens again behind this panel, which takes no
      // input until it is replaced. Opening on the swap's own copy, the
      // sheet goes in the draw that replaces the panel: closed now, a
      // phone's modal would slide down over the panel first.
      if (swapMounted.current && !replacing) setSheet(undefined)
    } catch (error) {
      if (!swapMounted.current) return
      setSwapRequest(undefined)
      setSwapProblem(error instanceof Error ? error.message : String(error))
    }
  }
  // Run once the tap's commit is drawn, after the screen's log reached the
  // session (the effect above), so a change made in the same tick goes first.
  useEffect(() => {
    if (swapRequest != null) swapNow.current(swapRequest).catch(() => undefined)
  }, [swapRequest])
  const tiebreaker = useTiebreakerSetup(
    state,
    actionsAllowed &&
      (sheet == null || sheet === 'game') &&
      !defensiveOpen &&
      !outcomeMenu &&
      !historyActive &&
      tagTarget == null,
    dispatch
  )
  // A sheet, the defensive roster, the tag history and its editor, the More
  // menu, the outcome picker, the dictation question, the tiebreaker's
  // setup and runner sheets, and the runner-reason and error-credit sheets
  // are each a Modal on iOS, which presents one at a time.
  const overlaid =
    sheet != null ||
    defensiveOpen ||
    historyActive ||
    tagTarget != null ||
    moreOpen ||
    outcomeMenu ||
    tiebreaker.mode === 'settings' ||
    typeof tiebreaker.mode === 'number' ||
    state.dictationQuestion != null ||
    state.phase === 'runnerReason' ||
    state.phase === 'runnerPitch' ||
    state.phase === 'runnerErrorReuse' ||
    state.phase === 'errorCredit'
  const { onOverlay } = props
  useEffect(() => {
    onOverlay?.(overlaid)
  }, [onOverlay, overlaid])
  const { pause: pauseClock, resume: resumeClock } = useScoringClock(
    state,
    follow.current.observing ||
      !props.active ||
      menu ||
      historyActive ||
      tagTarget != null ||
      sheet != null ||
      defensiveOpen ||
      outcomeMenu ||
      moreOpen ||
      tiebreaker.active ||
      gestureActive ||
      state.presentation != null ||
      props.walkUpOpen === true,
    dispatch,
    undefined,
    fingerDown
  )
  const setGesture = useCallback(
    (active: boolean) => {
      if (active) pauseClock()
      setGestureActive(active)
      dispatch({ type: 'GESTURE', active })
    },
    [pauseClock, dispatch]
  )
  const canEditDefense =
    props.active &&
    setupEditable(state) &&
    !status.readOnly &&
    !menu &&
    sheet == null &&
    !defensiveOpen &&
    !outcomeMenu &&
    !moreOpen &&
    !tiebreaker.active
  // A game that can no longer change its defense here, as when another
  // device ends it, closes the defensive roster this screen has open.
  const defenseEditable = setupEditable(state)
  const defending = fieldingSide(session)
  useEffect(() => {
    if (
      defensiveSlot != null &&
      (!defenseEditable || defending !== defensiveSlot.side)
    )
      setDefensiveSlot(undefined)
  }, [defenseEditable, defending, defensiveSlot])
  const { client } = props
  const health = useCallback(async () => await client.health(), [client])
  const socketUrl = useMemo(() => dictationUrl(client.baseUrl), [client])
  const practising = props.practice != null
  const dictates = props.persistent || practising
  // An unsaved game has no server to dictate to, but for a practice game,
  // which the server lets anybody signed in speak about.
  const noDictation = useCallback(
    async () => ({
      status: 'ok' as const,
      version: '',
      database: 'ok' as const,
      migrations: 0,
      dictation: false,
      dictationModels: []
    }),
    []
  )
  // The last play in two lines, however many entries it took to tap.
  const lastEntry = state.past.at(-1)
  const { game } = props
  const { log, past, checkpoints } = state
  // The log up to the step an Undo takes back, the screen's own entry or the
  // saved game's last, past any roster nobody scored.
  const undoable = undoLength(log, lastEntry?.logLength)
  const lastPlay = useMemo(() => {
    const gameAt = (logLength: number): GameState =>
      readable(sessionAt({ log, checkpoints }, logLength, () => game.opening))
    return describeLastPlay(
      log.slice(0, undoable),
      past,
      // A roster passed over can change who pitches or bats, which is no part
      // of the step before it.
      undoable < log.length ? gameAt(undoable) : readableSession,
      gameAt
    )
  }, [game, log, undoable, past, readableSession, checkpoints, readable])
  const historyVisible = historyActive || tagTarget != null
  const tagHistory = useMemo(() => {
    if (!historyVisible) return { rows: [], detail: undefined }
    // A per-event row's words come from the play event, named in full:
    // by the label its reader may read them by. The tag goes by `id`.
    const rows = game
      .historyTargetsFor(session)
      .slice(-6)
      .map(target => {
        const title = publicText(target.title)
        const description = publicText(target.description)
        return title === target.title && description === target.description
          ? target
          : { ...target, title, description }
      })
    const previous = sessionAt(
      { log, checkpoints },
      lastEntry?.logLength ?? Math.max(0, undoable - 1),
      () => game.opening
    )
    // Setup edits may change Gumbo context without creating an event.
    const latestIsTarget =
      rows.at(-1)?.id !== game.historyTargetsFor(previous).at(-1)?.id ||
      (log
        .slice(lastEntry?.logLength ?? Math.max(0, undoable - 1))
        .some(
          action => action.type !== 'lineup' && action.type !== 'gameFlow'
        ) &&
        JSON.stringify(previous.liveData.plays.currentPlay) !==
          JSON.stringify(session.liveData.plays.currentPlay))
    const targetDetail = latestIsTarget ? lastPlay : undefined
    const descriptions = describeCompletedPlays(
      log,
      new Set(
        rows
          .filter(target => target.completed === true)
          .map(target => target.atBatIndex)
      ),
      length =>
        readable(sessionAt({ log, checkpoints }, length, () => game.opening))
    )
    const describedRows = rows.map((target, index) => {
      const described =
        target.completed === true
          ? (descriptions.get(target.atBatIndex) ??
            (index === rows.length - 1 ? targetDetail : undefined))
          : index === rows.length - 1
            ? targetDetail
            : undefined
      return described == null
        ? target
        : {
            ...target,
            display: described,
            description: [described.primary, described.secondary]
              .filter(line => line != null && line !== '')
              .join(' ')
          }
    })
    return { rows: describedRows, detail: targetDetail }
    // Session tags mutate independently of the screen's scoring state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    historyVisible,
    tagSnapshot,
    game,
    session,
    log,
    undoable,
    lastEntry,
    lastPlay,
    checkpoints,
    readable,
    publicText
  ])
  useEffect(() => {
    setTagTarget(current => {
      if (current == null) return current
      const raw = game.eventTargets.find(target => target.id === current.id)
      const projected =
        tagHistory.rows.find(row => row.id === current.id) ??
        (current.completed === true && raw != null
          ? tagHistory.rows.find(
              row =>
                row.completed === true && row.atBatIndex === current.atBatIndex
            )
          : undefined)
      const next =
        projected ?? (raw == null ? undefined : { ...current, tag: raw.tag })
      if (
        next == null ||
        (current.id === next.id &&
          current.tag === next.tag &&
          current.atBatIndex === next.atBatIndex &&
          current.eventIndex === next.eventIndex &&
          current.completed === next.completed &&
          current.title === next.title &&
          current.description === next.description)
      )
        return current
      return next
    })
  }, [game, tagHistory.rows])
  // The last sentence's plays — each batter's, when it scored more than
  // one — once per sentence, for the dictation log.
  const played = useMemo(
    () =>
      state.dictation != null &&
      state.dictation.problem == null &&
      lastEntry?.label === state.dictation.transcript
        ? {
            id: entryId(lastEntry),
            lines: describeEntryPlays(log, past, logLength =>
              readable(
                sessionAt({ log, checkpoints }, logLength, () => game.opening)
              )
            ).flatMap(play => [
              play.primary,
              ...(play.secondary == null ? [] : [play.secondary])
            ])
          }
        : undefined,
    [state.dictation, lastEntry, log, past, checkpoints, game, readable]
  )
  // What the last sentence left out, once per sentence, beside its plays.
  const leftOut = useMemo(
    () =>
      state.dictation?.note != null &&
      lastEntry?.label === state.dictation.transcript
        ? { id: entryId(lastEntry), text: publicText(state.dictation.note) }
        : undefined,
    [state.dictation, lastEntry, publicText]
  )
  const dictationProblem = state.dictation?.problem
  const publicProblem = useMemo(
    () =>
      dictationProblem == null
        ? undefined
        : {
            ...dictationProblem,
            message: publicText(dictationProblem.message)
          },
    [dictationProblem, publicText]
  )
  const { dictationQuestion } = state
  const publicQuestion = useMemo(() => {
    if (dictationQuestion == null) return undefined
    const { question, note, options, pick } = dictationQuestion
    const labelled = <T extends { label: string }>(choice: T): T => ({
      ...choice,
      label: publicText(choice.label)
    })
    return {
      ...dictationQuestion,
      question: publicText(question),
      ...(note == null ? {} : { note: publicText(note) }),
      ...(options == null ? {} : { options: options.map(labelled) }),
      ...(pick == null
        ? {}
        : { pick: { ...pick, choices: pick.choices.map(labelled) } })
    }
  }, [dictationQuestion, publicText])
  // A dictated undo: the step back the Undo button takes, but at once, so the
  // rest of the sentence is applied after it. What it took back — the
  // actions, and the game before and after them — or null for nothing.
  const undoLast = (): {
    removed: ScoringAction[]
    before: GameState
    after: GameState
    label?: string
  } | null => {
    scoringAudio.stop()
    if (status.readOnly) return null
    const entry = state.past.at(-1)
    /** The steps from `from`, without a roster nobody scored on top of them. */
    const stepsFrom = (
      from: number
    ): { removed: ScoringAction[]; before: GameState; after: GameState } => {
      const removed = state.log.slice(from, undoable)
      const before = sessionAt(state, from, () => game.opening)
      return {
        removed,
        before,
        // Only the step's own actions, played on from `before`.
        after:
          undoable < state.log.length
            ? sessionAt(
                { log: removed, checkpoints: [] },
                removed.length,
                () => before
              )
            : state.session
      }
    }
    if (entry != null || state.log.length === 0) {
      dispatch({ type: 'UNDO' })
      return entry == null
        ? null
        : { ...stepsFrom(entry.logLength), label: entry.label }
    }
    // Scored before this screen opened: the game steps back one action, and
    // on past any step the screen cannot rest on, as an Undo tap does.
    props.game.sync(state.log)
    const undone = undoSavedScoring(props.game)
    if (undone == null) return null
    dispatch({ type: 'RESET', ...undone })
    // The Undo can put a new roster on the end, so what it removed is told by
    // the first action the game no longer holds, not by its length.
    const held = props.game.actions
    let from = 0
    while (from < undoable && state.log[from] === held[from]) from++
    return stepsFrom(from)
  }
  // The log's line for a dictated undo, from what it took back.
  const undoneLine = (
    taken: {
      removed: ScoringAction[]
      before: GameState
      after: GameState
      label?: string
    } | null
  ): string => {
    if (taken == null) return 'Nothing to undo'
    const closing = (action: ScoringAction): boolean =>
      action.type === 'gameFlow' && action.kind === 'closePlay'
    const shown = taken.removed.filter(action => !closing(action))
    if (shown.length === 0 && taken.removed.length > 0)
      return 'Reopened the last play'
    // A tapped step that changed no play of its own ("Fielded by …") is
    // named as the Undo entry names it.
    const described =
      shown.length === 0
        ? undefined
        : describePlay(readable(taken.before), shown, readable(taken.after))
            ?.primary
    return `Undid ${
      described != null && described !== 'Play changed'
        ? described
        : publicText(taken.label ?? 'the last step')
    }`
  }
  // The log's line for a dictated undo; `id` changes per undo.
  const [undone, setUndone] = useState<{ id: number; line: string }>()
  // The log's line for a dictated substitution not taken; `id` changes per
  // refusal.
  const [refused, setRefused] = useState<{ id: number; message: string }>()
  const refuse = (message: string): void => {
    setRefused(last => ({
      id: (last?.id ?? 0) + 1,
      message: publicText(message)
    }))
  }
  // While the roster sheet is open, its own dictation has the microphone
  // and the Space key.
  const dictation = useDictationControls({
    suspended: !props.active || sheet === 'rosters',
    health: dictates ? health : noDictation,
    url: socketUrl,
    token: props.client.token,
    gameId: props.gameId,
    ...(practising ? { target: practiceTarget(session) } : {}),
    model: dictationModel,
    session,
    log: state.log,
    problem: publicProblem,
    note: leftOut,
    question: props.walkUpOpen === true ? undefined : publicQuestion,
    played,
    onAnswer: answer => {
      if (
        !props.active ||
        tiebreaker.active ||
        (!lineupAccepted && !hasActivePlay)
      )
        return
      dispatch({
        type: 'DICTATION_ANSWER',
        ...answer,
        acceptedLineup: acceptedLineup ?? null
      })
    },
    onDismissQuestion: () => {
      dispatch({ type: 'DICTATION_DISMISS' })
    },
    // While a play is drawn or a player dragged, Space is the field's.
    spaceTalks:
      props.active &&
      sheet !== 'rosters' &&
      (atRest(state) || state.reel != null) &&
      !gestureActive &&
      !tiebreaker.active &&
      (lineupAccepted || hasActivePlay),
    gestureHeld: fingerDown,
    undone,
    refused,
    onActions: (transcript, actions, roster, undo) => {
      if (fingerDown.current || !props.active || tiebreaker.active) return
      if (undo === true) {
        // Undone now, before the rest of the sentence is applied. With a
        // question open, what is taken back is the unanswered sentence.
        const line =
          state.dictationQuestion != null
            ? 'Dropped the question'
            : undoneLine(undoLast())
        if (state.dictationQuestion != null)
          dispatch({ type: 'DICTATION_DISMISS' })
        setUndone(last => ({ id: (last?.id ?? 0) + 1, line }))
      }
      // A substitution opens the roster sheet with it staged, whether or
      // not the lineup has been accepted; with a play, neither is taken.
      // A read-only screen changes no roster.
      const substitution = rosterReply(
        state.session,
        transcript,
        actions,
        roster,
        atRest(state)
      )
      if (substitution != null) {
        if ('problem' in substitution) refuse(substitution.problem)
        else if (!status.readOnly)
          openRosters({ dictated: substitution.dictated })
        return
      }
      if (actions.length > 0 && (lineupAccepted || hasActivePlay))
        dispatch({
          type: 'DICTATED',
          transcript,
          actions,
          acceptedLineup: acceptedLineup ?? null
        })
    }
  })
  const line = session.liveData.linescore
  // The spoken summary names the batter and pitcher as the lineup does, in
  // full for a reader who may read it; the field keeps the short labels.
  const shownNames = gamePlayerNames(
    Object.values(displaySession.gameData.players)
  )
  // What leaving an unsaved game would lose: any step taken here, and in
  // practice the plays, not a lineup set with none scored.
  const losesPlays = practising
    ? state.log.some(action => action.type !== 'lineup')
    : state.past.length > 0
  const scoredHere = useRef({ losesPlays, log: state.log })
  scoredHere.current = { losesPlays, log: state.log }
  /** The plays the scorer has said to discard, asked about no more. */
  const discarded = useRef<readonly ScoringAction[]>(undefined)
  // The walk-up song stops the moment the scorer leaves, not once the save
  // the exit waits on has finished.
  const stopWalkUp = useRef<() => void>(() => undefined)
  // What is staged on the roster sheet, as its editor says it. It outlasts
  // the editor while a player's Settings hide the sheet with its draft kept.
  const rosterEditor = useRef<RosterEditorHandle>(null)
  /**
   * The question over the roster sheet; `coming`, the sheet shows first, or
   * stays while the question's Save is out; `again`, that Save was refused.
   */
  const [rosterAsking, setRosterAsking] = useState<
    'coming' | 'again' | 'shown'
  >()
  const {
    now: rosterNow,
    onState: onRosterState,
    question: rosterQuestion
  } = useRosterEditorState(rosterAsking != null)
  // Asked again only once it is drawn gone: its first answer goes with it.
  useEffect(() => {
    if (rosterAsking === 'again') setRosterAsking('shown')
  }, [rosterAsking])
  /**
   * That question until it is answered: whom it answers, where the game is
   * being left and not only the sheet closed, and whether its own answer is
   * what closes the sheet.
   */
  const rosterAsked = useRef<{
    settle?: (leave: boolean) => void
    closing?: boolean
  }>(undefined)
  // The roster sheet is drawn, its slide out included.
  const [rosterDrawn, setRosterDrawn] = useState(false)
  /** Told once the roster sheet has gone. */
  const rosterGone = useRef<(() => void) | undefined>(undefined)
  const onRosterDrawn = useCallback((drawn: boolean): void => {
    setRosterDrawn(drawn)
    if (drawn) return
    const gone = rosterGone.current
    rosterGone.current = undefined
    gone?.()
  }, [])
  const answerRosters = useCallback((leave: boolean): void => {
    const question = rosterAsked.current
    rosterAsked.current = undefined
    rosterGone.current = undefined
    setRosterAsking(undefined)
    question?.settle?.(leave)
  }, [])
  // The panel replaced under the question, a save it started, or the sheet
  // it is closing: it does not leave. A layout effect's, so that it runs
  // before the sheet says it has gone.
  useLayoutEffect(
    () => () => {
      rosterAsked.current?.settle?.(false)
      rosterAsked.current = undefined
      rosterGone.current = undefined
    },
    []
  )
  const activeNow = useRef(props.active)
  activeNow.current = props.active
  // The sheet's `onShow`, or the time a modal takes should none come.
  const { wait: waitForRosters, dismissed: onRostersShown } = useDismissalWait()
  /** Whether the game may be left: asked over the roster sheet when edited. */
  const askOverRosters = useCallback(async (): Promise<boolean> => {
    if (
      currentSheet.current !== 'rosters' ||
      rosterNow.current?.edited !== true
    )
      return true
    return await new Promise<boolean>(resolve => {
      // Asked already, on the way out of the sheet alone.
      if (rosterAsked.current != null) {
        rosterAsked.current.settle = resolve
        return
      }
      rosterAsked.current = { settle: resolve }
      if (activeNow.current) {
        setRosterAsking('shown')
        return
      }
      setRosterAsking('coming')
      waitForRosters(() => {
        setRosterAsking(now => (now === 'coming' ? 'shown' : now))
      })
    })
  }, [waitForRosters])
  /** The sheet's every way out but Save: asks first over a staged change. */
  const closeRosters = (): void => {
    if (rosterAsked.current != null) return
    if (rosterNow.current?.edited !== true) {
      closeSheet()
      return
    }
    rosterAsked.current = {}
    setRosterAsking('shown')
  }
  /** Closes the sheet, saved or discarded, and then leaves if it was asked to. */
  const rostersDone = (): void => {
    const question = rosterAsked.current
    if (question?.settle == null) rosterAsked.current = undefined
    else {
      question.closing = true
      rosterGone.current = () => {
        answerRosters(true)
      }
    }
    setRosterAsking(undefined)
    closeSheet()
  }
  const saveRosters = (): void => {
    const question = rosterAsked.current
    if (question == null) return
    const refusedSave = (): void => {
      if (rosterAsked.current !== question || question.closing === true) return
      // Over a player's Settings the sheet goes with its question, its footer
      // saying why unseen: the question says it instead.
      if (activeNow.current) answerRosters(false)
      else setRosterAsking('again')
    }
    setRosterAsking(activeNow.current ? undefined : 'coming')
    const saving = rosterEditor.current?.save()
    if (saving == null) answerRosters(false)
    else
      saving.then(saved => {
        if (!saved) refusedSave()
      }, refusedSave)
  }
  // Leaving never waits on the server: the game's last change goes on the
  // queue, a write to the device's own store, which sends it from there.
  // Only a roster being edited, changes the server refused for good, or a
  // game that keeps nothing (the field preview), ask first. It stays the same
  // function whatever is edited: the browser drops the answer of a guard
  // replaced while its question was open.
  const leaving = useRef<Promise<boolean> | null>(null)
  const leave = useCallback(async (): Promise<boolean> => {
    if (leaving.current != null) return await leaving.current
    const decision = (async (): Promise<boolean> => {
      stopWalkUp.current()
      const game = props.game
      const handOff = async (): Promise<void> => {
        if (props.persistent) await game.handedOff().catch(() => undefined)
      }
      await handOff()
      if (
        currentSheet.current === 'rosters' &&
        rosterNow.current?.edited === true
      ) {
        if (!(await askOverRosters())) return false
        // What it saved goes too.
        await handOff()
      }
      if (props.persistent) {
        // Changes the server will never take are the only ones to ask about.
        return !(game.readOnly || game.stopped) || (await requestConfirmation())
      }
      const { losesPlays, log } = scoredHere.current
      if (!losesPlays || discarded.current === log) return true
      const discards = await requestConfirmation()
      if (discards) discarded.current = scoredHere.current.log
      return discards
    })()
    leaving.current = decision
    try {
      return await decision
    } finally {
      if (leaving.current === decision) leaving.current = null
    }
  }, [props.game, props.persistent, requestConfirmation, askOverRosters])
  const exit = useScoringExit(
    session.gamePk,
    props.persistent ? status.pending > 0 : losesPlays,
    props.onExit,
    leave,
    true,
    props.allowNavigation,
    props.onNavigationApproved,
    props.practice?.returnTo
  )
  const { onBeforeLeave } = props
  useEffect(() => onBeforeLeave?.(leave), [onBeforeLeave, leave])
  // The rosters are read from the server on the way in, so another scorer's
  // saved change is what the scorer edits; saving them posts at once. The
  // last one saved wins.
  // A roster opened is a new editor; one drawn again while it is open eases
  // from what it shows to `rosterInitial`.
  const [rosterOpening, setRosterOpening] = useState(0)
  const [rosterRedraws, setRosterRedraws] = useState(0)
  const shownLog = useRef(state.log)
  const resumedAppearance = useRef(
    awaitingResult(props.game.state)
      ? props.game.state.liveData.plays.currentPlay?.about.atBatIndex
      : undefined
  )
  // A peer can replace a play without changing its appearance index. Bind
  // safe resumption to the original record and its starting player context.
  const resumeIdentity = (game: GameState): string =>
    JSON.stringify({
      players: game.gameData.players,
      teams: game.liveData.boxscore.teams,
      plays: game.liveData.plays
    })
  const [originalResume] = useState(() => resumeIdentity(props.game.state))
  shownLog.current = state.log
  /**
   * Reads the game the server holds again and, when somebody else's plays
   * changed it, starts the screen again from it. The screen's own save read
   * back leaves it, and its Undo, alone. Gives the game as read, and whether
   * it is the play this screen opened on, still waiting for its result.
   */
  const followServer = async (
    deferForInput = false
  ): Promise<{
    session: GameState
    oldUnresolved: boolean
  }> => {
    const generation = follow.current.snapshot()
    const canAdopt = (): boolean =>
      follow.current.current(generation) &&
      (!deferForInput || (followAllowed.current && !fingerDown.current))
    const scored = props.game.scoredActions
    const changed = await props.game.reload(canAdopt)
    if (!canAdopt()) {
      stale.current = true
      echoes.current = null
    }
    const oldUnresolved =
      awaitingResult(props.game.state) &&
      props.game.state.liveData.plays.currentPlay?.about.atBatIndex ===
        resumedAppearance.current &&
      resumeIdentity(props.game.state) === originalResume
    const resumed = oldUnresolved
      ? props.game.resumable()
      : { state: props.game.state, actions: [...props.game.actions] }
    // The server's copy can read back differently with the same plays
    // (its players in another order, or named in another form). Then the
    // screen keeps its Undo history; only another scorer's plays start it
    // again from the server's. A read that only reconciled the team rosters
    // adds them after the screen's own log, which keeps its Undo history too.
    // A screen following another scorer has no history of its own: it
    // follows the read, and never authors the other scorer's play.
    const keepHistory =
      !oldUnresolved &&
      !follow.current.observing &&
      sameActions(scored, props.game.scoredActions, 'ignored') &&
      sameActions(shownLog.current.slice(0, scored.length), scored, 'ignored')
    // Following displays the peer’s unfinished play without authoring its
    // close. Only the original unresolved opening keeps resumption behavior.
    // The screen keeping its history is the scorer's, built as the reset
    // below builds it, so the log it gives is the one that reset makes.
    const refreshed = withVisibleLineups(
      resumedScoringState(
        resumed.state,
        resumed.actions,
        state.presentationEnabled,
        { following: changed && !oldUnresolved && !keepHistory }
      ),
      props.latestDefaults()
    )
    // A read that names the same players in the server's form still resets
    // the screen to it, keeping its history: otherwise the screen saves its
    // own form back, and every later read differs from the session's log and
    // is taken up again, losing the times a correction keeps. With nothing
    // logged, a lineup filled from a roster read late shows in the setup
    // alone.
    // A read whose only news is the game's rules (written before the first
    // pitch) resets the screen to them too.
    const rulesRead = rulesOf(props.game.state)
    const rulesShown = rulesOf(scoringNow.current.session)
    const rulesMoved =
      rulesRead !== rulesShown &&
      JSON.stringify(rulesRead) !== JSON.stringify(rulesShown)
    if (
      changed &&
      (rulesMoved ||
        !sameActions(shownLog.current, props.game.actions, 'exact') ||
        (shownLog.current.length === 0 &&
          !sameValue(
            setupOf(currentSetup.current),
            setupOf(refreshed.session)
          ))) &&
      canAdopt() &&
      // Following nobody, the screen stays the scorer's.
      (keepHistory || follow.current.adopt(generation))
    ) {
      // A remote snapshot is display state, not a newly authored save. In
      // particular opening a decided play can synthesize its close locally.
      refreshedLog.current = refreshed.log
      dispatch({
        type: 'RESET',
        following: !oldUnresolved && !keepHistory,
        session: refreshed.session,
        log: refreshed.log,
        ...(keepHistory ? { keepHistory } : {}),
        ...(rulesMoved ? { rulesMoved } : {})
      })
      // What was heard of the rules before this read is in it.
      if (rulesMoved) setRulesAnswer(undefined)
    }
    // A roster-triggered read may defer behind a save or another read. The
    // eventual automatic follow must refresh the open clean editor too.
    if (changed && canAdopt() && currentSheet.current === 'rosters')
      redrawRoster(refreshed.session, 'lineup')
    return { session: refreshed.session, oldUnresolved }
  }
  /**
   * Reads the game from the server and answers the setup to edit, or null
   * when it cannot be edited now. Always behind a sheet already showing the
   * game as this screen holds it, so nothing waits on it: no spinner and no
   * lock. `quiet`: a read that fails says nothing.
   */
  const refreshSetup = async (quiet = false): Promise<GameState | null> => {
    if (!quiet) setRosterProblem(undefined)
    try {
      if (!props.persistent) return currentSetup.current
      const { session: fresh, oldUnresolved } = await followServer()
      if (
        props.game.readOnly ||
        fresh.pending != null ||
        (awaitingResult(props.game.state) && !oldUnresolved)
      ) {
        setSheet(undefined)
        setDefensiveSlot(undefined)
        return null
      }
      return fresh
    } catch {
      if (!quiet)
        setRosterProblem('Unable to refresh the game. Please try again.')
      return null
    }
  }
  /**
   * The setup to edit as this screen holds it, or null when it cannot be
   * edited now: what a sheet opens over before the server's copy is read.
   */
  const localSetup = (): GameState | null =>
    !props.persistent
      ? currentSetup.current
      : props.game.readOnly ||
          currentSetup.current.pending != null ||
          awaitingResult(props.game.state)
        ? null
        : currentSetup.current
  // Another device's plays and lineups, heard on the game socket, are read
  // in once the screen is at rest: on a step where nothing is being entered,
  // with no sheet open but the rosters. A save of this screen's own still
  // out comes first, and the change is read in once it has stopped.
  const { socket, persistent, gameId } = props
  // The session as it stands when a notice arrives.
  const noticed = useRef(props.game)
  noticed.current = props.game
  /** The status a game called scored elsewhere was last read again for. */
  const unmarked = useRef<string | undefined>(undefined)
  // The coach's plan column for each inning entered here, downloaded once
  // the game as scored here is saved, so the server holds that inning. A
  // download that fails leaves a card offering Try again and Accept.
  const scoringNow = useRef(state)
  scoringNow.current = state
  const { openedSides } = props
  const awayName = state.session.gameData.teams.away.name
  const homeName = state.session.gameData.teams.home.name
  const planTeams = useMemo(
    () =>
      planTeamsOf(openedSides, {
        away: { name: awayName },
        home: { name: homeName }
      }),
    [openedSides, awayName, homeName]
  )
  const {
    cards: planCards,
    retry: retryPlan,
    accept: acceptPlan
  } = usePlanInnings({
    enabled: persistent && state.watching !== true && !state.session.final,
    client,
    gameId,
    teams: planTeams,
    inningStart: state.inningStart,
    currentInning: () =>
      scoringNow.current.session.liveData.linescore.currentInning,
    saved: async () => await gameSaved(props.game, client, gameId),
    socket,
    // A column waits while the screen is busy; only one the game takes is
    // scored, so one that changes nothing leaves a following screen as it
    // was.
    apply: event => {
      const now = scoringNow.current
      if (planInningWaits(now)) return false
      if (scoringReducer(now, event) !== now) dispatch(event)
      return true
    },
    scoring: state
  })
  useEffect(() => {
    if (socket == null || !persistent) return
    return listen(socket, gameId, event => {
      if (
        event.type === 'change' &&
        (event.kind === 'playEdits' || event.kind === 'lineups')
      ) {
        // A change that says only to read the game again carries no digest,
        // unless a post of this screen's own wrote it: then its digest is
        // matched as an edits change's is.
        const digest: unknown = (event.data as { digest?: unknown }).digest
        if (typeof digest === 'string')
          echoes.current?.push({
            kind: event.kind === 'playEdits' ? 'plays' : 'lineups',
            digest
          })
        else echoes.current = null
      } else if (event.type === 'resync') echoes.current = null
      else if (event.type === 'change' && event.kind === 'game') {
        // A withdrawal, or a game marked under way or final elsewhere, is
        // told only here: the game is read again when the notice says other
        // than the last read did of what a swap does.
        const { status, withdrawn } = event.data
        const known = noticed.current.serverSwap
        const begun = status === 'inProgress' || status === 'final'
        if (
          known == null ||
          !(
            (withdrawn != null && withdrawn !== (known === 'withdrawn')) ||
            (known === 'swap' && begun) ||
            // Called scored elsewhere for its status alone, now unmarked:
            // read once for that status, not on every save's notice.
            (known === 'scoredElsewhere' &&
              !begun &&
              !noticed.current.holdsImported &&
              unmarked.current !== status)
          )
        )
          return
        if (known === 'scoredElsewhere') unmarked.current = status
        echoes.current = null
      } else return
      stale.current = true
      setStaleCheck(value => value + 1)
    })
  }, [socket, persistent, gameId])
  // The game's rules, read again before the first pitch: once as the screen
  // opens (and each time it is shown again), then only on a screen-scope
  // notice that is not a post's own (a rules write, or a league, division or
  // team change above the game). A read that fails or is refused changes
  // nothing. Answered rules that differ from the session's are taken up the
  // way another device's change is: the session reads the game again.
  const pitched = begun(state.session)
  const takeRules = useCallback((answer: GameRulesAnswer): void => {
    const same =
      JSON.stringify(answer.rules) ===
      JSON.stringify(rulesOf(scoringNow.current.session))
    // The session's own rules again: nothing to hold, or to draw.
    setRulesAnswer(same ? undefined : answer)
    if (same) return
    echoes.current = null
    stale.current = true
    setStaleCheck(value => value + 1)
  }, [])
  // The scorer's own answer, which the device holds whatever the network
  // does: the session and the screen play under it at once, and the game is
  // read again behind it.
  const takeAnswer = (answer: GameRulesAnswer): void => {
    takeRules(answer)
    if (
      begun(scoringNow.current.session) ||
      answer.rules.pending.length > 0 ||
      !props.game.takeRules(answer.rules)
    )
      return
    setRulesAnswer(undefined)
    const keepHistory = !follow.current.observing
    const taken = withVisibleLineups(
      resumedScoringState(
        props.game.state,
        [...props.game.actions],
        state.presentationEnabled,
        { following: !keepHistory }
      ),
      props.latestDefaults()
    )
    refreshedLog.current = taken.log
    dispatch({
      type: 'RESET',
      following: !keepHistory,
      session: taken.session,
      log: taken.log,
      ...(keepHistory ? { keepHistory } : {}),
      rulesMoved: true
    })
  }
  const loadRules = useCallback(async (): Promise<void> => {
    if (!persistent || pitched) return
    let answer: GameRulesAnswer
    try {
      answer = await client.gameRules(gameId)
    } catch {
      return
    }
    if (begun(scoringNow.current.session)) return
    takeRules(answer)
  }, [client, gameId, persistent, pitched, takeRules])
  const readRules = useScreenScope(loadRules, client, undefined, {
    passes: notice => notice.byPost === true
  })
  useNoticedRead(readRules)
  const settled =
    (follow.current.observing ||
      // A committed third out or automatic award has no unfinished user
      // decision. Its presentation must not hold a peer correction hostage.
      (closesAutomatically(state.session) &&
        state.runnerDraft == null &&
        state.moreDraft == null &&
        state.reel == null) ||
      ((state.phase === 'ready' || state.phase === 'awaitingBatter') &&
        atRest(state))) &&
    (sheet == null || sheet === 'rosters') &&
    !gestureActive &&
    !outcomeMenu &&
    !moreOpen &&
    !historyActive &&
    tagTarget == null &&
    !tiebreaker.active &&
    state.dictationQuestion == null
  followAllowed.current = settled
  const following = useRef(false)
  const followRetry = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      followRetry.current?.()
    },
    []
  )
  // Another device's lineups last heard while the roster sheet is open, those
  // the game has been read in since, and whether their read is held up: it
  // failed, or waits for a save of this screen's own.
  const lineupsHeard = useRef<RosterLineups | undefined>(undefined)
  const [lineupsRead, setLineupsRead] = useState<RosterLineups>()
  const [lineupsHeldUp, setLineupsHeldUp] = useState(false)
  const followStale = useRef<() => void>(() => undefined)
  followStale.current = () => {
    if (
      !follow.current.mounted ||
      !stale.current ||
      following.current ||
      !settled ||
      fingerDown.current
    )
      return
    if (props.game.readOnly) {
      stale.current = false
      return
    }
    if (props.game.saving || props.game.pending > 0) {
      if (sheet === 'rosters') setLineupsHeldUp(true)
      return
    }
    stale.current = false
    const heard = echoes.current
    echoes.current = []
    // Only this screen's own saves were heard: the game is read already.
    if (
      heard?.every(each =>
        each.kind === 'plays'
          ? props.game.holdsPlays(each.digest)
          : props.game.holdsLineups(each.digest)
      ) === true
    ) {
      setLineupsHeldUp(false)
      return
    }
    following.current = true
    let failed = false
    const reading = lineupsHeard.current
    const again = (): void => {
      stale.current = true
      echoes.current = null
    }
    followServer(true)
      .catch(() => {
        again()
        failed = true
        // A quiet game recovers once the network or the app comes back, even
        // with no further socket notice; never on a timer.
        if (follow.current.mounted && followRetry.current == null)
          followRetry.current = whenBack(() => {
            followRetry.current = null
            if (follow.current.mounted) setStaleCheck(value => value + 1)
          })
      })
      .finally(() => {
        following.current = false
        // Declined: a save started while the game was being read.
        const declined = props.game.saving || props.game.pending > 0
        if (declined) again()
        // With no signal the phone's own copy answers, from before the change.
        const { lineupsDigest } = props.game
        const old =
          lineupsDigest != null &&
          reading?.digest != null &&
          lineupsDigest !== reading.digest
        setLineupsHeldUp(failed || declined || (!stale.current && old))
        if (!stale.current && !old) setLineupsRead(reading)
        if (follow.current.mounted && stale.current && !failed)
          setStaleCheck(value => value + 1)
      })
  }
  useEffect(() => {
    followStale.current()
  }, [staleCheck, settled])
  // A read the session held while a play was under way (`holdsRead`) is read
  // again once the play is over: on the change to the log that ended it,
  // which the session already holds.
  useEffect(() => {
    if (!props.game.holdsRead || props.game.playUnderWay) return
    echoes.current = null
    stale.current = true
    setStaleCheck(value => value + 1)
  }, [props.game, state.log])
  // A read the screen opened on from the store came back from the server
  // different: read in as another device's change heard on the socket is.
  // Roles, rosters and default lineups the screen opened on are read again
  // too, quietly behind what it shows, so the rights and players they give
  // follow the server's.
  const refreshDetailsRef = useRef(props.onRefreshDetails)
  refreshDetailsRef.current = props.onRefreshDetails
  useEffect(() => {
    if (!persistent) return
    const follow = (): void => {
      echoes.current = null
      stale.current = true
      setStaleCheck(value => value + 1)
    }
    const stored = props.client.onStoredChanged(gameId, change => {
      if (change === 'details') refreshDetailsRef.current(true)
      follow()
    })
    return () => {
      stored()
    }
  }, [props.client, persistent, gameId])
  // The microphone goes to the roster sheet on as it was here, and comes
  // back on when the sheet closes, however it closes.
  const rosterMicOn = useDictationHandover(sheet === 'rosters', dictation)
  // While the roster sheet is open, another device's saved lineups read in
  // again over a clean draft, and raise a warning over a dirty one.
  const [rosterChanged, setRosterChanged] = useState(false)
  const rosterLive = useRosterLive({
    socket: persistent ? socket : undefined,
    gameId,
    dirty: rosterChanged,
    // Never waits for this screen's own save: one still out reads as the
    // game's lineups before it, and its echo is told apart by its digest.
    read: async () => await props.client.gameLineups(gameId),
    readIn: lineups =>
      lineups === lineupsRead ||
      (lineups.digest != null && props.game.holdsLineups(lineups.digest)),
    onReload: () => {
      if (currentSheet.current !== 'rosters') return
      followServer().catch(() => undefined)
    }
  })
  const { heard: rosterHeard } = rosterLive
  lineupsHeard.current = rosterHeard?.now
  const rosterDirty = useRef(rosterChanged)
  rosterDirty.current = rosterChanged
  // Whether the open editor holds a staged change or a sheet of its own, as
  // it says in the commit that changes it: a game read meanwhile redraws it
  // only while it holds nothing.
  const rosterHeld = useRef(false)
  // A redraw put off while the editor held something, made once it holds
  // nothing again.
  const heldRedraw = useRef<(() => void) | undefined>(undefined)
  /**
   * Draws the open editor again over `fresh`, keeping its tab, mode and
   * scroll: at once when it holds nothing, once it holds nothing when it
   * holds a sheet, and never over a staged change, which saves on top.
   */
  const redrawRoster = (fresh: GameState, mode: RosterMode): void => {
    heldRedraw.current = undefined
    if (rosterDirty.current) return
    const redraw = (): void => {
      drawRosterOver(fresh, mode)
    }
    if (rosterHeld.current) heldRedraw.current = redraw
    else redraw()
  }
  const drawRosterOver = (fresh: GameState, mode: RosterMode): void => {
    setRosterInitial(held => ({
      draft: fresh,
      side: held?.side ?? battingSide(fresh),
      mode: held?.mode ?? mode,
      ...(held?.scrollOffsets == null
        ? {}
        : { scrollOffsets: held.scrollOffsets }),
      base: fresh
    }))
    setRosterRedraws(value => value + 1)
  }
  const onRosterHeld = useCallback((held: boolean) => {
    rosterHeld.current = held
    if (held) return
    const redraw = heldRedraw.current
    heldRedraw.current = undefined
    if (redraw != null && !rosterDirty.current) redraw()
  }, [])
  const onRosterDirty = useCallback((dirty: boolean) => {
    rosterDirty.current = dirty
    setRosterChanged(dirty)
  }, [])
  const { stop: stopRosterLive } = rosterLive
  useEffect(() => {
    if (sheet === 'rosters') return
    stopRosterLive()
    setRosterChanged(false)
    rosterHeld.current = false
    heldRedraw.current = undefined
    onRosterState(undefined)
    // Closed under the question by anything but its own answer (a play under
    // way elsewhere, a read-only game), it answers no.
    if (rosterAsked.current?.closing !== true) answerRosters(false)
  }, [sheet, stopRosterLive, onRosterState, answerRosters])
  /** Which opening of the rosters a dictated change is for: none after Cancel. */
  const dictatedFor = useRef(0)
  const openRosters = (
    lineup: boolean | { dictated: DictatedRoster } = false
  ): void => {
    const opening = ++dictatedFor.current
    props.onRefreshDetails(true)
    // Before the game is read, so a change saved meanwhile is heard.
    rosterLive.start()
    if (typeof lineup === 'object') {
      // Opened at once with the change staged on the game as this screen
      // holds it; the server's copy is read behind it, and stages the change
      // on that instead when it differs.
      const local = localSetup()
      setRosterProblem(undefined)
      openDictatedRosters(lineup.dictated, async () => local, {
        open: initial => {
          setRosterInitial(initial)
          setRosterOpening(value => value + 1)
          setSheet('rosters')
        },
        refuse
      }).catch(() => undefined)
      if (local == null || !props.persistent) return
      refreshSetup(true)
        .then(async fresh => {
          if (
            fresh == null ||
            opening !== dictatedFor.current ||
            currentSheet.current !== 'rosters' ||
            JSON.stringify(setupOf(fresh)) === JSON.stringify(setupOf(local))
          )
            return
          await openDictatedRosters(lineup.dictated, async () => fresh, {
            open: initial => {
              if (
                opening !== dictatedFor.current ||
                currentSheet.current !== 'rosters'
              )
                return
              setRosterInitial(initial)
              setRosterRedraws(value => value + 1)
            },
            refuse: () => undefined
          })
        })
        .catch(() => undefined)
      return
    }
    // The editor opens at once over the game as this screen holds it. The
    // server's copy is read behind it, and redraws it only while nothing is
    // staged and only when it differs.
    const local = currentSetup.current
    setRosterProblem(undefined)
    setRosterInitial(
      lineup
        ? {
            draft: local,
            side: battingSide(local),
            mode: 'lineup',
            base: local
          }
        : undefined
    )
    setRosterOpening(value => value + 1)
    setSheet('rosters')
    if (!props.persistent) return
    refreshSetup(true)
      .then(fresh => {
        if (
          fresh == null ||
          currentSheet.current !== 'rosters' ||
          JSON.stringify(setupOf(fresh)) === JSON.stringify(setupOf(local))
        )
          return
        redrawRoster(fresh, lineup ? 'lineup' : 'editRoster')
      })
      .catch(() => undefined)
  }
  /**
   * After the editor's Cancel, whose draft is `base` again: on to the game as
   * this screen holds it now, which a read may have changed under the draft,
   * and then to the server's. The rosters are read again as on opening: a
   * player made since is on one, and Cancel took the row.
   */
  const rosterCancelled = (base: GameState): void => {
    dictatedFor.current++
    props.onRefreshDetails(true)
    rosterLive.clear()
    heldRedraw.current = undefined
    const now = currentSetup.current
    if (!sameValue(setupOf(now), setupOf(base))) drawRosterOver(now, 'lineup')
    if (!props.persistent) return
    stale.current = true
    echoes.current = null
    setStaleCheck(value => value + 1)
  }
  const editableSetup = (fresh: GameState): boolean =>
    setupEditable(resumedScoringState(fresh, [], state.presentationEnabled))
  const creatingDefender = useRef(false)
  const defensiveCreation = useRef(0)
  const defensiveSlotRef = useRef(defensiveSlot)
  defensiveSlotRef.current = defensiveSlot
  const cancelDefensiveCreation = (): void => {
    defensiveCreation.current++
    creatingDefender.current = false
  }
  useEffect(
    () => () => {
      defensiveCreation.current++
    },
    []
  )
  // Applied at once to the game as this screen holds it, and saved behind.
  const chooseDefender = (id: number): void => {
    const slot = defensiveSlot
    if (slot == null) return
    cancelDefensiveCreation()
    const fresh = currentSetup.current
    if (
      fieldingSide(fresh) === slot.side &&
      editableSetup(fresh) &&
      fresh.liveData.boxscore.teams[slot.side].players.includes(id) &&
      fresh.liveData.boxscore.teams[slot.side].defense[slot.position] !== id
    )
      dispatch({
        type: 'ROSTER',
        draft: assignDefender(fresh, slot.position, id)
      })
    setDefensiveSlot(undefined)
  }
  const softball = isSoftball(rulesOf(session).rules)
  const selfPitching = isSelfPitch(
    session.liveData.boxscore.teams[fieldingSide(session)].defense.P
  )
  // The same change of the lineup as a player's, saved and undone alike.
  const chooseSelfPitch = (): void => {
    const slot = defensiveSlot
    if (slot == null) return
    cancelDefensiveCreation()
    const fresh = currentSetup.current
    if (
      fieldingSide(fresh) === slot.side &&
      editableSetup(fresh) &&
      isSoftball(rulesOf(fresh).rules) &&
      !isSelfPitch(fresh.liveData.boxscore.teams[slot.side].defense.P)
    )
      dispatch({ type: 'ROSTER', draft: assignSelfPitch(fresh) })
    setDefensiveSlot(undefined)
  }
  const createDefensivePlayers = async (
    prepare: (
      fresh: GameState,
      side: Side
    ) => ((draft: GameState) => void) | Promise<(draft: GameState) => void>
  ): Promise<void> => {
    const slot = defensiveSlot
    if (slot == null || creatingDefender.current)
      throw new Error('The game is refreshing.')
    creatingDefender.current = true
    const attempt = ++defensiveCreation.current
    try {
      // The game as this screen holds it: the player is made in the queue,
      // and nothing waits for the server.
      const fresh = currentSetup.current
      if (fieldingSide(fresh) !== slot.side || !editableSetup(fresh)) {
        setDefensiveSlot(undefined)
        throw new Error('The current defense has changed.')
      }
      if (
        attempt !== defensiveCreation.current ||
        defensiveSlotRef.current !== slot
      )
        return
      const add = await prepare(fresh, slot.side)
      if (
        attempt !== defensiveCreation.current ||
        defensiveSlotRef.current !== slot
      )
        return
      const current = currentSetup.current
      if (fieldingSide(current) !== slot.side || !editableSetup(current))
        throw new Error('The current defense has changed.')
      const draft = copyState(current)
      add(draft)
      currentSetup.current = draft
      dispatch({ type: 'ROSTER', draft })
    } finally {
      if (attempt === defensiveCreation.current)
        creatingDefender.current = false
    }
  }
  const createDefensivePlayer = async (player: PlayerDraft): Promise<void> => {
    await createDefensivePlayers(async (draft, side) => {
      const entry = await props.client.createRosterPlayer(
        draft.gameData.teams[side].id,
        rosterPlayerBody(player),
        { background: true }
      )
      return current => {
        addRosteredPlayer(current, side, entry, player, { local: practising })
      }
    })
  }
  const createDefensivePlaceholders = async (count: number): Promise<void> => {
    await createDefensivePlayers(async (fresh, side) => {
      const staged = copyState(fresh)
      await addPlaceholderPlayers(staged, side, count, async (side, player) => {
        const entry = await props.client.createGuestPlayer(
          fresh.gamePk,
          side,
          rosterPlayerBody(player),
          openedTeam(side, fresh.gameData.teams[side].id),
          { background: true }
        )
        createdGuests.current.push(entry)
        return entry
      })
      return draft => {
        for (const id of staged.liveData.boxscore.teams[side].players) {
          if (draft.gameData.players[id] != null) continue
          draft.gameData.players[id] = staged.gameData.players[id]
          draft.liveData.boxscore.teams[side].players.push(id)
          if (!draft.meta.tagOrder.includes(id)) draft.meta.tagOrder.push(id)
        }
      }
    })
  }
  const refreshDefensiveRoster = (): void => {
    const slot = defensiveSlot
    if (slot == null) return
    refreshSetup()
      .then(fresh => {
        if (
          fresh != null &&
          (fieldingSide(fresh) !== slot.side || !editableSetup(fresh))
        )
          setDefensiveSlot(undefined)
      })
      .catch(() => {
        setRosterProblem('Unable to refresh the game. Please try again.')
      })
  }
  const priorRunner = usePriorRunnerCorrection(
    props.game,
    state,
    props.active && !status.readOnly,
    `${props.gameId}:${props.userId}`,
    dispatch
  )
  const {
    phase,
    pendingPlay,
    motions,
    fieldersReturn,
    runnerAction,
    runnerChain,
    presentation
  } = state
  const previousPlayers = useRef<FieldPlayer[]>([])
  const players = useMemo(() => {
    const next = scoringFieldPlayers(
      {
        session,
        phase,
        pendingPlay,
        motions,
        fieldersReturn,
        runnerAction,
        runnerChain,
        presentation
      },
      previousPlayers.current
    )
    const labels = shortPlayerNames(
      Object.values(displaySession.gameData.players)
    )
    const named = next.map(player => {
      if (player.playerId == null) return player
      const person = displaySession.gameData.players[player.playerId]
      if (person == null) return player
      const label = labels.get(person.id) ?? ''
      return {
        ...player,
        name: label,
        displayName: label,
        jersey: person.jersey
      }
    })
    // A position a play's stand-in is playing is drawn by him, not its plate.
    const complete = [
      ...named,
      ...emptyDefensePlayers(session).filter(
        plate => !named.some(player => player.id === plate.id)
      )
    ]
    previousPlayers.current = complete
    return complete
  }, [
    session,
    displaySession,
    phase,
    pendingPlay,
    motions,
    fieldersReturn,
    runnerAction,
    runnerChain,
    presentation
  ])
  useEffect(() => {
    setAngle(startingAngle(state))
    // startingAngle reads only these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state.pendingPlay?.angle,
    state.pendingPlay?.outcome,
    state.pendingPlay?.homeRunKind,
    state.generation
  ])
  // A runner drag's Safe/Out view changes every frame the finger moves. It
  // goes to the drop targets alone, not through this whole screen.
  const [runnerDrag] = useState(() => createRelay<RunnerDragView | null>(null))
  const [selected, setSelected] = useState('')
  const switchable = state.phase === 'ready' && canSwitchBatter(session)
  const note = useWalkUpNote(readableState, props.rosters, props.music, {
    resolve: props.resolveSong,
    fadeAppleMusic: props.fadeAppleMusic
  })
  stopWalkUp.current = note.stop
  const { stop: stopNote } = note
  useEffect(() => {
    if (!props.active) stopNote()
  }, [props.active, stopNote])
  const batterId = line.offense.batter?.id
  const shownAppearances = useRef(new Set<string>())
  const appearance = session.liveData.plays.currentPlay?.about.atBatIndex
  useEffect(() => {
    let live = true
    setHint(false)
    const helpKey = `${props.userId}:${appearance}:${batterId}`
    if (
      !switchable ||
      session.gameData.players[batterId ?? 0]?.bats !== 'switch' ||
      shownAppearances.current.has(helpKey)
    )
      return
    scoringPreferences
      .update(props.userId, preferences => {
        if (!live || !preferences.help || preferences.shown >= 3) return null
        shownAppearances.current.add(helpKey)
        setHint(true)
        return { ...preferences, shown: preferences.shown + 1 }
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
    // A box change does not present the same appearance's help again.
  }, [props.userId, batterId, appearance, switchable, session.gameData.players])
  const unresolvedRunner = [...(session.pending?.movements ?? [])]
    .filter(move => move.decision === 'pending' && move.to < 4)
    .sort((a, b) => b.from - a.from)[0]
  const runnerEnabled =
    state.runnerAction?.purpose !== 'droppedThirdStrike' &&
    state.runnerChain == null &&
    ['ready', 'correctionWindow', 'resolveBatter', 'runnerDecision'].includes(
      state.phase
    ) &&
    !state.motions.some(motion => !motion.complete)
  // While the throw is going round to retire the batter, a runner forced to
  // the next base can be put out there first, and so can a runner a ground
  // out sent up, on the base he now stands on.
  const relayForce =
    state.phase === 'chooseDefender' &&
    state.runnerAction?.purpose === 'batterRetirement' &&
    state.presentation == null &&
    !status.readOnly
  const hitOfferRetreatIds = players
    .filter(player => {
      if (player.team !== 'runner' || player.playerId == null) return false
      if (session.homeQueue.includes(player.playerId)) return false
      const from = baseIds(session).indexOf(player.playerId) + 1
      const to = from - 1
      if (!undoesHitOffer(session, player.playerId, from, to)) return false
      // Same occupancy gate as apply: do not offer retreat onto a taken base.
      return (
        baseOccupiedError(session, {
          playerId: player.playerId,
          from,
          to
        }) == null
      )
    })
    .map(player => player.id)
  // While home waits, the unforced trailer may retreat or re-take the offer —
  // not drag past the offered base toward home (that would no-op).
  const hitOfferAdvanceIds = players
    .filter(player => {
      if (player.team !== 'runner' || player.playerId == null) return false
      if (session.homeQueue.includes(player.playerId)) return false
      const from = baseIds(session).indexOf(player.playerId) + 1
      return completesHitOffer(session, player.playerId, from, from + 1)
    })
    .map(player => player.id)
  const hitOfferHomeIds = [
    ...new Set([...hitOfferRetreatIds, ...hitOfferAdvanceIds])
  ]
  const homeWaiting =
    state.phase === 'homeDecision' &&
    !state.motions.some(motion => !motion.complete)
  const runnerIds =
    // A read of the game behind a sheet holds no runner back.
    !setupReady
      ? []
      : relayForce
        ? players
            .filter(
              player =>
                player.team === 'runner' &&
                player.batting !== true &&
                player.playerId != null &&
                (forcedFrom(
                  session,
                  baseIds(session).indexOf(player.playerId) + 1
                ) ||
                  groundOfferAt(
                    session,
                    player.playerId,
                    baseIds(session).indexOf(player.playerId) + 1
                  ) != null)
            )
            .map(player => player.id)
        : homeWaiting
          ? hitOfferHomeIds
          : runnerEnabled
            ? players
                .filter(
                  player =>
                    player.team === 'runner' &&
                    (state.phase === 'resolveBatter' ||
                    state.runnerAction?.returnPhase === 'resolveBatter'
                      ? player.playerId === unresolvedRunner?.playerId
                      : player.batting !== true)
                )
                .map(player => player.id)
            : []
  const retreatIds =
    state.phase === 'correctionWindow' || state.phase === 'homeDecision'
      ? hitOfferRetreatIds
      : priorRunner.candidates.map(item => `offense-${item.runner}`)
  const advanceIds = homeWaiting ? hitOfferAdvanceIds : undefined
  const instruction =
    state.presentation != null
      ? undefined
      : (fieldStageInstruction(state) ??
        (state.phase === 'resolveBatter'
          ? unresolvedRunner?.from === 0
            ? 'Drag batter to a base, or hold to mark Out'
            : `Resolve ${displaySession.gameData.players[unresolvedRunner?.playerId ?? 0]?.fullName ?? 'runner'}: drag to a base, or hold to mark Out`
          : undefined))
  const celebrationPaused =
    !props.active ||
    menu ||
    sheet != null ||
    defensiveOpen ||
    outcomeMenu ||
    moreOpen ||
    tiebreaker.active
  useHomeRunCelebration(state.celebration, celebrationPaused, dispatch)
  const fieldScoreboard = {
    // The roster's current numbers, as the fielders' uniforms show them.
    ...scoreboardFor(displaySession),
    celebration:
      state.celebration == null
        ? undefined
        : { ...state.celebration, paused: celebrationPaused }
  }
  const summary =
    instruction == null
      ? state.phase === 'awaitingBatter'
        ? 'Next batter is on base. Update lineup to continue.'
        : `${session.gameData.teams.away.name} ${line.teams.away.runs} · ${session.gameData.teams.home.name} ${line.teams.home.runs} · ${line.inningState} ${line.currentInningOrdinal} · ${line.balls} balls ${line.strikes} strikes ${line.outs} outs · Pitches ${scoreboardFor(session).pitchCount}`
      : `${instruction}${state.phase === 'trajectory' ? ` ${angle}° ${trajectoryLabel(angle)}` : ''}`
  const dispatchRunner = (event: ScoringEvent): void => {
    if (event.type === 'DEFENDER') {
      const runner = players.find(
        player =>
          player.playerId === state.runnerAction?.playerId &&
          player.team === 'runner'
      )
      dispatch({
        ...event,
        runnerPoint: runner == null ? undefined : { ...runner.position }
      })
    } else dispatch(event)
  }
  const gameRules = rulesOf(session)
  // A question the rules read since ask is asked before the session has taken
  // them. One they no longer ask goes only as the session takes them, so the
  // message is there for as long as the pitch buttons wait for an answer.
  const takingRules =
    !pitched && rulesAnswer != null && questionHeard
      ? rulesAnswer.rules
      : gameRules
  const choicesPending = takingRules.pending.length > 0 && !pitched
  const choicesShown = choicesOpen && choicesPending && !status.readOnly
  // Answered, here or on another device, it does not open again by itself.
  if (choicesOpen && !choicesPending) setChoicesOpen(false)
  // The rule choices sheet lies over the toast that opened it.
  const setupWarning =
    !status.readOnly &&
    setupEditable(state) &&
    !menu &&
    sheet == null &&
    !defensiveOpen &&
    !outcomeMenu &&
    !moreOpen &&
    !tiebreaker.active
  const openLineup = (): void => {
    openRosters(true)
  }
  const setupInstruction = setupWarning
    ? choicesPending
      ? lstrings.scoring_rule_choices_message
      : missing.length > 0
        ? 'Assign a pitcher'
        : !lineupAccepted
          ? 'Insufficient batting lineup.'
          : undefined
    : undefined
  const defensiveIds = canEditDefense
    ? players
        .filter(player => player.team === 'defense')
        .map(player => player.id)
    : []
  const fieldPlayers =
    tiebreaker.mode === 'bases' || typeof tiebreaker.mode === 'number'
      ? players.filter(player => player.team !== 'defense')
      : players
  // Opening can remove a pitch for redrawing or close a decided award.
  // Ending before the next edit files the play exactly as it was stored.
  const endingStoredPlay = state.log === openedLog.current && openingChangedLog
  const confirmEndGame = (): void => {
    if (props.game.readOnly || props.game.state.final || session.final) return
    if (endingStoredPlay)
      dispatch({
        type: 'RESET',
        session: props.game.state,
        log: [...props.game.actions],
        following: true
      })
    dispatch({ type: 'END_GAME' })
    closeSheet()
  }
  // Another device's change of a team he has left alone overwrites nothing:
  // the open editor follows it, and Save Rosters keeps it.
  const teamTaken = useTeamTaken({
    heard: rosterHeard,
    readIn:
      rosterHeard != null &&
      (rosterHeard.now === lineupsRead ||
        props.game.holdsLineups(rosterHeard.now.digest)),
    heldUp: lineupsHeldUp,
    edit: rosterInitial,
    session: state.session
  })
  const rosterConflict = sheet === 'rosters' && rosterChanged && teamTaken
  const notice = scoringNotice({
    held,
    rule: ruleNotice.notice,
    status,
    rosterConflict,
    event: props.eventNotice?.text,
    phoneOffline,
    reconnecting
  })
  useRuleNoticeTime(
    notice?.kind === 'rule' ? notice.id : undefined,
    ruleNotice.handleDismiss
  )
  const sideways = usePhoneLandscape()
  const barPlace: BarPlace =
    !props.active ||
    sideways ||
    props.heldHere === true ||
    outranksEvent({ held, rule: ruleNotice.notice, status, rosterConflict })
      ? 'taken'
      : sheet === 'rosters'
        ? 'rosters'
        : 'field'
  const { onBarPlace } = props
  useLayoutEffect(() => {
    onBarPlace?.(barPlace)
    return () => {
      onBarPlace?.('taken')
    }
  }, [barPlace, onBarPlace])
  // In front of the roster sheet while that is drawn, and on the field
  // otherwise: the field's slides out as the sheet opens, and in once it has
  // gone.
  const noticeBar = (overSheet: boolean): React.ReactElement => (
    <ScoringNoticeBar
      reducedMotion={props.reducedMotion}
      frame={frame}
      stands={overSheet}
      notice={
        overSheet || !(rosterDrawn || sheet === 'rosters') ? notice : null
      }
      compact={
        notice?.text === props.eventNotice?.text
          ? props.eventNotice?.compact
          : undefined
      }
      held={heldGame}
      onSettled={props.onReopen}
      onRuleDismiss={ruleNotice.handleDismiss}
    />
  )
  const field = (
    <BaseballScreen
      boxState={session}
      frame={frame}
      onRootSize={setRootSize}
      remoteUpdates={
        props.persistent
          ? {
              game: props.game,
              userId: props.userId,
              obscured: overlaid || menu
            }
          : undefined
      }
      suspended={!props.active}
      setupToast={
        setupInstruction === lstrings.scoring_rule_choices_message
          ? {
              onSetLineup: () => {
                setChoicesOpen(true)
              },
              actionLabel: lstrings.scoring_rule_choices_select
            }
          : setupInstruction === 'Insufficient batting lineup.'
            ? {
                message: lineupCountMessage(
                  battingCount,
                  rulesOf(session).rules
                ),
                onSetLineup: openLineup,
                onAcceptLineup:
                  battingCount > 0
                    ? () => {
                        // An automatic out for each player missing: the order
                        // takes its empty spots, and is a full one.
                        const side = battingSide(session)
                        const order = withEmptySpots(
                          session.liveData.boxscore.teams[side].battingOrder,
                          rulesOf(session).rules
                        )
                        if (order.length <= battingCount) {
                          setAcceptedLineup(lineupKey)
                          return
                        }
                        const draft = copyState(session)
                        draft.liveData.boxscore.teams[side].battingOrder = order
                        dispatch({ type: 'ROSTER', draft })
                      }
                    : undefined
              }
            : undefined
      }
      field={{
        teams: session.gameData.teams,
        players: fieldPlayers,
        tapIds: defensiveIds,
        onPlayerTap: id => {
          if (!canEditDefense) return
          const player = players.find(item => item.id === id)
          if (player == null || !isPosition(player.label)) return
          // The sheet opens at once over the game as this screen holds it;
          // the server's copy is read behind it, and closes it when the
          // game has moved past what it may change.
          setRosterProblem(undefined)
          const side = fieldingSide(session)
          setDefensiveSlot({ position: player.label, side })
          refreshSetup(true)
            .then(fresh => {
              if (
                fresh != null &&
                (fieldingSide(fresh) !== side || !editableSetup(fresh))
              )
                setDefensiveSlot(undefined)
            })
            .catch(() => undefined)
        },
        onBaseProjection: projection => {
          setBaseProjection(projection)
          props.onBaseProjection?.(projection)
        },
        ...battedBallField(
          state,
          angle,
          landingArc,
          menu ||
            sheet != null ||
            defensiveOpen ||
            outcomeMenu ||
            moreOpen ||
            tiebreaker.active,
          {
            dispatch,
            landing: arc => {
              setLandingArc(arc)
              setLandingPreview(arc.target)
            },
            angle: setAngle
          }
        ),
        onLandingPreview: setLandingPreview,
        presentation: state.presentation,
        presentationPaused:
          menu ||
          sheet != null ||
          outcomeMenu ||
          moreOpen ||
          tiebreaker.active ||
          props.walkUpOpen === true,
        onPresentationContact: (id, generation) => {
          dispatch({ type: 'PRESENTATION_CONTACT', id, generation })
        },
        onPresentationDone: (id, generation, stage) => {
          dispatch({ type: 'PRESENTATION_DONE', id, generation, stage })
        },
        onGestureActive: setGesture,
        onHoldClock: held => {
          fingerDown.current = held
          if (held) pauseClock()
          else resumeClock()
        },
        onRunnerDrag: runnerDrag.set,
        runnerSafeError: (id, to) => {
          const player = players.find(item => item.id === id)
          if (player?.playerId == null) return 'Runner unavailable'
          if (
            priorRunner.candidates.some(
              candidate =>
                candidate.runner === player.playerId && candidate.to === to
            )
          )
            return undefined
          // A base the drag's chain of runners empties is not occupied.
          if (chainAllowed(state))
            return chainDropError(state, player.playerId, to)
          return runnerDecisionError({
            ...state,
            runnerAction: {
              playerId: player.playerId,
              from: baseIds(session).indexOf(player.playerId) + 1,
              to,
              origin: state.pendingPlay == null ? 'between' : 'current',
              returnPhase: state.phase
            }
          })
        },
        onRunnerDrop: (id, to, decision, generation) => {
          if (tiebreaker.active || generation !== state.generation) return
          const player = players.find(item => item.id === id)
          if (player?.playerId == null) return
          if (priorRunner.drop(player.playerId, to)) return
          dispatch({
            type: 'RUNNER_DROP',
            id: player.playerId,
            to,
            decision,
            generation
          })
        },
        onMovementComplete: (id, generation) => {
          dispatch({ type: 'MOTION_DONE', id, generation })
        },
        hintBatSide: hint
          ? session.liveData.plays.currentPlay?.matchup.batSide.code === 'R'
            ? 'L'
            : 'R'
          : undefined,
        scoreboard: fieldScoreboard,
        interaction: {
          generation: state.generation,
          runnerIds,
          retreatIds,
          advanceIds,
          chainIds: chainAllowed(state) ? runnerIds : undefined,
          selectableIds:
            status.readOnly ||
            menu ||
            sheet != null ||
            defensiveOpen ||
            outcomeMenu ||
            moreOpen ||
            tiebreaker.active ||
            state.presentation != null
              ? []
              : [
                    'locateFielder',
                    'chooseThrower',
                    'chooseDefender',
                    'runnerError',
                    'tagBase'
                  ].includes(state.phase)
                ? [
                    ...players
                      .filter(
                        player =>
                          player.team !== 'runner' &&
                          // The fielder who made a catch may tag a base too.
                          (state.phase === 'runnerError' ||
                            state.phase === 'tagBase' ||
                            player.hasBall !== true) &&
                          // An empty position is played by a stand-in
                          // while a play is open.
                          (hasActivePlay || player.emptyPosition !== true)
                      )
                      .map(player => player.id),
                    ...(relayForce ? runnerIds : [])
                  ]
                : [
                    ...defensiveIds,
                    ...runnerIds,
                    ...(switchable && batterId != null
                      ? [`offense-${batterId}`]
                      : [])
                  ],
          gestures:
            status.readOnly ||
            menu ||
            sheet != null ||
            defensiveOpen ||
            outcomeMenu ||
            moreOpen ||
            tiebreaker.active ||
            state.presentation != null
              ? []
              : ['trajectory', 'locateLanding'].includes(state.phase)
                ? ['trajectory']
                : ['place']
        },
        onTrajectoryAccepted: (value, generation, dragged) => {
          if (tiebreaker.active) return
          scoringAudio.unlock()
          dispatch({
            type: 'TRAJECTORY',
            angle: value,
            generation,
            // The scorer's own angle: one a drag turned, or one accepted off
            // where the control started.
            dragged: dragged === true || value !== startingAngle(state)
          })
        },
        onFieldPlacement: event => {
          if (tiebreaker.active) return
          // A player, or the stand-in at an empty position's plate.
          const placed = players.find(player => player.id === event.entityId)
          const id = placed == null ? undefined : fielderRefOf(placed)
          if (id != null && state.phase === 'runnerError')
            dispatchRunner({
              type: 'RUNNER_ERROR',
              id,
              generation: event.generation
            })
          if (
            id != null &&
            (state.phase === 'chooseThrower' ||
              state.phase === 'chooseDefender')
          )
            dispatchRunner({
              type: state.phase === 'chooseThrower' ? 'THROWER' : 'DEFENDER',
              id,
              point: event.point,
              generation: event.generation
            })
          if (id != null && state.phase === 'tagBase')
            dispatch({
              type: 'TAG_BASE',
              id,
              point: event.point,
              generation: event.generation
            })
          if (id != null && state.phase === 'locateFielder')
            dispatch({
              type: 'FIELDER',
              id,
              point: event.point,
              landingHeight: event.landingHeight,
              generation: event.generation
            })
        },
        selected,
        onSelect: id => {
          // The scene still reports the grab. Applying it here would redraw
          // this screen before the finger has finished.
          if (fingerDown.current) return
          setSelected(id)
        },
        view: 'home',
        zoom: 1.25,
        movementRevision: state.generation + session.meta.sequence,
        selectableIds:
          switchable &&
          !status.readOnly &&
          !tiebreaker.active &&
          !menu &&
          sheet == null &&
          batterId != null
            ? [`offense-${batterId}`]
            : [],
        onPlayerPlacement: (id, point) => {
          if (tiebreaker.active) return
          if (id === `offense-${batterId}`) {
            const rendered = players.find(player => player.id === id)
            if (rendered != null) {
              rendered.target = { x: point.x >= 0 ? 4 : -4, z: 0 }
            }
            dispatch({ type: 'SWITCH_SIDE', side: point.x >= 0 ? 'L' : 'R' })
            setHint(false)
          }
        }
      }}
      onDismissHint={
        hint && !menu && sheet == null
          ? () => {
              setHint(false)
            }
          : undefined
      }
      walkUpControl={
        note.shown ? (
          <WalkUpControl
            batterName={note.batterName}
            playing={note.playing}
            dimmed={note.dimmed}
            toast={note.toast}
            onPress={note.handlePress}
          />
        ) : undefined
      }
      moreControl={
        <MoreMenu
          state={readableState}
          disabled={
            menu ||
            sheet != null ||
            outcomeMenu ||
            tiebreaker.active ||
            !actionsAllowed
          }
          onActive={active => {
            if (fingerDown.current) return
            if (active) pauseClock()
            setMoreOpen(active)
          }}
          onPanels={setMorePanels}
          onChoose={input => {
            if (
              fingerDown.current ||
              !actionsAllowed ||
              menu ||
              sheet != null ||
              outcomeMenu ||
              tiebreaker.active
            )
              return
            setHint(false)
            setMoreOpen(false)
            if (
              input.action === 'Place a Runner (Tiebreaker)' &&
              input.base == null
            )
              tiebreaker.handleOpen()
            else dispatch({ type: 'MORE', input })
          }}
        />
      }
      controlsAbove={outcomePanels || outcomeMenu || morePanels || moreOpen}
      ballInPlayControl={
        <OutcomeControls
          bunting={!softball}
          hasRunners={baseIds(session).some(id => id != null)}
          disabled={
            !actionsAllowed ||
            menu ||
            sheet != null ||
            moreOpen ||
            tiebreaker.active ||
            state.moreDraft != null
          }
          onActive={active => {
            if (fingerDown.current) return
            setOutcomeMenu(active)
          }}
          onPanels={setOutcomePanels}
          onChoose={(outcome, contactKind) => {
            if (
              fingerDown.current ||
              !actionsAllowed ||
              menu ||
              sheet != null ||
              moreOpen ||
              tiebreaker.active
            )
              return
            scoringAudio.unlock()
            setHint(false)
            // Closed with the choice, so the field takes input the moment it asks.
            setOutcomeMenu(false)
            dispatch({ type: 'OUTCOME', outcome, contactKind })
          }}
          doublePlays={doublePlayRows(readableState)}
          onDoublePlay={(kind, contactKind) => {
            if (
              fingerDown.current ||
              !actionsAllowed ||
              menu ||
              sheet != null ||
              moreOpen ||
              tiebreaker.active
            )
              return
            scoringAudio.unlock()
            setHint(false)
            setOutcomeMenu(false)
            dispatch({ type: 'DOUBLE_PLAY', kind, contactKind })
          }}
        />
      }
      onMenuButton={setMenuButton}
      sound={{ on: sound, onToggle: toggleSound }}
      onMenu={() => {
        if (fingerDown.current) return
        pauseClock()
        setOutcomeMenu(false)
        setMenu(value => !value)
      }}
      historyRows={tagHistory.rows}
      tagHistoryDetail={tagHistory.detail}
      onHistoryOpen={
        props.source.saveTag == null || tiebreaker.active
          ? undefined
          : () => {
              if (tiebreaker.active) return
              pauseClock()
              setHistoryActive(true)
            }
      }
      onTagSelect={target => {
        tagSelection.current++
        setTagTarget(target)
      }}
      onHistoryClose={() => {
        setHistoryActive(false)
      }}
      onUndo={() => {
        scoringAudio.stop()
        if (fingerDown.current || status.readOnly) return
        tiebreaker.handleClose()
        // The reducer decides, from the state every earlier tap left, whether
        // this one is the screen's to take back or the saved game's.
        dispatch({ type: 'UNDO' })
      }}
      onPitch={kind => {
        if (fingerDown.current) return
        if (
          choosingRunnerPitch &&
          !menu &&
          sheet == null &&
          !outcomeMenu &&
          !moreOpen &&
          !tiebreaker.active &&
          (kind === 'ball' || kind === 'called' || kind === 'swing')
        ) {
          scoringAudio.unlock()
          dispatch({ type: 'RUNNER_PITCH_KIND', kind })
          return
        }
        if (
          !actionsAllowed ||
          menu ||
          sheet != null ||
          outcomeMenu ||
          moreOpen ||
          tiebreaker.active
        )
          return
        scoringAudio.unlock()
        if (kind !== 'play') dispatch({ type: 'PITCH', kind })
        setHint(false)
      }}
      historyLabel={
        status.readOnly
          ? undefined
          : lastEntry?.label != null
            ? publicText(lastEntry.label)
            : undoable > 0
              ? 'Last play'
              : undefined
      }
      historyDetail={status.readOnly ? undefined : lastPlay}
      // Read-only asks nothing of the scorer, so it shows no instruction.
      instruction={
        setupInstruction ??
        (status.readOnly
          ? undefined
          : state.moreDraft != null && !choosingRunnerPitch
            ? `Drag a runner for ${state.moreDraft.action}`
            : (instruction ??
              (state.phase === 'awaitingBatter'
                ? 'Next batter is on base. Update lineup to continue.'
                : undefined)))
      }
      instructionStatus={
        state.pendingPlay?.outcome === 'Home Run' &&
        ['locateLanding', 'trajectory'].includes(state.phase)
          ? homeRunLabel(
              landingPreview != null
                ? homeRunKind(landingPreview)
                : (state.pendingPlay.homeRunKind ?? 'in-park')
            )
          : undefined
      }
      instructionDetail={
        state.phase === 'trajectory'
          ? `${angle}° ${trajectoryLabel(angle)}`
          : undefined
      }
      finishLabel={
        state.phase === 'chooseDefender'
          ? lstrings.scoring_finish_defensive_play
          : lstrings.scoring_finish_at_bat
      }
      remainingMs={
        !status.readOnly &&
        state.phase === 'correctionWindow' &&
        state.presentation == null
          ? state.correctionWindow?.remainingMs
          : undefined
      }
      canFinish={
        !status.readOnly &&
        (state.phase === 'correctionWindow' ||
          (state.phase === 'chooseDefender' &&
            state.runnerAction?.thrower != null)) &&
        !menu &&
        sheet == null &&
        !outcomeMenu &&
        !tiebreaker.active &&
        !gestureActive &&
        state.presentation == null &&
        !state.motions.some(
          motion => !motion.complete && motion.purpose == null
        )
      }
      onFinish={
        status.readOnly ||
        (state.phase !== 'chooseDefender' && state.phase !== 'correctionWindow')
          ? undefined
          : () => {
              if (
                gestureActive ||
                fingerDown.current ||
                menu ||
                sheet != null ||
                outcomeMenu ||
                moreOpen ||
                tiebreaker.active
              )
                return
              if (state.phase === 'chooseDefender') {
                dispatchRunner({
                  type: 'DEFENDER',
                  generation: state.generation
                })
                return
              }
              dispatch({
                type: 'CLOSE_PLAY',
                authored: true,
                generation: state.generation,
                revision: state.correctionWindow?.revision,
                sequence: session.meta.sequence
              })
            }
      }
      onCameraGesture={setGesture}
      enabledPitchKinds={
        choosingRunnerPitch ? ['ball', 'called', 'swing'] : undefined
      }
      canPitch={
        (actionsAllowed || choosingRunnerPitch) &&
        !menu &&
        sheet == null &&
        !defensiveOpen &&
        !outcomeMenu &&
        !moreOpen &&
        !tiebreaker.active &&
        (state.moreDraft == null || choosingRunnerPitch) &&
        state.presentation == null
      }
      summary={summary}
      dictationControl={dictation.control}
      dictationAway={tiebreaker.active}
      dictationLog={dictation.log}
      accessibilitySummary={`${state.celebration == null ? '' : state.celebration.kind === 'in-park' ? 'IN THE PARK HOME RUN · ' : 'HOME RUN · '}${summary} · Batter ${line.offense.batter == null ? 'waiting' : (shownNames.get(line.offense.batter.id) ?? 'waiting')} ${session.liveData.plays.currentPlay?.matchup.batSide.code === 'L' ? 'left handed' : 'right handed'} · Pitcher ${line.defense.P == null ? 'unassigned' : isSelfPitch(line.defense.P.id) ? line.defense.P.fullName : (shownNames.get(line.defense.P.id) ?? 'unassigned')}${(['first', 'second', 'third'] as const).map(base => ` · ${base} base ${line.offense[base] == null ? 'empty' : (shownNames.get(line.offense[base].id) ?? 'runner')}`).join('')}`}
    >
      <TiebreakerSheet
        mode={tiebreaker.mode}
        session={displaySession}
        outs={line.outs}
        onPlace={tiebreaker.handlePlace}
        onOuts={tiebreaker.handleSetOuts}
        onClose={tiebreaker.handleClose}
        onChoose={tiebreaker.handleChooseRunner}
        onBack={tiebreaker.handleBack}
        problem={tiebreaker.problem}
      />
      <TagBaseLabels
        projection={baseProjection}
        bases={state.phase === 'tagBase' ? tagBases(state) : []}
      />
      <TiebreakerBases
        shown={tiebreaker.mode === 'bases' && !menu && sheet == null}
        projection={baseProjection}
        occupied={baseIds(session)}
        onChoose={tiebreaker.handleChooseBase}
        onCancel={tiebreaker.handleClose}
      />
      <HeldSheet>
        {defensiveSlot != null && (
          <DefensiveRosterSheet
            session={displaySession}
            side={fieldingSide(session)}
            position={defensiveSlot.position}
            busy={false}
            problem={rosterProblem}
            onClose={() => {
              cancelDefensiveCreation()
              setDefensiveSlot(undefined)
            }}
            onChoose={chooseDefender}
            selfPitch={
              defensiveSlot.position === 'P' && softball
                ? { chosen: selfPitching, onChoose: chooseSelfPitch }
                : undefined
            }
            onAddPlayer={createDefensivePlayer}
            onCancelCreate={cancelDefensiveCreation}
            onAddPlaceholders={createDefensivePlaceholders}
            onRefresh={refreshDefensiveRoster}
          />
        )}
      </HeldSheet>
      {priorRunner.overlay}
      <ErrorCreditSheet state={readableState} dispatch={dispatch} />
      <RelayedRunnerDragTargets
        relay={runnerDrag}
        hides={view =>
          view.to < view.from ||
          // homeDecision retreat-only: no Safe/Out on a hold at the offered base
          (homeWaiting &&
            retreatIds.includes(view.id) &&
            advanceIds?.includes(view.id) !== true)
        }
      />
      <FieldMotion
        open={state.moreDraft != null && state.runnerDraft == null}
        from={FIELD_SCALE}
        style={{ position: 'absolute', bottom: 130, alignSelf: 'center' }}
      >
        <ScoringButton
          label="Cancel"
          onPress={() => {
            dispatch({ type: 'RUNNER_CANCEL' })
          }}
        />
      </FieldMotion>
      <RunnerControls
        active={
          !menu &&
          sheet == null &&
          !tiebreaker.active &&
          state.presentation == null
        }
        state={readableState}
        anchor={null}
        projection={baseProjection}
        dispatch={dispatchRunner}
      />
      {menu && (
        <Pressable
          accessibilityLabel="Dismiss scoring menu"
          onPress={() => {
            setMenu(false)
          }}
          style={{ position: 'absolute', inset: 0, zIndex: 99 }}
        />
      )}
      {/* Its frame rests in place; the panel in it grows out of ☰. */}
      <View
        pointerEvents="box-none"
        style={{
          position: 'absolute',
          ...scoringMenuFrame(menuButton),
          zIndex: 100
        }}
      >
        <FieldMotion open={menu} from={FROM_NOTHING} origin={['100%', 0]}>
          {menu && (
            <ScrollView
              testID="scoring-menu"
              style={{
                // The space below its top, so all seven rows fit a phone held
                // sideways; before the window is measured, three quarters.
                maxHeight:
                  windowHeight > 0
                    ? Math.max(
                        SCORING_MENU.rowHeight,
                        windowHeight - scoringMenuFrame(menuButton).top - 8
                      )
                    : (height * 3) / 4,
                overflow: 'hidden',
                backgroundColor: SCORING_MENU.background,
                borderColor: SCORING_MENU.border,
                borderWidth: 1,
                borderRadius: 12
              }}
            >
              {(
                [
                  'Exit Current Game',
                  'Settings',
                  'Overrides',
                  'End Half Inning',
                  'Set Team Rosters',
                  'Swap Home and Away',
                  'End Game'
                ] as const
              ).map((label, index) => (
                <ScoringMenuButton
                  key={label}
                  danger={index === 6}
                  label={label}
                  subtext={
                    // Whether a swap resets the game, as the server will decide it.
                    index !== 5
                      ? undefined
                      : (swapRefusal() ??
                        (resetsPlays(pictured())
                          ? 'resets all game plays'
                          : undefined))
                  }
                  disabled={
                    // Read-only leaves only leaving and settings.
                    (tiebreaker.active && index !== 6) ||
                    (status.readOnly && [2, 3, 4, 5, 6].includes(index)) ||
                    (index === 5
                      ? !swappable || swapRefusal() != null
                      : index === 6
                        ? session.final
                        : index === 3
                          ? state.phase !== 'ready' ||
                            state.presentation != null ||
                            state.moreDraft != null
                          : (index === 2 || index === 4) &&
                            (state.presentation != null ||
                              state.moreDraft != null ||
                              (state.phase !== 'ready' &&
                                state.phase !== 'awaitingBatter')))
                  }
                  onPress={() => {
                    setMenu(false)
                    if (index === 0) exit()
                    else if (index === 6) setSheet('game')
                    else if (index === 5) {
                      const now = pictured()
                      setSwapProblem(undefined)
                      setSwapLoses(playsLost(now))
                      setSwapResets(resetsPlays(now))
                      setSheet('swap')
                    } else if (index === 4) openRosters()
                    else
                      setSheet(
                        (['exit', 'settings', 'overrides', 'half'] as const)[
                          index
                        ]
                      )
                  }}
                />
              ))}
            </ScrollView>
          )}
        </FieldMotion>
      </View>
      <HeldSheet shown={props.active}>
        {sheet === 'overrides' && (
          <OverridesEditor
            visible
            onClose={closeSheet}
            state={readableState}
            applyAttempt={model.attemptedOverrides}
            onApply={draft => {
              dispatch({ type: 'OVERRIDE', draft })
            }}
          />
        )}
      </HeldSheet>
      <HeldSheet
        shown={props.active || sheet === 'exit' || rosterAsking != null}
      >
        {sheet != null && sheet !== 'overrides' && (
          <PanelSheet
            key={sheet}
            notice={sheet === 'rosters' ? noticeBar(true) : undefined}
            onDrawnChange={sheet === 'rosters' ? onRosterDrawn : undefined}
            onShow={sheet === 'rosters' ? onRostersShown : undefined}
            vanishing={props.vanishing}
            game={props.game}
            headerless={sheet === 'rosters'}
            textCancel
            fullScreen={sheet === 'rosters'}
            tall={sheet === 'settings'}
            done={sheet === 'settings'}
            swipeToDismiss={sheet === 'settings'}
            scroll={sheet !== 'rosters'}
            title={
              {
                exit: 'Exit Current Game',
                settings: 'Settings',
                half: 'End Half Inning',
                rosters: 'Set Team Rosters',
                swap: 'Swap Home and Away',
                game: 'End Game'
              }[sheet]
            }
            onClose={sheet === 'rosters' ? closeRosters : closeSheet}
          >
            {sheet === 'exit' && (
              <>
                <Text
                  style={{
                    color: theme.scoringSurface.text,
                    fontFamily: theme.regularTextFont
                  }}
                >
                  {props.persistent
                    ? `${status.pending} ${status.pending === 1 ? 'change has' : 'changes have'} not reached the server yet and will be lost.`
                    : practising
                      ? lstrings.practice_exit
                      : 'Your local development scoring will be discarded.'}
                </Text>
                <ScoringButton
                  label="Discard and Exit"
                  color={theme.scoringSurface.dangerFill}
                  onPress={() => {
                    confirmation.current?.(true)
                    confirmation.current = null
                    setSheet(undefined)
                  }}
                />
              </>
            )}
            {sheet === 'settings' && (
              <ScoringSettings
                userId={props.userId}
                onSoundChange={setSound}
                onAnimationsChange={enabled => {
                  dispatch({ type: 'PRESENTATION', enabled })
                }}
              />
            )}
            {sheet === 'rosters' && (
              <RosterEditor
                key={rosterOpening}
                handle={rosterEditor}
                redraws={rosterRedraws}
                hiddenTeams={hiddenTeams}
                initialDraft={rosterInitial}
                defaultSide={props.rosterDefaultSide}
                scorekeeperSide={props.scorekeeperSide}
                state={state}
                rosters={props.rosters}
                guests={[...props.guests, ...createdGuests.current]}
                onDraftChange={setRosterInitial}
                onDirtyChange={onRosterDirty}
                onStateChange={onRosterState}
                onHeldChange={onRosterHeld}
                onEditPlayer={props.onEditPlayer}
                onCreateGuest={async (side, player) => {
                  const entry = await props.client.createGuestPlayer(
                    state.session.gamePk,
                    side,
                    rosterPlayerBody(player),
                    openedTeam(side, state.session.gameData.teams[side].id),
                    { background: true }
                  )
                  createdGuests.current.push(entry)
                  return entry
                }}
                onCreatePlayer={async (teamId, player) =>
                  await props.client.createRosterPlayer(
                    teamId,
                    rosterPlayerBody(player),
                    { background: true }
                  )
                }
                client={props.client}
                onAddExistingRosterPlayer={async (teamId, body, candidate) =>
                  await props.client.addExistingRosterPlayer(teamId, body, {
                    background: true,
                    deviceNames: candidateNames(candidate)
                  })
                }
                onAddExistingGuest={async (side, body, candidate) => {
                  const answer = await props.client.addExistingGuest(
                    state.session.gamePk,
                    side,
                    body,
                    openedTeam(side, state.session.gameData.teams[side].id),
                    { background: true, deviceNames: candidateNames(candidate) }
                  )
                  if ('entry' in answer)
                    createdGuests.current.push(answer.entry)
                  return answer
                }}
                practice={practising}
                canEditTeams={practising ? undefined : props.rosterRights}
                rosterLoading={props.detailsLoading}
                rosterError={props.detailsProblem}
                onRetryRoster={() => {
                  props.onRefreshDetails()
                }}
                dictate={{
                  health: dictates ? health : noDictation,
                  url: socketUrl,
                  token: props.client.token,
                  gameId: props.gameId,
                  model: dictationModel,
                  log: state.log,
                  startEnabled: rosterMicOn
                }}
                onClose={closeRosters}
                onReload={rosterCancelled}
                onSave={async (edited, nextBatter, runners, openedOver) => {
                  const draft = withUnchangedSidesFrom(
                    edited,
                    openedOver,
                    state.session
                  )
                  const problem = rosterRefusal(
                    state,
                    draft,
                    nextBatter,
                    runners
                  )
                  if (problem != null) throw new Error(problem)
                  // Applied at once; the save goes behind it. A game-only
                  // player's corrected name is his account's, queued on
                  // the game after the setup that shows it. A game kept
                  // only on this device renames nobody. The corrections
                  // are told against the game the editor was opened over:
                  // one followed from another device since may name a
                  // guest anew, which the draft does not undo. They are
                  // read from his own edit, not the draft saved, which
                  // holds the other device's names too.
                  dispatch({ type: 'ROSTER', draft, nextBatter, runners })
                  rostersDone()
                  if (props.persistent)
                    sendGuestRenames(
                      props.client,
                      props.gameId,
                      guestRenames(openedOver, edited),
                      [...props.guests, ...createdGuests.current],
                      props.lookUpGuests,
                      { background: true }
                    ).catch((caught: unknown) => {
                      refuse(
                        caught instanceof Error
                          ? caught.message
                          : 'A corrected name could not be saved.'
                      )
                    })
                }}
              />
            )}
            {/* Inside the sheet: iOS shows a second modal only from the
                one already up. */}
            {sheet === 'rosters' && (
              <UnsavedChangesModal
                visible={rosterAsking === 'shown'}
                {...rosterQuestion}
                onSave={saveRosters}
                onDiscard={rostersDone}
                onKeepEditing={() => {
                  answerRosters(false)
                }}
              />
            )}
            {sheet === 'swap' && (
              <View testID="Scoring confirmation" style={{ gap: 12 }}>
                <Text
                  style={{
                    color: theme.scoringSurface.text,
                    fontFamily: theme.regularTextFont
                  }}
                >
                  {swapResets ? `${resetWarning(swapLoses)} ` : ''}
                  {session.gameData.teams.home.name} will bat first, and{' '}
                  {session.gameData.teams.away.name} will be at home. Lineups,
                  guests and unavailable players move with their teams.
                  {swapResets
                    ? ' Lineups go back to how they were at the first pitch.'
                    : ''}
                </Text>
                <EasedMessage
                  message={swapProblem}
                  gapBefore={12}
                  draw={words => (
                    <Text
                      accessibilityRole="alert"
                      style={{
                        color: theme.scoringSurface.danger,
                        fontFamily: theme.regularTextFont
                      }}
                    >
                      {words}
                    </Text>
                  )}
                />
                <ScoringButton
                  label={swapResets ? 'Reset and Swap' : 'Confirm Swap'}
                  color={
                    swapResets ? theme.scoringSurface.dangerFill : undefined
                  }
                  onPress={confirmSwap}
                />
              </View>
            )}
            {sheet === 'game' && (
              <EndGameConfirmation
                session={endingStoredPlay ? props.game.state : session}
                disabled={status.readOnly || session.final}
                onConfirm={confirmEndGame}
              />
            )}
            {sheet === 'half' && (
              <View testID="Scoring confirmation" style={{ gap: 12 }}>
                <Text
                  style={{
                    color: theme.scoringSurface.text,
                    fontFamily: theme.regularTextFont
                  }}
                >
                  End {line.inningState} of the {line.currentInningOrdinal}{' '}
                  inning?
                </Text>
                <ScoringButton
                  label="Confirm End Half Inning"
                  onPress={() => {
                    dispatch({ type: 'END_HALF' })
                    closeSheet()
                  }}
                />
              </View>
            )}
          </PanelSheet>
        )}
      </HeldSheet>
      {noticeBar(false)}
      {props.active && <RotateToPortrait />}
      {/* The cards drop from below ☰, as the instruction toast does: on a
          phone the status bar moves ☰ down. */}
      <PlanSyncNotice
        cards={planCards}
        top={toastTopBelow(menuButton)}
        onRetry={retryPlan}
        onAccept={acceptPlan}
      />
      <HeldSheet>
        {choicesShown && (
          <RuleChoicesSheet
            rules={takingRules}
            teams={{
              home: session.gameData.teams.home.name,
              away: session.gameData.teams.away.name
            }}
            client={client}
            gameId={props.gameId}
            onClose={() => {
              setChoicesOpen(false)
            }}
            onAnswered={answer => {
              setChoicesOpen(false)
              takeAnswer(answer)
            }}
          />
        )}
      </HeldSheet>
      <FieldMotion
        open={state.session.final}
        appear={false}
        pointerEvents="none"
        style={{ position: 'absolute', top: 36, alignSelf: 'center' }}
      >
        <Text
          accessibilityLabel="Game over"
          style={{
            color: theme.primaryTextColor,
            fontFamily: theme.regularTextFont
          }}
        >
          Game over
        </Text>
      </FieldMotion>
      <FieldMotion
        open={status.readOnly}
        // It takes the touches from its first frame.
        pointerEvents="auto"
        accessibilityLabel="Scoring is read-only"
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 200,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: 'rgba(0,0,0,0.55)'
        }}
      >
        <Text
          style={{
            color: '#fff',
            fontFamily: theme.regularTextFont,
            padding: 20,
            textAlign: 'center'
          }}
        >
          {status.problem}
        </Text>
        <ScoringButton label="Exit Current Game" onPress={props.onExit} />
      </FieldMotion>
      <HeldSheet>
        {tagTarget != null && (
          <EventTagEditor
            key={tagSelection.current}
            target={tagTarget}
            loadChoices={loadTags}
            onClose={() => {
              tagSelection.current++
              setTagTarget(null)
            }}
            onFailed={refuse}
            saveTag={async tag => {
              const target = tagTarget
              const token = props.client.token
              // The editor has closed: only another game, source or account
              // stops the save, never the editor going.
              const currentContext = (): boolean => {
                const current = tagContext.current
                return !(
                  current.game !== props.game ||
                  current.source !== props.source ||
                  current.userId !== props.userId ||
                  current.gameId !== props.gameId ||
                  current.client !== props.client ||
                  props.client.token !== token
                )
              }
              // The play goes before its tag. On a phone both go on the game's
              // queue, in order, and nothing here waits on the server: a save
              // already on its way holds its place, and the tag goes behind it.
              await props.game.handedOff().catch(() => undefined)
              if (!currentContext()) return
              if (props.game.unhanded > 0 || props.game.problem != null)
                throw new Error(
                  'Save the scoring event before assigning a tag. Try again.'
                )
              if (!props.game.eventTargets.some(each => each.id === target.id))
                throw new Error('This scoring event no longer exists')
              let snapshot = props.game.tagSnapshotVersion
              const order = ++tagSaves.current
              const result = await props.source.saveTag!(
                props.game,
                target.id,
                tag,
                props.userId
              )
              if (!currentContext()) return
              // Commit revisions distinguish delayed requests from delayed
              // responses; a queued tag's revision is the phone's own, and
              // between it and the server's the later save wins.
              const superseded = (): boolean =>
                supersededTag(tagAcknowledgments.current.get(result.targetId), {
                  revision: result.revision,
                  order
                })
              if (superseded()) return
              let acknowledgedTag = result.tag
              // A reload or another accepted write may have adopted a newer label
              // while the save was out: storage is read again, after the save.
              while (snapshot !== props.game.tagSnapshotVersion) {
                snapshot = props.game.tagSnapshotVersion
                const storedTag = await props.game.readEventTag(result.targetId)
                if (!currentContext())
                  throw new Error(
                    'The tag selection changed. Open the event again.'
                  )
                if (superseded()) return
                if (storedTag === undefined)
                  throw new Error('This scoring event no longer exists')
                acknowledgedTag = storedTag
              }
              if (!props.game.setEventTag(result.targetId, acknowledgedTag))
                throw new Error('This scoring event no longer exists')
              tagAcknowledgments.current.set(result.targetId, {
                revision: result.revision,
                order
              })
            }}
          />
        )}
      </HeldSheet>
      {!accepting.current && (
        // Over everything the panel draws, the sheet too: a tap on a panel
        // the swapped game is about to replace lands nowhere.
        <View
          testID="scoringPanelHeld"
          onStartShouldSetResponder={() => true}
          style={{ position: 'absolute', inset: 0, zIndex: 10000 }}
        />
      )}
    </BaseballScreen>
  )
  return <HeldSheets>{field}</HeldSheets>
}

/**
 * Calls `onVanished` in the draw in which a panel's sheet went
 * (`vanishing`), before that draw is shown.
 */
function OnVanished(props: {
  relay: Relay<GameSession | undefined>
  onVanished: () => void
}): null {
  const gone = useRelay(props.relay)
  const { onVanished } = props
  useLayoutEffect(() => {
    if (gone != null) onVanished()
  }, [gone, onVanished])
  return null
}

/**
 * A panel's sheet, drawn empty once the panel's game is replaced
 * (`vanishing`): only it draws again then, not the panel.
 */
function PanelSheet({
  vanishing,
  game,
  onDrawnChange,
  ...sheet
}: React.ComponentProps<typeof ScoringSheet> & {
  vanishing: Relay<GameSession | undefined>
  game: GameSession
  /** The sheet is drawn, or has gone: its slide out counts as drawn. */
  onDrawnChange?: (drawn: boolean) => void
}): React.ReactElement {
  const gone = useRelay(vanishing) === game
  useLayoutEffect(() => {
    onDrawnChange?.(true)
    return () => onDrawnChange?.(false)
  }, [onDrawnChange])
  return <ScoringSheet {...sheet} hidden={gone} />
}

/** The drop targets, redrawn from the drag's relay on their own. */
function RelayedRunnerDragTargets({
  relay,
  hides
}: {
  relay: Relay<RunnerDragView | null>
  hides: (view: RunnerDragView) => boolean
}): React.ReactElement {
  const view = useRelay(relay)
  return <RunnerDragTargets view={view == null || hides(view) ? null : view} />
}
