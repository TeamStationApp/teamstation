import React, {
  memo,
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
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated from 'react-native-reanimated'

import {
  asGameDetail,
  type BoxScore as BoxScoreData,
  type GameDetail,
  type Highlight,
  type LineScoreSide,
  type Playback,
  type TeamStationClient,
  type TeamSummary,
  type VideoSummary
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { eventName } from '../../common/eventInfo'
import { eventHeroLines, viewerTimezone } from '../../common/eventTime'
import type { GameSocket } from '../../common/gameSocket'
import type { SeekKind } from '../../common/observability/contract'
import type { Side } from '../../common/scoring/state'
import type { ScreenScopeNotice } from '../../common/screenScope'
import type { WallTimeline } from '../../common/wallTimeline'
import {
  AnglePickerModal,
  AnglesUnavailableModal,
  Button,
  Card,
  GameHeroCard,
  GlassView,
  HandoffView,
  LivePill,
  LivePillHeld,
  PillTabs,
  Screen,
  SettingsGear,
  type TeamStatLine,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot,
  usePaneWidth,
  VideoPoster
} from '../components'
import { ChoiceSheet } from '../components/ChoiceSheet'
import {
  ContentInsetContext,
  NO_INSET,
  useContentInset
} from '../components/contentInset'
import { EventTagText } from '../components/EventTagText'
import { GivesWay } from '../components/GivesWay'
import type { HeroReplayButtonProps } from '../components/HeroReplayButton'
import { PagedList } from '../components/PagedList'
import {
  CardBand,
  PillBand,
  PinnedContent,
  PinnedSpacer
} from '../components/PinnedBands'
import type { PinnedHead } from '../components/pinnedHead'
import { FADE_IN, FADE_OUT } from '../components/presenceMotion'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useScreenBottom } from '../components/Screen'
import { TabPages } from '../components/TabPages'
import { usePinnedTabs } from '../components/usePinnedTabs'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { highlightColumnsFor } from '../layout/grid'
import { watchLayout, type WatchMode } from '../layout/watch'
import { lstrings } from '../locales/strings'
import type { PlayerFrom } from '../navigation/gameAngles'
import { useInsets } from '../platform/safeArea'
import { landingSec, sameMoment, switchTarget } from '../player/angleSwitch'
import { attachHls } from '../player/attachHls'
import { playerDebug } from '../player/debugFlag'
import { playerEngine } from '../player/engine'
import { seekTo } from '../player/explicitSeek'
import {
  awaitingGameClock,
  type GameClock,
  gameLabel,
  gameSeconds,
  onGameClockMiss,
  rereadGameClock
} from '../player/gameClock'
import { heldSource } from '../player/heldSource'
import { livePlaybackRetryDelay } from '../player/liveRejoin'
import { multiAngleSupported } from '../player/multiCam/support'
import { angleLabels, defaultAngles } from '../player/multiCam/takes'
import { notSupported } from '../player/multiCam/tileNotice'
import { MultiCamView } from '../player/MultiCamView'
import {
  cardOpenSec,
  type CardResume,
  movedTo,
  type ViewerMove
} from '../player/openAt'
import { playableHere } from '../player/playable'
import { playbackOutcome, startFetchLog } from '../player/playbackFetchLog'
import { markSeek, playbackOf } from '../player/playbackSession'
import { type CardHandle, PlayerSurface } from '../player/PlayerSurface'
import { pictureRect } from '../player/scoreboardOverlay/overlayLayout'
import { SinglePlayerReadout } from '../player/SinglePlayerReadout'
import { useGameSponsors } from '../player/sponsors/useGameSponsors'
import { isStillLive } from '../player/stillLive'
import { useVideoAspect } from '../player/useVideoAspect'
import {
  openingVideo,
  sameVideos,
  useVideoListRefresh
} from '../player/useVideoListRefresh'
import {
  HAVE_METADATA,
  seekableEndOf,
  type VideoHandle
} from '../player/videoHandle'
import { VideoView } from '../player/VideoView'
import {
  placedAlone,
  resumeSecondsAt,
  wallAt,
  windowOf
} from '../player/wallClock'
import {
  fromAnchors,
  fromMedia,
  fromStart,
  MAPPING_WAIT_MS,
  type WallMapping
} from '../player/wallMapping'
import { LatestPlaysButton } from '../plays/LatestPlaysButton'
import { PlaysTab } from '../plays/PlaysTab'
import { HeldGameNotice } from '../scoring/HeldGameNotice'
import { usePageTailFollow } from '../scoring/tailFollow'
import type { GameRecording } from '../stream/gameRecording'
import { playById } from '../stream/playById'
import { StreamFooter } from '../stream/StreamFooter'
import { useGameRecording } from '../stream/useGameRecording'
import { StoredFirst } from '../sync/storedFirst'
import { useHeldGameControl, usePhoneOffline } from '../sync/useOffline'
import { cacheStyles, useTheme } from '../theme/ThemeContext'
import type { Theme } from '../theme/types'
import { BoxScore } from './BoxScore'
import { EventInfoTab } from './EventInfoTab'
import { defaultEventTab, eventEndTime } from './eventTabPolicy'
import { gameStatusLine, winnerOf } from './format'
import {
  gameActions,
  gameTabs,
  hasPlaysPill,
  heroCoachSides,
  heroReplay
} from './gameTabs'
import { GameWatchLayout } from './GameWatchLayout'
import { watchHandoff } from './gameWatchLayoutProps'
import { showVideoLivePill } from './livePillPolicy'
import { MembershipAccess } from './MembershipAccess'
import { openableTeams as teamsWithAPage } from './openableTeams'
import { VideoMembershipSheet } from './VideoMembershipSheet'

export interface GamePlaybackReturn {
  videoId: string
  at: number
  autoPlay: boolean
}

/**
 * The longest the picture is covered on its way back from full screen: past
 * the resume's own wait for a mapping, and then the seek.
 */
const UNCOVER_MS = 6000

/** How far past the seekable end a resume may still be sought to. */
const SEEKABLE_SLACK_SEC = 0.25

/** How near a landing a seek already made counts as that landing. */
const SOUGHT_SLACK_SEC = 0.5

export interface GameScreenProps {
  client: TeamStationClient
  gameId: string
  /** null while session restoration is pending. */
  signedIn: boolean | null
  onSignIn?: () => void
  socket?: Pick<GameSocket, 'subscribe'>
  /** Opens the scoring choices as a separate page, retaining the watched moment. */
  onScoreGame?: (resume?: GamePlaybackReturn) => void
  /** An embedded recording controller; otherwise use this device's camera. */
  recording?: GameRecording
  /**
   * Opens Coach Game on a team the viewer coaches or assists. A coach of both
   * teams picks one first.
   */
  onCoachGame?: (teamId: string) => void
  onDjGame?: () => void
  /** Opens the game's replay. */
  onReplay?: () => void
  /** Opens a separate scheduling settings screen for a participating team admin. */
  onSettings?: () => void
  /** An explicit section. Bare addresses use the event's current default. */
  initialTab?: Tab
  /**
   * Start the video, silent, as the videos page's picture always plays;
   * `'live'` starts it only when the video it opens on is live.
   */
  autoPlay?: boolean | 'live'
  /**
   * Tells the shell what this game is called once it is known.
   *
   * A game opened from a pasted link has no title to put in the header, so
   * without this the header read the literal word `Game` — which is what a
   * shared link showed anybody who followed it.
   */
  onTitle?: (title: string) => void
  /** Which of the game's videos to open, from the address. */
  initialVideoId?: string
  /**
   * Where in it to start, in seconds, from an older address (`t=`): seconds
   * into `initialVideoId`, or into the take of `angles`. Read with that
   * meaning, placed on the game clock and rewritten to `gameAt`.
   */
  startAtSec?: number
  /**
   * The moment from the address (`gt=`): signed seconds from the game's
   * start, the same moment on every angle.
   */
  gameAt?: number
  /**
   * A highlight's own wall times, chosen on another page beside
   * `startAtSec` and `highlightUntil`: the moment the player opens at and
   * where it stops, which the recording's start alone cannot place after an
   * outage. Never written to the address.
   */
  startAtWallMs?: number
  highlightUntilWallMs?: number
  /**
   * Tells the shell where the reader now is, so the address can say so: on
   * the game clock (`gameAt`), or, for a recording no clock places, seconds
   * into it (`at`).
   */
  onMoment?: (videoId: string, moment: { gameAt?: number; at?: number }) => void
  /**
   * Tells the shell which half is showing.
   *
   * The `Box Score` button on the home card set this through the address and
   * the pill did not, so opening the box score from the button could be
   * linked and reloaded while opening it from the pill could not — the same
   * destination, two different addresses.
   */
  onTab?: (tab: Tab) => void
  /**
   * The angles showing at once, in the order they are laid out, from the
   * address. Empty or absent is the ordinary single player.
   */
  angles?: string[]
  /** Which angle is heard. */
  audioId?: string
  /** Tells the shell what the viewer has arranged, so the address can say so. */
  onAngles?: (next: {
    angles?: string[]
    /**
     * `null` clears it, `undefined` leaves it alone. Without the difference
     * there is no way to say "nothing is zoomed any more" — which made the
     * zoom a one-way door on a phone, where there is no address bar to edit.
     */
    audio?: string | null
    zoom?: string | null
    /**
     * An older link's seconds into the take. `null` clears it: beside
     * `video=` the same parameter means seconds into one file, so a take's
     * moment left behind on a closed grid would seek the single player to a
     * number that means nothing in it.
     */
    at?: number | null
    /**
     * The grid's moment on the game clock, signed seconds from the game's
     * start (`gt=`), for a link to it. `null` clears it.
     */
    gameAt?: number | null
    /**
     * The videos page's picture the player is opened from, and where it was:
     * the player opens on that moment. `null` clears it, on the way out.
     */
    from?: PlayerFrom | null
    /**
     * `null`: the highlight `highlightUntil` asked for is done with — opened
     * in the full-screen player in the app, or, in a browser, left to the
     * picture, which plays from it.
     */
    highlightUntil?: null
  }) => void
  /** Where the open player was opened from (`onAngles`'s `from`). */
  from?: PlayerFrom
  /**
   * A highlight chosen on another page, ending here in `initialVideoId`'s
   * seconds. In the app, once that video can play, the full-screen player
   * opens on it at `startAtSec`, playing, and stops here — as a highlight
   * chosen on this page does. In a browser it plays in the picture from
   * `startAtSec`, which the page does for any moment, and is dropped.
   */
  highlightUntil?: number
  /** Opens one of the two teams, from its name or its mark on the card. */
  onOpenTeam?: (team: TeamSummary) => void
  /** Opens a person's card at a level: a game umpire's, in the league. */
  onOpenPerson?: (
    group: { kind: 'league'; id: string },
    userId: string,
    name: string
  ) => void
  /** Opens one player, from their line in the box score. */
  onOpenPlayer?: (
    userId: string,
    name: string,
    from?: { divisionId?: string; teamId?: string; onTeam?: string }
  ) => void
  /**
   * Shows the Info tab's passing notices in the shell's toast, failures with
   * the error tone.
   */
  onNotice?: (message: string, tone?: 'error') => void
}

type Tab = 'info' | 'boxScore' | 'watch' | 'plays'

/** Where the card picks up once its source is attached, and playing or not. */
type Resume = CardResume & { playing: boolean }

/** A source on its way to a moment (`landing`), from its attach until then. */
interface Landing {
  goal: Resume
  /**
   * It has no moment to go to but its opening: a recording's start, or a
   * live stream's live point, which nothing here can name yet.
   */
  opens?: 'start' | 'live'
  /** It has been told to play already, so a pause since is the viewer's. */
  told: boolean
  /** Looks again whether the source can say where its moment is. */
  look: () => void
  /**
   * Goes to `next` instead. `sought` is where a seek already made put it,
   * made again once the source is in, as one made sooner can be dropped.
   */
  take: (next: Resume, kind: SeekKind, sought?: number) => void
  /** Gives it up: the viewer has gone somewhere else since. */
  drop: () => void
}

/**
 * What each of a game's videos is called on the strip under the picture.
 *
 * Never its file name. `2026-05-16 Hawks vs Bay Stars raw` is a file on a
 * disk, not a thing a parent would say. The names come from what a take's
 * videos share: strip the words they all begin with and what is left is the
 * camera — `3rd`, `home`, `Behind the plate` — and the one with nothing left
 * is the program output. A mosaic is named for what it is.
 */
function angleNames(videos: VideoSummary[]): Map<string, string> {
  const labels = angleLabels(
    videos.map(video => ({
      id: video.id,
      title: video.title,
      status: video.status,
      numCameras: video.numCameras,
      durationSec: video.durationSec
    }))
  )
  return new Map(
    labels.map(label => [
      label.id,
      label.mosaic ? lstrings.video_multi_angle : label.name
    ])
  )
}

function teamStatsOf(
  linescore: GameDetail['linescore']
): { away: TeamStatLine | null; home: TeamStatLine | null } | null {
  if (linescore == null) return null
  const side = (
    own: LineScoreSide,
    other: LineScoreSide
  ): TeamStatLine | null => {
    if (own.h == null || own.bb == null || own.k == null || own.hr == null) {
      return null
    }
    return {
      h: own.h,
      bb: own.bb,
      k: own.k,
      hr: own.hr,
      e: own.e ?? 0,
      kDef: other.k ?? 0
    }
  }
  return {
    away: side(linescore.away, linescore.home),
    home: side(linescore.home, linescore.away)
  }
}

/**
 * The inset the section pills run out through. Upright they sit in the
 * column's pill band, as on the other sections, and keep its inset, so a
 * strip swiped sideways reaches the screen's edge there as it does on Info;
 * held sideways, beside the picture, none.
 */
function PillStripInset(props: {
  none: boolean
  children: React.ReactNode
}): React.ReactElement {
  const inherited = useContentInset()
  return (
    <ContentInsetContext.Provider value={props.none ? NO_INSET : inherited}>
      {props.children}
    </ContentInsetContext.Provider>
  )
}

/**
 * One side of the score, as the header draws it: the name, cut with an
 * ellipsis, and the number hard against the right.
 *
 * Fixed widths on both halves, so the block does not resize as the scroll
 * carries it in, and a 4 does not make the names wider than a 12 does.
 */
function ScoreRow(props: {
  name: string
  score: number | null
  theme: Theme
}): React.ReactElement {
  const { name, score, theme } = props
  const styles = getStyles(theme)
  return (
    <View style={styles.headerScoreRow}>
      <Text style={styles.headerScoreName} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.headerScoreValue}>{score ?? '–'}</Text>
    </View>
  )
}

/**
 * How wide the header's copy of the score is allowed to be.
 *
 * Half of an iPhone 16 Pro, and the same number of pixels on every device: a
 * block that took a share of the width put the score against the right edge of
 * a desktop, a foot from the names it belongs to. Fixed, the two stay together
 * and the names still have room for most of what a team is called.
 */
/**
 * The pill that is not a camera.
 *
 * A value no video id can collide with, because the strip's ids are video ids
 * and one of its entries is not a video at all.
 */
const ALL_ANGLES = '\u0000allAngles'

const HEADER_SCORE_WIDTH = 201

/** A highlight's height before it has been measured. */
const HIGHLIGHT_ROW_HEIGHT = 75

const highlightKey = (highlight: Highlight): string => highlight.eventId

/** How long a chosen highlight's full account stays under the video. */
const DESCRIPTION_SECONDS = 90

/**
 * A highlight chosen in the app opens in the full-screen player, which closes
 * at its end; in a browser it plays in the page's own picture.
 */
function highlightOpensFullScreen(): boolean {
  return Platform.OS !== 'web'
}

/**
 * One game: its videos, the highlights under them, and the box score.
 *
 * A highlight is a **timestamp into the full video**, never a separate clip.
 * Pressing one seeks the player and keeps it playing.
 *
 * The video takes the whole width and the highlights go underneath it. They
 * used to share the width on a wide window, which put the one thing the screen
 * exists for into a column with something else beside it.
 *
 * The player does not scroll. It is pegged above a list that does, so reading
 * to the bottom of a long game does not take the video off the screen.
 */
export function GameScreen(props: GameScreenProps): React.ReactElement {
  const sectionsHandover = React.useId()
  const {
    client,
    gameId,
    initialTab,
    autoPlay = false,
    onTitle,
    initialVideoId,
    startAtSec,
    gameAt,
    onMoment,
    onTab,
    angles,
    audioId,
    onAngles,
    from,
    onOpenTeam,
    onOpenPlayer
  } = props
  const deviceRecording = useGameRecording(client, gameId, props.signedIn)
  const recording = props.recording ?? deviceRecording
  const theme = useTheme()
  const styles = getStyles(theme)
  // The pane's width, which beside Tess's chat is less than the window's.
  const { height } = useWindowDimensions()
  const width = usePaneWidth()
  /**
   * Nothing in a browser, and the reason a phone on its side used to break.
   *
   * `useWindowDimensions` reports the whole screen. On a phone held sideways
   * the camera housing takes about sixty points off one edge and the rounded
   * corner takes a little off the other, and the layout below is inset by
   * exactly that much — so the arrangement was being worked out for a width
   * the content never had. Two columns that fitted on paper did not fit on the
   * glass, the row wrapped, and the highlights ended up *underneath* the
   * pegged picture, showing as slivers past its left edge.
   *
   * On the web these are all zero (`app/web/index.html` deliberately does not
   * ask for `viewport-fit=cover`), so this line changes nothing there.
   */
  const insets = useInsets()
  // One measured number: the header overlays the content, so the card clears
  // it with padding and the pegged player sticks below it.
  const { headerHeight } = useHeaderSlot()
  const screenBottom = useScreenBottom()

  const requestedTab =
    initialTab ??
    (autoPlay === true ||
    autoPlay === 'live' ||
    initialVideoId != null ||
    startAtSec != null ||
    gameAt != null ||
    (angles?.length ?? 0) > 0
      ? 'watch'
      : undefined)
  const [tab, setTab] = useState<Tab>(requestedTab ?? 'info')
  /** The tab chosen, before the next draw: the last one is still leaving. */
  const tabNow = useRef(tab)
  tabNow.current = tab
  /** What a tab the address chose does to the video, before it is drawn. */
  const followTab = useRef<(next: Tab) => void>(() => undefined)
  /** An explicit Videos entry requests play once its source is ready. */
  const watchPlayRequest = useRef<string | null>(null)
  const explicitSelection = useRef(requestedTab != null)
  /**
   * The tab the screen last fell back to from a missing Plays, and for which
   * game. The address that reports it comes back as `initialTab`; that is
   * still the screen's choice, not the viewer's.
   */
  const fallbackTab = useRef<{ gameId: string; tab: Tab } | null>(null)
  useEffect(() => {
    const fellBack =
      fallbackTab.current?.gameId === gameId &&
      fallbackTab.current.tab === requestedTab
    fallbackTab.current = null
    explicitSelection.current = requestedTab != null && !fellBack
    followTab.current(requestedTab ?? 'info')
    setTab(requestedTab ?? 'info')
  }, [requestedTab, gameId])

  const [game, setGame] = useState<GameDetail | undefined>(undefined)
  const [clockNow, setClockNow] = useState(Date.now)
  const [heroRowWidth, setHeroRowWidth] = useState<number>()
  const [localTimezone, setLocalTimezone] = useState(viewerTimezone)
  const live = useRef(true)
  const currentGameId = useRef(gameId)
  currentGameId.current = gameId
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const [permissionVersion, setPermissionVersion] = useState(0)
  const permissionRefreshOwed = useRef<string | undefined>(undefined)
  const permissionProjection = useRef<string | undefined>(undefined)
  const gameRequest = useRef(0)
  /** Whether this game has been shown since it was opened. */
  const shown = useRef(false)
  const videoHints = useRef({ onTitle, initialVideoId })
  videoHints.current = { onTitle, initialVideoId }
  /** Shows `found`, unless a newer read of this game has started since. */
  const showGame = useCallback(
    (found: GameDetail, request: number): void => {
      if (
        !live.current ||
        currentGameId.current !== gameId ||
        request !== gameRequest.current
      )
        return
      setGame(found)
      // The video playing takes its fresh entry: a camera that ended reads
      // as no longer live, and a start the phone corrected is the one an
      // angle switch maps through.
      setVideo(current => {
        if (current == null) return current
        const listed = found.videos.find(item => item.id === current.id)
        return listed == null || sameVideos([current], [listed])
          ? current
          : listed
      })
      const projection = JSON.stringify([
        found.id,
        found.homeTeamId,
        found.awayTeamId,
        found.divisionId,
        found.withdrawnByTeamId,
        found.status,
        found.eventKind,
        found.canScore
      ])
      if (
        permissionRefreshOwed.current === gameId ||
        permissionProjection.current !== projection
      ) {
        permissionRefreshOwed.current = undefined
        setPermissionVersion(version => version + 1)
      }
      permissionProjection.current = projection
      shown.current = true
      setError(undefined)
      videoHints.current.onTitle?.(
        eventName(found) ?? `${found.awayTeamName} @ ${found.homeTeamName}`
      )
      setVideo(current =>
        current != null && found.videos.some(item => item.id === current.id)
          ? current
          : (found.videos.find(
              item => item.id === videoHints.current.initialVideoId
            ) ?? openingVideo(found.videos))
      )
    },
    [gameId]
  )
  /**
   * The game's stored paint, which every answer of the game beats: a read's,
   * and a read the cameras or a video's play make of it.
   */
  const storedGame = useRef(new StoredFirst())
  const refreshGame = useCallback(
    async (refreshPermissions = true): Promise<void> => {
      if (live.current && currentGameId.current === gameId)
        setLocalTimezone(viewerTimezone())
      if (refreshPermissions) permissionRefreshOwed.current = gameId
      const request = ++gameRequest.current
      try {
        const found = await client.game(gameId)
        storedGame.current.answered()
        showGame(found, request)
      } catch (error) {
        if (
          live.current &&
          currentGameId.current === gameId &&
          request === gameRequest.current
        )
          throw error
      }
    },
    [client, gameId, showGame]
  )
  /**
   * The game as the phone last stored it, until the read returns. A read
   * that went out after the paint began does not hold it back: with no
   * signal that read waits out its deadline, and the screen would be empty
   * until then. Only a read that has answered since keeps it off.
   */
  const paintGame = useCallback(async (): Promise<void> => {
    await storedGame.current.paint(
      client,
      `/games/${encodeURIComponent(gameId)}`,
      asGameDetail,
      stored => {
        showGame(stored, gameRequest.current)
      }
    )
  }, [client, gameId, showGame])
  /**
   * `refreshGame` once the event's scope allows: after its acknowledgement
   * when there is a socket, at once for a visitor with none. Failing before
   * the game was ever shown, the game is not found. Failing after, the
   * screen keeps what it shows through no signal or a server error, but not
   * the server saying the game is gone (404) or no longer this person's
   * (403): the phone's stored copy goes with it (`CachingClient`).
   */
  const loadGame = useCallback(async (): Promise<void> => {
    try {
      await refreshGame()
    } catch (error: unknown) {
      if (!live.current || currentGameId.current !== gameId) return
      const gone =
        error instanceof HttpError &&
        (error.code === 'notFound' || error.code === 'forbidden')
      if (!shown.current || gone) setError(lstrings.common_not_found)
    }
  }, [refreshGame, gameId])
  /**
   * Where the socket's subscription to this game stands: `held` once the
   * server acknowledged it, `refused` after an error or an update required,
   * and `asked` from a new subscribe or a reconnect until either is heard.
   */
  const gameHeld = useRef<'asked' | 'held' | 'refused'>('asked')
  // A post's notice of this game: its play frames read the game already,
  // but only while the socket holds the game to hear them.
  const ownPost = useCallback(
    (notice: ScreenScopeNotice): boolean =>
      gameHeld.current === 'held' &&
      notice.byPost === true &&
      notice.gameId === gameId,
    [gameId]
  )
  const readGame = useScreenScope(loadGame, client, paintGame, {
    passes: ownPost
  })
  // A new game is read again from scratch; a socket arriving (a sign-in) is
  // not a new game.
  const readLatest = useRef(readGame)
  readLatest.current = readGame
  useNoticedRead(readGame)
  useEffect(() => {
    if (game == null) return
    if (game.eventKind === 'event') setTab('info')
    else if (!explicitSelection.current) setTab(defaultEventTab(game, clockNow))
  }, [game, clockNow, requestedTab])
  useEffect(() => {
    if (game == null) return
    const start = game.startAt == null ? NaN : Date.parse(game.startAt)
    const marks = [eventEndTime(game), Number.isFinite(start) ? start : null]
    const now = Date.now()
    if (marks.some(mark => mark != null && mark <= now && clockNow < mark)) {
      setClockNow(now)
      return
    }
    const pending = marks.filter(
      (mark): mark is number => mark != null && mark > now
    )
    if (pending.length === 0) return
    const next = Math.min(...pending)
    const timer = setTimeout(
      () => {
        setClockNow(Date.now())
      },
      Math.min(2147483647, next - now + 1)
    )
    return () => {
      clearTimeout(timer)
    }
  }, [game, clockNow])
  // Whether the game is an event, which has no frames: the subscription below
  // depends on this alone, so a game arriving from its first read (eventKind
  // undefined, then 'game') keeps the subscription it already has. Dropping and
  // taking it again would leave a gap no frame covers, and a post in it would be
  // skipped once the subscription is held again.
  const isEvent = game?.eventKind === 'event'
  useEffect(() => {
    if (props.socket == null || isEvent) return
    gameHeld.current = 'asked'
    let unsubscribe: () => void
    try {
      unsubscribe = props.socket.subscribe(gameId, event => {
        if (event.type === 'error' || event.type === 'updateRequired') {
          gameHeld.current = 'refused'
          return
        }
        if (event.type === 'subscribed') {
          const refused = gameHeld.current === 'refused'
          gameHeld.current = 'held'
          // Frames sent while it was refused never came: read what they
          // carried.
          if (refused)
            readLatest.current.alongside(refreshGame).catch(() => undefined)
          return
        }
        // A reconnect asks for the game again.
        if (event.type === 'resync') {
          gameHeld.current = 'asked'
        }
        if (
          event.type === 'resync' ||
          (event.type === 'change' &&
            (event.kind === 'playEdits' || event.kind === 'game'))
        ) {
          // A play body is news of its own: read now, as before, without
          // waiting on the event's scope. The read counts for the scope's
          // gate, so a notice after it waits out the gate's window.
          readLatest.current
            .alongside(async () => {
              await refreshGame(event.type === 'resync')
            })
            .catch(() => undefined)
          setBox(undefined)
        }
      })
    } catch {
      // A host without a socket transport still receives foreground REST updates.
      return undefined
    }
    return () => {
      gameHeld.current = 'asked'
      unsubscribe()
    }
  }, [props.socket, gameId, isEvent, refreshGame])
  const [canManageSchedule, setCanManageSchedule] = useState(false)
  useEffect(() => {
    setCanManageSchedule(false)
  }, [gameId])
  const permissionReady = game != null
  const permissionKind = game?.eventKind
  const permissionCanScore = game?.canScore
  useEffect(() => {
    let active = true
    // Authenticated-only APIs require sign-in regardless of the game projection.
    // A signed-in non-member can still have scheduling rights through a division.
    if (!permissionReady || props.signedIn !== true) {
      setCanManageSchedule(false)
      return
    }
    const permission =
      permissionKind === 'event'
        ? client.eventInfo(gameId).then(info => info.canManage)
        : // A scorekeeper may swap home and away there, if nothing else.
          permissionCanScore === true
          ? Promise.resolve(true)
          : client
              .gameScheduling(gameId)
              .then(state => state.withdrawTeamIds.length > 0)
    permission.then(
      allowed => {
        if (active) setCanManageSchedule(allowed)
      },
      () => {
        if (active) setCanManageSchedule(false)
      }
    )
    return () => {
      active = false
    }
  }, [
    client,
    gameId,
    permissionReady,
    permissionKind,
    permissionCanScore,
    permissionVersion,
    props.signedIn
  ])
  const [video, setVideo] = useState<VideoSummary | undefined>(undefined)
  // Which members-only thing a viewer reached for: the game's videos, or its
  // live game and replay from the hero's button.
  const [membershipWarning, setMembershipWarning] = useState<
    'videos' | 'replay' | null
  >(null)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [withheld, setWithheld] = useState<string | null>(null)
  const [dropped, setDropped] = useState(0)
  const [box, setBox] = useState<BoxScoreData | undefined>(undefined)
  // A coach of both teams, choosing which to coach.
  const [choosingCoach, setChoosingCoach] = useState(false)
  /**
   * The two sides' teams, where they are ones that can actually be opened.
   *
   * Looked up ahead of the tap rather than on it: a name that answers a press
   * by doing nothing, a beat later, is worse than one that never answered. A
   * side missing from here is left un-pressable — an opponent from outside the
   * division has no page, and neither has a team in a division this person is not
   * in.
   */
  const [openableTeams, setOpenableTeams] = useState<Map<string, TeamSummary>>(
    () => new Map()
  )
  const [playback, setPlayback] = useState<Playback | undefined>(undefined)
  /** A phone whose requests are not leaving it: no playback will come. */
  const offline = usePhoneOffline(client)
  /**
   * The edits the server stopped for this game, which freeze the page to
   * the phone's copy, and the way out. Once the hold is gone, from here or
   * from the banner's list, the page reads the server's copy, once: this is
   * the only read a clear makes. Another game's page starts afresh.
   */
  const heldGame = useHeldGameControl(client, gameId)
  const isHeld = heldGame != null
  const wasHeld = useRef({ gameId, held: isHeld })
  useEffect(() => {
    const was = wasHeld.current
    if (was.gameId === gameId && was.held && !isHeld)
      readLatest.current().catch(() => undefined)
    wasHeld.current = { gameId, held: isHeld }
  }, [gameId, isHeld])
  /**
   * Which video the current playback URL belongs to.
   *
   * Without this the resume after an angle switch was applied to the *old*
   * source: the video had already changed but its URL had not been fetched
   * yet, so the effect ran, seeked the source still attached, and cleared the
   * resume — and by the time the new one loaded there was nothing left.
   */
  const [playbackFor, setPlaybackFor] = useState<string | undefined>(undefined)
  /**
   * Bumped when the player gives up on the address it was given.
   *
   * A playback URL carries a token, and a token can run out or be made
   * worthless by the server restarting — during a live game, the moment that
   * happens every watching player stops. Asking again is the whole of the
   * cure, and this is what makes the asking happen.
   */
  const [addressAttempt, setAddressAttempt] = useState(0)
  const [activeEventId, setActiveEventId] = useState<string | undefined>()
  const [chosen, setChosen] = useState<Highlight | undefined>(undefined)
  /**
   * Where to pick up after the source changes, for an angle switch.
   *
   * Tagged with the video it belongs to. Without that it was applied to
   * whichever source happened to be attached — the *old* one, because the new
   * playback URL is fetched a moment later — and cleared, so by the time the
   * new video loaded there was nothing left to restore and it started at zero.
   */
  const resumeAtRef = useRef<Resume | undefined>(undefined)
  const [, drawResume] = useReducer((count: number) => count + 1, 0)
  /** Read back at once, by an attach in the same commit as by the next draw. */
  const setResumeAt = useCallback(
    (
      next:
        | Resume
        | undefined
        | ((current: Resume | undefined) => Resume | undefined)
    ): void => {
      const now = typeof next === 'function' ? next(resumeAtRef.current) : next
      if (now === resumeAtRef.current) return
      resumeAtRef.current = now
      drawResume()
    },
    []
  )
  const resumeAt = resumeAtRef.current
  const [error, setError] = useState<string | undefined>(undefined)
  /** Open while saying the grid is not offered in this browser. */
  const [anglesUnavailable, setAnglesUnavailable] = useState(false)
  /** Open while somebody is choosing which angles to watch together. */
  const [picking, setPicking] = useState(false)

  /**
   * Whether the multi-camera view is up, and the single player is not.
   *
   * It is a state of this screen rather than a route of its own, because the
   * shell renders only the top of its stack: a pushed screen would unmount
   * this one, taking the `<video>` with it and stopping playback dead.
   */
  const engine = useMemo(() => playerEngine(), [])
  /**
   * The playing video's codec, from the game's own copy of its row when it
   * has one: the selected entry is a snapshot, and a live row is given its
   * codec as its publish starts. A copy read before then has none, and the
   * answer that gave the video's address does.
   */
  const playingCodecs =
    (game?.videos.find(item => item.id === video?.id) ?? video)?.codecs ??
    (playback != null && playbackFor === video?.id ? playback.codecs : null)
  const codecsRef = useRef(playingCodecs)
  codecsRef.current = playingCodecs
  /** Whether this browser can play this video at all (`playable.ts`). */
  const playable = useMemo(() => playableHere(playingCodecs), [playingCodecs])
  /** What it says where it cannot: it may play another of the game's. */
  const cannotPlay = useMemo(
    () =>
      notSupported(
        game?.videos.some(({ codecs }) => playableHere(codecs)) === true
      ),
    [game?.videos]
  )
  /** "All angles": several at once. */
  const anglesOffered = multiAngleSupported(engine, 2)
  /**
   * A guest or somebody who is a member of neither team: the score, the line
   * score and the highlights' pictures, and not the video, the box score's
   * tables or the summary under the card, which are kept for members.
   * Nothing kept is asked for, so the page never meets the server's refusal.
   */
  const nonMemberView = game?.nonMemberView === true
  const showAngles =
    props.signedIn === true &&
    !nonMemberView &&
    angles != null &&
    angles.length > 0 &&
    multiAngleSupported(engine, angles.length)
  // The single player stands down while the angles are up, and while this
  // screen is covered beneath another or sliding out: a covered game's video
  // would go on being heard under the screen pushed over it, or under the
  // scorer, which plays it itself. It picks up where it was, playing or
  // paused as it was, when shown again.
  const onShow = useSceneShown()
  const standDown = showAngles || !onShow

  // The card's own content goes up into the header as the card scrolls away:
  // the away team over the home team, small, with their scores beside them.
  // The header carries nothing for this screen otherwise — the card says it
  // all while it is on the screen.
  // Half way down the card, because that is where the names and the scores
  // are: anchored at its bottom the copy arrived in the header well after the
  // words it copies had gone under it.
  const handoff = useHandoff(headerHeight, 0.5)
  /**
   * The full-width section band's height: the picture pegs below it and the
   * highlight column leaves the same room in portrait and landscape.
   */
  const [tabsHeight, setTabsHeight] = useState(0)
  /**
   * How tall the camera-angle buttons are, so the picture can leave room.
   *
   * Measured rather than guessed at, because it is nothing at all on the games
   * with one camera and the picture on a phone held sideways has no height to
   * spare for a number that is wrong.
   */
  const [pickerHeight, setPickerHeight] = useState(0)
  /**
   * Whether the window is short, readable from a callback.
   *
   * The layout is worked out further down, after the video's shape is known,
   * so the scroll handler cannot close over it. A ref rather than state: it is
   * read on scroll and never rendered from.
   */
  const shortWindow = useRef(false)
  const progress = handoff.progress
  const pinnedHandoff = watchHandoff(handoff, shortWindow)
  // Plays asked for where there is no Plays pill — an address's `?tab=plays`
  // on a game nobody has pitched in, or the pill gone after an undo took the
  // game's last pitch away — is the game's default section instead, and the
  // address says so (`below` shows nothing for it meanwhile).
  const playsMissing = game != null && tab === 'plays' && !hasPlaysPill(game)
  // A game being scored, on its Plays, follows its newest play down the
  // page, for a viewer who may read the plays.
  const followPlays =
    game != null &&
    tab === 'plays' &&
    !playsMissing &&
    game.status === 'inProgress' &&
    props.signedIn === true &&
    !game.nonMemberView
  // The head is made from what the tail hands it, so the tail reads it here.
  const pinnedRef = useRef<PinnedHead | null>(null)
  const playsTail = usePageTailFollow({
    pinned: pinnedRef,
    enabled: followPlays
  })
  const { pinned, selectTab } = usePinnedTabs({
    head: { headerHeight, handoff: pinnedHandoff },
    ready: game != null,
    tab,
    anchorOnRow: false,
    // Asked only while it is followed: every other tab scrolls untold.
    onPosition: followPlays ? playsTail.onPosition : undefined,
    followEnd: playsTail.followEnd,
    followsEnd: playsTail.followsEnd
  })
  pinnedRef.current = pinned
  // Opening Plays on a live game starts at its end, following, once its
  // stream has first laid out; after that the head keeps a followed page at
  // its end as the stream grows (`followEnd`). Which game's plays opened so:
  // another game, on the same screen, opens at its own end, following,
  // wherever the last one was left.
  const playsOpened = useRef<string | undefined>(undefined)
  if (!followPlays) playsOpened.current = undefined
  const {
    resume: resumePlays,
    pause: handlePlaysDrag,
    stop: stopPlays
  } = playsTail
  const onPlaysLayout = useCallback((): void => {
    if (!followPlays || playsOpened.current === gameId) return
    playsOpened.current = gameId
    resumePlays()
  }, [followPlays, gameId, resumePlays])
  // A line opened to read stays where the viewer opened it: the page stops
  // following rather than carry it up and away to the new end.
  const onPlaysLineToggle = useCallback((): void => {
    if (followPlays) stopPlays()
  }, [followPlays, stopPlays])
  useEffect(() => {
    if (game == null || !playsMissing) return
    explicitSelection.current = false
    const next = defaultEventTab(game, clockNow)
    fallbackTab.current = { gameId, tab: next }
    setTab(next)
    onTab?.(next)
  }, [game, gameId, playsMissing, clockNow, onTab])
  const headerScore = useMemo(
    () =>
      game == null ? null : game.eventKind === 'event' ? (
        <HandoffView progress={progress}>
          <Text style={styles.eventHeaderTitle}>{eventName(game)}</Text>
        </HandoffView>
      ) : (
        <HandoffView progress={progress} style={styles.headerScore}>
          <ScoreRow
            name={game.awayTeamName}
            score={game.awayScore}
            theme={theme}
          />
          <ScoreRow
            name={game.homeTeamName}
            score={game.homeScore}
            theme={theme}
          />
        </HandoffView>
      ),
    [game, progress, styles.headerScore, styles.eventHeaderTitle, theme]
  )
  useHeaderHandoff(headerScore)

  const playerRef = useRef<VideoHandle | null>(null)

  // The box takes the video's own shape, read from the file, so there is
  // nothing left over for a black bar to fill. Until the browser knows, 16:9.
  const aspect = useVideoAspect(playerRef, video?.id)
  const mode = useRef<WatchMode>('stacked')
  const layout = watchLayout({
    // The width the content actually gets, not the width of the screen.
    width: width - insets.left - insets.right,
    height,
    // The picture leaves room for the section pills pinned below the header.
    chromeHeight: headerHeight + tabsHeight,
    // The camera-angle buttons are pegged with the picture and have to stay
    // on the screen with it. Twice the small space as well: `onLayout`
    // measures the card and not the margin above it, and the second keeps the
    // card's lower edge off the bottom of the window rather than on it.
    belowVideo:
      (game?.videos.length ?? 0) > 1
        ? pickerHeight + 2 * theme.rem(theme.spaceXsRem)
        : 0,
    aspect,
    previous: mode.current
  })
  mode.current = layout.mode
  const sideBySide = layout.mode === 'sideBySide'
  // A phone held sideways. The picture is as tall as the window allows and no
  // taller, so there is nothing under it to peg a description to.
  const short = layout.short
  shortWindow.current = short
  useEffect(() => {
    // A short window may never scroll at all — everything that moves is
    // inside the column — so the header is told once rather than waiting for
    // a hand-over that will not come. Turned upright again, the card is back
    // and the measurement decides, from where the page actually is.
    if (short) {
      progress.value = 1
      return
    }
    const frame = requestAnimationFrame(() => {
      handoff.handleScroll()
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [handoff, progress, short])
  // From the list's own width, not the window's: beside the video the list is
  // 402px wide and takes one column, and asking the window would have given it
  // two squeezed into that.
  const columns = highlightColumnsFor(
    sideBySide ? layout.sideWidth : width - 2 * 16
  )

  /**
   * The same element, as state, so that a **new** one is an event.
   *
   * A ref changing is invisible to React, and the box score unmounts the
   * player: coming back mounted a fresh one with the same chosen video,
   * so the attach effect — which fires only when the source changes — never
   * ran and the new element was never handed a manifest. It sat at
   * `readyState 0` with no source, and a highlight tap moved its timecode and
   * reported itself playing, so nothing on screen said anything was wrong.
   *
   * Attaching when the element is new *as well as* when the source is keeps
   * both halves: the narrow rule that stopped the restarts, and a player that
   * works after every mount.
   */
  const [playerNode, setPlayerNode] = useState<VideoHandle | null>(null)
  const takePlayer = useCallback((node: VideoHandle | null): void => {
    playerRef.current = node
    setPlayerNode(node)
  }, [])
  /** So a link's moment is honoured once, not on every re-attach. */
  const startedFromLink = useRef(false)

  useEffect(() => {
    setGame(undefined)
    setVideo(undefined)
    setBox(undefined)
    setError(undefined)
    startedFromLink.current = false
    shown.current = false
    readLatest.current().catch(() => undefined)
    return () => {
      gameRequest.current++
    }
  }, [refreshGame])

  /** The videos the cameras panel has seen publishing on this game. */
  const [publishing, setPublishing] = useState<string[]>([])
  const gameIdRef = useRef(gameId)
  gameIdRef.current = gameId
  const refreshVideos = useCallback((): void => {
    const forGame = gameId
    client
      .game(forGame)
      .then(found => {
        if (gameIdRef.current !== forGame) return
        storedGame.current.answered()
        setGame(current =>
          current == null || sameVideos(current.videos, found.videos)
            ? current
            : { ...current, videos: found.videos }
        )
        // A page that had nothing to play opens on what there is now. One
        // already playing something is left on it, but takes that video's
        // fresh entry: a camera that ended reads as no longer live, and a
        // start the phone corrected is the one an angle switch maps through.
        setVideo(current => {
          if (current == null) return openingVideo(found.videos)
          const listed = found.videos.find(item => item.id === current.id)
          return listed == null || sameVideos([current], [listed])
            ? current
            : listed
        })
      })
      .catch(() => undefined)
  }, [client, gameId])
  useVideoListRefresh({
    videos: game?.videos,
    publishing,
    refresh: refreshVideos,
    active: onShow
  })
  // A camera started or ended since the list was read: the game's clock,
  // which is not polled with nothing live, is read again to list it.
  const angleKey = game?.videos
    .map(item => `${item.id} ${item.status}`)
    .sort()
    .join(',')
  const angleKeyRead = useRef<{ gameId: string; key: string } | null>(null)
  useEffect(() => {
    if (angleKey == null) return
    const was = angleKeyRead.current
    angleKeyRead.current = { gameId, key: angleKey }
    if (was?.gameId === gameId && was.key !== angleKey)
      rereadGameClock(client, gameId)
  }, [angleKey, client, gameId])

  const divisionId = game?.divisionId
  const awayTeamId = game?.awayTeamId
  const homeTeamId = game?.homeTeamId
  useEffect(() => {
    if (props.signedIn !== true) {
      setOpenableTeams(previous => (previous.size === 0 ? previous : new Map()))
      return
    }
    if (awayTeamId == null || homeTeamId == null) return
    let live = true
    const load = async (): Promise<void> => {
      // Both lists: your own teams, which you can always open, and the rest of
      // the division, which a division you are allowed to watch lets you open too.
      // An opponent from outside the division is in neither, which is the whole
      // point — it has no page.
      const lists = await Promise.all([
        client.teams().catch(() => []),
        divisionId == null
          ? Promise.resolve([])
          : client.divisionTeams(divisionId).catch(() => [])
      ])
      if (!live) return
      setOpenableTeams(teamsWithAPage(lists, [awayTeamId, homeTeamId]))
    }
    load().catch(() => undefined)
    return () => {
      live = false
    }
  }, [awayTeamId, client, homeTeamId, divisionId, props.signedIn])

  // Keyed by the video's id, not its entry: a refresh that brings the same
  // video with a new status or start neither reloads its highlights nor
  // restarts its player.
  const videoId = video?.id
  const videoStatus = video?.status
  useEffect(() => {
    if (videoId == null) return
    let live = true
    client
      .highlights(videoId)
      .then(found => {
        if (!live) return
        setHighlights(found.highlights)
        setDropped(found.droppedCount)
        setWithheld(found.withheld)
      })
      .catch(() => {
        if (live) setHighlights([])
      })
    return () => {
      live = false
    }
  }, [client, videoId])

  // The app never builds a media URL: the server knows where the video is and
  // checks membership while it looks, so asking is the only way to find out.
  /** How many times a live video without files has been asked for again. */
  const [playbackAsks, setPlaybackAsks] = useState(0)
  /**
   * The video whose playback could not be read (no signal: the address is
   * never stored): its poster is drawn, from the phone's file, in place of
   * a spinner that would never end.
   */
  const [playbackFailedFor, setPlaybackFailedFor] = useState<string>()
  /** When the selected video's address was first answered pending, for its telemetry. */
  const pendingSince = useRef<{ videoId: string; at: number } | undefined>(
    undefined
  )
  useEffect(() => {
    if (videoId == null || nonMemberView || props.signedIn !== true) return
    const forVideoId = videoId
    let live = true
    setPlayback(undefined)
    setPlaybackFor(undefined)
    setPlaybackFailedFor(undefined)
    // Each video's asks back off from the first wait, not from where the
    // last video's had got to.
    setPlaybackAsks(0)
    pendingSince.current = undefined
    const asked = startFetchLog({
      kind: 'playback',
      surface: 'game',
      videoId: forVideoId,
      attempt: addressAttempt
    })
    client
      .playback(forVideoId)
      .then(found => {
        asked.answered(playbackOutcome(found))
        if (!live) return
        if (found.url == null && found.pending === true)
          pendingSince.current = { videoId: forVideoId, at: Date.now() }
        setPlayback(found)
        setPlaybackFor(forVideoId)
      })
      .catch((error: unknown) => {
        asked.failed(error)
        if (!live) return
        setPlayback(undefined)
        setPlaybackFailedFor(forVideoId)
      })
    return () => {
      live = false
    }
    // A player that gave up on its address asks for a new one.
  }, [client, videoId, nonMemberView, props.signedIn, addressAttempt])

  // A live video is listed the moment its stream starts publishing, a few
  // seconds before its first segment is written, and until then the server
  // says its files are not there. The page that picked it up then — the
  // publishing phone's own, or a viewer's — asks again rather than saying
  // for good that the video is not available.
  useEffect(() => {
    if (
      props.signedIn !== true ||
      nonMemberView ||
      videoId == null ||
      (videoStatus !== 'live' && playback?.pending !== true) ||
      playbackFor !== videoId ||
      playback == null ||
      playback.url != null
    )
      return
    // Backing off, and given up after ten minutes: a refused publish never
    // writes a segment.
    const wait = livePlaybackRetryDelay(playbackAsks)
    if (wait == null) return
    const forVideoId = videoId
    let live = true
    const askAgain = (): void => {
      if (live) setPlaybackAsks(asks => asks + 1)
    }
    const timer = setTimeout(() => {
      const asked = startFetchLog({
        kind: 'playback',
        surface: 'game',
        videoId: forVideoId,
        attempt: playbackAsks + 1,
        retryDelayMs: wait
      })
      client
        .playback(forVideoId)
        .then(found => {
          asked.answered(playbackOutcome(found))
          if (!live) return
          setPlayback(found)
          if (found.url == null) askAgain()
        })
        .catch((error: unknown) => {
          asked.failed(error)
          askAgain()
        })
    }, wait)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [
    client,
    videoId,
    videoStatus,
    playback,
    playbackFor,
    playbackAsks,
    props.signedIn,
    nonMemberView
  ])

  // Fetched when the tab is first opened, not with the game: most people come
  // here to watch, and the box score is a second query against every play.
  // After the game, too, which says whether this is a non-member's, whose
  // tables are kept for members.
  const gameLoaded = game != null
  const reveals = useSceneReveals()
  const boxRead = useRef(reveals)
  useEffect(() => {
    if (
      tab !== 'boxScore' ||
      !gameLoaded ||
      nonMemberView ||
      props.signedIn !== true
    )
      return
    // Kept, but for a name corrected on a screen pushed over this one.
    if (box != null && boxRead.current === reveals) return
    boxRead.current = reveals
    let live = true
    client
      .boxScore(gameId)
      .then(rows => {
        if (live) setBox(rows)
      })
      .catch(() => {
        if (live) setBox({ batting: [], pitching: [], stats: undefined })
      })
    return () => {
      live = false
    }
  }, [
    box,
    client,
    nonMemberView,
    gameId,
    gameLoaded,
    tab,
    reveals,
    props.signedIn
  ])

  const playbackUrl = playback?.url ?? null
  /**
   * A live video whose first segment is still to come, and is being asked for
   * again: it is getting ready, not unavailable.
   */
  const gettingReady =
    playback != null &&
    playback.url == null &&
    (videoStatus === 'live' || playback.pending === true) &&
    livePlaybackRetryDelay(playbackAsks) != null
  /**
   * This browser cannot play the video, for certain. A live one can be listed
   * before its codec is known, and until it has an address, an unknown codec
   * says nothing of whether it plays here.
   */
  const unsupported =
    !playable &&
    (playingCodecs != null || playbackUrl != null || videoStatus !== 'live')
  /** What stands in the picture's place, while there is none to show. */
  const notice = unsupported
    ? 'unsupported'
    : playback == null
      ? offline || playbackFailedFor === videoId
        ? 'offline'
        : 'gettingReady'
      : gettingReady
        ? 'gettingReady'
        : playbackUrl == null
          ? 'unavailable'
          : undefined

  /**
   * What the playhead should do the next time a source is attached.
   *
   * Refs, not dependencies, and that is the whole point. This lived in the
   * attach effect's dependency array and cost two bugs at once, because
   * re-running the effect calls `attachHls` again and an element handed a
   * fresh manifest goes back to zero:
   *
   * - Tapping a highlight writes `?t=` to the address, which comes back down
   *   as `startAtSec`. The first tap worked only by accident — it took the
   *   link branch below — and every tap after it re-attached the source and
   *   dropped the reader at the start of the game.
   * - The angle switch's own `setResumeAt(undefined)`, at the end of a
   *   successful resume, re-ran the effect and undid the resume it had just
   *   finished.
   *
   * Reading them through refs means the source is attached exactly when the
   * source changes, and nothing else can reach in and restart it.
   */
  /** The grid's ✕ closed it, so its going leaves the resume alone. */
  const closedByX = useRef(false)
  const startAtSecRef = useRef(startAtSec)
  startAtSecRef.current = startAtSec
  const autoPlayRef = useRef(props.autoPlay)
  autoPlayRef.current = props.autoPlay
  // The game's own copy of the row when it has one: the selected entry is a
  // snapshot, and a recording that has finished must not be watched as live.
  const freshStatus = (
    game?.videos.find(item => item.id === video?.id) ?? video
  )?.status
  // Whether the video the player opens on is live, for `autoPlay: 'live'`.
  const playingLive = useRef(false)
  playingLive.current = freshStatus === 'live'
  const placeFor = useRef<{
    video?: VideoSummary
    videoId?: string
    playbackFor?: string
    /** Asks the server, for a video that was live when it was opened. */
    isLive?: () => Promise<boolean>
  }>({})
  placeFor.current = {
    video,
    videoId: video?.id,
    playbackFor,
    isLive:
      video != null && freshStatus === 'live'
        ? async () => await isStillLive(client, gameId, video.id)
        : undefined
  }

  /**
   * What the viewer wants the single player to be doing, and who paused it.
   *
   * The multi-camera view leaves this screen mounted, so the player behind it
   * has to be stood down — a fifth decoder and a fifth buffer on a phone is
   * the difference between four tiles playing and four tiles stuttering. It is
   * **not** done with a bare `pause()`: `attachHls` reads any pause it did not
   * cause as the viewer's, and would then refuse to resume this player after a
   * media error for the rest of the game. So the intent is injected and this
   * screen owns it.
   */
  const viewerWants = useRef(false)
  const playAttached = useRef<(() => void) | null>(null)
  useEffect(() => {
    watchPlayRequest.current = null
    setResumeAt(undefined)
    playAfterAddress.current = false
    openLater.current = null
    viewerWants.current = false
  }, [gameId])
  /**
   * The card plays silent until its own sound square turns it on — or, in a
   * browser, a highlight chosen here or on a player's page, which is heard as
   * the full-screen player it stands in for was.
   */
  const [cardSound, setCardSound] = useState(
    () => props.highlightUntil != null && !highlightOpensFullScreen()
  )
  /**
   * The card is on its way back from the full-screen player, to the moment
   * it left: covered until it lands there.
   */
  const [backFromGrid, setBackFromGrid] = useState(false)
  const suspended = useRef(false)
  suspended.current = standDown
  /**
   * The attached player is loading itself afresh: a pause now is the reset's,
   * not the viewer's, and must not stop what recovers it from playing again.
   */
  const recovering = useRef(false)
  /** `?debug=1`: what the player is doing, drawn over it. */
  const debug = useMemo(() => playerDebug(), [])
  const debugState = useCallback(
    (): string =>
      `recovering ${String(recovering.current)} wants ${String(viewerWants.current)} suspended ${String(suspended.current)}`,
    []
  )
  /**
   * Where the single player had got to, sampled as it plays.
   *
   * Read from the element when the angles open, it was always zero: React runs
   * an effect's cleanup before the next effect's body, so the detach — which
   * resets the element — had already happened by the time anything asked. So
   * the position is kept as it goes, and the last one before the grid opened
   * is the one that comes back.
   */
  const lastTime = useRef(0)
  /** The video `lastTime` was sampled from. */
  const lastTimeFor = useRef<string | undefined>(undefined)
  /** The video whose first attach `autoPlay` has had: a new address for it does not autoplay again. */
  const autoPlayedFor = useRef<string | undefined>(undefined)
  /** The picture's own mapping onto the wall clock, from its stream's dates. */
  const mappingRef = useRef<WallMapping | null>(null)
  /** The server's wall timeline for it, as its board has it. */
  const timelineRef = useRef<{
    videoId: string | undefined
    timeline: WallTimeline | null
  } | null>(null)
  /**
   * The one place a moment waits while its source cannot be sent there yet:
   * a resume, a link, a highlight, or where the viewer moved from them.
   */
  const landing = useRef<Landing | null>(null)
  /** Whether a landing is to play, by what the viewer has done since. */
  const landingPlays = useCallback(
    ({ goal, told }: Landing): boolean =>
      told
        ? (cardRef.current?.parked()?.playing ?? viewerWants.current)
        : goal.playing || playerRef.current?.paused === false,
    []
  )
  /** Starts a landing on a source that had none, one loading afresh. */
  const landAgain = useRef<Landing['take'] | null>(null)
  /** Where the picture is on its way to, until it lands there. */
  const headedTo = (): Resume | null => {
    const waits = landing.current
    // Its address is still being asked for: the resume waits for that.
    if (waits == null && playerRef.current == null) {
      const resume = resumeAtRef.current
      const { videoId: id } = placeFor.current
      if (resume != null) return resume.videoId === id ? resume : null
      // An older link's seconds wait in the address until the attach.
      const linkAt = startAtSecRef.current ?? 0
      return id != null && linkAt > 0 && !startedFromLink.current
        ? { videoId: id, sec: linkAt, playing: autoPlayRef.current !== false }
        : null
    }
    if (waits == null || waits.opens != null) return null
    if (waits.goal.videoId !== placeFor.current.videoId) return null
    return { ...waits.goal, playing: landingPlays(waits) }
  }
  /** The second of the recording that is, as near as can be said yet. */
  const headedSec = (of: VideoSummary, goal: Resume): number => {
    if (goal.wallMs == null) return goal.sec ?? 0
    const by = inlineMapping(of)
    return (
      (by.source === 'start' ? goal.placedSec : undefined) ??
      landingSec(of, by, goal.wallMs) ??
      0
    )
  }
  /**
   * A scrub or a skip made while the picture is still on its way: it goes
   * where the viewer went instead, playing as it was to. False with none on
   * its way.
   */
  const viewerMoved = useCallback(
    (move: ViewerMove): boolean => {
      const waits = landing.current
      if (waits == null) return false
      const { goal } = waits
      const steps = 'stepSec' in move
      // Joining at the live point, there is no moment to step from yet.
      if (steps && waits.opens === 'live') return true
      // A second of the recording steps on the game clock, as the picture
      // would, where the recording's own points place it.
      const by = selectedMapping.current()
      const wallMs =
        steps && move.window != null && by?.source === 'timeline'
          ? (goal.wallMs ?? by.wallAt(goal.sec ?? 0))
          : goal.wallMs
      waits.take(
        {
          ...movedTo(wallMs == null ? goal : { ...goal, wallMs }, move),
          playing: landingPlays(waits)
        },
        steps ? 'seek_by' : 'scrub'
      )
      return true
    },
    [landingPlays]
  )
  /** The wall time it is on its way to, for the card's label and line. */
  const holdWall = useCallback((): number | null => {
    const resume = resumeAtRef.current
    return resume?.videoId === placeFor.current.videoId
      ? (resume?.wallMs ?? null)
      : null
  }, [])
  /** Whether the game's clock is still on its way (`awaitingGameClock`). */
  const awaitingClock = useRef<() => boolean>(() => false)
  awaitingClock.current = () => awaitingGameClock(client, gameId)
  const takeTimeline = useCallback((timeline: WallTimeline | null): void => {
    timelineRef.current = { videoId: placeFor.current.videoId, timeline }
    landing.current?.look()
  }, [])
  /**
   * The picture's best mapping onto the wall clock: the server's wall
   * timeline, then its stream's dates, then its start; a lone recording with
   * no start, its own media time.
   */
  const inlineMapping = (of: VideoSummary): WallMapping => {
    // A recording with no start is on its own media time, whatever dates
    // its stream carries: the full-screen player places it there too.
    if (of.startAt == null) return fromMedia()
    const held = timelineRef.current
    const anchors =
      held?.videoId === of.id ? (held.timeline?.anchors ?? []) : []
    // The server's wall timeline first, as the full-screen player places its
    // tiles: it follows the frames' own wall clocks, and the stream's dates
    // run seconds behind them on a live ingest.
    const player = playerRef.current
    return (
      (anchors.length > 0
        ? fromAnchors(anchors, () =>
            player == null ? null : seekableEndOf(player)
          )
        : null) ??
      mappingRef.current ??
      fromStart(of)
    )
  }

  /** The card's hold on the game clock: the moment it shows, and parking. */
  const cardRef = useRef<CardHandle | null>(null)
  /** The selected angle's mapping, which the card reads as it places a moment. */
  const selectedMapping = useRef<() => WallMapping | null>(() => null)
  selectedMapping.current = () => (video == null ? null : inlineMapping(video))
  const cardMapping = useCallback(
    (): WallMapping | null => selectedMapping.current(),
    []
  )
  /**
   * The game's clock as the card first has it, for where a recorded game
   * opens (`openedFirst`): taken until that has run for the game, and not
   * on each poll after, which would draw the whole page again for nothing.
   */
  const [cardClock, setCardClock] = useState<GameClock | null>(null)
  const openedFirst = useRef<string | null>(null)
  const takeCardClock = useCallback(
    (clock: GameClock | null): void => {
      if (clock == null) return
      // A moment waiting to be placed may be one no camera has.
      landing.current?.look()
      if (openedFirst.current === gameId) return
      setCardClock(clock)
    },
    [gameId]
  )
  /**
   * Zero on the game clock: the game's start, from the game the page holds,
   * so the highlight rows read it without asking the clock's route.
   */
  const startParsed = game?.startAt == null ? NaN : Date.parse(game.startAt)
  const zeroMs = Number.isFinite(startParsed) ? startParsed : null
  /**
   * What the address says for wall time `wallMs` on `of`, at `sec` into it:
   * the signed seconds from the game's start, or, for a recording no clock
   * places (no start) or a game with no start, the seconds into it.
   */
  const momentOf = (
    of: VideoSummary,
    wallMs: number | null | undefined,
    sec: number
  ): { gameAt: number } | { at: number } =>
    of.startAt != null && wallMs != null && zeroMs != null
      ? { gameAt: gameSeconds({ zeroMs }, wallMs) }
      : { at: Math.max(0, Math.round(sec)) }

  /**
   * An older link's seconds into the selected video, once landed there: the
   * address rewritten in place to say the same moment on the game clock.
   * Through a ref, as the attach effect reads everything it does not attach.
   */
  const rewriteLink = useRef<(linkAt: number) => void>(() => undefined)
  rewriteLink.current = linkAt => {
    const linked = placeFor.current.video
    if (linked == null) return
    const moment = momentOf(
      linked,
      inlineMapping(linked).wallAt(linkAt),
      linkAt
    )
    if ('gameAt' in moment) onMoment?.(linked.id, moment)
  }

  useEffect(() => {
    const element = playerNode
    if (element == null) return
    const onTime = (): void => {
      if (!suspended.current && element.currentTime > 0) {
        lastTime.current = element.currentTime
        lastTimeFor.current = placeFor.current.videoId
      }
    }
    const onPlay = (): void => {
      viewerWants.current = true
    }
    const onPause = (): void => {
      if (!suspended.current && !recovering.current) viewerWants.current = false
    }
    element.addEventListener('timeupdate', onTime)
    element.addEventListener('play', onPlay)
    element.addEventListener('pause', onPause)
    return () => {
      element.removeEventListener('timeupdate', onTime)
      element.removeEventListener('play', onPlay)
      element.removeEventListener('pause', onPause)
    }
  }, [playerNode])

  // Uncovered once the picture is at that moment: the resume sets its time
  // and the player draws the frame there a moment later, when it says the
  // seek is done.
  useEffect(() => {
    if (!backFromGrid || resumeAt != null) return
    const element = playerNode
    const uncover = (): void => {
      setBackFromGrid(false)
    }
    // Gone already, or never on its way: nothing to wait for. A browser's
    // player says when its seek is done and over, and the event for it may
    // have come before this listened.
    if (
      element == null ||
      element.readyState < HAVE_METADATA ||
      (element as { seeking?: boolean }).seeking === false
    ) {
      uncover()
      return
    }
    // The phone's player can also land a seek through its progress, with no
    // `seeked`: its next time, with no seek in flight, says so.
    const landed = (): void => {
      if ((element as { seeking?: boolean }).seeking === false) uncover()
    }
    element.addEventListener('seeked', uncover)
    element.addEventListener('timeupdate', landed)
    return () => {
      element.removeEventListener('seeked', uncover)
      element.removeEventListener('timeupdate', landed)
    }
  }, [backFromGrid, resumeAt, playerNode])
  // And never longer than this from the close, whatever the resume does: one
  // that cannot land must not leave the card black.
  useEffect(() => {
    if (!backFromGrid) return
    const timer = setTimeout(() => {
      setBackFromGrid(false)
    }, UNCOVER_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [backFromGrid])

  /**
   * Where the player stood as its screen was covered, read from the element
   * before the source is detached (a layout effect runs before the detach's
   * cleanup): the last time update can be a moment behind, and a play the
   * page started itself is not an intent the viewer stated. A card parked
   * where its angle has no pictures stood at its cursor's moment (`wallMs`),
   * read before it unparks for the covering screen.
   */
  const covered = useRef<
    | {
        sec: number
        wallMs?: number
        placedSec?: number
        playing: boolean
        /** It was still joining a live stream, and joins it on the way back. */
        joining?: boolean
      }
    | undefined
  >(undefined)
  /**
   * The player that has had its source. One mounted out of sight (beneath
   * the top) has played nothing: it keeps the moment it was opened at
   * (`startAtSec`), or was to resume at, rather than standing down at 0.
   */
  const attached = useRef<VideoHandle | null>(null)
  /**
   * The video playing when its player gave up on the address, and whether the
   * viewer was watching it: the new address picks up as it was. A recording
   * resumes at its moment; a live game rejoins at its live point, which the
   * first play gives.
   */
  const gaveUpOn = useRef<{ videoId: string; live: boolean } | null>(null)
  gaveUpOn.current =
    videoId == null ? null : { videoId, live: freshStatus === 'live' }
  const playAfterAddress = useRef(false)
  useLayoutEffect(() => {
    const element = playerNode
    const held =
      onShow || showAngles ? null : (cardRef.current?.parked() ?? null)
    covered.current =
      onShow || showAngles || element == null
        ? undefined
        : {
            sec:
              element.currentTime > 0 ? element.currentTime : lastTime.current,
            ...(held == null ? {} : { wallMs: held.wallMs }),
            playing: held?.playing ?? (viewerWants.current || !element.paused)
          }
    // Still on its way: it stands where it was going.
    const goal = headedTo()
    if (standDown && element != null && goal != null)
      covered.current = { ...goal, sec: goal.sec ?? 0 }
    else if (standDown && element != null && landing.current?.opens === 'live')
      covered.current = {
        sec: 0,
        playing: viewerWants.current || !element.paused,
        joining: true
      }
  }, [playerNode, onShow, showAngles])

  useEffect(() => {
    const element = playerNode
    if (element == null || !standDown || video == null) return
    if (attached.current !== element) return
    // Where it had got to, so the re-attach on the way back picks it up. The
    // source itself is detached below — four tiles on a phone should not be
    // sharing the decoder with a fifth player nobody is looking at.
    // A parked card resumes at its cursor's moment, parked again there.
    const wallMs = covered.current?.wallMs
    const playing = covered.current?.playing ?? viewerWants.current
    if (covered.current?.joining === true) {
      playAfterAddress.current = playing
      element.pause()
      return
    }
    setResumeAt(
      wallMs == null
        ? {
            videoId: video.id,
            sec: covered.current?.sec ?? lastTime.current,
            playing
          }
        : {
            videoId: video.id,
            wallMs,
            placedSec: covered.current?.placedSec,
            playing
          }
    )
    element.pause()
    // Only as it stands down.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNode, standDown])

  useEffect(() => {
    const element = playerNode
    // Nothing attached while the angles are up: the source, its worker and its
    // buffers go with it, and the resume written above brings the position
    // back when it returns.
    if (element == null || playbackUrl == null || standDown) return
    const playOnEntry = watchPlayRequest.current === gameId
    watchPlayRequest.current = null
    if (playOnEntry) viewerWants.current = true
    const playAgain = playAfterAddress.current
    playAfterAddress.current = false
    attached.current = element
    // Only this attachment may answer a refused play. A detached picture
    // must not restart after its metadata or play promise arrives late.
    let current = true
    const play = (): void => {
      if (!current || suspended.current) return
      Promise.resolve(element.play()).catch((error: unknown) => {
        const refused =
          error instanceof Error && error.name === 'NotAllowedError'
        if (refused) playbackOf(element)?.refused()
        if (!refused || !current || element.muted) return
        element.muted = true
        setCardSound(false)
        element.play().catch(() => undefined)
      })
    }
    playAttached.current = play
    mappingRef.current = null
    /** The stream has said it carries no dates, or has been given its time. */
    let datesDone = false
    /** And the server's wall timeline has had its time to arrive. */
    let timelineDone = false
    // The server's wall timeline is waited for first, then the stream's
    // dates, each for as long, from when the source is attached.
    let timelineTimer: ReturnType<typeof setTimeout> | undefined
    let datesTimer: ReturnType<typeof setTimeout> | undefined
    let unlistenMiss = (): void => undefined
    const noDates = (): void => {
      if (datesDone) return
      datesDone = true
      clearTimeout(datesTimer)
      landing.current?.look()
    }
    const unlisten = (): void => {
      clearTimeout(datesTimer)
      clearTimeout(timelineTimer)
      unlistenMiss()
    }
    const listen = (): void => {
      unlisten()
      timelineTimer = setTimeout(() => {
        timelineDone = true
        landing.current?.look()
      }, MAPPING_WAIT_MS)
      datesTimer = setTimeout(noDates, MAPPING_WAIT_MS)
      // A clock that failed is not waited for: the resume looks again.
      unlistenMiss = onGameClockMiss(missedId => {
        if (missedId === gameId) landing.current?.look()
      })
    }
    listen()
    const detach = attachHls(
      element,
      playbackUrl,
      () => {
        const gaveUp = gaveUpOn.current
        // A moment still waiting to land is where the new address goes.
        const waits = landing.current
        const pending = resumeAtRef.current
        if (
          waits != null &&
          pending != null &&
          pending.videoId === gaveUp?.videoId
        )
          setResumeAt({ ...pending, playing: landingPlays(waits) })
        else if (gaveUp?.live === true || waits?.opens != null)
          playAfterAddress.current = viewerWants.current
        // Only once it has played: before that, a link's moment or a resume
        // still pending is where the new address goes, not the start.
        else if (gaveUp != null && lastTimeFor.current === gaveUp.videoId) {
          setResumeAt({
            videoId: gaveUp.videoId,
            sec: lastTime.current,
            playing: viewerWants.current
          })
        }
        setAddressAttempt(attempt => attempt + 1)
      },
      {
        wantsToPlay: () => !suspended.current && viewerWants.current,
        onRecovery: now => {
          if (current) recovering.current = now
        },
        onWallMapping: mapping => {
          mappingRef.current = mapping
          if (mapping == null) noDates()
          else landing.current?.look()
        },
        isLive: placeFor.current.isLive,
        codecs: codecsRef.current,
        startAtLiveEdge:
          !(resumeAtRef.current?.videoId === placeFor.current.videoId) &&
          !(startAtSecRef.current != null && startAtSecRef.current > 0)
      }
    )

    const resume = resumeAtRef.current
    const { videoId, playbackFor: forId } = placeFor.current
    const waited = pendingSince.current
    if (waited != null && waited.videoId === videoId) {
      playbackOf(element)?.pending(Date.now() - waited.at)
      pendingSince.current = undefined
    }

    const stop = (): void => {
      unlisten()
      landing.current = null
    }
    const stand = (): void => {
      stop()
      current = false
      recovering.current = false
      if (playAttached.current === play) playAttached.current = null
      landAgain.current = null
      detach()
    }

    /**
     * Its resume is done with: not one for another angle chosen since, nor
     * one kept for the return to a tab already on its way out.
     */
    const resumed = (): void => {
      if (tabNow.current !== 'watch') return
      setResumeAt(now => (now?.videoId === videoId ? undefined : now))
    }

    /**
     * Lands the picture at `first`, once the source can say where that is.
     * A scrub or a skip made while it waits is where it goes instead, playing
     * as it was to: a seek made before the source is in can be dropped, and
     * the player has no moment of its own to step from yet.
     */
    let unwait = (): void => undefined
    const waitToLand = (
      placed: VideoSummary,
      first: Resume,
      why: SeekKind = 'restore',
      soughtAt?: number
    ): void => {
      let goal = first
      let kind = why
      /** Where a seek already made has it, unless the viewer moved since. */
      let sought = soughtAt
      // A wall time: where it falls in this source is known once the source
      // says how it maps onto the wall clock — as `inlineMapping`, the
      // server's wall timeline, or that it has none, then its stream's
      // dates, then its start — and it is sought only once the footage
      // there can be sought to. The angle it came from was placed by its
      // timeline, and a live stream's dates run seconds behind its frames:
      // landing by them put a switch 4.5 s before the moment.
      const events = [
        'loadedmetadata',
        'progress',
        'durationchange',
        'timeupdate'
      ] as const
      const mapping = (): WallMapping | null => {
        const end = (): number | null => seekableEndOf(element)
        // As `inlineMapping`: no start, its own media time.
        if (placed.startAt == null) return fromMedia(end)
        const held = timelineRef.current
        const anchors =
          held?.videoId === placed.id ? (held.timeline?.anchors ?? []) : []
        if (anchors.length > 0) return fromAnchors(anchors, end)
        // A timeline that has answered with no anchors is not waited for.
        const answered = held?.videoId === placed.id && held.timeline != null
        if (!timelineDone && !answered) return null
        if (mappingRef.current != null) return mappingRef.current
        if (!datesDone) return null
        return fromStart(placed, end)
      }
      // Its metadata is in once it says so, whatever `readyState` reads.
      let metadata = element.readyState >= HAVE_METADATA
      const finish = (): void => {
        unwait()
        stop()
        setResumeAt(undefined)
      }
      const land = (): void => {
        // Nor under a tab that is leaving: the return lands it.
        if (!metadata || tabNow.current !== 'watch') return
        const { wallMs } = goal
        const plays = landingPlays(waits)
        let target = goal.sec ?? 0
        if (wallMs != null) {
          const by = mapping()
          if (by == null) return
          // Only the game's clock knows a moment with no pictures, so one
          // still on its way is waited for, as long as the timeline is.
          if (!timelineDone && awaitingClock.current()) return
          // The angle has no pictures at that moment: the card parks under
          // its notice, its clock running on, and hands back at the next.
          if (cardRef.current?.parkAt(wallMs, plays) === true) {
            finish()
            return
          }
          target =
            (by.source === 'start' ? goal.placedSec : undefined) ??
            landingSec(placed, by, wallMs, placed.status === 'live') ??
            resumeSecondsAt(placed, wallMs, element.duration)
        }
        // A recording ends where its file does, whatever its row says: a
        // moment past that lands on its last picture, rather than waiting
        // for footage that is never coming with the picture held still.
        if (
          placed.status !== 'live' &&
          Number.isFinite(element.duration) &&
          target > element.duration
        ) {
          target = element.duration
        }
        const seekable = seekableEndOf(element)
        if (seekable != null && target > seekable + SEEKABLE_SLACK_SEC) return
        finish()
        // As the viewer's own seek, so nothing that joins a live stream at
        // its edge takes it back; reported as what it is. A picture playing
        // on from there already is left to: again would replay it.
        if (sought == null || Math.abs(target - sought) > SOUGHT_SLACK_SEC)
          seekTo(element, target, kind)
        if (plays) play()
      }
      const loaded = (): void => {
        metadata = true
        if (sought != null) seekTo(element, sought, kind)
        land()
      }
      // Loading afresh, it can be sent nowhere until it is in again.
      const emptied = (): void => {
        metadata = false
      }
      const waits: Landing = {
        goal: first,
        told: false,
        look: land,
        take: (next, as, from) => {
          // Drawn for a new wish or a step; a drag's moves, four a second,
          // are drawn by the card itself, which reads `holdWall`.
          const drawn = as !== 'scrub' || resumeAtRef.current == null
          goal = next
          waits.goal = next
          kind = as
          sought = from
          // An address that fails over before it lands goes there too.
          if (drawn) setResumeAt(next)
          else resumeAtRef.current = next
          land()
        },
        drop: finish
      }
      landing.current = waits
      for (const name of events) element.addEventListener(name, land)
      element.addEventListener('loadedmetadata', loaded)
      element.addEventListener('emptied', emptied)
      element.addEventListener('reopened', emptied)
      unwait = () => {
        for (const name of events) element.removeEventListener(name, land)
        element.removeEventListener('loadedmetadata', loaded)
        element.removeEventListener('emptied', emptied)
        element.removeEventListener('reopened', emptied)
      }
      land()
    }
    /**
     * For a source on its way to `first` once its metadata is in, `cancel`
     * calling that off: a move or a highlight before then goes there instead.
     */
    const movable = (
      first: Resume,
      cancel: () => void,
      opens?: Landing['opens']
    ): void => {
      const placed = placeFor.current.video
      if (placed == null) return
      const leave = (): void => {
        cancel()
        startedFromLink.current = true
      }
      landing.current = {
        goal: first,
        opens,
        told: false,
        look: () => undefined,
        take: (next, kind, sought) => {
          leave()
          setResumeAt(next)
          waitToLand(placed, next, kind, sought)
        },
        drop: () => {
          leave()
          stop()
          setResumeAt(undefined)
        }
      }
    }

    landAgain.current = (next, kind, sought) => {
      const placed = placeFor.current.video
      if (placed == null) return
      listen()
      setResumeAt(next)
      waitToLand(placed, next, kind, sought)
    }

    // Picking up where the other angle was, once the new source is attached.
    if (resume != null && resume.videoId === videoId && forId === videoId) {
      const placed = placeFor.current.video
      if (resume.wallMs != null && placed != null) {
        waitToLand(placed, {
          ...resume,
          playing: resume.playing || playOnEntry
        })
        return () => {
          unwait()
          stand()
        }
      }
      const apply = (): void => {
        stop()
        markSeek(element, 'restore')
        element.currentTime =
          resume.sec ?? resumeSecondsAt(placed, resume.wallMs, element.duration)
        if (resume.playing || playOnEntry) play()
        resumed()
      }
      if (element.readyState >= HAVE_METADATA) apply()
      else {
        element.addEventListener('loadedmetadata', apply, { once: true })
        movable({ ...resume, playing: resume.playing || playOnEntry }, () => {
          element.removeEventListener('loadedmetadata', apply)
        })
      }
      return () => {
        element.removeEventListener('loadedmetadata', apply)
        unwait()
        stand()
      }
    }

    // A link to a moment: start there, and start playing, because that is
    // what the person who sent the link meant by sending it. An explicit
    // paused return from another page keeps that intent instead.
    const linkAt = startAtSecRef.current
    if (linkAt != null && linkAt > 0 && !startedFromLink.current) {
      // Started once it has run: a source swapped before its metadata (an
      // address failing over) waits again for the next one's.
      const jump = (): void => {
        stop()
        startedFromLink.current = true
        element.currentTime = linkAt
        if (playOnEntry || autoPlayRef.current !== false) play()
        // An older link's seconds into the video, placed: the address says
        // the same moment on the game clock from here on.
        rewriteLink.current(linkAt)
        resumed()
      }
      if (element.readyState >= HAVE_METADATA) jump()
      else {
        element.addEventListener('loadedmetadata', jump, { once: true })
        movable(
          {
            videoId: videoId ?? '',
            sec: linkAt,
            playing: playOnEntry || autoPlayRef.current !== false
          },
          () => {
            element.removeEventListener('loadedmetadata', jump)
          }
        )
      }
      return () => {
        element.removeEventListener('loadedmetadata', jump)
        unwait()
        stand()
      }
    }

    // A live game reached by its Videos address plays as it would from a tap
    // on Videos: a viewer following a link to a game in progress came to
    // watch it, and a still first picture looks like a broken stream.
    // The first attach of a video only: a new address for it (the player gave
    // up) plays as the viewer had it, `playAgain`, paused or not.
    const firstAttach = autoPlayedFor.current !== placeFor.current.videoId
    autoPlayedFor.current = placeFor.current.videoId
    const asked =
      firstAttach &&
      (autoPlayRef.current === true ||
        (autoPlayRef.current === 'live' && playingLive.current))
    const plays = playOnEntry || playAgain || asked
    // Silent unless a highlight brought it here, which every browser lets
    // start on its own; heard, it falls back to silent if refused. If it
    // will not start at all, a tap opens the player, and saying so would
    // be noise.
    const start = (): void => {
      stop()
      if (plays) play()
      resumed()
    }
    if (element.readyState >= HAVE_METADATA) stop()
    else {
      movable(
        { videoId: videoId ?? '', sec: 0, playing: plays },
        () => {
          element.removeEventListener('loadedmetadata', start)
        },
        playingLive.current ? 'live' : 'start'
      )
      element.addEventListener('loadedmetadata', start, { once: true })
    }
    if (plays) play()
    return () => {
      element.removeEventListener('loadedmetadata', start)
      unwait()
      stand()
    }
  }, [playbackUrl, playerNode, standDown, gameId])

  /**
   * The other recording, from the same moment, still playing.
   *
   * Not a copy of `currentTime`: the two recordings do not have to have
   * started at the same instant, so the position is converted through wall
   * clock. The restore waits for `loadedmetadata` because a seek issued
   * before the manifest has loaded is silently ignored by some browsers.
   */
  const switchAngle = (next: VideoSummary): void => {
    const player = playerRef.current
    const current = video
    // The viewer has chosen another camera: a highlight still waiting to open
    // is not for it, nor for its own camera once they come back to it.
    if (next.id !== current?.id) {
      openLater.current = null
      if (props.highlightUntil != null) onAngles?.({ highlightUntil: null })
    }
    const goal = headedTo()
    if (
      current == null ||
      next.id === current.id ||
      (player == null && goal == null)
    ) {
      setVideo(next)
      // Public previews have no player, but their selected camera still belongs
      // in the address so sign-in can return to it.
      if (next.id !== current?.id) onMoment?.(next.id, { at: 0 })
      return
    }
    // Still joining a live stream, it has no moment to take along.
    if (player != null && landing.current?.opens === 'live') {
      setResumeAt(undefined)
      playAfterAddress.current = viewerWants.current || !player.paused
      setVideo(next)
      onMoment?.(next.id, { at: 0 })
      return
    }
    // Worked out before the swap, and handed to the effect that attaches the
    // new source. Listening for `loadedmetadata` here does not work: changing
    // the video re-runs `attachHls`, which resets the element *after* the
    // listener has fired, so the seek was being undone a moment later.
    // As a wall time, from this source's own mapping: where it falls in the
    // next one is known only once that one is attached. A recording with no
    // start, on either side, copies the position instead.
    const fromMapping = inlineMapping(current)
    // A picture still on its way is at the moment it is going to, not at the
    // opening frame it has.
    const at =
      goal == null ? (player?.currentTime ?? 0) : headedSec(current, goal)
    const sec = sameMoment(current, next, at, { from: fromMapping })
    // A parked card's moment is its cursor's, not the paused picture's.
    const held =
      goal == null
        ? (cardRef.current?.parked() ?? null)
        : goal.wallMs == null
          ? null
          : { wallMs: goal.wallMs, playing: goal.playing }
    const playing = held?.playing ?? goal?.playing ?? player?.paused === false
    const wallMs =
      current.startAt == null || next.startAt == null
        ? null
        : (held?.wallMs ?? switchTarget(current, fromMapping, at))
    // `sec` is the paused picture's moment. A parked card opens the next
    // source at its cursor's instead, which `cardOpenSec` places from `wallMs`.
    setResumeAt(
      wallMs == null
        ? { videoId: next.id, sec, openSec: sec, playing }
        : held == null
          ? { videoId: next.id, wallMs, openSec: sec, playing }
          : { videoId: next.id, wallMs, playing }
    )
    // Taken along: the link's own seconds are not this angle's.
    if (player == null) startedFromLink.current = true
    setVideo(next)
    // The address names the angle, so it has to follow the angle. Without
    // this it went on naming the one you switched away from, and copying the
    // link mid-game handed somebody a different camera.
    onMoment?.(next.id, momentOf(next, wallMs, sec))
  }

  /**
   * The full-screen player, with this picture alone, at `sec` into it: the
   * videos page's picture has no controls of its own, and a tap on it is
   * what watching it means.
   */
  const openPlayer = (
    sec: number,
    untilSec?: number,
    wall: { wallMs?: number; untilWallMs?: number } = {}
  ): void => {
    if (video == null) return
    // Its wall times as given (a highlight's own), else the card's moment
    // (its cursor's while parked), else by its own mapping, which knows
    // where a stream's gaps and discontinuities are, as its start time does
    // not. The full screen opens on that moment of the game clock.
    const mapping = inlineMapping(video)
    const wallMs =
      wall.wallMs ??
      headedTo()?.wallMs ??
      cardRef.current?.parked()?.wallMs ??
      mapping.wallAt(sec)
    onAngles?.({
      angles: [video.id],
      audio: video.id,
      zoom: null,
      at: null,
      gameAt: null,
      from: {
        videoId: video.id,
        sec,
        wallMs,
        ...(untilSec == null
          ? {}
          : {
              untilSec,
              untilWallMs: wall.untilWallMs ?? mapping.wallAt(untilSec)
            })
      },
      highlightUntil: null
    })
  }

  /**
   * A highlight chosen in the app before its video's address had come: the
   * full-screen player opens on it once that has.
   */
  const openLater = useRef<Highlight | null>(null)

  /**
   * Where a play begins and ends in the selected angle, through the angle's
   * mapping where it follows the recording's own wall clocks (its timeline or
   * its stream's dates); where it has only its start, the server's placement
   * of the play in it, which its anchors made.
   */
  const secondsOf = (
    highlight: Highlight
  ): { startSec: number; endSec?: number } => {
    const mapping = video == null ? null : inlineMapping(video)
    const placedBy = (at: number | undefined, fallback: number): number =>
      at == null ||
      mapping == null ||
      mapping.source === 'start' ||
      mapping.source === 'media'
        ? fallback
        : (mapping.secAt(at) ?? fallback)
    return {
      startSec: placedBy(highlight.startWallMs, highlight.startOffsetSec),
      endSec:
        highlight.endOffsetSec == null
          ? undefined
          : placedBy(highlight.endWallMs, highlight.endOffsetSec)
    }
  }

  const jumpTo = (highlight: Highlight): void => {
    if (props.signedIn === null) return
    if (nonMemberView || !props.signedIn) {
      setMembershipWarning('videos')
      return
    }
    setActiveEventId(highlight.eventId)
    setChosen(highlight)
    openLater.current = null
    // The play's own moment, the same on every angle.
    const wallMs = highlight.startWallMs
    const { startSec, endSec } = secondsOf(highlight)
    // The address follows, so the moment somebody is looking at is the moment
    // they can send to somebody else.
    if (video != null) onMoment?.(video.id, momentOf(video, wallMs, startSec))
    // The picture goes there too: in the app so it is there on the way back,
    // in a browser because that is where it is watched. Where the angle has
    // no pictures of the play, the card parks there under its notice.
    // Before the stream has said how long it is, it waits there as any other
    // move does, the seek made now being one that can be dropped.
    const player = playerRef.current
    const loading = player != null && player.readyState < HAVE_METADATA
    const waits = loading ? landing.current : null
    const take = waits?.take ?? (loading ? landAgain.current : null)
    // Where the viewer wants to be now, whatever the page was still landing.
    if (take == null) landing.current?.drop()
    const parks =
      take == null &&
      wallMs != null &&
      cardRef.current?.parkAt(wallMs, true) === true
    if (player != null && !parks) seekTo(player, startSec)
    if (video != null && (take != null || player == null)) {
      const there: Resume = {
        videoId: video.id,
        ...(wallMs == null || video.startAt == null
          ? { sec: startSec }
          : { wallMs, placedSec: highlight.startOffsetSec }),
        playing:
          !highlightOpensFullScreen() ||
          (waits != null
            ? landingPlays(waits)
            : player != null
              ? !player.paused
              : (headedTo()?.playing ?? autoPlayRef.current === true))
      }
      if (take != null) take(there, 'other', startSec)
      else {
        // Its address is still on its way: it opens there.
        startedFromLink.current = true
        setResumeAt(there)
      }
    }
    // Only when it can play here at all, as the picture's own tap: otherwise
    // the player opens on a picture that can only say it cannot.
    if (unsupported) return
    // Its address on its way, it is heard, or opens, as it would be later.
    if (playback?.url == null) {
      if (highlightOpensFullScreen()) openLater.current = highlight
      else setCardSound(true)
      return
    }
    // In the app, watched in the full-screen player from the play on, which
    // closes at the highlight's end. In a browser, in the picture, where it is.
    if (highlightOpensFullScreen()) {
      openPlayer(startSec, endSec, {
        wallMs,
        untilWallMs: highlight.endWallMs
      })
      return
    }
    // The viewer has chosen where to be: a re-attach later (an address
    // failing over) is not to send them back to a link's moment, this
    // highlight's included, once they have watched on.
    startedFromLink.current = true
    // Heard, as the full-screen player would have been: the sound goes on
    // inside the tap, the one moment a browser lets it start.
    setCardSound(true)
    if (player == null) return
    player.muted = false
    // Parked, the picture waits under the notice for the angle's next one.
    if (parks) return
    player.play().catch(() => undefined)
    viewerWants.current = true
    if (landing.current != null) landing.current.told = true
  }

  // A mounted row keeps the handler it was drawn with, and this one reads what
  // the page is showing.
  const latestJump = useRef(jumpTo)
  latestJump.current = jumpTo
  const jump = useCallback((highlight: Highlight) => {
    latestJump.current(highlight)
  }, [])
  const highlightExtraData = useMemo(
    () => ({ activeEventId, signedIn: props.signedIn, zeroMs }),
    [activeEventId, props.signedIn, zeroMs]
  )
  const renderHighlight = useCallback(
    (highlight: Highlight) => (
      <HighlightRow
        highlight={highlight}
        zeroMs={zeroMs}
        active={highlight.eventId === activeEventId}
        disabled={props.signedIn === null}
        onJump={jump}
      />
    ),
    [activeEventId, jump, props.signedIn, zeroMs]
  )

  // A highlight chosen on another page opens here straight into the player in
  // the app, once its video can play: the same open as one chosen in the
  // list. (In a browser the picture plays it from the moment, and it is dropped.)
  // Its end is in the seconds of the video it was chosen on, which is the
  // address's video as the page opened: another camera chosen before it can
  // play is another recording, and the highlight is not opened on it (and is
  // dropped, in `switchAngle`). A video the page itself paints first, from a
  // copy of the game that does not list it yet, only waits.
  const highlightUntil = props.highlightUntil
  const highlightVideo = useRef<string | undefined>(undefined)
  // And its moment, as the page opened: the address's older `t=` is
  // rewritten to the game clock once the picture has landed there.
  const highlightAt = useRef<number | undefined>(undefined)
  if (highlightUntil == null) {
    highlightVideo.current = undefined
    highlightAt.current = undefined
  } else {
    highlightVideo.current ??= initialVideoId
    highlightAt.current ??= startAtSec
  }
  // One waiting for its address is not for a viewer who has moved on: to
  // another tab, the angles or a page over this one.
  useEffect(() => {
    if (standDown || picking || tab !== 'watch') openLater.current = null
  }, [standDown, picking, tab])
  useEffect(() => {
    if (video == null || standDown || playback?.url == null) return
    // One chosen in the list since, while this address was on its way.
    const tapped = openLater.current
    openLater.current = null
    if (tapped != null && playable) {
      const { startSec, endSec } = secondsOf(tapped)
      openPlayer(startSec, endSec, {
        wallMs: tapped.startWallMs,
        untilWallMs: tapped.endWallMs
      })
      return
    }
    if (highlightUntil == null || !playable) return
    if (video.id !== highlightVideo.current) return
    // The web plays it in the picture, which the page already opens at the
    // highlight and plays: there is no full screen to open, only the frame
    // to take it off — once its video is here, as the app's open is, and not
    // while the shell is still putting this page in the history, which an
    // update in place then would overwrite.
    if (!highlightOpensFullScreen()) {
      onAngles?.({ highlightUntil: null })
      return
    }
    // The viewer has left Videos: it is not opened over another tab.
    if (tabNow.current !== 'watch') {
      onAngles?.({ highlightUntil: null })
      return
    }
    // At the highlight's own wall times where the page it was chosen on
    // gave them: a recording's start alone places it late after an outage.
    openPlayer(highlightAt.current ?? 0, highlightUntil, {
      wallMs: props.startAtWallMs,
      untilWallMs: props.highlightUntilWallMs
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightUntil, video?.id, playback?.url, playable, standDown])

  // The chosen play's full account clears itself a minute and a half after the
  // moment it seeks to — measured in **played** time, not wall clock. A timer
  // would run down while the video is paused and the description would be gone
  // by the time anybody looked back at it.
  useEffect(() => {
    const player = playerRef.current
    if (player == null || chosen == null) return
    const onTime = (): void => {
      const since = player.currentTime - chosen.startOffsetSec
      if (since < 0 || since > DESCRIPTION_SECONDS) setChosen(undefined)
    }
    player.addEventListener('timeupdate', onTime)
    return () => {
      player.removeEventListener('timeupdate', onTime)
    }
  }, [chosen])

  // The game's sponsorship, for the card and the grid of angles alike: the
  // game's league's, signed in, kept up to date while any angle is live.
  const { sponsors } = useGameSponsors(
    client,
    props.signedIn === true ? gameId : null,
    video?.status === 'live' ||
      game?.videos.some(each => each.status === 'live') === true
  )

  /**
   * The address's moment, read once as the page opens on a game: `gt=` on
   * the game clock lands the picture there by its wall time, as an angle
   * switch does, parking where the angle has no pictures. An older `t=`
   * beside `video=` is the link branch's seconds into the video (rewritten
   * there once landed); beside `angles=` the grid's, rewritten below.
   */
  const linkRead = useRef<string | null>(null)
  useEffect(() => {
    if (linkRead.current === gameId || game == null || video == null) return
    linkRead.current = gameId
    if (gameAt == null || zeroMs == null || video.startAt == null) return
    if ((angles?.length ?? 0) > 0) return
    startedFromLink.current = true
    setResumeAt({
      videoId: video.id,
      wallMs: zeroMs + gameAt * 1000,
      playing: autoPlay !== false
    })
    // Only as the page opens on the game.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, game != null, video?.id, zeroMs])
  // An older grid link's seconds into the take its angles covered, placed on
  // the game clock and the address rewritten to say it there, in place.
  const takeRewritten = useRef<string | null>(null)
  useEffect(() => {
    if (
      takeRewritten.current === gameId ||
      game == null ||
      zeroMs == null ||
      !showAngles ||
      gameAt != null ||
      from != null ||
      startAtSec == null ||
      startAtSec <= 0
    )
      return
    const take = windowOf(
      placedAlone(
        (angles ?? [])
          .map(id => game.videos.find(one => one.id === id))
          .filter((one): one is VideoSummary => one != null)
      )
    )
    if (take == null) return
    takeRewritten.current = gameId
    onAngles?.({
      gameAt: gameSeconds({ zeroMs }, take.fromMs + startAtSec * 1000),
      at: null
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, game, zeroMs, showAngles, gameAt, from, startAtSec])
  /**
   * A recorded game opened with no moment of its own opens at its earliest
   * picture (`firstPictureMs`), even before the game's start, on the angle
   * that has it: by its wall time, the angle switch's own path.
   */
  useEffect(() => {
    if (cardClock == null || game == null || video == null) return
    if (openedFirst.current === gameId) return
    openedFirst.current = gameId
    const firstMs = cardClock.firstPictureMs
    if (cardClock.live || firstMs == null) return
    if (
      initialVideoId != null ||
      gameAt != null ||
      (startAtSec ?? 0) > 0 ||
      props.highlightUntil != null ||
      resumeAtRef.current != null ||
      startedFromLink.current
    )
      return
    const first = cardClock.angles.find(
      angle =>
        !angle.unplaceable &&
        angle.spans.length > 0 &&
        angle.spans[0][0] === firstMs
    )
    if (first == null || first.videoId === video.id) return
    const next = game.videos.find(one => one.id === first.videoId)
    const player = playerRef.current
    // Only the opening: a picture the viewer has watched on stays.
    if (next == null || (player != null && player.currentTime > 1)) return
    setResumeAt({
      videoId: next.id,
      wallMs: firstMs,
      playing:
        viewerWants.current ||
        (player != null && !player.paused) ||
        autoPlay === true
    })
    setVideo(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardClock, gameId, game != null, video?.id])

  if (error != null) {
    // A heading and a reason, not a full stop on its own. A deep link to a
    // game that has gone is the commonest way to land here, and `Not found.`
    // centred in an empty screen reads as the app having broken rather than
    // as an answer. The chevron in the header is the way out, so there is no
    // button here to duplicate it.
    return (
      <View style={styles.centre}>
        <Text style={styles.messageHeading}>{error}</Text>
        <Text style={styles.message}>{lstrings.common_not_found_detail}</Text>
      </View>
    )
  }
  if (game == null) {
    return (
      <View style={styles.centre}>
        <ActivityIndicator color={theme.primaryTextColor} />
      </View>
    )
  }

  const pickerNames = angleNames(game.videos)
  /**
   * A side's name and mark answer a press, where there is a page behind them.
   *
   * `undefined` rather than a handler that does nothing, so the card can tell
   * a name that opens something from one that is only a name.
   */
  const openSide = (teamId: string): (() => void) | undefined => {
    const team = openableTeams.get(teamId)
    if (team == null || onOpenTeam == null) return undefined
    return () => {
      onOpenTeam(team)
    }
  }
  const teamOf = (side: Side): string =>
    side === 'home' ? game.homeTeamId : game.awayTeamId
  // Straight to the one team a coach coaches; a coach of both
  // picks one.
  const openCoach = (): void => {
    const [only, other] = heroCoachSides(game)
    if (other == null) props.onCoachGame?.(teamOf(only))
    else setChoosingCoach(true)
  }
  const heroActions = gameActions({
    game,
    now: clockNow,
    onRecordGame: recording.open,
    onDjGame: props.onDjGame,
    onCoachGame: props.onCoachGame == null ? undefined : openCoach
  })
  const actionColor = (id: (typeof heroActions)[number]['id']): string =>
    id === 'score'
      ? theme.scoreActionColor
      : id === 'record'
        ? theme.liveColor
        : id === 'dj'
          ? theme.djActionColor
          : theme.pillActiveBackground

  /**
   * Leaving the video unmounts it, so where it had got to is written down
   * here and picked up by the attach that follows the remount. Without this
   * you came back to the start of the game, which is a poor reward for having
   * looked at the box score.
   */
  const leaveVideos = (): void => {
    const player = playerRef.current
    if (player == null || video == null) return
    // Still joining a live stream, it joins it on the return, playing as it
    // was to: a browser's Back asks for no play of its own.
    if (landing.current?.opens === 'live') {
      playAfterAddress.current = viewerWants.current || !player.paused
      setResumeAt(undefined)
      return
    }
    // One still on its way goes on there after the return. A parked card's
    // moment is its cursor's, not the paused picture's: the return parks it
    // there again.
    const held = cardRef.current?.parked() ?? null
    setResumeAt(
      headedTo() ??
        (held == null
          ? {
              videoId: video.id,
              sec: player.currentTime,
              playing: !player.paused
            }
          : { videoId: video.id, wallMs: held.wallMs, playing: held.playing })
    )
  }

  /**
   * The picture goes on by itself where the tab comes back to the outgoing
   * one's still-mounted player: nothing attaches to take the resume.
   */
  const goOn = (): void => {
    playAfterAddress.current = false
    if (landing.current == null) setResumeAt(undefined)
    else landing.current.look()
  }

  // Back and Forward change the tab with no press: the same is kept.
  followTab.current = next => {
    const was = tabNow.current
    if (was === next) return
    tabNow.current = next
    if (was === 'watch') leaveVideos()
    else if (next === 'watch' && playAttached.current != null) goOn()
  }

  const selectSection = (next: Tab): void => {
    watchPlayRequest.current = next === 'watch' ? gameId : null
    const player = playerRef.current
    tabNow.current = next
    if (next === 'watch') {
      setResumeAt(resume =>
        resume == null ? resume : { ...resume, playing: true }
      )
      // A quick return can reuse the outgoing tab's still-mounted player.
      // It needs the new intent even when no attachment effect runs.
      if (player != null && playAttached.current != null) {
        watchPlayRequest.current = null
        viewerWants.current = true
        playAttached.current()
        goOn()
      }
    }
    if (next !== 'watch') leaveVideos()
    explicitSelection.current = true
    fallbackTab.current = null
    selectTab(next)
    setTab(next)
    onTab?.(next)
  }

  const actionShellHeight = theme.rem(1.5)
  // A button is a quarter of the row inside its inset, the share each of the
  // full set of four takes, so it is the same size whatever its person may
  // do. Where four in a row cannot hold the longest label and its
  // half-height padding, as at 320 points, the buttons go two to a row at
  // half the row: the web cannot shrink a label to fit.
  const actionGap = theme.rem(theme.spaceSmRem)
  const actionsInside =
    heroRowWidth == null
      ? undefined
      : heroRowWidth - 2 * theme.rem(theme.cardContentInsetRem)
  const twoRows =
    actionsInside != null && actionsInside < 4 * theme.rem(4.5) + 3 * actionGap
  // Two to a row: half the row, less half the gap between.
  const slot = twoRows ? { flexBasis: '40%' as const } : null
  /**
   * The hero's actions: a group centred like the Live / Replay button under
   * them, each line of it too: a button grows to its share and no further.
   * Until the row is measured that share is unknown, so the row waits unseen
   * rather than draw a button of another size first.
   */
  const actionButtons =
    heroActions.length === 0 ? undefined : (
      <View
        testID="game-hero-actions"
        style={[
          styles.heroActions,
          twoRows ? { flexWrap: 'wrap', rowGap: theme.rem(0.25) } : null,
          {
            justifyContent: 'center',
            opacity: actionsInside == null ? 0 : 1
          }
        ]}
        onLayout={event => {
          setHeroRowWidth(event.nativeEvent.layout.width)
        }}
      >
        {heroActions.map(action => (
          <Pressable
            key={action.id}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            disabled={action.id === 'record' && recording.busy === true}
            accessibilityState={{
              disabled: action.id === 'record' && recording.busy === true
            }}
            style={[
              styles.heroAction,
              slot,
              actionsInside != null
                ? {
                    maxWidth: twoRows
                      ? (actionsInside - actionGap) / 2
                      : (actionsInside - 3 * actionGap) / 4
                  }
                : null
            ]}
            onPress={() => {
              if (action.id === 'score') {
                const player = playerRef.current
                const goal = headedTo()
                props.onScoreGame?.(
                  player != null && video != null
                    ? {
                        videoId: video.id,
                        at:
                          goal == null
                            ? player.currentTime
                            : headedSec(video, goal),
                        autoPlay: goal?.playing ?? !player.paused
                      }
                    : undefined
                )
                return
              }
              if (action.id === 'dj') {
                props.onDjGame?.()
                return
              }
              if (action.id === 'record') {
                recording.open?.()
                return
              }
              openCoach()
            }}
          >
            {({ pressed }) => (
              <View
                style={[
                  styles.heroActionShell,
                  {
                    height: actionShellHeight,
                    borderRadius: actionShellHeight / 2,
                    paddingHorizontal: actionShellHeight / 2,
                    backgroundColor: actionColor(action.id),
                    opacity: pressed ? 0.85 : 1
                  }
                ]}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.75}
                  style={{
                    color: theme.buttonTextColor,
                    fontFamily: theme.semiBoldTextFont,
                    fontSize: theme.rem(0.875),
                    fontWeight: '600'
                  }}
                >
                  {action.label}
                </Text>
              </View>
            )}
          </Pressable>
        ))}
      </View>
    )

  // Live / Replay, for every viewer once something TeamStation scored is
  // stored. A member's tap opens it; anybody else's opens the membership
  // sheet, and the replay itself still refuses them by link.
  const openReplay = (): void => {
    if (props.signedIn === null) return
    if (nonMemberView || !props.signedIn) {
      setMembershipWarning('replay')
      return
    }
    props.onReplay?.()
  }
  const replay = props.onReplay == null ? null : heroReplay(game)
  const replayButton: HeroReplayButtonProps | null =
    replay == null
      ? null
      : {
          kind: replay.kind,
          label: replay.label,
          onPress: openReplay,
          disabled: props.signedIn === null,
          // On the web the game's video plays under the card on Videos, and
          // any movement over it costs Chrome the picture (`LivePill`).
          still: Platform.OS === 'web' && tab === 'watch'
        }

  const heroCard =
    game.eventKind === 'event' ? (
      <Card testID="event-hero" style={styles.eventHero}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
          <Text
            accessibilityRole="header"
            style={[styles.eventTitle, { flex: 1 }]}
          >
            {eventName(game)}
          </Text>
          {canManageSchedule && props.onSettings != null && (
            <SettingsGear label="Event settings" onPress={props.onSettings} />
          )}
        </View>
        <Text style={styles.eventHeaderTitle}>{game.homeTeamName}</Text>
        {game.startAt != null &&
          eventHeroLines(
            game.startAt,
            game.endAt,
            game.arrivalTimeDelta,
            localTimezone
          ).map((line, index) => (
            <Text
              key={index}
              testID={index === 0 ? 'event-hero-date' : 'event-hero-time'}
              style={styles.eventTiming}
            >
              {line}
            </Text>
          ))}
        {game.status === 'cancelled' && (
          <Text style={styles.eventHeaderTitle}>Canceled</Text>
        )}
      </Card>
    ) : (
      <GameHeroCard
        testID="event-hero"
        onSettings={canManageSchedule ? props.onSettings : undefined}
        awayTeamId={game.awayTeamId}
        homeTeamId={game.homeTeamId}
        awayName={game.awayTeamName}
        homeName={game.homeTeamName}
        awayScore={game.awayScore}
        homeScore={game.homeScore}
        status={game.status === 'scheduled' ? '' : gameStatusLine(game)}
        live={game.isGameLive === true}
        // The hero's Live button stands in for the inline label. A game the
        // server calls live that gets no button (a scheduled game with
        // scoring events, one only an importer followed) keeps the label.
        // Held sideways on Videos the button moves to the pill strip, but
        // there is no hero there to label.
        liveLabel={replayButton == null}
        winner={winnerOf(game)}
        compact
        awayRecord={game.awayRecord}
        homeRecord={game.homeRecord}
        awayLogoUrl={game.awayLogoUrl}
        homeLogoUrl={game.homeLogoUrl}

        dateLines={
          game.startAt == null
            ? undefined
            : eventHeroLines(
                game.startAt,
                game.endAt,
                game.arrivalTimeDelta,
                localTimezone
              )
        }
        dateNumberOfLines={0}
        teamStats={nonMemberView ? null : teamStatsOf(game.linescore)}
        onOpenAwayTeam={openSide(game.awayTeamId)}
        onOpenHomeTeam={openSide(game.homeTeamId)}
        actions={actionButtons}
        replay={replayButton ?? undefined}
      />
    )
  // A held game says so above its hero, as the Score and Coach screens do.
  const scoreboard =
    heldGame == null ? (
      heroCard
    ) : (
      <View style={styles.heldHead}>
        <HeldGameNotice
          held={heldGame}
          testID="heldGameNotice"
          // Its hold going re-reads the game (above).
          onSettled={() => undefined}
        >
          <Text
            accessibilityRole="alert"
            testID="heldGameMessage"
            style={styles.heldMessage}
          >
            {heldGame.text}
          </Text>
        </HeldGameNotice>
        {heroCard}
      </View>
    )

  const pills = gameTabs({ game, now: clockNow })
  // Which way a section change slides: by the pills' order.
  const tabIndex = pills.findIndex(item => item.id === tab)
  const tabs = (
    <PillTabs
      tabs={pills}
      selected={tab}
      onSelect={next => {
        if (
          next !== 'info' &&
          next !== 'boxScore' &&
          next !== 'watch' &&
          next !== 'plays'
        )
          return
        selectSection(next)
      }}
      size="compact"
      accessibilityLabel="Game sections"
      // The sections and the Videos layout each draw this strip.
      handover={sectionsHandover}
    />
  )

  // Detailed play accounts remain available only to members.
  const description =
    chosen == null ||
    nonMemberView ||
    chosen.description == null ||
    chosen.description === '' ? null : (
      // The same card as the angle names above it, and the same glass: the
      // two belong to the picture and sit under it, and a solid white panel
      // the width of the column read as a different kind of thing entirely.
      <GlassView
        radius={theme.rem(theme.radiusRem)}
        style={[
          styles.description,
          // Beside the picture on a short window it is in the list's column
          // and takes its width; everywhere else it is the picture's own.
          short ? styles.descriptionInList : { width: layout.videoWidth }
        ]}
      >
        <EventTagText
          text={chosen.description}
          tag={chosen.tag}
          style={styles.descriptionText}
        />
      </GlassView>
    )

  // The selected video object is kept across refreshes so playback is not
  // reset. Whether it is live is read from the game just fetched: that copy
  // carries whether bytes are still arriving.
  const playing =
    video == null
      ? undefined
      : (game.videos.find(item => item.id === video.id) ?? video)
  const isLive = showVideoLivePill(playing, game, clockNow)
  // An empty game uses the camera area for both its message and its actions.
  const noVideoHere = video == null
  const playVideo = (id: string): void => {
    const forGame = gameId
    playById(id, {
      listed: game.videos,
      // A camera's video the game does not list yet, such as an upload just
      // made ready: the videos are read again, and it plays once there.
      reread: async () => {
        const found = await client.game(forGame)
        if (gameIdRef.current !== forGame) return undefined
        storedGame.current.answered()
        setGame(current =>
          current == null || sameVideos(current.videos, found.videos)
            ? current
            : { ...current, videos: found.videos }
        )
        return found.videos
      },
      play: switchAngle
    }).catch(() => undefined)
  }
  // The game's board over the picture, at the wall time of the frame on
  // screen, where the node's single-camera setting puts it on the picture:
  // the box less any black bars.
  const pictureBoard =
    video == null || props.signedIn !== true || nonMemberView
      ? undefined
      : {
          client,
          gameId: game.id,
          videoId: video.id,
          live: isLive,
          durationSec: video.durationSec,
          picture: pictureRect(layout.videoWidth, layout.videoHeight, aspect),
          onTimeline: takeTimeline
        }
  const player = (
    <View style={styles.playerBlock}>
      {noVideoHere ? null : nonMemberView || props.signedIn !== true ? (
        <Pressable
          testID="gameVideoPreview"
          accessibilityRole="button"
          accessibilityLabel="Play game video"
          disabled={props.signedIn === null}
          accessibilityState={{
            disabled: props.signedIn === null,
            busy: props.signedIn === null
          }}
          onPress={() => {
            if (props.signedIn !== null) setMembershipWarning('videos')
          }}
          style={{
            width: layout.videoWidth,
            height: layout.videoHeight,
            overflow: 'hidden',
            opacity: props.signedIn === null ? 0.5 : 1
          }}
        >
          <View pointerEvents="none">
            <VideoPoster
              uri={playing?.posterUrl}
              size="hero"
              showPlay
              time={
                playing?.durationSec == null
                  ? undefined
                  : timecode(playing.durationSec)
              }
            />
          </View>
          {isLive && <LivePill />}
        </Pressable>
      ) : (
        <PlayerSurface
          videoRef={playerRef}
          player={playerNode}
          live={freshStatus === 'live'}
          muted={!cardSound}
          onMutedChange={next => {
            setCardSound(!next)
          }}
          width={layout.videoWidth}
          height={layout.videoHeight}
          active={!showAngles}
          scoreboard={pictureBoard}
          sponsors={sponsors}
          gameId={gameId}
          mapping={cardMapping}
          onClock={takeCardClock}
          onViewerSeek={viewerMoved}
          handle={cardRef}
          holdWall={holdWall}
          playable={playback?.url != null && playable}
          onOpen={
            playback?.url == null || !playable
              ? undefined
              : () => {
                  const goal = headedTo()
                  openPlayer(
                    goal != null && video != null
                      ? headedSec(video, goal)
                      : (playerRef.current?.currentTime ?? lastTime.current)
                  )
                }
          }
        >
          {isLive && <LivePill />}
          {notice === 'offline' ? (
            // Offline, or the address could not be read: the poster the
            // phone keeps, not a spinner that never ends.
            <View
              testID="gameVideoPosterOffline"
              pointerEvents="none"
              style={styles.inPlace}
            >
              <VideoPoster
                uri={playing?.posterUrl}
                size="hero"
                time={
                  playing?.durationSec == null
                    ? undefined
                    : timecode(playing.durationSec)
                }
              />
            </View>
          ) : notice == null && playbackUrl != null ? (
            // No controls of its own: the card's press grid is its controls.
            // Silent until its sound square says otherwise, so it leaves the
            // phone's audio session to whatever was playing.
            <>
              <VideoView
                // A phone's detach leaves its player holding the stream, so
                // the angles take the address away; the resume brings the
                // moment back when they close.
                source={heldSource(playbackUrl, {
                  anglesUp: showAngles,
                  platform: Platform.OS
                })}
                onHandle={takePlayer}
                controls={false}
                muted={!cardSound}
                live={freshStatus === 'live'}
                // A phone opens the new address at the moment it is going
                // to, not at the recording's first frame. Read with the
                // game's own status, as `live` is.
                openAtSec={cardOpenSec(
                  resumeAt,
                  video == null
                    ? undefined
                    : { ...video, status: freshStatus ?? video.status }
                )}
              />
              {debug ? (
                <SinglePlayerReadout element={playerNode} state={debugState} />
              ) : null}
              {/* Black while the full-screen player is up, its source
                  detached, and on its way back to where that player left it:
                  the frame it had before, or the recording's first, is not
                  that moment — and a sheet pulled down shows this card. */}
              {backFromGrid || showAngles ? (
                // Fades in as the grid's sheet slides up over the card, and
                // off the restored picture once it lands.
                <Animated.View
                  testID="gameVideoLanding"
                  entering={FADE_IN}
                  exiting={FADE_OUT}
                  style={styles.landing}
                  pointerEvents="none"
                />
              ) : null}
            </>
          ) : null}
          <View pointerEvents="none" style={styles.inPlace}>
            <GivesWay
              // Told apart by its words too, which change as another of the
              // game's videos becomes one this browser can play.
              id={notice === 'unsupported' ? cannotPlay : (notice ?? 'playing')}
            >
              {notice === 'unsupported' ? (
                // Nothing here can decode it: said, rather than a dead
                // picture, and nothing is fetched for it.
                <Text style={styles.message}>{cannotPlay}</Text>
              ) : notice === 'gettingReady' ? (
                <ActivityIndicator color={theme.primaryTextColor} />
              ) : notice === 'unavailable' ? (
                // The row says there is a video and its files are not there.
                // Saying so beats a player that shows black and never explains
                // itself.
                <Text style={styles.message}>
                  {lstrings.game_video_unavailable}
                </Text>
              ) : null}
            </GivesWay>
          </View>
        </PlayerSurface>
      )}

      {/*
        The same strip as everywhere else, rather than a fourth hand-drawn
        version of it. This one had square corners, its own colours and a
        target the size of the pill; as `PillTabs` it takes the one pill size
        Paul chose, fully rounded, and gets a 48px target and a `tab` role
        with it.
      */}
      {game.videos.length > 1 ? (
        // Its own card, the width of the picture, sitting just under it: glass,
        // so the highlights passing beneath the pegged block are blurred rather
        // than hidden or sharp.
        <GlassView
          radius={theme.rem(theme.radiusRem)}
          style={[styles.videoPicker, { width: layout.videoWidth }]}
          onLayout={event => {
            setPickerHeight(event.nativeEvent.layout.height)
          }}
        >
          <PillTabs
            bleed={false}
            tabs={[
              ...game.videos.map(item => {
                const name = pickerNames.get(item.id) ?? item.title
                return {
                  id: item.id,
                  label:
                    item.status === 'ready' || item.status === 'live'
                      ? name
                      : `${name} ${lstrings.game_video_gone_suffix}`
                }
              }),
              // Last, after the angles themselves: it is not another camera,
              // it is all of them at once. Not for a non-member, who is shown
              // no video.
              ...(nonMemberView
                ? []
                : [{ id: ALL_ANGLES, label: lstrings.angles_open }])
            ]}
            selected={video?.id ?? ''}
            onSelect={id => {
              if (id === ALL_ANGLES) {
                if (anglesOffered) setPicking(true)
                else setAnglesUnavailable(true)
                return
              }
              playVideo(id)
            }}
            accessibilityLabel="Camera angles"
          />
        </GlassView>
      ) : null}
    </View>
  )

  const highlightList = (
    <View>
      <Text style={styles.heading}>{lstrings.game_highlights}</Text>
      {withheld === 'scoreMismatch' ? (
        <Text style={styles.warning}>{lstrings.game_score_mismatch}</Text>
      ) : withheld === 'scoredAfterRecording' ? (
        <Text style={styles.message}>{lstrings.highlights_scored_after}</Text>
      ) : withheld === 'noPlayTimes' ? (
        <Text style={styles.message}>{lstrings.highlights_no_play_times}</Text>
      ) : withheld === 'noVideoStart' ? (
        <Text style={styles.message}>{lstrings.highlights_no_video_start}</Text>
      ) : highlights.length === 0 ? (
        <Text style={styles.message}>
          {dropped > 0
            ? lstrings.highlights_none_named
            : lstrings.highlights_none}
        </Text>
      ) : (
        <PagedList
          // Another layout is another scroller to follow, and starts afresh.
          key={sideBySide ? 'beside' : 'below'}
          data={highlights}
          keyOf={highlightKey}
          renderItem={renderHighlight}
          extraData={highlightExtraData}
          numColumns={columns}
          estimatedItemSize={HIGHLIGHT_ROW_HEIGHT}
        />
      )}
    </View>
  )

  const sections = (
    <View
      onLayout={event => {
        setTabsHeight(event.nativeEvent.layout.height)
      }}
    >
      <PillStripInset none={short}>{tabs}</PillStripInset>
    </View>
  )

  // The shared pinned head owns navigation; the watch layout also pegs the picture.
  const anglePicker = picking ? (
    <AnglePickerModal
      videos={game.videos}
      chosen={angles}
      audioId={audioId ?? null}
      onClose={() => {
        setPicking(false)
      }}
      onWatch={(ids, audio) => {
        setPicking(false)
        onAngles?.({
          angles: ids,
          // Chosen here and only here: the view itself has no way to change
          // it, so a tap meant for the pictures cannot move the sound.
          audio,
          zoom: null
        })
      }}
    />
  ) : anglesUnavailable ? (
    <AnglesUnavailableModal
      onClose={() => {
        setAnglesUnavailable(false)
      }}
    />
  ) : null

  /**
   * The take the chosen angles covered, for an older link's moment: its `t`
   * meant seconds into it, from the first of them to start, where beside
   * `video=` it means seconds into one file. Read with that meaning, placed,
   * and rewritten to the game clock (`gameAt`).
   */
  const takeWindow = showAngles
    ? windowOf(
        placedAlone(
          (angles ?? [])
            .map(id => game.videos.find(one => one.id === id))
            .filter((one): one is VideoSummary => one != null)
        )
      )
    : null
  /**
   * The moment the videos page's picture was at, for the player opened from
   * it: its own wall time there, or its media time for a lone recording with
   * no start. Without it, the address's `t` says where.
   */
  const fromVideo =
    from == null ? undefined : game.videos.find(one => one.id === from.videoId)
  const fromMs =
    from == null || fromVideo == null
      ? null
      : (from.wallMs ?? wallAt(placedAlone([fromVideo])[0], from.sec))
  /**
   * Where a highlight opened in the player stops: its end's wall time by the
   * mapping its start was taken by, or, where that could not say, as far
   * past the start as the highlight runs.
   */
  const endAtMs =
    from?.untilSec == null
      ? null
      : (from.untilWallMs ??
        (fromMs == null ? null : fromMs + (from.untilSec - from.sec) * 1000))
  /**
   * The grid's moment from the address: `gt=` on the game clock, or an older
   * `t=` into the take the angles covered.
   */
  const linkWallMs =
    gameAt != null && zeroMs != null
      ? zeroMs + gameAt * 1000
      : takeWindow != null && startAtSec != null && startAtSec > 0
        ? takeWindow.fromMs + startAtSec * 1000
        : null

  const multiCam = showAngles ? (
    <MultiCamView
      client={client}
      gameId={game.id}
      sponsors={sponsors}
      videos={game.videos}
      isLive={async videoId => await isStillLive(client, gameId, videoId)}
      order={angles ?? defaultAngles(game.videos)}
      audioId={audioId ?? null}
      // No zoom for now: the double tap that made one tile fill the screen
      // shared the pictures with the taps that play, pause and skip, and
      // fought them. An address that still names one is ignored.
      zoomedId={null}
      endAtMs={endAtMs}
      atMs={fromMs ?? linkWallMs ?? undefined}
      onMoment={wallMs => {
        // On the game clock: the same moment on every angle and platform.
        if (zeroMs != null) {
          onAngles?.({ gameAt: gameSeconds({ zeroMs }, wallMs), at: null })
          return
        }
        if (takeWindow == null) return
        onAngles?.({
          at: Math.max(0, Math.round((wallMs - takeWindow.fromMs) / 1000))
        })
      }}
      onChange={next => {
        onAngles?.({
          angles: next.order,
          audio: next.audioId,
          zoom: next.zoomedId
        })
      }}
      onGone={(atWallMs, playing) => {
        // However it went — the browser's Back takes the angles off the
        // address without a close — the picture goes back to the moment the
        // player had reached, playing or paused as it was, as it does from
        // the ✕. The ✕ has already written its own, exact, resume for this
        // close.
        const closed = closedByX.current
        closedByX.current = false
        if (closed || atWallMs == null || video == null) return
        viewerWants.current = playing
        setBackFromGrid(true)
        const back = { videoId: video.id, wallMs: atWallMs, playing }
        setResumeAt(back)
      }}
      onClose={(atWallMs, playing) => {
        // The videos page's picture goes back to the moment the player had
        // reached, playing if it was playing and paused if it was paused;
        // what recovers a stalled player follows the same wish.
        viewerWants.current = playing
        closedByX.current = true
        // Covered only while a resume is on its way, which needs a moment
        // to go back to.
        if (atWallMs != null || resumeAtRef.current != null)
          setBackFromGrid(true)
        if (video != null)
          setResumeAt(current =>
            atWallMs != null
              ? { videoId: video.id, wallMs: atWallMs, playing }
              : current == null
                ? undefined
                : { ...current, playing }
          )
        onAngles?.({
          angles: [],
          audio: null,
          zoom: null,
          at: null,
          gameAt: null,
          from: null
        })
      }}
    />
  ) : null

  const sessionLoading = (
    <ActivityIndicator
      accessibilityLabel="Loading session"
      color={theme.primaryTextColor}
    />
  )
  const below = (
    <View style={styles.tabBody}>
      {tab === 'info' ? (
        props.signedIn === null ? (
          sessionLoading
        ) : !props.signedIn ? (
          <Card testID="game-public-info">
            {game.venue != null && game.venue !== '' && (
              <Text style={styles.publicInfoText}>{game.venue}</Text>
            )}
            <Text style={styles.publicInfoText}>
              Sign in to view event information.
            </Text>
            {props.onSignIn != null && (
              <Button label="Log in / Sign up" onPress={props.onSignIn} />
            )}
          </Card>
        ) : (
          <EventInfoTab
            key={gameId}
            client={client}
            eventId={gameId}
            event={game}
            umpires={game.umpires}
            onNotice={props.onNotice}
            onOpenPerson={
              game.umpires?.leagueId == null || props.onOpenPerson == null
                ? undefined
                : (userId, name) => {
                    props.onOpenPerson?.(
                      { kind: 'league', id: game.umpires!.leagueId! },
                      userId,
                      name
                    )
                  }
            }
          />
        )
      ) : tab === 'plays' ? (
        playsMissing ? null : (
          <PlaysTab
            key={gameId}
            client={client}
            game={game}
            signedIn={props.signedIn}
            onSignIn={() => props.onSignIn?.()}
            socket={props.socket}
            onLayout={onPlaysLayout}
            onToggleLine={onPlaysLineToggle}
          />
        )
      ) : (
        <BoxScore
          membershipAccess={
            props.signedIn === null ? (
              sessionLoading
            ) : (
              <MembershipAccess
                key={`${game.id}:${props.signedIn}`}
                client={client}
                signedIn={props.signedIn}
                teams={[
                  { id: game.homeTeamId, name: game.homeTeamName },
                  { id: game.awayTeamId, name: game.awayTeamName }
                ]}
                onSignIn={() => props.onSignIn?.()}
              />
            )
          }
          game={game}
          box={box}
          theme={theme}
          sideBySide={sideBySide}
          onOpenPlayer={onOpenPlayer}
        />
      )}
    </View>
  )

  return (
    <>
      {/* Every live pill on the page holds still while it stands down:
          under the angles it is still the screen on show, and a pulse
          nobody sees still commits the tree every frame on Android. */}
      <LivePillHeld value={standDown}>
        <View style={styles.watch}>
          <View style={styles.tabPane} testID="gameSection">
            {/*
            Watch is a layout of its own, a full-height scroller like the
            sections' Screen, with the same hero and pills in the same place:
            crossing it slides only what is under the pills, as Info and Box
            Score do between themselves. Held sideways it shows no hero, so
            the two have no head in common and slide whole.
          */}
            <TabPages
              fill
              keepHead={!short}
              page={tab === 'watch' ? 'watch' : 'sections'}
              index={tabIndex}
            >
              {tab === 'watch' ? (
                <GameWatchLayout
                  key="watch"
                  pinned={pinned}
                  head={scoreboard}
                  player={player}
                  description={description}
                  sections={sections}
                  // A game nothing was recorded of has nothing to have
                  // highlights of: "No videos." is the whole of the tab.
                  highlightList={video == null ? null : highlightList}
                  footer={
                    <>
                      <StreamFooter
                        client={client}
                        gameId={gameId}
                        onPublishing={setPublishing}
                        signedIn={props.signedIn}
                        hasVideo={video != null}
                        onPlay={playVideo}
                      />
                    </>
                  }
                  layout={layout}
                  short={short}
                  sideBySide={sideBySide && !noVideoHere}
                  headerHeight={headerHeight}
                  tabsHeight={tabsHeight}
                  height={height}
                  pagedList
                  style={styles.tabPane}
                  contentStyle={[
                    styles.watchContent,
                    styles.watchStacked,
                    { paddingBottom: screenBottom }
                  ]}
                />
              ) : (
                <Screen
                  key="sections"
                  {...pinned.screen}
                  // A finger on the page stops it following the newest play.
                  onScrollBeginDrag={handlePlaysDrag}
                  wide
                >
                  <CardBand part={pinned.cardBand}>{scoreboard}</CardBand>
                  <PillBand part={pinned.pillBand}>{tabs}</PillBand>
                  <TabPages page={tab} index={tabIndex}>
                    <PinnedContent
                      key={tab}
                      part={pinned.content}
                      testID="eventTabContent"
                    >
                      {below}
                    </PinnedContent>
                  </TabPages>
                  <PinnedSpacer part={pinned.spacer} />
                </Screen>
              )}
            </TabPages>
            <LatestPlaysButton
              shown={followPlays && !playsTail.following}
              bottom={screenBottom + theme.rem(1)}
              right={theme.rem(1)}
              onPress={resumePlays}
            />
          </View>
        </View>
      </LivePillHeld>
      {membershipWarning != null && props.signedIn !== null && (
        <VideoMembershipSheet
          client={client}
          resource={membershipWarning}
          signedIn={props.signedIn}
          teams={[
            { id: game.homeTeamId, name: game.homeTeamName },
            { id: game.awayTeamId, name: game.awayTeamName }
          ]}
          onSignIn={() => {
            props.onSignIn?.()
          }}
          onClose={() => {
            setMembershipWarning(null)
          }}
        />
      )}
      {anglePicker}
      {multiCam}
      {recording.screen}
      {recording.error != null && (
        <Text
          accessibilityRole="alert"
          style={{ color: theme.primaryTextColor }}
        >
          {recording.error}
        </Text>
      )}
      {choosingCoach && (
        <ChoiceSheet
          title={lstrings.game_coach_which}
          choices={heroCoachSides(game).map(side => ({
            label: side === 'away' ? game.awayTeamName : game.homeTeamName,
            onPress: () => {
              props.onCoachGame?.(teamOf(side))
            }
          }))}
          onClose={() => {
            setChoosingCoach(false)
          }}
        />
      )}
    </>
  )
}

/**
 * One play: its picture and what happened, which seeks the video to it.
 *
 * Its time is the play's on the game clock, `gameLabel` of its own wall time
 * from the game's start (`zeroMs`, the game's `startAt`): the label the card
 * shows there, the same on every angle. Read from the game the page holds,
 * not from the clock's route, so a guest's and a non-member's rows read the
 * same and ask for nothing. A play with no wall time (an older server) keeps
 * its seconds into the recording.
 */
const HighlightRow = memo(function HighlightRow(props: {
  highlight: Highlight
  zeroMs: number | null
  active: boolean
  disabled: boolean
  onJump: (highlight: Highlight) => void
}): React.ReactElement {
  const { highlight, zeroMs, active, onJump, disabled } = props
  const styles = getStyles(useTheme())
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Play highlight: ${highlight.title}`}
      disabled={disabled}
      accessibilityState={{ disabled, busy: disabled }}
      testID={`game-highlight-${highlight.eventId}`}
      style={[
        styles.highlight,
        active ? styles.highlightActive : undefined,
        disabled ? { opacity: 0.5 } : undefined
      ]}
      onPress={() => {
        onJump(highlight)
      }}
    >
      <VideoPoster
        uri={highlight.stillUrl}
        time={
          highlight.startWallMs != null && zeroMs != null
            ? gameLabel(highlight.startWallMs - zeroMs)
            : timecode(highlight.startOffsetSec)
        }
      />
      <EventTagText
        text={highlight.title}
        fillRow
        tag={highlight.tag}
        numberOfLines={2}
        style={[
          styles.highlightTitle,
          highlight.isScoringPlay ? styles.scoring : undefined
        ]}
      />
    </Pressable>
  )
})

export function timecode(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const secs = whole % 60
  const pad = (value: number): string => String(value).padStart(2, '0')
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(secs)}`
    : `${minutes}:${pad(secs)}`
}

const getStyles = cacheStyles((theme: Theme) =>
  StyleSheet.create({
    heldHead: { gap: theme.rem(0.5) },
    heldMessage: {
      color: theme.dangerColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.875),
      textAlign: 'center'
    },
    centre: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.backgroundColor,
      padding: theme.rem(1)
    },
    heroActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.rem(theme.spaceSmRem),
      paddingHorizontal: theme.rem(theme.cardContentInsetRem),
      paddingBottom: theme.rem(theme.cardContentInsetRem)
    },
    heroAction: {
      flex: 1,
      minWidth: 0,
      minHeight: theme.rem(3),
      justifyContent: 'center'
    },
    heroActionShell: {
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: theme.buttonShadowColor,
      shadowOpacity: 1,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
      elevation: 3
    },
    scoreboard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: theme.rem(1),
      paddingHorizontal: theme.rem(0.75),
      paddingVertical: theme.rem(0.5)
    },
    side: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: theme.rem(0.75)
    },
    publicInfoText: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(1)
    },
    teamName: {
      color: theme.primaryTextColor,
      flexShrink: 1,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(1.1)
    },
    teamScore: {
      color: theme.primaryTextColor,
      fontFamily: theme.boldTextFont,
      fontSize: theme.rem(1.6)
    },
    at: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.85)
    },
    // The video is the tallest thing on the page, so it is capped: a 16:9 box
    // across a desktop window would push the highlights off the bottom.
    // The card, the pills and the player. Fixed, so the list scrolls under it.
    // A flex item shrinks by default, and this one holds a 16:9 box. Without
    // `flexShrink: 0` the scrolling list below took the space it wanted and
    // squeezed the player, which clipped the video to its top third.
    fixed: {
      flexShrink: 0,
      paddingHorizontal: theme.rem(theme.spaceLgRem * 0.8),
      paddingTop: theme.rem(theme.spaceLgRem),
      paddingBottom: theme.rem(theme.spaceSmRem),
      gap: theme.rem(theme.spaceMdRem)
    },
    scroller: { flex: 1 },
    scrolled: {
      paddingHorizontal: theme.rem(theme.spaceLgRem * 0.8),
      paddingTop: theme.rem(theme.spaceSmRem),
      paddingBottom: theme.rem(theme.spaceLgRem),
      gap: theme.rem(theme.spaceMdRem)
    },
    hero: {
      backgroundColor: theme.cardBackgroundColor,
      borderRadius: theme.rem(theme.radiusRem),
      borderWidth: 1,
      borderColor: theme.defaultBorderColor,
      overflow: 'hidden'
    },
    linescore: {
      borderTopWidth: 1,
      borderTopColor: theme.defaultBorderColor,
      paddingHorizontal: theme.rem(theme.spaceMdRem),
      paddingVertical: theme.rem(theme.spaceSmRem),
      gap: theme.rem(0.125)
    },
    lineText: {
      color: theme.secondaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.8125)
    },
    description: {
      marginTop: theme.rem(theme.spaceXsRem),
      borderRadius: theme.rem(theme.radiusRem),
      borderWidth: 1,
      borderColor: theme.glassBorderColor,
      paddingHorizontal: theme.rem(theme.spaceSmRem),
      paddingVertical: theme.rem(theme.spaceSmRem)
    },
    // In the highlights' column it takes the column, and stands off the
    // picture beside it by the same gap the column's own rows do.
    descriptionInList: {
      width: '100%',
      marginBottom: theme.rem(theme.spaceSmRem)
    },
    descriptionText: {
      color: theme.primaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.9375)
    },
    tabs: {
      flexDirection: 'row',
      gap: theme.rem(0.5),
      paddingHorizontal: theme.rem(0.75),
      paddingBottom: theme.rem(0.5)
    },
    videoPicker: {
      marginTop: theme.rem(theme.spaceXsRem),
      paddingHorizontal: theme.rem(theme.spaceSmRem),
      paddingVertical: theme.rem(theme.spaceXsRem),
      borderRadius: theme.rem(theme.radiusRem),
      borderWidth: 1,
      borderColor: theme.glassBorderColor
    },
    // Its height is set from the window; the width follows, so a 16:9 picture
    // is letterboxed inside rather than dictating how tall the box is.
    // The header's copy of the card: away over home, small, and never wider than
    // about seventy per cent of the bar.
    headerScore: {
      width: '100%',
      maxWidth: HEADER_SCORE_WIDTH,
      alignSelf: 'flex-start'
    },
    headerScoreRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: theme.rem(theme.spaceSmRem)
    },
    headerScoreName: {
      flexShrink: 1,
      color: theme.headerTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(0.75),
      fontWeight: '600'
    },
    headerScoreValue: {
      marginLeft: 'auto',
      minWidth: theme.rem(1.25),
      textAlign: 'right',
      color: theme.headerTextColor,
      fontFamily: theme.boldTextFont,
      fontSize: theme.rem(0.75),
      fontWeight: '700'
    },
    eventHero: { padding: theme.rem(1.25), gap: theme.rem(0.5) },
    eventTitle: {
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(1.75),
      color: theme.primaryTextColor
    },
    eventHeaderTitle: {
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.875),
      color: theme.primaryTextColor
    },
    eventTiming: {
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.875 * 1.25),
      lineHeight: theme.rem(0.875 * 1.25 * 1.4),
      color: '#000000'
    },
    playerBlock: {
      alignItems: 'center'
    },
    watch: {
      flex: 1,
      backgroundColor: theme.backgroundColor
    },
    // The section's own scroller, which the card and the pills scroll in.
    tabPane: {
      flex: 1
    },
    // The same side inset as the hero above it, so a table or a scoring card
    // starts where the card starts.
    tabBody: {
      width: '100%',
      gap: theme.rem(theme.spaceMdRem)
    },
    watchContent: {
      gap: theme.rem(theme.spaceSmRem)
    },
    watchStacked: {
      flexDirection: 'column'
    },
    // The tables under that card. The same side inset, so they share its
    // edges rather than sitting in a wider column of their own.
    boxSheet: {
      width: '100%',
      paddingHorizontal: theme.rem(theme.spaceMdRem),
      paddingBottom: theme.rem(theme.spaceLgRem),
      gap: theme.rem(theme.spaceLgRem)
    },
    player: {
      alignSelf: 'center',
      backgroundColor: theme.videoBackgroundColor,
      alignItems: 'center',
      justifyContent: 'center'
    },
    heading: {
      color: theme.primaryTextColor,
      fontFamily: theme.boldTextFont,
      fontSize: theme.rem(1.1),
      paddingHorizontal: theme.rem(0.75),
      paddingTop: theme.rem(0.75)
    },
    // A frame, then the words. The time used to hold open a column of its own
    // between them, which read as a gap because the text in it was drawn in a
    // colour that is transparent.
    highlight: {
      flexDirection: 'row',
      // So a non-member's repeated message goes under the highlight, across
      // its whole width, rather than squeezing its title.
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: theme.rem(0.75),
      paddingHorizontal: theme.rem(0.375),
      paddingVertical: theme.rem(0.375)
    },
    highlightActive: { backgroundColor: theme.highlightRowActiveBackground },

    highlightTitle: {
      color: theme.primaryTextColor,
      flex: 1,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.95)
    },
    scoring: { color: theme.scoringPlayColor },
    footnote: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.8),
      padding: theme.rem(0.75)
    },
    warning: {
      color: theme.warningColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(0.9),
      padding: theme.rem(0.75)
    },
    messageHeading: {
      color: theme.primaryTextColor,
      fontFamily: theme.semiBoldTextFont,
      fontSize: theme.rem(1.25),
      fontWeight: '600',
      textAlign: 'center'
    },
    message: {
      color: theme.secondaryTextColor,
      fontFamily: theme.regularTextFont,
      fontSize: theme.rem(1),
      maxWidth: theme.rem(22),
      padding: theme.rem(0.75),
      textAlign: 'center'
    },
    /** Over the picture while it is on its way back from full screen. */
    landing: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: '#000000'
    },
    /**
     * What stands in the picture's place — loading, gone, or not playable
     * here — in the middle of it: at the top it sat under the game's board,
     * which hid the first half of the words.
     */
    inPlace: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      alignItems: 'center',
      justifyContent: 'center'
    }
  })
)
