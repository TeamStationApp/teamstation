import { asArray } from 'cleaners'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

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
import { HOME_LIST_PREVIEW, windowHomeList } from '../../common/homeList'
import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { seasonBeside } from '../../common/seasons'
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
import { Badge } from '../components/Badge'
import { CreationCard } from '../components/CreationCard'
import { CrossFade } from '../components/CrossFade'
import {
  FADE_IN,
  FADE_OUT,
  useMovedTransition
} from '../components/presenceMotion'
import { type LeavingEntry, Reveal, useLeaving } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { columnSpace } from '../components/Screen'
import { SlideSlot } from '../components/SlideSlot'
import { SCREENFUL, useScreenful } from '../components/useScreenful'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { plural } from '../locales/strings'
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
  collapsedHomeLists,
  type HomeListExpanded,
  readHomeListExpanded,
  writeHomeListExpanded
} from './homeListExpanded'
import { homeSeasons } from './homeSeasons'
import { recentGameIsCurrent } from './recentGameWindow'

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
  /** A season on Home's Seasons list. */
  onOpenSeason?: (seasonId: string) => void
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
}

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
  const [expanded, setExpanded] = useState<HomeListExpanded>(collapsedHomeLists)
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

  // What Home draws, worked out before the loading line below: the rows that
  // come and go are kept by hooks, which every render must reach.
  const teamWindow = useMemo(
    () => windowHomeList(teams, expanded.teams),
    [teams, expanded.teams]
  )
  // The seasons that hold the divisions the user is in, each once, in the
  // divisions' order. Seasons are made in their league, never from Home.
  const seasons = useMemo(() => homeSeasons(divisions), [divisions])
  const seasonWindow = useMemo(
    () => windowHomeList(seasons, expanded.seasonList),
    [seasons, expanded.seasonList]
  )
  const divisionWindow = useMemo(
    () => windowHomeList(divisions, expanded.divisions),
    [divisions, expanded.divisions]
  )
  const leagueWindow = useMemo(
    () => windowHomeList(leagues, expanded.leagues),
    [leagues, expanded.leagues]
  )
  // Two games at once is rare and it does happen — a family with a child on
  // each of two teams, on a Saturday. The first plays in the card; the rest
  // are rows, because two streams playing at once on one screen is nobody's
  // idea of a home page.
  const moreLive = useMemo(() => live.slice(1), [live])
  // Rows that come with their section come as part of it; only rows that
  // join a section already drawn grow in on their own.
  const sectionWas = useRef<Partial<Record<Section, boolean>>>({})
  const playerRows = useLeaving(players, playerKey)
  const liveRows = useLeaving(moreLive, liveKey)
  // More can bring every team or division of a long-lived league at once: a
  // screenful past the preview grows in, and the rows below it then stand.
  const longList = (
    section: 'teams' | 'seasons' | 'divisions' | 'leagues'
  ): { size: number; stands: boolean } => ({
    size: HOME_LIST_PREVIEW + SCREENFUL,
    stands: sectionWas.current[section] !== true
  })
  const teamRows = useScreenful(teamWindow.rows, rowKey, longList('teams'))
  const seasonRows = useScreenful(
    seasonWindow.rows,
    rowKey,
    longList('seasons')
  )
  const divisionRows = useScreenful(
    divisionWindow.rows,
    rowKey,
    longList('divisions')
  )
  const leagueRows = useScreenful(
    leagueWindow.rows,
    rowKey,
    longList('leagues')
  )

  const counts = {
    league: leagues.length,
    division: divisions.length,
    team: teams.length
  }
  const missingKinds = (['league', 'division', 'team'] as const).filter(
    kind => counts[kind] === 0
  )
  const canCreate = props.onCreateGroup != null && error == null
  // Nothing at all: the cards lead. Otherwise each kind still missing has
  // its card below everything the person already has.
  const showEmptyHero = canCreate && missingKinds.length === 3
  const heroCards = useLeaving(
    useKinds(showEmptyHero ? missingKinds : []),
    kindKey
  )
  const trailingCards = useLeaving(
    useKinds(canCreate && !showEmptyHero ? missingKinds : []),
    kindKey
  )

  // Which sections Home draws below the hero, in order.
  const showing = {
    live: live.length > 0 && !offline,
    recent: recent != null,
    players: players.length > 0,
    umpire: props.onOpenUmpireSchedule != null,
    teams: counts.team > 0,
    seasons: seasons.length > 0,
    divisions: counts.division > 0,
    leagues: counts.league > 0,
    create: canCreate && !showEmptyHero && missingKinds.length > 0
  }
  const anySection = Object.values(showing).some(Boolean)
  const drawn = { ...showing, hero: showEmptyHero }
  useEffect(() => {
    sectionWas.current = drawn
  })
  const joins = (section: Section, fresh: boolean): boolean =>
    fresh && sectionWas.current[section] === true
  // With Reduce Motion on, what is below a row or a section that comes or
  // goes moves to its new place through a cross-fade.
  const moved = useMovedTransition(
    [
      error != null,
      recentError != null,
      ...Object.values(drawn),
      ...[
        playerRows,
        liveRows,
        teamRows,
        seasonRows,
        divisionRows,
        leagueRows,
        heroCards,
        trailingCards
      ].map(rows =>
        rows.entries
          .filter(entry => entry.shown)
          .map(entry => entry.key)
          .join(',')
      )
    ].join(' ')
  )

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
          ? seasonBeside(group.name, group.season)
          : (group.parentNames[0] ??
            (group.locality == null
              ? undefined
              : localityLabel(group.locality)))
      }
      end={<FollowingBadge shown />}
      onPress={() => {
        props.onOpenGroup?.({ kind: group.kind, id: group.id })
      }}
    />
  )
  const descriptions: Record<GroupKind, string> = {
    league:
      'Create an organization that runs multiple divisions or tournaments. Leagues represent a longstanding organization that runs repeated divisions with new or recurring teams.',
    division:
      'Create a division or tournament with a game schedule for selected teams. A division is a time-scoped duration of games such as Spring 2027, Fall 2026, or 2026 Labor Day Classic. Divisions can be standalone or managed by a league.',
    team: 'A team is a collection of coaches, staff, and players that can stand alone, be added to a division, and be managed by staff of the team, its parent divisions, or its parent league.'
  }
  const sectionGap = theme.rem(theme.spaceMdRem)
  const columnGap = columnSpace(theme)
  /**
   * One row of a section's card in its own `Reveal`: a row that joins the
   * section grows in, and one that leaves collapses out and then leaves the
   * card.
   */
  const rowReveal = <T,>(
    section: Section,
    rows: Leaving<T>,
    entry: LeavingEntry<T> & { near?: boolean },
    row: React.ReactElement
  ): React.ReactElement => (
    <Reveal
      key={entry.key}
      shown={entry.shown}
      appear={joins(section, entry.fresh) && entry.near !== false}
      layout={moved}
      onGone={() => {
        rows.gone(entry.key)
      }}
    >
      {row}
    </Reveal>
  )
  // The cards keep their room from whatever Home draws after them.
  const creationCards = (
    section: Section,
    cards: Leaving<GroupKind>,
    followed: boolean
  ): React.ReactElement => (
    <View style={[styles.creationCards, followed && styles.creationLeads]}>
      {cards.entries.map(entry => (
        <Reveal
          key={entry.key}
          shown={entry.shown}
          appear={joins(section, entry.fresh)}
          layout={moved}
          boxStyle={styles.creationCard}
          onGone={() => {
            cards.gone(entry.key)
          }}
        >
          <CreationCard
            title={`Create ${titleOf(entry.item)}`}
            icon={creationIcons[entry.item]}
            description={descriptions[entry.item]}
            onPress={() => props.onCreateGroup?.(entry.item)}
          />
        </Reveal>
      ))}
    </View>
  )
  /**
   * A section below the hero, in its own `Reveal`: one that gets its first
   * row grows in and pushes what is below it down, and one that empties
   * collapses.
   */
  const section = (
    name: keyof typeof showing,
    body: () => React.ReactElement
  ): React.ReactElement => (
    <Reveal
      key={name}
      shown={showing[name]}
      gapBefore={columnGap}
      layout={moved}
    >
      {showing[name] && body()}
    </Reveal>
  )
  return (
    <Screen>
      <Reveal shown={error != null} gapAfter={columnGap} layout={moved}>
        {error != null && <Text style={styles.error}>{error}</Text>}
      </Reveal>
      <Reveal shown={recentError != null} gapAfter={columnGap} layout={moved}>
        {recentError != null && <Text style={styles.error}>{recentError}</Text>}
      </Reveal>
      <Reveal shown={showEmptyHero} gapAfter={columnGap} layout={moved}>
        {showEmptyHero && creationCards('hero', heroCards, anySection)}
      </Reveal>
      {section('live', () => (
        <View style={styles.section}>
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
          {liveRows.entries.map(entry => {
            const game = entry.item
            return (
              <Reveal
                key={entry.key}
                shown={entry.shown}
                appear={joins('live', entry.fresh)}
                gapBefore={sectionGap}
                layout={moved}
                onGone={() => {
                  liveRows.gone(entry.key)
                }}
              >
                <ListCard>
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
                      onOpenGame(game.gameId, liveTitle(game), {
                        autoPlay: true
                      })
                    }}
                  />
                </ListCard>
              </Reveal>
            )
          })}
        </View>
      ))}
      {section('recent', () => {
        const game = recent!
        return (
          <View style={styles.section}>
            <SectionHeader title="Recent game" />
            <Card>
              {/*
                  Another game takes the card's place by fading, keyed on its
                  id: the one before fades out as it fades in.
                */}
              <Animated.View
                key={game.id}
                testID={`recent-game-${game.id}`}
                entering={FADE_IN}
                exiting={FADE_OUT}
                style={styles.gameCard}
              >
                {/*
                    Over a picture the card has no line of its own for the
                    date, so it sits above; drawn plainly, the card carries
                    it, with the status on the same line at the right.
                  */}
                {game.posterUrl != null && game.posterUrl !== '' && (
                  <Text style={styles.gameMeta}>
                    {shortDate(game.startAt)}
                    {game.venue == null ? '' : ` · ${game.venue}`}
                  </Text>
                )}
                <GameHeroCard
                  awayTeamId={game.awayTeamId}
                  homeTeamId={game.homeTeamId}
                  awayName={game.awayTeamName}
                  homeName={game.homeTeamName}
                  awayScore={game.awayScore}
                  homeScore={game.homeScore}
                  status={gameStatusLine(game)}
                  pendingApproval={game.pendingApproval}
                  live={game.isGameLive === true}
                  date={shortDate(game.startAt)}
                  venue={game.venue ?? undefined}
                  winner={winnerOf(game)}
                  awayLogoUrl={game.awayLogoUrl}
                  homeLogoUrl={game.homeLogoUrl}
                  posterUrl={game.posterUrl}
                  videoUrl={offline || !shown ? undefined : recentUrl}
                  videoLive={recentLive && !offline}
                />
                {/*
                    Two buttons, not one. There was no way to reach a box
                    score from this screen at all: a game that was scored and
                    never filmed had nothing to press.
                  */}
                <View style={styles.actions}>
                  {game.videoCount > 0 && offline && game.isLive && (
                    <Text style={styles.muted}>{OFFLINE_UNPLAYABLE}</Text>
                  )}
                  {game.videoCount > 0 && !(offline && game.isLive) && (
                    <Button
                      label="Watch"
                      icon="play_arrow"
                      style={styles.action}
                      onPress={() => {
                        onOpenGame(game.id, matchup(game), { autoPlay: true })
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
                        onOpenGame(game.id, matchup(game), { tab: 'boxScore' })
                      }}
                    />
                  )}
                  {game.pendingApproval && game.pendingRequestId != null && (
                    <Button
                      label="Open game proposal"
                      kind="secondary"
                      style={styles.action}
                      onPress={() => {
                        onOpenGame(game.id, matchup(game), {
                          pendingRequestId: game.pendingRequestId
                        })
                      }}
                    />
                  )}
                </View>
              </Animated.View>
            </Card>
          </View>
        )
      })}
      {section('players', () => (
        <View style={styles.section}>
          <SectionHeader title="Your Players" />
          <ListCard>
            {playerRows.entries.map(entry => {
              const player = entry.item
              const name = player.shortName ?? String(player.userId)
              return rowReveal(
                'players',
                playerRows,
                entry,
                <ListRow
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
      ))}
      {section('umpire', () => (
        <View style={styles.section}>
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
      ))}
      {section('teams', () => (
        <View style={styles.section}>
          <SectionHeader title="Your teams" actions={sectionActions('team')} />
          <ListCard>
            {teamRows.entries.map(entry => {
              const row = entry.item
              return rowReveal(
                'teams',
                teamRows,
                entry,
                row.source === 'follow' ? (
                  followedRow(row)
                ) : (
                  <ListRow
                    title={row.name}
                    subtitle={subtitleFor(row)}
                    group={{
                      kind: 'team',
                      id: row.id,
                      name: row.name,
                      uri: row.logoUrl
                    }}
                    onPress={() => {
                      onOpenTeam(row)
                    }}
                    end={<FollowingBadge shown={false} />}
                  />
                )
              )
            })}
          </ListCard>
          {listToggle('teams', teamWindow, sectionGap, moved, () => {
            toggleList('teams')
          })}
        </View>
      ))}
      {section('seasons', () => (
        <View style={styles.section}>
          <SectionHeader title="Seasons" />
          <ListCard>
            {seasonRows.entries.map(entry => {
              const season = entry.item
              return rowReveal(
                'seasons',
                seasonRows,
                entry,
                <ListRow
                  title={season.name}
                  subtitle={plural(
                    season.divisions,
                    '%s division',
                    '%s divisions'
                  )}
                  // The league's emblem: a season has no picture of its own.
                  group={{
                    kind: 'league',
                    id: season.leagueId,
                    name: season.leagueName ?? season.name,
                    uri: season.leaguePictureUrl
                  }}
                  onPress={() => {
                    props.onOpenSeason?.(season.id)
                  }}
                />
              )
            })}
          </ListCard>
          {listToggle('seasons', seasonWindow, sectionGap, moved, () => {
            toggleList('seasonList')
          })}
        </View>
      ))}
      {section('divisions', () => (
        <View style={styles.section}>
          <SectionHeader
            title="Divisions"
            actions={sectionActions('division')}
          />
          <ListCard>
            {divisionRows.entries.map(entry => {
              const row = entry.item
              return rowReveal(
                'divisions',
                divisionRows,
                entry,
                row.source === 'follow' ? (
                  followedRow(row)
                ) : (
                  <ListRow
                    title={row.name}
                    // Its season, the way to tell its divisions apart.
                    subtitle={seasonBeside(row.name, row.season)}
                    group={{
                      kind: 'division',
                      id: row.id,
                      leagueId: row.leagueId,
                      name: row.name,
                      uri: row.logoUrl,
                      leagueUri: row.leaguePictureUrl
                    }}
                    onPress={() => {
                      props.onOpenGroup == null
                        ? onOpenDivision(row)
                        : props.onOpenGroup({ kind: 'division', id: row.id })
                    }}
                    end={<FollowingBadge shown={false} />}
                  />
                )
              )
            })}
          </ListCard>
          {listToggle('divisions', divisionWindow, sectionGap, moved, () => {
            toggleList('divisions')
          })}
        </View>
      ))}
      {section('leagues', () => (
        <View style={styles.section}>
          <SectionHeader
            title="Your leagues"
            actions={sectionActions('league')}
          />
          <ListCard>
            {leagueRows.entries.map(entry => {
              const row = entry.item
              return rowReveal(
                'leagues',
                leagueRows,
                entry,
                row.source === 'follow' ? (
                  followedRow(row)
                ) : (
                  <ListRow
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
                    end={<FollowingBadge shown={false} />}
                  />
                )
              )
            })}
          </ListCard>
          {listToggle('leagues', leagueWindow, sectionGap, moved, () => {
            toggleList('leagues')
          })}
        </View>
      ))}
      {section('create', () => creationCards('create', trailingCards, false))}
    </Screen>
  )
}

/** A part of Home below its hero, or the hero's own creation cards. */
type Section =
  | 'hero'
  | 'live'
  | 'recent'
  | 'players'
  | 'umpire'
  | 'teams'
  | 'seasons'
  | 'divisions'
  | 'leagues'
  | 'create'

/** What `useLeaving` gives: the rows to draw, and how one that went is let go. */
interface Leaving<T> {
  entries: Array<LeavingEntry<T>>
  gone: (key: string) => void
}

const rowKey = (row: { id: string }): string => row.id
const playerKey = (player: UserMatch): string => String(player.userId)
const liveKey = (game: LiveNow): string => game.videoId
const kindKey = (kind: GroupKind): string => kind

/**
 * A followed row's Following badge, which slides away, giving its room back
 * to the row's names, when the follow becomes a role (a coach's grant), and
 * slides back should that end. One slot from its first draw, as wide as the
 * badge until it first goes: a badge that stays put is drawn once.
 */
function FollowingBadge({ shown }: { shown: boolean }): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const natural = useRef<number | undefined>(undefined)
  // Its width in pixels, taken as it first goes, to slide from.
  const [width, setWidth] = useState<number>()
  if (!shown && width == null) {
    // Never drawn, it has nothing to slide away.
    if (natural.current == null) return <></>
    setWidth(natural.current)
  }
  return (
    <SlideSlot
      shown={shown}
      width={width}
      gapBefore={theme.rem(theme.spaceMdRem)}
      alignSelf="flex-start"
    >
      <View
        style={styles.followingBadge}
        onLayout={event => {
          natural.current = event.nativeEvent.layout.width
        }}
      >
        <Badge label="Following" tone="neutral" />
      </View>
    </SlideSlot>
  )
}

/**
 * The kinds given, as the same array for as long as they are the same kinds,
 * so `useLeaving` sees a change only when one comes or goes.
 */
function useKinds(kinds: readonly GroupKind[]): readonly GroupKind[] {
  const named = kinds.join(' ')
  return useMemo(
    () => (named === '' ? [] : (named.split(' ') as GroupKind[])),
    [named]
  )
}

/**
 * More or Less under a section that is longer than the preview, growing in
 * when a refresh makes it longer and collapsing when one makes it short.
 */
function listToggle(
  section: string,
  windowed: { toggle: boolean; expanded: boolean },
  gap: number,
  layout: BaseAnimationBuilder | undefined,
  onPress: () => void
): React.ReactElement {
  const word = windowed.expanded ? 'Less' : 'More'
  return (
    <Reveal shown={windowed.toggle} gapBefore={gap} layout={layout}>
      {windowed.toggle && (
        // More becomes Less through a fade, not a swap of its words.
        <CrossFade id={word}>
          <Button
            label={word}
            kind="text"
            accessibilityLabel={`${word} ${section}`}
            onPress={onPress}
          />
        </CrossFade>
      )}
    </Reveal>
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
  followingBadge: { alignSelf: 'flex-start' },
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  creationCards: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16
  },
  // The hero's cards keep their room from the sections after them.
  creationLeads: {
    marginBottom: 20
  },
  // Each card's own box shares its row with the others.
  creationCard: {
    flex: 1,
    minWidth: 225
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
