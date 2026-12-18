import { asArray } from 'cleaners'
import React, {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState
} from 'react'
import { Text, View } from 'react-native'

import {
  asDivisionGame,
  asHomeLists,
  asUserMatch,
  type DivisionGame,
  type DivisionSummary,
  type HomeDivision,
  type HomeLeague,
  type HomeTeam,
  type LiveNow,
  type TeamStationClient,
  type TeamSummary,
  type UserMatch
} from '../../common/api'
import type { GroupKind, GroupRef } from '../../common/groupCreation'
import { windowHomeList } from '../../common/homeList'
import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import { creationIcons } from '../assets'
import {
  Button,
  ButtonIcon,
  Card,
  GameHeroCard,
  ListCard,
  ListRow,
  LivePill,
  Screen,
  SectionHeader,
  VideoPoster
} from '../components'
import { CreationCard } from '../components/CreationCard'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { columnSpace } from '../components/Screen'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { loggedFetch, playbackOutcome } from '../player/playbackFetchLog'
import { HOME_GUARDED, HOME_LISTS, HOME_RECENT } from '../sync/documentKeys'
import { OFFLINE_UNPLAYABLE, usePhoneOffline } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { UmpireMaskDrawing } from '../umpires/UmpireMaskDrawing'
import {
  gameStatusLine,
  matchupLines,
  matchupTitle,
  shortDate,
  winnerOf
} from './format'
import type { GameListOpenOptions } from './gameListOptions'
import {
  type HomeListExpanded,
  readHomeListExpanded,
  writeHomeListExpanded
} from './homeListExpanded'
import { recentGameIsCurrent } from './recentGameWindow'
import { runPagesOpened } from './runPages'

export interface HomeScreenProps {
  client: TeamStationClient
  onOpenTeam: (team: TeamSummary) => void
  onOpenDivision: (division: DivisionSummary) => void
  onOpenGame: (
    gameId: string,
    title: string,
    options?: GameListOpenOptions
  ) => void
  onCreateGroup?: (kind: GroupKind) => void
  onOpenGroup?: (ref: GroupRef) => void
  /**
   * A player the person is a guardian of, opened with no team: their whole
   * career rather than one team's part of it.
   */
  onOpenPlayer?: (userId: string, title: string) => void
  /** Home's lists loaded: the phone reads ahead what it needs offline. */
  onLoaded?: () => void
  /** The clock the Recent game's three days are measured on. */
  now?: () => number
  /**
   * Opens the umpire schedule. Given when the person umpires for a league,
   * and Home then offers it as Help Umpire.
   */
  onOpenUmpireSchedule?: () => void
  /** Opens an assessment the person rates players in, at its entry page. */
  onOpenAssessment?: (leagueId: string, id: string) => void
  /** Opens a started draft the person picks in. */
  onOpenDraft?: (leagueId: string, id: string) => void
}

/** A started assessment or draft the person takes part in. */
interface HomeRun {
  kind: 'assessment' | 'draft'
  id: string
  leagueId: string
  name: string
  leagueName: string
  leagueUri: string | null
}

/** The most leagues whose assessments and drafts Home reads at once. */
export const RUN_LEAGUES_AT_ONCE = 4

/**
 * How long Home's assessments and drafts hold for a return to it from a page
 * that could not have changed them.
 */
export const RUNS_FRESH_MS = 60_000

/** A live-list answer this slow is logged even when nothing changed. */
const SLOW_LIVE_LIST_MS = 2000

/**
 * The first screen: the last game played, the players you are a guardian of,
 * the teams you belong to, and the divisions you may watch.
 *
 * Teams above divisions, on Paul's instruction. Being *on* a team is a stronger
 * thing than being allowed to watch a division, and the person opening this app
 * is usually looking for one child's team — so the teams are the first thing
 * under the thumb, and the divisions are there for the wider wander. That
 * child, for a guardian, is "Your Players", just above the teams.
 */
export function HomeScreen(props: HomeScreenProps): React.ReactElement {
  const { client, onOpenTeam, onOpenDivision, onOpenGame } = props
  const now = props.now ?? Date.now
  /** The newest played game, when it started less than three days ago. */
  const inWindow = useCallback(
    (game: DivisionGame | null | undefined): DivisionGame | undefined =>
      game != null && recentGameIsCurrent(game.startAt, now())
        ? game
        : undefined,
    [now]
  )
  const theme = useTheme()
  const styles = getStyles(theme)
  // Offline, the phone has no stream to play: what was live is not offered.
  const offline = usePhoneOffline(client)

  const [players, setPlayers] = useState<UserMatch[]>([])
  const [teams, setTeams] = useState<HomeTeam[]>([])
  const [divisions, setDivisions] = useState<HomeDivision[]>([])
  const [leagues, setLeagues] = useState<HomeLeague[]>([])
  const [expanded, setExpanded] = useState<HomeListExpanded>({
    teams: false,
    divisions: false,
    leagues: false
  })
  const [runs, setRuns] = useState<HomeRun[]>([])
  const [recent, setRecent] = useState<DivisionGame | undefined>(undefined)
  const [live, setLive] = useState<LiveNow[]>([])
  const [liveUrl, setLiveUrl] = useState<string | undefined>(undefined)
  /** Which game `liveUrl` belongs to, so it is not asked for twice. */
  const playing = useRef<string | undefined>(undefined)
  const [recentUrl, setRecentUrl] = useState<string | undefined>(undefined)
  /** `recentUrl` is a stream that is live now. */
  const [recentLive, setRecentLive] = useState(false)
  const recentPlaying = useRef<
    | {
        client: TeamStationClient
        gameId: string
        videoId: string
      }
    | undefined
  >(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>(undefined)
  const [recentError, setRecentError] = useState<string | undefined>(undefined)
  const beginRecent = useLatestRequest()
  const refreshRecent = useCallback(async (): Promise<void> => {
    const current = beginRecent()
    try {
      const newest = await client.recentGame()
      if (current()) {
        setRecent(inWindow(newest))
        setRecentError(undefined)
      }
    } catch (caught) {
      if (current())
        setRecentError(caught instanceof Error ? caught.message : 'Cannot load')
    }
  }, [client, beginRecent, inWindow])
  /** The recent game as the phone last stored it, until the read returns. */
  const paintRecent = useCallback(async (): Promise<void> => {
    const latest = beginRecent()
    const stored = await client.cached(HOME_RECENT, asArray(asDivisionGame))
    if (latest() && stored != null) setRecent(inWindow(stored[0]))
  }, [client, beginRecent, inWindow])
  // Each of Home's three loads waits for the home scope's acknowledgement,
  // and reads again, through its own gate, on that scope's notices.
  useNoticedRead(useScreenScope(refreshRecent, client, paintRecent))

  /**
   * The recent game's own video, so the card moves rather than sitting there.
   *
   * Two extra requests, and both are cheap: the game to find a playable
   * recording, then its signed URL. It is deliberately *after* the screen has
   * drawn — the poster is already showing, so this only ever improves what is
   * on screen and never delays it.
   */
  useEffect(() => {
    const clear = (): void => {
      recentPlaying.current = undefined
      setRecentUrl(undefined)
    }
    if (
      recentPlaying.current?.client !== client ||
      recentPlaying.current?.gameId !== recent?.id
    )
      clear()
    if (recent == null || recent.videoCount < 1) {
      clear()
      return
    }
    let cancelled = false
    const find = async (): Promise<void> => {
      const detail = await client.game(recent.id)
      const playable = detail.videos.find(
        item => item.status === 'ready' || item.status === 'live'
      )
      if (cancelled) return
      if (playable == null) {
        clear()
        return
      }
      // Refresh LIVE metadata without replacing the same video's signed URL.
      // Whether it still streams is read afresh: a game that has ended lets
      // its card go as a live viewer.
      if (recentPlaying.current?.videoId === playable.id) {
        setRecentLive(playable.status === 'live')
        return
      }
      clear()
      const playback = await client.playback(playable.id)
      if (cancelled || playback.url == null) return
      recentPlaying.current = {
        client,
        gameId: recent.id,
        videoId: playable.id
      }
      setRecentLive(playable.status === 'live')
      setRecentUrl(playback.url)
    }
    // A card that does not move is the whole of the failure, and the poster
    // already says what the game was.
    find().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [client, recent])

  /**
   * What is on right now, asked for every time this screen opens.
   *
   * Nothing is live on almost every day of the year, and the answer then is an
   * empty list and an empty block. It is asked first all the same: a game that
   * is happening is the only thing on this screen that will not still be true
   * in an hour.
   */
  const beginLook = useLatestRequest()
  // The live list is asked when the page opens and on each of the home
  // scope's notices: only its first answer, a change in how many games are
  // live, or a slow answer is worth a log line.
  const liveCountSaid = useRef<number | undefined>(undefined)
  const look = useCallback(async (): Promise<void> => {
    const current = beginLook()
    try {
      const now = await loggedFetch(
        {
          kind: 'live_now',
          surface: 'card',
          worthSaying: (_outcome, count, ms) => {
            const changed = count !== liveCountSaid.current
            liveCountSaid.current = count
            return changed || ms >= SLOW_LIVE_LIST_MS
          }
        },
        async () => await client.liveNow(),
        () => 'ok',
        found => found.length
      )
      if (!current()) return
      setLive(now)
      const first = now[0]
      if (first == null) {
        playing.current = undefined
        setLiveUrl(undefined)
        return
      }
      // The URL carries a token minted for this request, so asking again for
      // the game already playing would hand the player a different address for
      // the same stream — and it would tear the stream down and start it
      // again, on every notice, in front of somebody watching.
      if (playing.current === first.videoId) return
      const playback = await loggedFetch(
        { kind: 'playback', surface: 'card', videoId: first.videoId },
        async () => await client.playback(first.videoId),
        playbackOutcome
      )
      if (!current() || playback.url == null) return
      playing.current = first.videoId
      setLiveUrl(playback.url)
    } catch {
      // Nothing is live, as far as this screen can tell.
    }
  }, [client, beginLook])
  const lookLive = useScreenScope(look, client)
  // Covered by a screen pushed over it (the live game its hero opened), Home
  // neither plays its preview nor keeps looking: the game would otherwise be
  // pulled twice. Its first look still runs, and Back picks both up again.
  const shown = useSceneShown()
  const looked = useRef(false)
  // A game starting while somebody has the page open is a notice of that
  // game to the home scope, which reads the live list again.
  useEffect(() => {
    if (!shown && looked.current) return
    looked.current = true
    lookLive().catch(() => undefined)
  }, [lookLive, shown])

  // Whether Home can open a player or a group at all, not which function
  // opens one: the shell hands over a new one whenever it renders, and that
  // is no reason to read everything again.
  const opensPlayers = props.onOpenPlayer != null
  const loaded = useRef(props.onLoaded)
  loaded.current = props.onLoaded
  useEffect(() => {
    let live = true
    readHomeListExpanded()
      .then(stored => {
        if (live) setExpanded(stored)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  const toggleList = (section: keyof HomeListExpanded): void => {
    setExpanded(current => {
      const next = { ...current, [section]: !current[section] }
      writeHomeListExpanded(next).catch(() => undefined)
      return next
    })
  }
  const beginLists = useLatestRequest()
  const loadLists = useCallback(async (): Promise<void> => {
    const current = beginLists()
    try {
      const [home, guarded] = await Promise.all([
        client.home(),
        // The players one guards are a nicety: Home opens without them.
        opensPlayers
          ? client.guardedPlayers().catch(() => [])
          : Promise.resolve([])
      ])
      if (!current()) return
      setPlayers(guarded)
      setTeams(home.teams)
      setDivisions(home.divisions)
      setLeagues(home.leagues)
      setError(undefined)
      loaded.current?.()
    } catch (caught: unknown) {
      if (current())
        setError(caught instanceof Error ? caught.message : 'Cannot load')
    } finally {
      if (current()) setLoading(false)
    }
  }, [client, opensPlayers, beginLists])
  /**
   * Home's lists as the phone last stored them, painted before the scope is
   * acknowledged. The web stores none, and stays on its loading state.
   */
  const paintLists = useCallback(async (): Promise<void> => {
    const current = beginLists()
    const [stored, guarded] = await Promise.all([
      client.cached(HOME_LISTS, asHomeLists),
      opensPlayers
        ? client.cached(HOME_GUARDED, asArray(asUserMatch))
        : undefined
    ])
    if (!current() || stored == null) return
    setTeams(stored.teams)
    setDivisions(stored.divisions)
    setLeagues(stored.leagues)
    setPlayers(guarded ?? [])
    setLoading(false)
  }, [client, opensPlayers, beginLists])
  // A play names its game alone: the lists show no game, so they let it
  // pass, and the recent game and what is live take it. A write that moves
  // what the lists count (a game going final, a video, a new game) names
  // the game's teams and division too, and those the lists read.
  const refreshLists = useScreenScope(loadLists, client, paintLists, {
    passGameNotices: true
  })
  useEffect(() => {
    refreshLists().catch(() => undefined)
  }, [refreshLists])

  /**
   * The leagues Home knows of, from its leagues and its divisions' leagues:
   * each is asked for its open assessments and started drafts.
   */
  const runLeagues = new Map<string, { name: string; uri: string | null }>()
  for (const league of leagues)
    runLeagues.set(league.id, { name: league.name, uri: league.imageUrl })
  for (const division of divisions) {
    if (division.leagueId == null || runLeagues.has(division.leagueId)) continue
    runLeagues.set(division.leagueId, {
      name: division.name,
      uri: division.leaguePictureUrl ?? null
    })
  }
  const runKey = JSON.stringify([...runLeagues.keys()].sort())
  const leagueFacts = useRef(runLeagues)
  leagueFacts.current = runLeagues
  const wantsRuns = props.onOpenAssessment != null || props.onOpenDraft != null
  // Read again on a return to Home from under a draft's or an assessment's
  // page, where one may have started or finished, and on any other once the
  // last read is `RUNS_FRESH_MS` old. Any other Back asks for nothing, and
  // leaves a read still running to end.
  const reveals = useSceneReveals()
  const homeShown = useRef(shown)
  homeShown.current = shown
  const clock = useRef(now)
  clock.current = now
  /** The last read: when it began, and the pages opened by then. */
  const runsRead = useRef<{ at: number; pages: number } | null>(null)
  const [runsAsked, askRuns] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (reveals === 0) return
    const read = runsRead.current
    const age = read == null ? RUNS_FRESH_MS : clock.current() - read.at
    if (read?.pages !== runPagesOpened() || age < 0 || age >= RUNS_FRESH_MS)
      askRuns()
  }, [reveals])
  useEffect(() => {
    if (!wantsRuns || offline) return
    let live = true
    // One begun under another page may miss what is still to change there.
    runsRead.current = homeShown.current
      ? { at: clock.current(), pages: runPagesOpened() }
      : null
    /** A league that cannot be read shows none, and is asked at the next. */
    const unread = (): never[] => {
      if (live) runsRead.current = null
      return []
    }
    const ids: string[] = JSON.parse(runKey)
    const one = async (leagueId: string): Promise<HomeRun[]> => {
      const facts = leagueFacts.current.get(leagueId)
      const base = {
        leagueId,
        leagueName: facts?.name ?? '',
        leagueUri: facts?.uri ?? null
      }
      const [assessments, drafts] = await Promise.all([
        client.assessments
          .list(leagueId, { state: ['open'] })
          .then(list =>
            list.assessments
              .filter(a => a.state === 'open' && a.assigned === true)
              .map(a => ({
                ...base,
                kind: 'assessment' as const,
                id: a.id,
                name: a.name
              }))
          )
          .catch(unread),
        client.drafts
          .list(leagueId, { state: ['live', 'paused'] })
          .then(list =>
            list.drafts
              .filter(d => d.state === 'live' || d.state === 'paused')
              .map(d => ({
                ...base,
                kind: 'draft' as const,
                id: d.id,
                name: d.name
              }))
          )
          .catch(unread)
      ])
      return [...assessments, ...drafts]
    }
    // A few leagues at a time, each with its two list requests, so a person
    // in many leagues never has more than RUN_LEAGUES_AT_ONCE * 2 in flight.
    const found: HomeRun[][] = ids.map(() => [])
    let next = 0
    const worker = async (): Promise<void> => {
      for (let at = next++; at < ids.length; at = next++) {
        if (!live) return
        found[at] = await one(ids[at])
      }
    }
    Promise.all(
      Array.from({ length: Math.min(RUN_LEAGUES_AT_ONCE, ids.length) }, worker)
    )
      .then(() => {
        if (!live) return
        const runs = found.flat()
        // Nothing before and nothing now, as for most people: Home stands.
        setRuns(was => (was.length === 0 && runs.length === 0 ? was : runs))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [client, runKey, wantsRuns, offline, runsAsked])

  if (loading) {
    return (
      <Screen>
        <Text style={styles.muted}>Loading…</Text>
      </Screen>
    )
  }

  // recentGame asks for played rows, so pending revisions here retain an
  // approved score/recording. A projected unapproved event has neither.
  const recentPublished =
    recent != null &&
    (!recent.pendingApproval ||
      recent.videoCount > 0 ||
      recent.homeScore != null ||
      recent.awayScore != null)

  const teamWindow = windowHomeList(teams, expanded.teams)
  const divisionWindow = windowHomeList(divisions, expanded.divisions)
  const leagueWindow = windowHomeList(leagues, expanded.leagues)
  const counts = {
    league: leagues.length,
    division: divisions.length,
    team: teams.length
  }
  const missingKinds = (['league', 'division', 'team'] as const).filter(
    kind => counts[kind] === 0
  )
  const canCreate = props.onCreateGroup != null && error == null
  const titleOf = (kind: GroupKind): string =>
    `${kind[0].toUpperCase()}${kind.slice(1)}`
  /**
   * `Create Team` beside a section's title. Finding a group to follow is the
   * Search tab's job, so Home only creates.
   */
  const sectionActions = (
    kind: GroupKind
  ): Array<{
    label: string
    accessibilityLabel: string
    onPress: () => void
  }> =>
    canCreate
      ? [
          {
            label: `Create ${titleOf(kind)}`,
            accessibilityLabel: `Create ${titleOf(kind)}`,
            onPress: () => props.onCreateGroup?.(kind)
          }
        ]
      : []
  const followedRow = (group: PublicGroup): React.ReactElement => (
    <ListRow
      title={group.name}
      group={{
        kind: group.kind,
        id: group.id,
        leagueId: group.leagueId,
        name: group.name,
        uri: group.imageUrl,
        leagueUri: group.leaguePictureUrl
      }}
      subtitle={
        group.kind === 'division'
          ? seasonPeriodLabel(group.startsOn, group.endsOn)
          : (group.parentNames[0] ??
            (group.locality == null
              ? undefined
              : localityLabel(group.locality)))
      }
      badgeLabel="Following"
      badgeTone="neutral"
      onPress={() => {
        props.onOpenGroup?.({ kind: group.kind, id: group.id })
      }}
    />
  )
  // Nothing at all: the cards lead. Otherwise each kind still missing has
  // its card below everything the person already has.
  const showEmptyHero = canCreate && missingKinds.length === 3
  const descriptions: Record<GroupKind, string> = {
    league:
      'Create an organization that runs multiple divisions or tournaments. Leagues represent a longstanding organization that runs repeated divisions with new or recurring teams.',
    division:
      'Create a division or tournament with a game schedule for selected teams. A division is a time-scoped duration of games such as Spring 2027, Fall 2026, or 2026 Labor Day Classic. Divisions can be standalone or managed by a league.',
    team: 'A team is a collection of coaches, staff, and players that can stand alone, be added to a division, and be managed by staff of the team, its parent divisions, or its parent league.'
  }
  // The cards keep their room from whatever Home draws after them.
  const creationCards = (
    kinds: readonly GroupKind[],
    followed: boolean
  ): React.ReactElement => (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 16,
        marginBottom: followed ? 20 : 0
      }}
    >
      {kinds.map(kind => (
        <CreationCard
          key={kind}
          title={`Create ${kind[0].toUpperCase()}${kind.slice(1)}`}
          icon={creationIcons[kind]}
          description={descriptions[kind]}
          onPress={() => props.onCreateGroup?.(kind)}
        />
      ))}
    </View>
  )
  // What Home draws below the hero, in order. The hero keeps its room from
  // the first of them; with none, it is the page's last card and ends it.
  const sections = [
    live.length > 0 && !offline && (
      <View key="live" style={styles.section}>
        <SectionHeader title="Live now" />
        <Card style={styles.gameCard}>
          <View style={styles.livePoster}>
            <LivePill />
            <VideoPoster
              size="hero"
              videoUrl={shown ? liveUrl : undefined}
              // From where the game is now, as every live viewer plays it.
              live
              onVideoGone={() => {
                // The player has given up on that address. Forgetting which
                // game it belonged to is all it takes: the next look asks
                // for a fresh one, which is what a server restarted mid-game
                // leaves everybody needing.
                playing.current = undefined
                setLiveUrl(undefined)
              }}
            />
          </View>
          <Text style={styles.gameMeta}>
            {live[0].awayTeamName} at {live[0].homeTeamName}
            {live[0].startedAt == null
              ? ''
              : ` · started ${startedAtLabel(live[0].startedAt)}`}
            {live[0].angles > 1 ? ` · ${live[0].angles} cameras` : ''}
          </Text>
          <Button
            label="Watch live"
            icon="play_arrow"
            onPress={() => {
              onOpenGame(live[0].gameId, liveTitle(live[0]), {
                autoPlay: true
              })
            }}
          />
        </Card>

        {/*
            Two games at once is rare and it does happen — a family with a
            child on each of two teams, on a Saturday. The first plays in the
            card; the rest are rows, because two streams playing at once on one
            screen is nobody's idea of a home page.
          */}
        {live.slice(1).map(game => (
          <ListCard key={game.videoId}>
            <ListRow
              title={liveTitle(game)}
              subtitle={[
                game.startedAt == null
                  ? undefined
                  : `started ${startedAtLabel(game.startedAt)}`,
                game.angles > 1 ? `${game.angles} cameras` : undefined
              ]
                .filter(part => part != null)
                .join(' · ')}
              group={{
                kind: 'team',
                id: game.homeTeamId,
                name: game.homeTeamName
              }}
              badgeLabel="live"
              badgeTone="live"
              onPress={() => {
                onOpenGame(game.gameId, liveTitle(game), { autoPlay: true })
              }}
            />
          </ListCard>
        ))}
      </View>
    ),

    recent != null && (
      <View key="recent" style={styles.section}>
        <SectionHeader title="Recent game" />
        <Card style={styles.gameCard}>
          {/*
              Over a picture the card has no line of its own for the date, so
              it sits above; drawn plainly, the card carries it, with the
              status on the same line at the right.
            */}
          {recent.posterUrl != null && recent.posterUrl !== '' && (
            <Text style={styles.gameMeta}>
              {shortDate(recent.startAt)}
              {recent.venue == null ? '' : ` · ${recent.venue}`}
            </Text>
          )}
          <GameHeroCard
            awayTeamId={recent.awayTeamId}
            homeTeamId={recent.homeTeamId}
            awayName={recent.awayTeamName}
            homeName={recent.homeTeamName}
            awayScore={recent.awayScore}
            homeScore={recent.homeScore}
            status={gameStatusLine(recent)}
            pendingApproval={recent.pendingApproval}
            live={recent.isGameLive === true}
            date={shortDate(recent.startAt)}
            venue={recent.venue ?? undefined}
            winner={winnerOf(recent)}

            awayLogoUrl={recent.awayLogoUrl}
            homeLogoUrl={recent.homeLogoUrl}
            posterUrl={recent.posterUrl}
            videoUrl={offline || !shown ? undefined : recentUrl}
            videoLive={recentLive && !offline}
          />
          {/*
              Two buttons, not one. There was no way to reach a box score from
              this screen at all: a game that was scored and never filmed had
              nothing to press.
            */}
          <View style={styles.actions}>
            {recent.videoCount > 0 && offline && recent.isLive && (
              <Text style={styles.muted}>{OFFLINE_UNPLAYABLE}</Text>
            )}
            {recent.videoCount > 0 && !(offline && recent.isLive) && (
              <Button
                label="Watch"
                icon="play_arrow"
                style={styles.action}
                onPress={() => {
                  onOpenGame(recent.id, matchup(recent), { autoPlay: true })
                }}
              />
            )}
            {recentPublished && (
              <Button
                label="Box Score"
                icon="format_list_bulleted"
                kind="secondary"
                style={styles.action}
                onPress={() => {
                  onOpenGame(recent.id, matchup(recent), { tab: 'boxScore' })
                }}
              />
            )}
            {recent.pendingApproval && recent.pendingRequestId != null && (
              <Button
                label="Open game proposal"
                kind="secondary"
                style={styles.action}
                onPress={() => {
                  onOpenGame(recent.id, matchup(recent), {
                    pendingRequestId: recent.pendingRequestId
                  })
                }}
              />
            )}
          </View>
        </Card>
      </View>
    ),

    players.length > 0 && (
      <View key="players" style={styles.section}>
        <SectionHeader title="Your Players" />
        <ListCard>
          {players.map(player => {
            const name = player.shortName ?? String(player.userId)
            return (
              <ListRow
                key={player.userId}
                title={name}
                person={{
                  userId: player.userId,
                  uri: player.avatarUrl
                }}
                onPress={() => {
                  props.onOpenPlayer?.(player.userId, name)
                }}
              />
            )
          })}
        </ListCard>
      </View>
    ),

    // Grows open once its rows arrive and collapses with none, so the
    // sections below slide rather than jump; gently, so its last line fades
    // with it rather than being cut off whole.
    <Expanding
      key="runs"
      testID="home-runs"
      open={runs.length > 0}
      appear
      gentle
      gap={columnSpace(theme)}
    >
      <View style={styles.section}>
        <SectionHeader title="Assessments and Drafts" />
        <MotionListCard testID="home-runs-rows">
          {runs.map(run => (
            <ListRow
              key={run.kind + ':' + run.id}
              title={run.kind === 'assessment' ? 'Run Assessment' : 'Run Draft'}
              subtitle={run.name}
              group={{
                kind: 'league',
                id: run.leagueId,
                name: run.leagueName,
                uri: run.leagueUri
              }}
              onPress={() => {
                if (run.kind === 'assessment')
                  props.onOpenAssessment?.(run.leagueId, run.id)
                else props.onOpenDraft?.(run.leagueId, run.id)
              }}
            />
          ))}
        </MotionListCard>
      </View>
    </Expanding>,

    props.onOpenUmpireSchedule != null && (
      <View key="umpire" style={styles.section}>
        <SectionHeader title="Help Umpire" />
        <ListCard>
          <ListRow
            title="Umpire Schedule"
            leading={
              <ButtonIcon>
                <UmpireMaskDrawing
                  size={theme.rem(1.6)}
                  color={theme.primaryTextColor}
                />
              </ButtonIcon>
            }
            onPress={props.onOpenUmpireSchedule}
          />
        </ListCard>
      </View>
    ),

    counts.team > 0 && (
      <View key="teams" style={styles.section}>
        <SectionHeader title="Your teams" actions={sectionActions('team')} />
        <ListCard>
          {teamWindow.rows.map(row => {
            if (row.source === 'follow') {
              return <View key={row.id}>{followedRow(row)}</View>
            }
            const team = row
            return (
              <ListRow
                key={team.id}
                title={team.name}
                subtitle={subtitleFor(team)}
                group={{
                  kind: 'team',
                  id: team.id,
                  name: team.name,
                  uri: team.logoUrl
                }}
                onPress={() => {
                  onOpenTeam(team)
                }}
              />
            )
          })}
        </ListCard>
        {listToggle('teams', teamWindow, () => {
          toggleList('teams')
        })}
      </View>
    ),

    counts.division > 0 && (
      <View key="divisions" style={styles.section}>
        <SectionHeader title="Divisions" actions={sectionActions('division')} />
        <ListCard>
          {divisionWindow.rows.map(row => {
            if (row.source === 'follow') {
              return <View key={row.id}>{followedRow(row)}</View>
            }
            const division = row
            return (
              <ListRow
                key={division.id}
                title={division.name}
                subtitle={`${division.teams} teams · ${division.games} games · ${division.videos} videos`}
                group={{
                  kind: 'division',
                  id: division.id,
                  leagueId: division.leagueId,
                  name: division.name,
                  uri: division.logoUrl,
                  leagueUri: division.leaguePictureUrl
                }}
                badgeLabel={division.term ?? undefined}
                badgeTone="neutral"
                onPress={() => {
                  props.onOpenGroup == null
                    ? onOpenDivision(division)
                    : props.onOpenGroup({ kind: 'division', id: division.id })
                }}
              />
            )
          })}
        </ListCard>
        {listToggle('divisions', divisionWindow, () => {
          toggleList('divisions')
        })}
      </View>
    ),
    counts.league > 0 && (
      <View key="leagues" style={styles.section}>
        <SectionHeader
          title="Your leagues"
          actions={sectionActions('league')}
        />
        <ListCard>
          {leagueWindow.rows.map(row => {
            if (row.source === 'follow') {
              return <View key={row.id}>{followedRow(row)}</View>
            }
            return (
              <ListRow
                key={row.id}
                title={row.name}
                group={{
                  kind: 'league',
                  id: row.id,
                  name: row.name,
                  uri: row.imageUrl
                }}
                onPress={() => {
                  props.onOpenGroup?.({ kind: 'league', id: row.id })
                }}
              />
            )
          })}
        </ListCard>
        {listToggle('leagues', leagueWindow, () => {
          toggleList('leagues')
        })}
      </View>
    ),
    canCreate && !showEmptyHero && missingKinds.length > 0 && (
      <React.Fragment key="create">
        {creationCards(missingKinds, false)}
      </React.Fragment>
    )
  ].filter((section): section is React.ReactElement => section !== false)
  return (
    <Screen>
      {error != null && <Text style={styles.error}>{error}</Text>}
      {recentError != null && <Text style={styles.error}>{recentError}</Text>}
      {showEmptyHero &&
        creationCards(
          missingKinds,
          // The runs section, while shut, is nothing after the hero.
          sections.length - (runs.length > 0 ? 0 : 1) > 0
        )}
      {sections}
    </Screen>
  )
}

/** More or Less under a section that is longer than the preview. */
function listToggle(
  section: string,
  windowed: { toggle: boolean; expanded: boolean },
  onPress: () => void
): React.ReactElement | null {
  if (!windowed.toggle) return null
  const word = windowed.expanded ? 'Less' : 'More'
  return (
    <Button
      label={word}
      kind="text"
      accessibilityLabel={`${word} ${section}`}
      onPress={onPress}
    />
  )
}

/** `Alta Hawks @ Bay Stars`, for the screen a live game opens on. */
function liveTitle(game: LiveNow): string {
  return `${game.awayTeamName} @ ${game.homeTeamName}`
}

/** `3:18 pm`, in the reader's own clock. */
function startedAtLabel(startedAt: string): string {
  return new Date(startedAt)
    .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    .toLowerCase()
}

/** `Alta Hawks @ Bay Stars`, the way the row in a list reads. */
function matchup(game: DivisionGame): string {
  const lines = matchupLines(game)
  return matchupTitle(lines)
}

/** `QPLL Spring 2026 · 12–3`, or whichever half of that we know. */
function subtitleFor(team: TeamSummary): string | undefined {
  const parts: string[] = []
  if (team.record?.divisionName != null) parts.push(team.record.divisionName)
  else if (team.shortName != null) parts.push(team.shortName)
  if (team.record != null) {
    const { w, l, t } = team.record
    // An en dash: it is a record, not a range of numbers, and the hyphen is
    // visibly too short beside the numerals at this weight.
    parts.push(t > 0 ? `${w}–${l}–${t}` : `${w}–${l}`)
  }
  return parts.length === 0 ? undefined : parts.join(' · ')
}

const getStyles = cacheStyles((theme: Theme) => ({
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  gameCard: {
    gap: theme.rem(theme.spaceMdRem)
  },
  livePoster: {
    position: 'relative'
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: theme.rem(theme.spaceSmRem)
  },
  action: {
    flexGrow: 1,
    flexBasis: theme.rem(10)
  },
  gameMeta: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    fontWeight: '700',
    letterSpacing: theme.rem(0.04),
    color: theme.secondaryTextColor
  },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  emptyTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '600',
    color: theme.primaryTextColor,
    marginBottom: theme.rem(theme.spaceSmRem)
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
