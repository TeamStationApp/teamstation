import React, {
  memo,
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
  Text,
  useWindowDimensions,
  View
} from 'react-native'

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
import type { Side } from '../../common/scoring/state'
import type { ScreenScopeNotice } from '../../common/screenScope'
import type { WallTimeline } from '../../common/wallTimeline'
import {
  AnglePickerModal,
  AnglesUnavailableModal,
  Button,
  Card,
  GlassView,
  HandedHeroCard,
  HandoffView,
  type HeroHandover,
  LiveMark,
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
import type { HeroReplayButtonProps } from '../components/HeroReplayButton'
import { InPlaceFade } from '../components/InPlaceFade'
import { PagedList } from '../components/PagedList'
import {
  CardBand,
  PillBand,
  PinnedContent,
  PinnedSpacer
} from '../components/PinnedBands'
import type { PinnedHead } from '../components/pinnedHead'
import { SHOW_MOTION } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useColumnSide, useScreenBottom } from '../components/Screen'
import { TabPages } from '../components/TabPages'
import { useBreakpoint } from '../components/useBreakpoint'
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
import { onExplicitSeek, seekTo } from '../player/explicitSeek'
import { heldSource } from '../player/heldSource'
import { livePlaybackRetryDelay } from '../player/liveRejoin'
import { multiAngleSupported } from '../player/multiCam/support'
import { angleLabels, defaultAngles } from '../player/multiCam/takes'
import { notSupported } from '../player/multiCam/tileNotice'
import { MultiCamView } from '../player/MultiCamView'
import { ON_PICTURE } from '../player/onPicture'
import { cardOpenSec } from '../player/openAt'
import { PictureCover, PictureState } from '../player/PictureState'
import { playableHere } from '../player/playable'
import { playbackOutcome, startFetchLog } from '../player/playbackFetchLog'
import { markedSeek, playbackOf } from '../player/playbackSession'
import { PlayerSurface } from '../player/PlayerSurface'
import { pictureRect } from '../player/scoreboardOverlay/overlayLayout'
import { SEEK_TOLERANCE } from '../player/seekTracker'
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
  secondsAt,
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
import { REREAD_FIRST_MS, REREAD_MAX_MS } from '../plays/usePlays'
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
import {
  defaultEventTab,
  eventEndTime,
  openingEventTab
} from './eventTabPolicy'
import { gameStatusLine, winnerOf } from './format'
import { GameRecapSection } from './GameRecapSection'
import {
  gameActions,
  type GameTabPill,
  gameTabs,
  hasPlaysPill,
  hasRecapPill,
  heroCoachSides,
  heroReplay,
  sectionIndex
} from './gameTabs'
import { GameWatchLayout } from './GameWatchLayout'
import { watchHandoff } from './gameWatchLayoutProps'
import { showVideoLivePill } from './livePillPolicy'
import { MembershipAccess } from './MembershipAccess'
import { openableTeams as teamsWithAPage } from './openableTeams'
import { recapPlayerSize, RecapSidePlayer, RecapSlot } from './RecapPlayer'
import { useGameRecap } from './useGameRecap'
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
  /** What hands its player the stream; a test gives its own. */
  attach?: typeof attachHls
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
  /** Where in it to start, in seconds, from the address. */
  startAtSec?: number
  /** Tells the shell where the reader now is, so the address can say so. */
  onMoment?: (videoId: string, atSec: number) => void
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
     * Seconds into the take, for a link to a moment of the grid. `null`
     * clears it: beside `video=` the same parameter means seconds into one
     * file, so a take's moment left behind on a closed grid would seek the
     * single player to a number that means nothing in it.
     */
    at?: number | null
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

type Tab = 'recap' | 'info' | 'boxScore' | 'watch' | 'plays'

/** Where the viewer is in a recording, for its player to pick up from. */
interface Place {
  videoId: string
  /** Seconds into the video, or */
  sec?: number
  /** the wall time to put it at: an angle switch's, or the full-screen player's. */
  wallMs?: number
  /**
   * Where a phone's player opens the new source (`cardOpenSec`): an angle
   * switch's moment, unrounded, so the restore's seek to it is answered where
   * the player already stands.
   */
  openSec?: number
  playing: boolean
}

const NO_VIDEOS: VideoSummary[] = []

/**
 * The section a page nobody has chosen one on turns to when its game is
 * read: the one it `opens` on, or the game's default one. A viewer on Recap
 * stays there while its pill stands.
 */
function sectionFor(
  game: GameDetail,
  current: Tab,
  opens: boolean,
  now = Date.now()
): Tab {
  if (opens) return openingEventTab(game, now)
  return current === 'recap' && hasRecapPill(game)
    ? current
    : defaultEventTab(game, now)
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
 * An event's title and, for who may open its settings, the gear beside it.
 * The gear takes its width at once and keeps it until it has gone: the title
 * keeps its left edge and eases to the height its words then wrap to, and on
 * a phone, where they wrap anew, the two wrappings cross-fade.
 */
function EventTitleRow({
  title,
  onSettings
}: {
  title: string | undefined
  onSettings?: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const narrow = useBreakpoint() === 'phone'
  const [geared, setGeared] = useState(onSettings != null)
  if (onSettings != null && !geared) setGeared(true)
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      <Reveal resizes eases boxStyle={{ flex: 1 }}>
        <InPlaceFade id={narrow && geared ? 'gear' : ''} anchor="start">
          <Text accessibilityRole="header" style={styles.eventTitle}>
            {title}
          </Text>
        </InPlaceFade>
      </Reveal>
      <Reveal
        eases
        shown={onSettings != null}
        onGone={() => {
          setGeared(false)
        }}
      >
        <SettingsGear
          label="Event settings"
          onPress={() => {
            onSettings?.()
          }}
        />
      </Reveal>
    </View>
  )
}

/**
 * A final game's official result, whose scores the hero and the pinned
 * header show in place of the played ones.
 */
function officialOf(game: GameDetail): GameDetail['officialResult'] {
  return game.status === 'final' ? game.officialResult : null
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

/** How late a camera's first picture of a play may be for it to have filmed it. */
const FILMED_SLACK_MS = 2000

/**
 * A highlight chosen in the app opens in the full-screen player, which closes
 * at its end; in a browser it plays in the page's own picture.
 */
function highlightOpensFullScreen(): boolean {
  return Platform.OS !== 'web'
}

/** A drawn view that can say its size at once: the web's, and most phones'. */
interface Measured {
  getBoundingClientRect?: () => { width: number }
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
  // The sections and the Videos layout each draw a hero.
  const heroHandover = useRef<HeroHandover>(undefined)
  const {
    client,
    gameId,
    initialTab,
    autoPlay = false,
    attach = attachHls,
    onTitle,
    initialVideoId,
    startAtSec,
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
    (angles?.length ?? 0) > 0
      ? 'watch'
      : undefined)
  /** The section chosen, by the viewer or for them; `tab` is the one shown. */
  const [heldTab, setTab] = useState<Tab>(requestedTab ?? 'info')
  /** An explicit Videos entry requests play once its source is ready. */
  const watchPlayRequest = useRef<string | null>(null)
  const explicitSelection = useRef(requestedTab != null)
  /**
   * The tab the screen last fell back to from a missing Plays or Recap, and
   * for which game. The address that reports it comes back as `initialTab`; that is
   * still the screen's choice, not the viewer's.
   */
  const fallbackTab = useRef<{ gameId: string; tab: Tab } | null>(null)
  useEffect(() => {
    const fellBack =
      fallbackTab.current?.gameId === gameId &&
      fallbackTab.current.tab === requestedTab
    fallbackTab.current = null
    explicitSelection.current = requestedTab != null && !fellBack
    setTab(requestedTab ?? 'info')
  }, [requestedTab, gameId])

  const [game, setGame] = useState<GameDetail | undefined>(undefined)
  const [clockNow, setClockNow] = useState(Date.now)
  const [heroRowWidth, setHeroRowWidth] = useState<number>()
  // A browser's layout event rounds the width just measured: less than a pixel
  // is no change, and would draw the whole page again.
  const holdHeroRowWidth = useCallback((width: number): void => {
    setHeroRowWidth(held =>
      held != null && Math.abs(held - width) < 1 ? held : width
    )
  }, [])
  // Measured in the commit that draws the row, so that it comes with its
  // buttons at their size. One not laid out yet has its layout come later.
  const measureHeroRow = useCallback(
    (row: React.ComponentRef<typeof View> | null): void => {
      const node = row as unknown as Measured | null
      const width = node?.getBoundingClientRect?.().width ?? 0
      if (width > 0) holdHeroRowWidth(width)
    },
    [holdHeroRowWidth]
  )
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
  /** The game the server has first answered here: that answer opens the page. */
  const openedGame = useRef<string | undefined>(undefined)
  const videoHints = useRef({ onTitle, initialVideoId })
  videoHints.current = { onTitle, initialVideoId }
  /** Shows `found`, unless a newer read of this game has started since. */
  const showGame = useCallback(
    (found: GameDetail, request: number, answered: boolean): void => {
      if (
        !live.current ||
        currentGameId.current !== gameId ||
        request !== gameRequest.current
      )
        return
      setGame(found)
      // Set with the game, so the page first draws the section it opens on.
      // Recap only then, by the server's first answer: a stored copy painted
      // before it does not open the page, and a recap that comes later is
      // put in front of nobody.
      const opens = answered && openedGame.current !== gameId
      if (opens) openedGame.current = gameId
      if (!explicitSelection.current)
        setTab(current => sectionFor(found, current, opens))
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
        showGame(found, request, true)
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
        showGame(stored, gameRequest.current, false)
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
  /** The section on show, for a frame heard between renders. */
  const latestTab = useRef<Tab>('info')
  /** The game whose first section has been set. */
  const sectionSet = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (game == null) return
    if (game.eventKind === 'event') {
      setTab('info')
      return
    }
    const first = sectionSet.current !== game.id
    sectionSet.current = game.id
    if (explicitSelection.current) return
    // The clock is a render behind when a mark passes during the first read.
    const now = first ? Math.max(clockNow, Date.now()) : clockNow
    setTab(current => sectionFor(game, current, false, now))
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
  const [box, setBox] = useState<BoxScoreData | undefined>(undefined)
  /** How many frames have said the box may have changed. */
  const boxNews = useRef(0)
  /** Changes when the box may have to be read again. */
  const [boxTurn, setBoxTurn] = useState(0)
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
          // The box on show stays until the next answer (below).
          boxNews.current++
          boxWaits.current = 0
          if (latestTab.current === 'boxScore') setBoxTurn(turn => turn + 1)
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
  const permissionCanForfeit = game?.canForfeit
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
        : // A scorekeeper may swap home and away there, if nothing else, and
          // an admin of either team's division may forfeit the game.
          permissionCanScore === true || permissionCanForfeit === true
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
    permissionCanForfeit,
    permissionVersion,
    props.signedIn
  ])
  const [video, setVideo] = useState<VideoSummary | undefined>(undefined)
  // Which members-only thing a viewer reached for: the game's videos, or its
  // live game and replay from the hero's button.
  // Closed, its sheet slides away still drawn; opened again, it is a new one.
  const [membershipSheet, setMembershipSheet] = useState<{
    resource: 'videos' | 'replay'
    opening: number
    visible: boolean
  }>()
  const askMembership = (resource: 'videos' | 'replay'): void => {
    setMembershipSheet(last => ({
      resource,
      opening: (last?.opening ?? 0) + 1,
      visible: true
    }))
  }
  const [highlights, setHighlights] = useState<Highlight[]>([])
  /** The video they are of: the last one's, until the chosen one's are here. */
  const [highlightsFor, setHighlightsFor] = useState<string>()
  const [withheld, setWithheld] = useState<string | null>(null)
  const [dropped, setDropped] = useState(0)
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
  const [chosen, setChosen] = useState<
    (Highlight & { videoId?: string }) | undefined
  >(undefined)
  /** Seconds the video has played on since `chosen`. */
  const chosenPlayed = useRef(0)
  /**
   * Where to pick up after the source changes, for an angle switch.
   *
   * Tagged with the video it belongs to. Without that it was applied to
   * whichever source happened to be attached — the *old* one, because the new
   * playback URL is fetched a moment later — and cleared, so by the time the
   * new video loaded there was nothing left to restore and it started at zero.
   */
  const [resumeAt, setResumeAt] = useState<Place | undefined>(undefined)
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
  /** The same band's, as the sections draw it: the recap's player pegs there. */
  const [stripHeight, setStripHeight] = useState(0)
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
  const {
    read: recap,
    retry: retryRecap,
    open: openedClip,
    openClip
  } = useGameRecap({
    client,
    gameId,
    enabled:
      heldTab === 'recap' &&
      game != null &&
      hasRecapPill(game) &&
      props.signedIn === true &&
      !game.nonMemberView,
    videos: game?.videos ?? NO_VIDEOS,
    socket: props.socket
  })
  // A section asked for whose pill is not there — an address's `?tab=plays`
  // on a game nobody has pitched in, `?tab=recap` on one still being played,
  // or a pill gone after an undo took the game's last pitch away or the game
  // was reopened — is the game's default section instead, from this very
  // render on, and the address says so. So is a recap the server says there
  // is none of.
  const sectionGone =
    game != null &&
    ((heldTab === 'plays' && !hasPlaysPill(game)) ||
      (heldTab === 'recap' &&
        (!hasRecapPill(game) || recap.state === 'absent')))
  const tab: Tab = sectionGone ? defaultEventTab(game, clockNow) : heldTab
  latestTab.current = tab
  // The pills as last drawn: one that goes still counts in which way the
  // section that takes over from it slides in.
  const pillsNow = useRef<GameTabPill[]>([])
  const drawnPills = useRef<GameTabPill[]>([])
  const sectionNow = useRef<{ id: Tab; index: number }>(undefined)
  const drawnSection = useRef<{ id: Tab; index: number }>(undefined)
  useLayoutEffect(() => {
    drawnPills.current = pillsNow.current
    drawnSection.current = sectionNow.current
  })
  if (game == null) pillsNow.current = []
  // A game being scored, on its Plays, follows its newest play down the
  // page, for a viewer who may read the plays.
  const followPlays =
    game != null &&
    tab === 'plays' &&
    game.status === 'inProgress' &&
    props.signedIn === true &&
    !game.nonMemberView
  // The head is made from what the tail hands it, so the tail reads it here.
  const pinnedRef = useRef<PinnedHead | null>(null)
  const playsTail = usePageTailFollow({
    pinned: pinnedRef,
    enabled: followPlays
  })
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
  /** The last of them has faded out, and Plays holds only a word. */
  const [playsGone, setPlaysGone] = useState(false)
  // A game reopened while its Plays are on show becomes one to follow, and
  // the viewer stays where they are reading: the button to the newest play,
  // or reaching the end, starts the following. Stopped before the head's own
  // effects run: the hero can change height in the same commit, and a page
  // still followed would be sent to its end. With no play left there is
  // nothing to be reading at the page's end: a page there follows, and one
  // above it stays.
  const wasFinal = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const was = wasFinal.current
    wasFinal.current =
      tab === 'plays' && game?.status === 'final' ? gameId : undefined
    if (!followPlays || was !== gameId) return
    playsOpened.current = gameId
    stopPlays()
    if (playsGone) pinnedRef.current?.tellPosition()
  }, [followPlays, game?.status, gameId, playsGone, stopPlays, tab])
  /** Plays has no play to show, so none to go to. */
  const [playsEmpty, setPlaysEmpty] = useState(false)
  const { pinned, selectTab } = usePinnedTabs({
    head: { headerHeight, handoff: pinnedHandoff },
    ready: game != null,
    tab,
    anchorOnRow: false,
    // Asked only while it is followed: every other tab scrolls untold.
    onPosition: followPlays ? playsTail.onPosition : undefined,
    followEnd: playsTail.followEnd,
    followsEnd: playsTail.followsEnd,
    letsGo: () => tab === 'plays' && playsGone
  })
  pinnedRef.current = pinned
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
    if (!sectionGone) return
    const named = explicitSelection.current
    explicitSelection.current = false
    setTab(tab)
    // An address that named the section is put right. A page that opened on
    // its default section named none, and its address stands.
    if (!named) return
    fallbackTab.current = { gameId, tab }
    onTab?.(tab)
  }, [gameId, sectionGone, tab, onTab])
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
            score={officialOf(game)?.awayScore ?? game.awayScore}
            theme={theme}
          />
          <ScoreRow
            name={game.homeTeamName}
            score={officialOf(game)?.homeScore ?? game.homeScore}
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
  // The recap's player: a 16:9 picture with nothing pegged under it.
  const recapMode = useRef<WatchMode>('stacked')
  const recapLayout = watchLayout({
    width: width - insets.left - insets.right,
    height,
    chromeHeight: headerHeight + stripHeight,
    aspect: 16 / 9,
    previous: recapMode.current
  })
  recapMode.current = recapLayout.mode
  const columnSide = useColumnSide()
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
        setHighlightsFor(videoId)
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
  /**
   * The last recording's picture, still up as another is chosen: it stays for
   * the time the black over it takes to fade in, and only then goes.
   */
  const outgoing = playback?.url != null && playbackFor !== videoId
  const outgoingRef = useRef(outgoing)
  outgoingRef.current = outgoing
  /** The video whose address the card holds. */
  const picturedFor = useRef<string | undefined>(undefined)
  picturedFor.current = playback?.url == null ? undefined : playbackFor
  /** Another recording has been chosen: black until its picture is there. */
  const [coming, setComing] = useState(false)
  const lastVideoId = useRef<string | undefined>(undefined)
  /** The picture as last drawn for its own video, for it to go as it was. */
  const lastPicture = useRef<React.ReactElement | null>(null)
  /** What waits for the last recording's player to be off the page. */
  const whenGone = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (playback != null) return
    whenGone.current?.()
    whenGone.current = undefined
  }, [playback])
  useEffect(() => {
    if (videoId == null || nonMemberView || props.signedIn !== true) return
    const forVideoId = videoId
    let live = true
    const another =
      lastVideoId.current != null && lastVideoId.current !== videoId
    lastVideoId.current = videoId
    if (another && picturedFor.current === videoId) {
      // Chosen again before it had gone: it stays, and the black goes, at
      // once or as its player lands.
      if (landing.current) landRef.current?.()
      else setComing(false)
      setPlaybackFailedFor(undefined)
      return
    }
    if (another) setComing(true)
    const clear = (): void => {
      setPlayback(undefined)
      setPlaybackFor(undefined)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    // Its player goes in a draw of its own, before the next one's address.
    const gone = outgoingRef.current
      ? new Promise<void>(resolve => {
          whenGone.current = resolve
          timer = setTimeout(clear, SHOW_MOTION.duration)
        })
      : undefined
    if (gone == null) clear()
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
      .then(async found => {
        asked.answered(playbackOutcome(found))
        if (gone != null) await gone
        if (!live) return
        if (found.url == null && found.pending === true)
          pendingSince.current = { videoId: forVideoId, at: Date.now() }
        setPlayback(found)
        setPlaybackFor(forVideoId)
      })
      .catch(async (error: unknown) => {
        asked.failed(error)
        if (gone != null) await gone
        if (!live) return
        setPlayback(undefined)
        setPlaybackFailedFor(forVideoId)
      })
    return () => {
      live = false
      clearTimeout(timer)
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
  /** What the last read was asked for: the return and the frame before it. */
  const boxRead = useRef<string | undefined>(undefined)
  /** The read that is out, if one is. */
  const boxOut = useRef<object | undefined>(undefined)
  /**
   * After a read that failed, or whose figures are still being worked out: the
   * wait for the next, and how many so far.
   */
  const boxWait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const boxWaits = useRef(0)
  // One asked for another game, or by somebody else, answers nothing here.
  useEffect(
    () => () => {
      if (boxOut.current != null || boxWait.current != null)
        boxRead.current = undefined
      boxOut.current = undefined
      clearTimeout(boxWait.current)
      boxWait.current = undefined
      boxWaits.current = 0
    },
    [client, gameId, nonMemberView, props.signedIn]
  )
  // Left and chosen again, the section reads at once what it waited for.
  useEffect(() => {
    if (boxWait.current == null) return
    clearTimeout(boxWait.current)
    boxWait.current = undefined
    boxRead.current = undefined
  }, [tab])
  useEffect(() => {
    if (
      tab !== 'boxScore' ||
      !gameLoaded ||
      nonMemberView ||
      props.signedIn !== true ||
      // One at a time: what is heard meanwhile is read once it has answered.
      boxOut.current != null
    )
      return
    // Kept, but for a name corrected on a screen pushed over this one, or a
    // play heard since. It stays on show while it is read again, so that what
    // changed in it eases.
    const wanted = `${reveals} ${boxNews.current}`
    if (box != null && boxRead.current === wanted) return
    boxRead.current = wanted
    clearTimeout(boxWait.current)
    boxWait.current = undefined
    const read = {}
    boxOut.current = read
    // What it shows may be out of date, and nothing more may be heard.
    const readAgain = (): void => {
      boxWait.current = setTimeout(
        () => {
          boxWait.current = undefined
          boxRead.current = undefined
          setBoxTurn(turn => turn + 1)
        },
        Math.min(REREAD_FIRST_MS * 2 ** boxWaits.current, REREAD_MAX_MS)
      )
      boxWaits.current++
    }
    client
      .boxScore(gameId)
      .then(rows => {
        if (boxOut.current !== read) return
        setBox(rows)
        // The server works the figures out after the plays change, and says
        // nothing once it has: until then these are of the plays before.
        if (rows.stats?.status === 'pending') readAgain()
        else boxWaits.current = 0
      })
      .catch(() => {
        if (boxOut.current !== read) return
        setBox(held => held ?? { batting: [], pitching: [], stats: undefined })
        readAgain()
      })
      .finally(() => {
        if (boxOut.current !== read) return
        boxOut.current = undefined
        setBoxTurn(turn => turn + 1)
      })
  }, [
    box,
    boxTurn,
    client,
    nonMemberView,
    gameId,
    gameLoaded,
    tab,
    reveals,
    props.signedIn
  ])

  const playbackUrl = playback?.url ?? null
  /** The address of the video chosen, once it is known. */
  const chosenUrl = outgoing ? null : playbackUrl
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
    (playingCodecs != null || chosenUrl != null || videoStatus !== 'live')
  /** What stands in the picture's place, while there is none to show. */
  const notice = unsupported
    ? 'unsupported'
    : playback == null || outgoing
      ? offline || playbackFailedFor === videoId
        ? 'offline'
        : 'gettingReady'
      : gettingReady
        ? 'gettingReady'
        : chosenUrl == null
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
   * - The angle switch's own clearing of `resumeAt`, at the end of a
   *   successful resume, re-ran the effect and undid the resume it had just
   *   finished.
   *
   * Reading them through refs means the source is attached exactly when the
   * source changes, and nothing else can reach in and restart it.
   */
  const resumeAtRef = useRef(resumeAt)
  /**
   * Where the viewer last asked to be, for the player to be put at: the last
   * one asked for is the only one, and until a player has been put there it
   * is where they are, whatever a player says. Into the ref as well, for a
   * source attached or loaded before the state has rendered.
   */
  const goTo = useCallback((place: Place | undefined): void => {
    resumeAtRef.current = place
    setResumeAt(place)
  }, [])
  /**
   * The attached player is still on its way to its resume: until it lands,
   * the time it reads is not the viewer's.
   */
  const landing = useRef(false)
  /**
   * Videos is the section shown. Another one chosen slides in beside it, and
   * its player is there, still loading, until that has landed: the place kept
   * for the way back is not that player's to take.
   */
  const watching = useRef(false)
  watching.current = tab === 'watch'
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
    goTo(undefined)
    viewerWants.current = false
  }, [gameId, goTo])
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
  /** The attached stream's own mapping onto the wall clock, from its dates. */
  const mappingRef = useRef<{ videoId?: string; mapping: WallMapping } | null>(
    null
  )
  /** The server's wall timeline for it, as its board has it. */
  const timelineRef = useRef<{
    videoId: string | undefined
    timeline: WallTimeline | null
  } | null>(null)
  /** Puts the attached player at its resume, once it can be put there. */
  const landRef = useRef<(() => void) | null>(null)
  const takeTimeline = useCallback((timeline: WallTimeline | null): void => {
    timelineRef.current = { videoId: placeFor.current.videoId, timeline }
    landRef.current?.()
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
      (mappingRef.current?.videoId === of.id
        ? mappingRef.current.mapping
        : null) ??
      fromStart(of)
    )
  }

  /** Whether the time the attached player reads is the viewer's place. */
  const settled = useCallback(
    (): boolean =>
      watching.current &&
      !suspended.current &&
      !outgoingRef.current &&
      !landing.current,
    []
  )

  /**
   * Where the viewer is in the recording chosen. Everything that leaves it
   * (another section, another camera, scoring, the full-screen player) asks
   * here, not the player: that may still be the last recording's, going to
   * black, or a new one that has not landed and reads 0, or the moment a
   * phone opened it at, paused, and then the place is where it is going.
   */
  const placeNow = (): Place | undefined => {
    if (video == null) return undefined
    const resume = resumeAtRef.current
    if (resume?.videoId === video.id) return resume
    const player = outgoingRef.current ? null : playerRef.current
    const stands =
      player == null
        ? undefined
        : {
            videoId: video.id,
            // One the phone app's absence stopped can have lost its place.
            sec: player.leftOffSec ?? player.currentTime,
            // It is still wanted. One loading itself afresh reads paused, of
            // itself.
            playing:
              player.interrupted === true ||
              (recovering.current ? viewerWants.current : !player.paused)
          }
    if (
      player != null &&
      !landing.current &&
      (player.currentTime > 0 || player.readyState >= HAVE_METADATA)
    )
      return stands
    // An address's moment, before its video has loaded.
    if (
      startAtSec != null &&
      startAtSec > 0 &&
      !startedFromLink.current &&
      video.id === initialVideoId
    )
      return {
        videoId: video.id,
        sec: startAtSec,
        playing: player == null ? props.autoPlay !== false : viewerWants.current
      }
    // One loading itself afresh reads 0, paused.
    return stands != null && lastTimeFor.current === video.id
      ? {
          ...stands,
          sec: player?.leftOffSec ?? lastTime.current,
          playing: viewerWants.current || player?.interrupted === true
        }
      : stands
  }

  /** A place in the recording chosen, in seconds into it. */
  const secOf = (of: VideoSummary, place: Place): number =>
    place.sec ??
    (place.wallMs == null
      ? null
      : landingSec(of, inlineMapping(of), place.wallMs)) ??
    0

  useEffect(() => {
    const element = playerNode
    if (element == null) return
    const onTime = (): void => {
      if (settled() && element.currentTime > 0) {
        lastTime.current = element.currentTime
        lastTimeFor.current = placeFor.current.videoId
      }
    }
    // A seek of the viewer's own is where they are instead. Not ten seconds
    // either way of a player still to land: that is from no place of theirs.
    const stopHearing = onExplicitSeek(element, () => {
      if (outgoingRef.current) return
      if (landing.current && markedSeek(element) === 'seek_by') return
      const plays = landing.current && resumeAtRef.current?.playing === true
      landing.current = false
      goTo(undefined)
      if (plays) playAttached.current?.()
    })
    const onPlay = (): void => {
      viewerWants.current = true
    }
    const onPause = (): void => {
      // A browser's player says pause as it is reset; a phone's reload says
      // nothing, so a pause heard during one is a pause.
      if (suspended.current || (recovering.current && Platform.OS === 'web'))
        return
      viewerWants.current = false
    }
    element.addEventListener('timeupdate', onTime)
    // One sent to a moment its address never brings has no time update there.
    element.addEventListener('seeking', onTime)
    element.addEventListener('play', onPlay)
    element.addEventListener('pause', onPause)
    return () => {
      stopHearing()
      element.removeEventListener('timeupdate', onTime)
      element.removeEventListener('seeking', onTime)
      element.removeEventListener('play', onPlay)
      element.removeEventListener('pause', onPause)
    }
  }, [playerNode, goTo, settled])

  // Uncovered once the picture is at that moment: the resume sets its time
  // and the player draws the frame there a moment later, when it says the
  // seek is done.
  const arriving = coming && chosenUrl != null
  useEffect(() => {
    if (!backFromGrid && !arriving) return
    // One chosen in a hurry can leave the resume of the one before it.
    if (resumeAt != null && (backFromGrid || resumeAt.videoId === videoId))
      return
    const element = playerNode
    // Another recording's player is about to be drawn, or is loading.
    const loading =
      arriving && (element == null || element.readyState < HAVE_METADATA)
    if (loading && element == null) return
    const uncover = (): void => {
      setBackFromGrid(false)
      setComing(false)
    }
    // Gone already, or never on its way: nothing to wait for. A browser's
    // player says when its seek is done and over, and the event for it may
    // have come before this listened.
    if (
      element == null ||
      (!loading &&
        (element.readyState < HAVE_METADATA ||
          (element as { seeking?: boolean }).seeking === false))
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
    // Another recording may start where it opens, with nothing to seek.
    if (arriving) element.addEventListener('canplay', landed)
    return () => {
      element.removeEventListener('seeked', uncover)
      element.removeEventListener('timeupdate', landed)
      element.removeEventListener('canplay', landed)
    }
  }, [backFromGrid, arriving, resumeAt, videoId, playerNode])
  // And never longer than this from the close, whatever the resume does: one
  // that cannot land must not leave the card black.
  useEffect(() => {
    if (!backFromGrid && !arriving) return
    const timer = setTimeout(() => {
      setBackFromGrid(false)
      setComing(false)
    }, UNCOVER_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [backFromGrid, arriving])

  /**
   * Where the player stood as its screen was covered, read from the element
   * before the source is detached (a layout effect runs before the detach's
   * cleanup): the last time update can be a moment behind, and a play the
   * page started itself is not an intent the viewer stated. A picture the
   * app's absence stopped was playing, at the place it was left, though its
   * return has not played it yet: a link opened from outside the app covers
   * the game first. `unplayed` is such a live game left while still opening:
   * it has no place, and joins at its live point. One that has not landed
   * keeps the resume it is waiting for.
   */
  const covered = useRef<Place | 'unplayed' | undefined>(undefined)
  /**
   * Whether this screen's player has had its source. A screen mounted out
   * of sight (beneath the top) has played nothing: it keeps the moment it
   * was opened at (`startAtSec`) rather than standing down at 0.
   */
  const attached = useRef(false)
  /**
   * The video playing when its player gave up on the address, and whether the
   * viewer was watching it: the new address picks up as it was. A recording
   * resumes at its moment; a live game rejoins at its live point, which the
   * first play gives, unless the app's absence stopped it, or the viewer had
   * paused it before or during one: then it resumes where the viewer left, as
   * a recording does, and the paused one stays paused.
   */
  const gaveUpOn = useRef<{ videoId: string; live: boolean } | null>(null)
  gaveUpOn.current =
    videoId == null ? null : { videoId, live: freshStatus === 'live' }
  const playAfterAddress = useRef(false)
  useLayoutEffect(() => {
    const element = playerNode
    const place = standDown && element != null ? placeNow() : undefined
    covered.current =
      place == null || element == null
        ? undefined
        : place === resumeAtRef.current
          ? place
          : showAngles
            ? undefined
            : element.interrupted === true &&
                element.leftOffSec == null &&
                gaveUpOn.current?.live === true &&
                lastTimeFor.current !== place.videoId
              ? 'unplayed'
              : {
                  videoId: place.videoId,
                  sec:
                    element.leftOffSec ??
                    (element.currentTime > 0 ||
                    lastTimeFor.current !== place.videoId
                      ? place.sec
                      : lastTime.current),
                  playing: viewerWants.current || place.playing
                }
    // Only as it is covered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerNode, onShow, showAngles])

  useEffect(() => {
    const element = playerNode
    if (element == null || !standDown || video == null || !attached.current)
      return
    // Where it had got to, so the re-attach on the way back picks it up. The
    // source itself is detached below — four tiles on a phone should not be
    // sharing the decoder with a fifth player nobody is looking at.
    if (covered.current === 'unplayed') playAfterAddress.current = true
    else
      goTo(
        covered.current ?? {
          videoId: video.id,
          sec: element.leftOffSec ?? lastTime.current,
          playing: viewerWants.current || element.interrupted === true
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
    attached.current = true
    const { videoId, playbackFor: forId } = placeFor.current
    const resumes =
      forId === videoId &&
      videoId != null &&
      resumeAtRef.current?.videoId === videoId
    landing.current = resumes
    // The first attach of a video only: a new address for it (the player gave
    // up) plays as the viewer had it, `playAgain`, paused or not.
    const firstAttach = autoPlayedFor.current !== videoId
    autoPlayedFor.current = videoId
    // Only this attachment may answer a refused play. A detached picture
    // must not restart after its metadata or play promise arrives late.
    let current = true
    const play = (): void => {
      if (!current || suspended.current) return
      const refused = (error: unknown): boolean =>
        error instanceof Error && error.name === 'NotAllowedError'
      // Refused silent too, it stands paused until the viewer plays it.
      const stays = (): void => {
        if (current && element.paused) viewerWants.current = false
      }
      Promise.resolve(element.play()).catch((error: unknown) => {
        if (!refused(error)) return
        playbackOf(element)?.refused()
        if (!current) return
        if (element.muted) {
          stays()
          return
        }
        element.muted = true
        setCardSound(false)
        element.play().catch((again: unknown) => {
          if (refused(again)) stays()
        })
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
    const timelineTimer = setTimeout(() => {
      timelineDone = true
      landRef.current?.()
    }, MAPPING_WAIT_MS)
    const noDates = (): void => {
      if (datesDone) return
      datesDone = true
      clearTimeout(datesTimer)
      landRef.current?.()
    }
    const datesTimer = setTimeout(noDates, MAPPING_WAIT_MS)
    let attaching = true
    let refused = false
    const detach = attach(
      element,
      playbackUrl,
      () => {
        // The address failed while the page was covered. What waits for this
        // attachment, a place or a play, waits for the next address instead.
        if (attaching) {
          refused = true
          const waiting = resumeAtRef.current
          if (waiting != null && waiting.videoId === placeFor.current.videoId)
            viewerWants.current = waiting.playing || playOnEntry
          else if (playAgain) viewerWants.current = true
          playAfterAddress.current = playAgain || playOnEntry
          setAddressAttempt(attempt => attempt + 1)
          return
        }
        const gaveUp = gaveUpOn.current
        // Stopped by the app's absence, it is still wanted.
        const interrupted = element.interrupted === true
        if (interrupted) viewerWants.current = true
        // One still wanted is not the viewer's pause: a reload has stopped it.
        const pausedAt = viewerWants.current ? null : element.pausedPlaceSec
        playAfterAddress.current = viewerWants.current
        // Only once it has played: before that, a link's moment or a resume
        // still pending is where the new address goes, not the start.
        if (
          gaveUp != null &&
          (!gaveUp.live || interrupted || pausedAt != null) &&
          !landing.current &&
          lastTimeFor.current === gaveUp.videoId
        ) {
          goTo({
            videoId: gaveUp.videoId,
            sec: element.leftOffSec ?? pausedAt ?? lastTime.current,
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
          mappingRef.current =
            mapping == null ? null : { videoId: forId, mapping }
          if (mapping == null) noDates()
          else landRef.current?.()
        },
        isLive: placeFor.current.isLive,
        codecs: codecsRef.current,
        startAtLiveEdge:
          !(resumeAtRef.current?.videoId === placeFor.current.videoId) &&
          !(startAtSecRef.current != null && startAtSecRef.current > 0)
      }
    )
    attaching = false

    const waited = pendingSince.current
    if (waited != null && waited.videoId === videoId) {
      playbackOf(element)?.pending(Date.now() - waited.at)
      pendingSince.current = undefined
    }

    // A wall time: where it falls in this source is known once the source
    // says how it maps onto the wall clock — as `inlineMapping`, the server's
    // wall timeline, or that it has none, then its stream's dates, then its
    // start — and it is sought only once the footage there can be sought to.
    // The angle it came from was placed by its timeline, and a live stream's
    // dates run seconds behind its frames: landing by them put a switch 4.5 s
    // before the moment.
    const mappingOf = (placed: VideoSummary): WallMapping | null => {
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
      if (mappingRef.current != null) return mappingRef.current.mapping
      if (!datesDone) return null
      return fromStart(placed, end)
    }
    /** The footage has had its time to reach the moment. */
    let footageDone = false
    /** Seconds into this source of a wall time, once it can be sought to. */
    const reached = (placed: VideoSummary, wallMs: number): number | null => {
      const by = mappingOf(placed)
      if (by == null) return null
      let target =
        landingSec(placed, by, wallMs, placed.status === 'live') ??
        resumeSecondsAt(placed, wallMs, element.duration)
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
      if (seekable == null || target <= seekable + SEEKABLE_SLACK_SEC)
        return target
      // Nor for long where its length is not known: on the newest there is.
      return footageDone ? seekable : null
    }
    // Its metadata is in once it says so, whatever `readyState` reads.
    let metadata = false
    let footageTimer: ReturnType<typeof setTimeout> | undefined
    // To wherever the viewer has asked for by now: another camera and back,
    // or a highlight, can have moved it since the source was attached.
    const land = (): void => {
      const to = resumeAtRef.current
      const placed = placeFor.current.video
      if (!watching.current || !metadata || !landing.current) return
      if (to == null || placed == null) return
      if (to.videoId !== forId || placed.id !== forId) return
      const target =
        to.sec ?? (to.wallMs == null ? 0 : reached(placed, to.wallMs))
      if (target == null) return
      landing.current = false
      goTo(undefined)
      // As the viewer's own seek, so nothing that joins a live stream at
      // its edge takes it back; reported as the restore it is.
      seekTo(element, target, 'restore')
      if (to.playing) play()
    }
    const loaded = (): void => {
      metadata = true
      footageTimer ??= setTimeout(() => {
        footageDone = true
        land()
      }, UNCOVER_MS)
      land()
    }
    // It loads itself afresh: its metadata is to come again, and is heard
    // after what puts the player back where it was has heard it.
    const reloading = (): void => {
      metadata = false
      element.removeEventListener('loadedmetadata', loaded)
      element.addEventListener('loadedmetadata', loaded)
    }
    const reloads = ['emptied', 'reopened'] as const
    const landsOn = ['progress', 'durationchange', 'timeupdate'] as const
    landRef.current = land
    for (const name of landsOn) element.addEventListener(name, land)
    for (const name of reloads) element.addEventListener(name, reloading)
    element.addEventListener('loadedmetadata', loaded)
    const stand = (): void => {
      current = false
      recovering.current = false
      if (playAttached.current === play) playAttached.current = null
      clearTimeout(datesTimer)
      clearTimeout(timelineTimer)
      clearTimeout(footageTimer)
      if (landRef.current === land) landRef.current = null
      for (const name of landsOn) element.removeEventListener(name, land)
      for (const name of reloads) element.removeEventListener(name, reloading)
      element.removeEventListener('loadedmetadata', loaded)
      detach()
    }
    if (refused) return stand
    if (element.readyState >= HAVE_METADATA) loaded()
    if (resumes) return stand

    // A link to a moment: start there, and start playing, because that is
    // what the person who sent the link meant by sending it. An explicit
    // paused return from another page keeps that intent instead.
    const linkAt = startAtSecRef.current
    if (linkAt != null && linkAt > 0 && !startedFromLink.current) {
      if (firstAttach ? autoPlayRef.current !== false : playAgain)
        viewerWants.current = true
      // Started once it has run: a source swapped before its metadata (an
      // address failing over) waits again for the next one's.
      const jump = (): void => {
        // A highlight chosen while it waited is where the viewer wants to
        // be, and lands there itself.
        if (startedFromLink.current) return
        startedFromLink.current = true
        element.currentTime = linkAt
        if (viewerWants.current) play()
      }
      if (element.readyState >= HAVE_METADATA) jump()
      else element.addEventListener('loadedmetadata', jump, { once: true })
      return () => {
        element.removeEventListener('loadedmetadata', jump)
        stand()
      }
    }

    // A live game reached by its Videos address plays as it would from a tap
    // on Videos: a viewer following a link to a game in progress came to
    // watch it, and a still first picture looks like a broken stream.
    const asked =
      firstAttach &&
      (autoPlayRef.current === true ||
        (autoPlayRef.current === 'live' && playingLive.current))
    if (playOnEntry || playAgain || asked) {
      viewerWants.current = true
      // Silent unless a highlight brought it here, which every browser lets
      // start on its own; heard, it falls back to silent if refused. If it
      // will not start at all, a tap opens the player, and saying so would
      // be noise.
      const start = (): void => {
        if (viewerWants.current) play()
      }
      element.addEventListener('loadedmetadata', start, { once: true })
      start()
      return () => {
        element.removeEventListener('loadedmetadata', start)
        stand()
      }
    }
    return stand
  }, [playbackUrl, playerNode, standDown, gameId, goTo, attach])

  // Back on Videos before its player had gone: one still on its way lands
  // now, and one that had landed has played on, and is where the viewer is.
  useEffect(() => {
    if (tab !== 'watch' || playAttached.current == null) return
    if (landing.current) landRef.current?.()
    else if (!outgoingRef.current) goTo(undefined)
  }, [tab, goTo])

  /**
   * A second of one recording as a place in another: the same moment. As a
   * wall time, from the first one's own mapping: where it falls in the other
   * is known only once that one is attached. A recording with no start, on
   * either side, copies the position instead.
   */
  const placeIn = (
    to: VideoSummary,
    of: VideoSummary,
    sec: number,
    playing: boolean,
    wallMs?: number
  ): Place & { openSec: number } => {
    const from = inlineMapping(of)
    const openSec = sameMoment(of, to, sec, { from })
    const at =
      of.startAt == null || to.startAt == null
        ? null
        : (wallMs ?? switchTarget(of, from, sec))
    return {
      videoId: to.id,
      ...(at == null ? { sec: openSec } : { wallMs: at }),
      openSec,
      playing
    }
  }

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
    if (props.highlightUntil != null && next.id !== current?.id)
      onAngles?.({ highlightUntil: null })
    if (next.id === current?.id) {
      setVideo(next)
      return
    }
    // Chosen again before it had gone: its player is still where it was.
    if (
      player != null &&
      outgoingRef.current &&
      picturedFor.current === next.id &&
      !landing.current
    ) {
      goTo(undefined)
      setVideo(next)
      onMoment?.(next.id, Math.round(player.currentTime))
      return
    }
    const place = placeNow()
    if (current == null || place == null) {
      setVideo(next)
      // Public previews have no player, but their selected camera still belongs
      // in the address so sign-in can return to it.
      onMoment?.(next.id, 0)
      return
    }
    // Worked out before the swap, and handed to the effect that attaches the
    // new source. Listening for `loadedmetadata` here does not work: changing
    // the video re-runs `attachHls`, which resets the element *after* the
    // listener has fired, so the seek was being undone a moment later.
    const there = placeIn(
      next,
      current,
      secOf(current, place),
      place.playing,
      place.wallMs
    )
    goTo(there)
    setVideo(next)
    // The address names the angle, so it has to follow the angle. Without
    // this it went on naming the one you switched away from, and copying the
    // link mid-game handed somebody a different camera.
    onMoment?.(next.id, Math.round(there.openSec))
  }

  /**
   * The full-screen player, with this picture alone, at `sec` into it: the
   * videos page's picture has no controls of its own, and a tap on it is
   * what watching it means.
   */
  const openPlayer = (sec: number, untilSec?: number, of = video): void => {
    if (of == null) return
    // Its wall times by its own mapping, which knows where a stream's gaps
    // and discontinuities are, as its start time does not.
    const mapping = inlineMapping(of)
    onAngles?.({
      angles: [of.id],
      audio: of.id,
      zoom: null,
      at: null,
      from: {
        videoId: of.id,
        sec,
        wallMs: mapping.wallAt(sec),
        ...(untilSec == null
          ? {}
          : { untilSec, untilWallMs: mapping.wallAt(untilSec) })
      },
      highlightUntil: null
    })
  }

  /** Whether a recording was running at a wall time, and not cut off then. */
  const filmed = (of: VideoSummary, wallMs: number): boolean => {
    const mapping = inlineMapping(of)
    const mapped = mapping.secAt(wallMs)
    // A moment in a gap maps to the first picture after it.
    const shows = mapped == null ? null : mapping.wallAt(mapped)
    if (shows != null && Math.abs(shows - wallMs) > FILMED_SLACK_MS)
      return false
    const sec = mapped ?? secondsAt(of, wallMs)
    return (
      sec == null ||
      (sec >= 0 && (of.durationSec == null || sec <= of.durationSec))
    )
  }

  const jumpTo = (highlight: Highlight): void => {
    if (props.signedIn === null) return
    if (nonMemberView || !props.signedIn) {
      askMembership('videos')
      return
    }
    if (video == null) return
    setActiveEventId(highlight.eventId)
    // Its own object, so the same play chosen again starts its time again.
    setChosen({ ...highlight, videoId: highlightsFor })
    chosenPlayed.current = 0
    // Its seconds are the listed video's.
    const { startOffsetSec, endOffsetSec } = highlight
    const listed = game?.videos.find(({ id }) => id === highlightsFor)
    let to = video
    let place: Place = { videoId: to.id, sec: startOffsetSec, playing: true }
    if (listed != null && listed.id !== video.id) {
      const there = placeIn(video, listed, startOffsetSec, true)
      // A camera that did not film the play leaves it to the one that did.
      if (there.wallMs == null || filmed(video, there.wallMs)) place = there
      else {
        to = listed
        place = { ...place, videoId: to.id }
      }
    }
    const sec = secOf(to, place)
    // The address follows, so the moment somebody is looking at is the moment
    // they can send to somebody else.
    onMoment?.(to.id, Math.round(sec))
    // The viewer has chosen where to be: a re-attach later (an address
    // failing over) is not to send them back to a link's moment, this
    // highlight's included, once they have watched on.
    startedFromLink.current = true
    // The picture goes there too: in the app so it is there on the way back,
    // in a browser because that is where it is watched. A recording still on
    // its way goes there as it lands, and the last one's player is left
    // alone; so does one whose stream has yet to say how long it is, which
    // can drop a seek made sooner.
    const player =
      outgoingRef.current || to !== video ? null : playerRef.current
    if (player != null) seekTo(player, sec)
    const waits = player == null || player.readyState < HAVE_METADATA
    if (player != null) landing.current = waits
    goTo(waits ? place : undefined)
    if (to !== video) {
      // Its player may not have gone yet: that one is put there.
      if (picturedFor.current === to.id) landing.current = true
      setVideo(to)
    }
    // In a browser it is heard, as the full-screen player would have been:
    // the sound goes on inside the tap, the one moment a browser lets it
    // start.
    const canPlay = to === video ? playable : playableHere(to.codecs)
    const inPicture = canPlay && !highlightOpensFullScreen()
    if (inPicture) setCardSound(true)
    // Only when it can play here at all, as the picture's own tap: otherwise
    // the player opens on a picture that can only say it cannot. The address
    // here is the shown camera's: one gone back to asks for its own.
    if (!canPlay || (to === video && playback?.url == null)) return
    // In the app, watched in the full-screen player from the play on, which
    // closes at the highlight's end. In a browser, in the picture, where it is.
    if (highlightOpensFullScreen()) {
      openPlayer(
        sec,
        endOffsetSec == null ? undefined : sec + endOffsetSec - startOffsetSec,
        to
      )
      return
    }
    if (player == null) return
    player.muted = false
    player.play().catch(() => undefined)
  }

  // A mounted row keeps the handler it was drawn with, and this one reads what
  // the page is showing.
  const latestJump = useRef(jumpTo)
  latestJump.current = jumpTo
  const jump = useCallback((highlight: Highlight) => {
    latestJump.current(highlight)
  }, [])
  const highlightExtraData = useMemo(
    () => ({ activeEventId, signedIn: props.signedIn }),
    [activeEventId, props.signedIn]
  )
  const renderHighlight = useCallback(
    (highlight: Highlight) => (
      <HighlightRow
        highlight={highlight}
        active={highlight.eventId === activeEventId}
        disabled={props.signedIn === null}
        onJump={jump}
      />
    ),
    [activeEventId, jump, props.signedIn]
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
  if (highlightUntil == null) highlightVideo.current = undefined
  else highlightVideo.current ??= initialVideoId
  useEffect(() => {
    if (highlightUntil == null || video == null || standDown) return
    if (video.id !== highlightVideo.current) return
    if (playback?.url == null || !playable) return
    // The web plays it in the picture, which the page already opens at the
    // highlight and plays: there is no full screen to open, only the frame
    // to take it off — once its video is here, as the app's open is, and not
    // while the shell is still putting this page in the history, which an
    // update in place then would overwrite.
    if (!highlightOpensFullScreen()) {
      onAngles?.({ highlightUntil: null })
      return
    }
    openPlayer(startAtSec ?? 0, highlightUntil)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightUntil, video?.id, playback?.url, playable, standDown])

  // The chosen play's full account clears itself a minute and a half after the
  // moment it seeks to — measured in **played** time, not wall clock. A timer
  // would run down while the video is paused and the description would be gone
  // by the time anybody looked back at it. Another camera's player than the
  // one it is listed for has the play at another second of its own, and takes
  // the time on from the last's.
  useEffect(() => {
    const player = playerNode
    if (player == null || chosen == null) return
    let start: number | undefined
    const onTime = (): void => {
      if (!settled()) return
      // One the phone app's absence stopped can have lost its place.
      const now = player.leftOffSec ?? player.currentTime
      start ??=
        placeFor.current.videoId === chosen.videoId
          ? chosen.startOffsetSec
          : now - chosenPlayed.current
      const since = now - start
      // A player can say it is at the play a hair before it.
      if (since < -SEEK_TOLERANCE || since > DESCRIPTION_SECONDS)
        setChosen(undefined)
      else chosenPlayed.current = since
    }
    player.addEventListener('timeupdate', onTime)
    return () => {
      player.removeEventListener('timeupdate', onTime)
    }
  }, [chosen, playerNode, settled])

  // The game's sponsorship, for the card and the grid of angles alike: the
  // game's league's, signed in, kept up to date while any angle is live.
  const { sponsors } = useGameSponsors(
    client,
    props.signedIn === true ? gameId : null,
    video?.status === 'live' ||
      game?.videos.some(each => each.status === 'live') === true
  )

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
  const picture =
    notice != null || playbackUrl == null ? null : (
      // No controls of its own: the card's press grid is its controls.
      // Silent until its sound square says otherwise, so it leaves the
      // phone's audio session to whatever was playing.
      <VideoView
        // A phone's detach leaves its player holding the stream, so the
        // angles take the address away; the resume brings the moment back
        // when they close.
        source={heldSource(playbackUrl, {
          anglesUp: showAngles,
          platform: Platform.OS
        })}
        onHandle={takePlayer}
        controls={false}
        muted={!cardSound}
        live={freshStatus === 'live'}
        // A phone opens the new address at the moment it is going to, not at
        // the recording's first frame. Read with the game's own status, as
        // `live` is.
        openAtSec={cardOpenSec(
          resumeAt,
          video == null
            ? undefined
            : { ...video, status: freshStatus ?? video.status }
        )}
      />
    )
  if (!outgoing) lastPicture.current = picture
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

  const selectSection = (next: Tab): void => {
    watchPlayRequest.current = next === 'watch' ? gameId : null
    // Leaving the video unmounts it, so where it had got to is written
    // down here and picked up by the attach that follows the remount.
    // Without this you came back to the start of the game, which is a
    // poor reward for having looked at the box score.
    const player = playerRef.current
    if (next === 'watch') {
      const resume = resumeAtRef.current
      if (resume != null) goTo({ ...resume, playing: true })
      // A quick return can reuse the outgoing tab's still-mounted player.
      // It needs the new intent even when no attachment effect runs.
      if (player != null && playAttached.current != null) {
        watchPlayRequest.current = null
        viewerWants.current = true
        playAttached.current()
      }
    }
    if (next !== 'watch') {
      const place = placeNow()
      if (place != null) goTo(place)
    }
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
        ref={measureHeroRow}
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
          holdHeroRowWidth(event.nativeEvent.layout.width)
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
                const place = placeNow()
                props.onScoreGame?.(
                  place != null && video != null
                    ? {
                        videoId: video.id,
                        at: secOf(video, place),
                        autoPlay: place.playing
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
      askMembership('replay')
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

  // A forfeit's official scores head the page; its played runs are in the
  // box score's line score.
  const official = officialOf(game)
  const heroCard =
    game.eventKind === 'event' ? (
      <Card testID="event-hero" style={styles.eventHero}>
        <EventTitleRow
          title={eventName(game)}
          onSettings={canManageSchedule ? props.onSettings : undefined}
        />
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
      <HandedHeroCard
        gameId={gameId}
        handover={heroHandover}
        testID="event-hero"
        onSettings={canManageSchedule ? props.onSettings : undefined}
        awayTeamId={game.awayTeamId}
        homeTeamId={game.homeTeamId}
        awayName={game.awayTeamName}
        homeName={game.homeTeamName}
        awayScore={official?.awayScore ?? game.awayScore}
        homeScore={official?.homeScore ?? game.homeScore}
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
  const tabIndex = sectionIndex(
    drawnPills.current,
    pills,
    tab,
    drawnSection.current
  )
  sectionNow.current = { id: tab, index: tabIndex }
  pillsNow.current = pills
  const tabs = (
    <PillTabs
      tabs={pills}
      selected={tab}
      onSelect={next => {
        if (
          next !== 'recap' &&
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
      easesTabs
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
            if (props.signedIn !== null) askMembership('videos')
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
          <LiveMark shown={isLive} />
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
          playable={chosenUrl != null && playable}
          // Kept for as it lands, and for whatever leaves it before then.
          onPlayPress={plays => {
            viewerWants.current = plays
            const resume = resumeAtRef.current
            if (landing.current && resume != null)
              goTo({ ...resume, playing: plays })
          }}
          onOpen={
            chosenUrl == null || !playable
              ? undefined
              : () => {
                  const place = placeNow()
                  openPlayer(
                    place == null || video == null
                      ? lastTime.current
                      : secOf(video, place)
                  )
                }
          }
        >
          <LiveMark shown={isLive} />
          {outgoing ? lastPicture.current : picture}
          {debug && picture != null ? (
            <SinglePlayerReadout element={playerNode} state={debugState} />
          ) : null}
          {/* Black over the last recording's picture as another is chosen,
              and off the new one once it is there. And while the full-screen
              player is up, its source detached, and on its way back to where
              that player left it: the frame it had before, or the
              recording's first, is not that moment, and a sheet pulled down
              shows this card. It fades in as the grid's sheet slides up over
              the card, and off the restored picture once it lands. */}
          <PictureCover
            shown={backFromGrid || showAngles || outgoing || coming}
            testID="gameVideoLanding"
          />
          <PictureState
            // Told apart by its words too, which change as another of the
            // game's videos becomes one this browser can play.
            state={notice === 'unsupported' ? cannotPlay : notice}
            testID={
              notice === 'gettingReady'
                ? 'gameVideoWaiting'
                : notice === 'offline'
                  ? 'gameVideoPosterOffline'
                  : undefined
            }
          >
            {notice === 'gettingReady' ? (
              <ActivityIndicator color={ON_PICTURE} />
            ) : notice === 'offline' ? (
              // Offline, or the address could not be read: the poster the
              // phone keeps, not a spinner that never ends.
              <VideoPoster
                uri={playing?.posterUrl}
                size="hero"
                time={
                  playing?.durationSec == null
                    ? undefined
                    : timecode(playing.durationSec)
                }
              />
            ) : (
              // Nothing here can decode it, or the row says there is a video
              // and its files are not there: said, rather than a black
              // picture that never explains itself.
              <Text style={[styles.message, { color: ON_PICTURE }]}>
                {notice === 'unsupported'
                  ? cannotPlay
                  : lstrings.game_video_unavailable}
              </Text>
            )}
          </PictureState>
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
   * The take the chosen angles cover, so a moment can be written down.
   *
   * `t` means seconds into the game the angles are of — the same axis the
   * grid's own scrubber is drawn on — rather than seconds into any one file,
   * which is what it means beside `video=`. Only one of the two is ever on an
   * address.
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
      atMs={
        fromMs ??
        (takeWindow != null && startAtSec != null && startAtSec > 0
          ? takeWindow.fromMs + startAtSec * 1000
          : undefined)
      }
      onMoment={wallMs => {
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
        // The grid goes in the same commit as the picture's source is
        // attached again, which reads it before the state has rendered.
        goTo({ videoId: video.id, wallMs: atWallMs, playing })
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
        const resume = resumeAtRef.current
        if (video != null && atWallMs != null)
          goTo({ videoId: video.id, wallMs: atWallMs, playing })
        else if (video != null && resume != null) goTo({ ...resume, playing })
        onAngles?.({
          angles: [],
          audio: null,
          zoom: null,
          at: null,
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
      ) : tab === 'recap' ? (
        <GameRecapSection
          key={gameId}
          client={client}
          game={game}
          signedIn={props.signedIn}
          onSignIn={() => props.onSignIn?.()}
          read={recap}
          onRetry={retryRecap}
          onOpenClip={openClip}
          playerAbove={!recapLayout.short && openedClip != null}
          beside={
            recapLayout.short
              ? {
                  player: (
                    <RecapSidePlayer
                      client={client}
                      videos={game.videos}
                      open={openedClip}
                      width={recapLayout.videoWidth}
                      height={recapLayout.videoHeight}
                    />
                  ),
                  playerWidth: recapLayout.videoWidth,
                  sideWidth: recapLayout.sideWidth,
                  top: headerHeight + stripHeight,
                  shift: pinned.pillsShift,
                  column: columnSide,
                  insets
                }
              : undefined
          }
        />
      ) : tab === 'plays' ? (
        <PlaysTab
          key={gameId}
          client={client}
          game={game}
          signedIn={props.signedIn}
          onSignIn={() => props.onSignIn?.()}
          socket={props.socket}
          onLayout={onPlaysLayout}
          onToggleLine={onPlaysLineToggle}
          onEmpty={setPlaysEmpty}
          onGone={setPlaysGone}
        />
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
              fades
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
                  <PillBand
                    part={pinned.pillBand}
                    under={
                      recapLayout.short ? undefined : (
                        <RecapSlot
                          key={gameId}
                          client={client}
                          videos={game.videos}
                          open={openedClip}
                          drawn={pinned.pillBand.underDrawn}
                          {...recapPlayerSize(
                            Math.min(
                              width - columnSide.left - columnSide.right,
                              theme.rem(theme.maxContentWidthRem)
                            ),
                            height
                          )}
                        />
                      )
                    }
                  >
                    <View
                      onLayout={event => {
                        setStripHeight(event.nativeEvent.layout.height)
                      }}
                    >
                      {tabs}
                    </View>
                  </PillBand>
                  <TabPages
                    fades
                    // The recap's player sticks to the page's own scroller.
                    sticky={recapLayout.short}
                    page={tab}
                    index={tabIndex}
                  >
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
              shown={followPlays && !playsTail.following && !playsEmpty}
              bottom={screenBottom + theme.rem(1)}
              right={theme.rem(1)}
              onPress={resumePlays}
            />
          </View>
        </View>
      </LivePillHeld>
      {membershipSheet != null && props.signedIn !== null && (
        <VideoMembershipSheet
          key={membershipSheet.opening}
          visible={membershipSheet.visible}
          client={client}
          resource={membershipSheet.resource}
          signedIn={props.signedIn}
          teams={[
            { id: game.homeTeamId, name: game.homeTeamName },
            { id: game.awayTeamId, name: game.awayTeamName }
          ]}
          onSignIn={() => {
            props.onSignIn?.()
          }}
          onClose={() => {
            setMembershipSheet(last =>
              last == null ? last : { ...last, visible: false }
            )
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

/** One play: its picture and what happened, which seeks the video to it. */
const HighlightRow = memo(function HighlightRow(props: {
  highlight: Highlight
  active: boolean
  disabled: boolean
  onJump: (highlight: Highlight) => void
}): React.ReactElement {
  const { highlight, active, onJump, disabled } = props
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
        time={timecode(highlight.startOffsetSec)}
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
    }
  })
)
