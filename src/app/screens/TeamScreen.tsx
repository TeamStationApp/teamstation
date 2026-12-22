import { asArray } from 'cleaners'
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import Animated from 'react-native-reanimated'

import {
  asGameSummary,
  asRosterEntry,
  type GamesPageQuery,
  type GameSummary,
  type RosterEntry,
  type RosterSection,
  type StaffEntry,
  type StandingsRow,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { eventName, type PlayerRsvpCounts } from '../../common/eventInfo'
import type { GroupRef } from '../../common/groupCreation'
import type { GroupDetail } from '../../common/publicGroups'
import type { Role } from '../../common/roles'
import type { SponsoredRow } from '../../common/sponsors/types'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { type TabCorrection, useChatsTabGate } from '../chat/AgeGate'
import { type ChatLink, ChatLinks } from '../chat/ChatLinks'
import {
  Card,
  CardBand,
  GameRow,
  HandoffView,
  ManageGear,
  PillBand,
  PillTabs,
  PinnedContent,
  PinnedSpacer,
  RsvpScheduleRow,
  ScheduleRow,
  Screen,
  SectionHeader,
  SettingsGear,
  TeamEmblem,
  useBreakpoint,
  useHeaderHandoff,
  usePaneWidth,
  usePinnedHandoff,
  usePinnedTabs
} from '../components'
import { AddEventCard } from '../components/AddEventCard'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { ComesIn } from '../components/ComesIn'
import { AfterRows, listGap } from '../components/listGap'
import { PagedList } from '../components/PagedList'
import {
  PagedListEmpty,
  PagedListEnd,
  PagedListStart
} from '../components/PagedListEnd'
import {
  inheritedPill,
  peopleAdds,
  PeopleList,
  peopleSubtitle
} from '../components/PeopleList'
import type { PinnedHead } from '../components/pinnedHead'
import { Reveal } from '../components/Reveal'
import { positionLabel } from '../components/roleLabels'
import { ActiveView, TabPages } from '../components/TabPages'
import { useFadedChange } from '../components/useFadedChange'
import { useMotionPreference } from '../components/useMotionPreference'
import { EMPTY_PAGE, type PagedRows, usePagedList } from '../hooks/usePagedList'
import { useStableCallback } from '../hooks/useStableCallback'
import { lstrings, sprintf, videoCountLabel } from '../locales/strings'
import {
  HELD_TEAM_CONSEQUENCE,
  HeldGameNotice
} from '../scoring/HeldGameNotice'
import {
  isSponsored,
  keyWithSponsored,
  type WithSponsored,
  withSponsoredRows
} from '../sponsors/sponsoredRows'
import { SponsoredScheduleRow } from '../sponsors/SponsoredScheduleRow'
import { useSponsoredRowViews } from '../sponsors/sponsorRowEvents'
import { useSponsoredRows } from '../sponsors/useSponsoredRows'
import { rosterKey } from '../sync/documentKeys'
import { storedSchedule, teamScope } from '../sync/scheduleReads'
import { useHeldTeamControl } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  clock,
  matchupLines,
  matchupTitle,
  resultFor,
  shortDate,
  shortDateNoWeekday,
  shortTime
} from './format'
import { type GameListOpenOptions, gameListOptions } from './gameListOptions'
import { MembershipAccess } from './MembershipAccess'
import { TeamOrgs } from './OrgsTab'
import { PublicTeamContent } from './PublicTeamContent'
import { hasScheduleRsvpLine, ScheduleRsvpControl } from './ScheduleRsvpControl'
import { nameGoesBelowControls } from './teamCardLayout'
import { TeamHero } from './TeamHero'
import { teamOrgs } from './teamOrgs'
import { type TeamFigures, TeamStatsTab } from './TeamStatsTab'
import { rowWindow } from './whenFilter'

/** The first read of each list, which the screen makes as it opens. */
const SCHEDULE_OPENS: GamesPageQuery = { around: 'next', order: 'asc' }
const VIDEOS_OPEN: GamesPageQuery = { hasVideo: true }

/** A row's height before it has been measured, as each list draws them. */
const ROW_HEIGHT = { schedule: 150, videos: 130 }
/** A list's space between its cards; the page ends at its last card. */
const ROW_GAP = listGap(theme => theme.spaceMdRem)

const gameId = (game: GameSummary): string => game.id
const scheduleKey = keyWithSponsored(gameId)
const startOf = (game: GameSummary): string | null => game.startAt

export interface TeamScreenProps {
  client: TeamStationClient
  signedIn?: boolean
  onSignIn?: () => void
  team: TeamSummary
  /**
   * The public projection, for somebody not signed in: nobody signed in
   * reads anything else of a team.
   */
  publicDetail?: GroupDetail
  /** The team's group read, whose league and divisions the Orgs tab lists. */
  orgsDetail?: GroupDetail
  /** A league or division on the Orgs tab. */
  onOpenGroup?: (ref: GroupRef) => void
  /**
   * Somebody signed in who is not a member, following the team or not: the
   * members' page less what is kept for members. No batting or pitching and no player pages, which answer them `404`.
   * The video library opens the game with playback unavailable.
   */
  nonMemberView?: boolean
  /** Revalidate private collections when the access adapter refreshes. */
  refreshRevision?: number
  /** The gear in the card's corner, for somebody who administers this team. */
  onManage?: () => void
  onCreateGame?: () => void
  onOpenGame: (
    gameId: string,
    title: string,
    options?: GameListOpenOptions
  ) => void
  /**
   * A name on the roster. The team travels with it as `onTeam`, the team the
   * page was opened for: the player's videos and stats open narrowed to it
   * rather than to a career total nobody asked for, and a coach's Settings
   * tab edits the player on it.
   */
  onOpenPlayer?: (
    userId: string,
    name: string,
    from?: {
      divisionId?: string
      teamId?: string
      onTeam?: string
    }
  ) => void
  /**
   * Somebody on the roster who is not a player, opened as their person
   * profile from this team (its canonical id): offered only with
   * `managesPeople`.
   */
  onOpenPerson?: (userId: string, name: string, teamId: string) => void
  /**
   * The viewer administers, coaches or assists this team: every row of the
   * roster opens, a player's page or anybody else's profile.
   */
  managesPeople?: boolean
  /**
   * The team's Add People screen, from Add Staff and Add Spectator beside
   * their sections, for whoever administers the team.
   */
  onAddPeople?: (role?: 'admin') => void
  /** Add Player beside the Players section, for whoever manages the roster. */
  onAddPlayer?: {
    existing: () => void
    create: () => void
  }
  /** Which section to open on, from the address. */
  initialTab?: string
  /**
   * Tells the shell which section is showing, so the address can say so.
   *
   * `correcting` is set when the screen is answering a `?tab=` it could not
   * honour: the address said one thing and the screen is showing another, so
   * the entry is corrected rather than a new one added.
   */
  onTab?: (tab: string, correcting?: TabCorrection) => void
  /** This team's chats the person is in, each opening from the page. */
  chats?: ChatLink[]
  onOpenChat?: (chat: ChatLink) => void
  onLoadChatPreview?: (ids: string[]) => void
}

type TabId = 'videos' | 'schedule' | 'team' | 'stats' | 'chats' | 'orgs'

/**
 * The section a `?tab=` names, or the one this screen opens on.
 *
 * `roster` is taken as `team` because that is what the pill said when the
 * address was first written down, and a link somebody sent should not stop
 * working because the word on the button changed.
 */
function tabOf(id: string | undefined): TabId {
  if (id === 'roster') return 'team'
  return TABS.some(item => item.id === id) ? (id as TabId) : 'videos'
}

const TABS = [
  { id: 'videos' as const, label: 'Videos' },
  { id: 'schedule' as const, label: 'Schedule' },
  { id: 'team' as const, label: 'Team' },
  { id: 'stats' as const, label: 'Stats' },
  { id: 'chats' as const, label: 'Chats' },
  // The league it reports to and the divisions it is in.
  { id: 'orgs' as const, label: 'Orgs' }
]

/**
 * A team: what was recorded, when they play, who is on it, and how they did.
 *
 * The four tabs are the design's, and they are the reason `PillTabs` exists —
 * the same strip appears on the league hub and the game screen, and drawing it
 * three ways was the single most visible inconsistency in the set.
 *
 * Everything loads on first open, in one pass rather than per tab. Four small
 * requests against a season's worth of rows is quicker than the spinner a
 * parent would otherwise meet on every tap, and it means switching tabs is
 * instant, which is what makes a tab strip feel like one screen.
 */
export function TeamScreen(props: TeamScreenProps): React.ReactElement {
  const {
    client,
    team,
    onOpenGame,
    onOpenPlayer,
    onOpenPerson,
    managesPeople = false,
    initialTab,
    onTab,
    onManage,
    onCreateGame,
    onAddPeople,
    onAddPlayer,
    publicDetail,
    nonMemberView = false,
    refreshRevision
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const membershipAccess = (
    <MembershipAccess
      key={`${team.id}:${props.signedIn === true}`}
      client={client}
      signedIn={props.signedIn === true}
      teams={[{ id: team.id, name: team.name }]}
      onSignIn={() => props.onSignIn?.()}
    />
  )
  const { fontScale } = useWindowDimensions()
  const width = usePaneWidth()
  const [identityWidth, setIdentityWidth] = useState<number>()

  // The team's name slides up into the header as its card goes under, and
  // comes back down when it returns. The header carries no title for this
  // screen otherwise: the name is on the card a few pixels below it.
  const head = usePinnedHandoff()
  const { handoff } = head
  const progress = handoff.progress
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress} style={styles.headerHandoff}>
          {/*
            The mark comes up with the name. There is a gap between the chevron
            and the name the width of one, and a team is easier to recognise by
            its badge than by the first twenty characters of its name.
          */}
          <TeamEmblem
            teamId={team.id}
            uri={team.logoUrl}
            name={team.name}
            size={1.75}
          />
          <Text style={styles.headerName} numberOfLines={1}>
            {team.name}
          </Text>
        </HandoffView>
      ),
      [
        progress,
        styles.headerHandoff,
        styles.headerName,
        team.id,
        team.logoUrl,
        team.name
      ]
    )
  )

  const [tab, setTab] = useState<TabId>(tabOf(initialTab))
  const schedule = usePagedList<GameSummary>({
    listKey: `${team.id}:schedule`,
    auto: false,
    keyOf: gameId,
    read: async cursor =>
      await client.teamGamesPage(
        team.id,
        cursor == null ? SCHEDULE_OPENS : { cursor }
      )
  })
  const videos = usePagedList<GameSummary>({
    listKey: `${team.id}:videos`,
    auto: false,
    keyOf: gameId,
    read: async cursor =>
      await client.teamGamesPage(
        team.id,
        cursor == null ? VIDEOS_OPEN : { ...VIDEOS_OPEN, cursor }
      )
  })
  const {
    apply: applySchedule,
    fail: failSchedule,
    paint: paintSchedule
  } = schedule
  const { apply: applyVideos, fail: failVideos, paint: paintVideos } = videos
  // The team's league sponsors its Schedule. A visitor's public page reads
  // its own, in `PublicTeamContent`.
  const sponsorQuery = useMemo(
    () => (publicDetail == null ? { team: team.id } : null),
    [publicDetail, team.id]
  )
  const sponsored = useSponsoredRows(client, sponsorQuery)
  const { refresh: readSponsored } = sponsored
  const [roster, setRoster] = useState<RosterEntry[]>([])
  // Whether `roster` is the team's, read: until then, and when it is
  // refused, the Team tab keeps no empty section and offers no add.
  const [rosterRead, setRosterRead] = useState(false)
  const [choosingPlayer, setChoosingPlayer] = useState(false)
  const [figures, setFigures] = useState(NO_FIGURES)
  // Which view of the players' figures the Stats tab shows: the simple one
  // as the page opens, and the one chosen last while it stays open.
  const [advanced, setAdvanced] = useState(false)
  /** Where this team sits in its division, 1 for first. */
  const [place, setPlace] = useState<number | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | undefined>(undefined)
  /** Each Retry of a team that could not be read, which reads it again. */
  const [reloads, setReloads] = useState(0)
  const reload = useCallback(() => {
    setReloads(count => count + 1)
  }, [])
  /**
   * New players the server refused for this team, and the way out. Once
   * the hold is gone, from here or from the banner's list, the page reads
   * the server's roster, once: this is the only read a clear makes. Another
   * team's page starts afresh.
   */
  const heldTeam = useHeldTeamControl(client, team.id)
  const isHeld = heldTeam != null
  const wasHeld = useRef({ teamId: team.id, held: isHeld })
  useEffect(() => {
    const was = wasHeld.current
    if (was.teamId === team.id && was.held && !isHeld) reload()
    wasHeld.current = { teamId: team.id, held: isHeld }
  }, [team.id, isHeld, reload])

  // Browser/native Back can change the address while this team stays mounted.
  useEffect(() => {
    const next = tabOf(initialTab)
    setTab(next)
    if (initialTab != null && initialTab !== next) onTab?.(next, true)
    // React to the address, not the shell's freshly created callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab])

  useEffect(() => {
    let cancelled = false
    if (publicDetail != null) {
      setLoading(false)
      return
    }
    setError(undefined)
    // Beside the games, and never holding them up: a failed read keeps none.
    readSponsored().catch(() => undefined)
    const load = async (): Promise<void> => {
      // What the phone stored of both lists and the roster, until their
      // reads return.
      const scope = teamScope(team.id)
      const [storedGames, storedVideos, storedRoster] = await Promise.all([
        storedSchedule(client, scope, SCHEDULE_OPENS, asGameSummary),
        storedSchedule(client, scope, VIDEOS_OPEN, asGameSummary),
        (async () =>
          await client.cached(
            rosterKey(team.id),
            asArray(asRosterEntry)
          ))().catch(() => undefined)
      ])
      if (cancelled) return
      if (storedGames != null) paintSchedule(storedGames)
      if (storedVideos != null) paintVideos(storedVideos)
      if (storedRoster != null) {
        setRoster(storedRoster)
        setRosterRead(true)
      }
      // What the phone stored shows now, its reads still out: with no signal
      // each answers the same, but only once its deadline has passed.
      if (storedGames != null || storedVideos != null) setLoading(false)
      const [firstGames, firstVideos] = await Promise.all([
        client.teamGamesPage(team.id, SCHEDULE_OPENS),
        client.teamGamesPage(team.id, VIDEOS_OPEN)
      ])
      if (cancelled) return
      await Promise.all([applySchedule(firstGames), applyVideos(firstVideos)])
      if (cancelled) return

      const divisionId = firstGames.counts?.newestDivisionId
      // A non-member is refused the figures, so they are not asked for.
      const noRows = Promise.resolve({
        lines: [],
        statFlags: BASEBALL_STAT_FLAGS
      })
      const [loadedRoster, loadedBatting, loadedPitching, standings] =
        await Promise.all([
          client.roster(team.id),
          nonMemberView
            ? noRows
            : client.teamStatsTable(team.id, divisionId ?? undefined, {
                advanced: true
              }),
          nonMemberView
            ? noRows
            : client.teamPitchingStatsTable(team.id, divisionId ?? undefined, {
                advanced: true
              }),
          divisionId == null
            ? Promise.resolve<StandingsRow[]>([])
            : client.standings(divisionId).catch((error: unknown) => {
                // A team's own roster and stats do not require access to an
                // unrelated host division or a division with no enrolled teams.
                if (
                  error instanceof HttpError &&
                  ['forbidden', 'notFound'].includes(error.code)
                )
                  return []
                throw error
              })
        ])
      if (cancelled) return
      setRoster(loadedRoster)
      setRosterRead(true)
      setFigures({
        standing: standings.find(row => row.teamId === team.id),
        batting: loadedBatting.lines,
        pitching: loadedPitching.lines,
        battingFlags: loadedBatting.statFlags,
        pitchingFlags: loadedPitching.statFlags
      })
      // The position is the row's place in the standings the server already
      // sorted. Working it out again here is how two screens come to disagree
      // about who is top.
      const at = standings.findIndex(row => row.teamId === team.id)
      setPlace(at < 0 ? undefined : at + 1)
    }
    load()
      .catch((caught: unknown) => {
        if (!cancelled) {
          if (
            caught instanceof HttpError &&
            ['forbidden', 'notFound'].includes(caught.code)
          ) {
            applySchedule(EMPTY_PAGE).catch(() => undefined)
            applyVideos(EMPTY_PAGE).catch(() => undefined)
            setRoster([])
            setRosterRead(false)
            setFigures(NO_FIGURES)
            setPlace(undefined)
          } else {
            // A list still opening says so, with Retry, not a spinner.
            failSchedule(caught)
            failVideos(caught)
          }
          setError(caught instanceof Error ? caught.message : 'Cannot load')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [
    applySchedule,
    applyVideos,
    client,
    failSchedule,
    failVideos,
    paintSchedule,
    paintVideos,
    readSponsored,
    team.id,
    publicDetail,
    nonMemberView,
    refreshRevision,
    reloads
  ])

  const follows = onManage == null && (publicDetail != null || nonMemberView)
  // Measure the card, since its reading-width cap can differ from the window.
  const nameBelowControls = nameGoesBelowControls(
    place != null,
    onManage != null || follows,
    identityWidth ?? width,
    theme.rem(24) * fontScale
  )
  // What the page draws of its reads. With Reduce Motion on, a change of the
  // card's arrangement moves all that is under it, so everything drawn waits
  // for the page to have faded out; a change of what stands above the tab,
  // or of the Stats tab's sections, for the tab alone to have.
  const reduced = useMotionPreference(true)
  const page = useFadedChange(
    { figures, place, nameBelowControls, heldTeam, error, loading },
    JSON.stringify([figures.standing != null, place != null, nameBelowControls])
  )
  const drawn = page.value
  // Whether the tab's content is on show: its chats are while the rest loads.
  const contentShown = !drawn.loading || tab === 'chats'
  const tabFade = useFadedChange(
    {
      figures: drawn.figures,
      heldTeam: drawn.heldTeam,
      error: drawn.error,
      loading: drawn.loading && tab === 'chats'
    },
    JSON.stringify([
      drawn.error != null,
      drawn.heldTeam != null,
      drawn.loading && tab === 'chats',
      tab === 'stats' && [
        drawn.figures.standing != null,
        drawn.figures.batting.length > 0,
        drawn.figures.pitching.length > 0
      ]
    ]),
    contentShown ? `${tab} ${page.key}` : undefined
  )
  const tabbed = tabFade.value
  // A visitor's public page waits for nothing.
  const loadingLine =
    publicDetail == null && (tab === 'chats' ? tabbed.loading : drawn.loading)
  // The content that takes the loading line's place fades in there, but not
  // one that comes with a change of tab, nor under the page's own fade.
  const before = useRef({ tab, contentShown, page: page.key })
  const contentComes =
    contentShown &&
    !before.current.contentShown &&
    before.current.tab === tab &&
    !(reduced && before.current.page !== page.key)
  useEffect(() => {
    before.current = { tab, contentShown, page: page.key }
  })
  const heroCard = (
    <TeamHero
      client={client}
      team={team}
      standing={drawn.figures.standing}
      place={drawn.place}
      nameBelowControls={drawn.nameBelowControls}
      arrangement={page.key}
      follows={follows}
      managed={onManage != null}
      gear={
        onManage == null ? undefined : publicDetail == null ? (
          <ManageGear
            client={client}
            scopeType="team"
            scopeId={team.id}
            onPress={onManage}
          />
        ) : (
          <SettingsGear label="Team settings" onPress={onManage} />
        )
      }
      onWidth={setIdentityWidth}
    />
  )
  const columnGap = theme.rem(theme.spaceLgRem)
  // The whole list's, whichever of its rows are loaded.
  const counts = schedule.counts ?? videos.counts

  // The card scrolls away and the pills pin under the header; a selected tab
  // starts directly under them, the schedule at its next game.
  const { pinned, selectTab } = usePinnedTabs({
    head,
    ready: !drawn.loading,
    tab,
    anchorOnRow: tab === 'schedule' && schedule.anchorId != null
  })
  const handleContentEase = pinned.content.ease

  const chooseTab = (next: TabId, correcting?: TabCorrection): void => {
    selectTab(next)
    setTab(next)
    onTab?.(next, correcting)
  }
  // Not Now on the age sheet returns to the tab chosen before Chats.
  useChatsTabGate(tab, 'videos', chooseTab)

  // Which way a pill change slides the content.
  // Built once per read, so the Orgs rows keep their identity between renders.
  const orgs = useMemo(() => teamOrgs(props.orgsDetail), [props.orgsDetail])
  const tabs =
    orgs.league == null && orgs.divisions.length === 0
      ? TABS.filter(item => item.id !== 'orgs')
      : TABS
  const tabIndex = tabs.findIndex(item => item.id === tab)
  const orgsTab = (
    <TeamOrgs
      league={orgs.league}
      divisions={orgs.divisions}
      onOpenLeague={id => props.onOpenGroup?.({ kind: 'league', id })}
      onOpenDivision={id => props.onOpenGroup?.({ kind: 'division', id })}
    />
  )
  // The latest handler under one identity: a division's cards, kept built
  // across pill changes, are drawn again only when their games change.
  const openGame = useStableCallback(onOpenGame)

  // As on the roster: a non-member is answered `404` on a player's page.
  const openStatsPlayer = useStableCallback(
    (row: { userId: string; shortName?: string }): void => {
      onOpenPlayer?.(row.userId, row.shortName ?? 'Unknown', {
        teamId: team.id
      })
    }
  )

  return (
    <Screen {...pinned.screen} pagedList>
      <CardBand part={pinned.cardBand}>
        <Card>
          <Animated.View style={page.style}>{heroCard}</Animated.View>
        </Card>
      </CardBand>

      <PillBand part={pinned.pillBand}>
        <Animated.View style={page.style}>
          <PillTabs
            tabs={tabs}
            selected={tab}
            onSelect={selected => {
              chooseTab(selected)
            }}
            size="compact"
            accessibilityLabel="Team sections"
          />
        </Animated.View>
      </PillBand>

      <Reveal
        onEase={handleContentEase}
        shown={tabbed.heldTeam != null}
        gapAfter={columnGap}
      >
        {tabbed.heldTeam != null && (
          <Animated.View style={page.style}>
            <HeldGameNotice
              held={tabbed.heldTeam}
              testID="heldTeamNotice"
              consequence={HELD_TEAM_CONSEQUENCE}
              // Its hold going reloads the roster (above).
              onSettled={() => undefined}
            >
              <Text
                accessibilityRole="alert"
                testID="heldTeamMessage"
                style={styles.held}
              >
                {tabbed.heldTeam.text}
              </Text>
            </HeldGameNotice>
          </Animated.View>
        )}
      </Reveal>
      <Reveal
        onEase={handleContentEase}
        shown={tabbed.error != null}
        gapAfter={columnGap}
      >
        <Animated.View style={page.style}>
          <Text style={styles.error}>{tabbed.error}</Text>
        </Animated.View>
      </Reveal>
      {/*
        The content takes its place, and it fades out where it stands. Over
        the chats, on show while the rest loads, it shrinks out with its gap.
      */}
      <Reveal
        onEase={handleContentEase}
        shown={loadingLine}
        still={tab !== 'chats'}
        gapAfter={columnGap}
      >
        <Animated.View style={page.style}>
          <Text style={styles.muted}>Loading…</Text>
        </Animated.View>
      </Reveal>

      {/* Kept built: a team's schedule runs the length of its division. */}
      {publicDetail != null && (
        <TabPages keep page={tab} index={tabIndex}>
          <PinnedContent
            key={tab}
            part={pinned.content}
            testID="teamTabContent"
          >
            {tab === 'orgs' ? (
              orgsTab
            ) : tab === 'chats' ? (
              <ChatLinks
                chats={props.chats ?? []}
                onOpen={props.onOpenChat}
                onLoadPreview={props.onLoadChatPreview}
              />
            ) : (
              <PublicTeamContent
                client={client}
                membershipAccess={membershipAccess}
                detail={publicDetail}
                tab={tab}
                onOpenGame={openGame}
              />
            )}
          </PinnedContent>
        </TabPages>
      )}

      {contentShown && publicDetail == null && (
        <TabPages keep page={tab} index={tabIndex}>
          <PinnedContent
            key={tab}
            part={pinned.content}
            testID="teamTabContent"
          >
            <Animated.View style={page.style}>
              <ComesIn comes={contentComes}>
                <Animated.View style={[styles.tabContent, tabFade.style]}>
                  {tab === 'orgs' && orgsTab}
                  {tab === 'chats' && (
                    <ChatLinks
                      chats={props.chats ?? []}
                      onOpen={props.onOpenChat}
                      onLoadPreview={props.onLoadChatPreview}
                    />
                  )}
                  {tab === 'videos' && (
                    <View style={styles.section}>
                      <SectionHeader
                        title="Game video library"
                        note={`${counts?.withVideo ?? 0} with video`}
                      />
                      <VideoRows
                        list={videos}
                        teamId={team.id}
                        nonMemberView={nonMemberView}
                        onOpen={openGame}
                        onRetry={reload}
                      />
                    </View>
                  )}

                  {tab === 'schedule' && (
                    // The pinned head's own: let go while the page is kept.
                    <ActiveView
                      style={styles.section}
                      ref={pinned.rowSection.ref}
                      onLayout={pinned.rowSection.handleLayout}
                    >
                      <SectionHeader
                        title="Schedule"
                        note={`${counts?.total ?? 0} games, ${counts?.upcoming ?? 0} to play`}
                      />
                      <ScheduleRows
                        client={client}
                        list={schedule}
                        sponsored={sponsored.rows}
                        teamId={team.id}
                        nonMemberView={nonMemberView}
                        nextRow={pinned.nextRow}
                        onOpen={openGame}
                        onCreateGame={onCreateGame}
                        onRetry={reload}
                      />
                    </ActiveView>
                  )}

                  {tab === 'team' && (
                    <>
                      <PeopleList
                        people={roster}
                        kept={rosterRead ? TEAM_KEPT : undefined}
                        adds={
                          rosterRead
                            ? {
                                ...(onAddPeople == null
                                  ? {}
                                  : peopleAdds(team.name, onAddPeople)),
                                ...(onAddPlayer == null
                                  ? {}
                                  : {
                                      player: {
                                        label: lstrings.people_add_player,
                                        accessibilityLabel: sprintf(
                                          lstrings.people_add_player_to,
                                          team.name
                                        ),
                                        onPress: () => {
                                          setChoosingPlayer(true)
                                        }
                                      }
                                    })
                              }
                            : undefined
                        }
                        onOpen={person => {
                          // A player has a page, for anybody who may see it: a
                          // non-member is answered `404` there, so their rows open
                          // nothing. Your own other row opens your profile even
                          // when you do not manage people. Anybody else's does, for
                          // the team's administrators, coaches and assistants.
                          if (
                            person.isPlayer &&
                            !nonMemberView &&
                            onOpenPlayer != null
                          )
                            return () => {
                              onOpenPlayer(person.userId, person.shortName, {
                                onTeam: team.id
                              })
                            }
                          if (
                            !nonMemberView &&
                            onOpenPerson != null &&
                            (person.self || managesPeople)
                          )
                            return () => {
                              onOpenPerson(
                                person.userId,
                                person.shortName,
                                team.id
                              )
                            }
                          return undefined
                        }}
                      />
                    </>
                  )}

                  {tab === 'stats' && (
                    <TeamStatsTab
                      figures={tabbed.figures}
                      advanced={advanced}
                      onAdvanced={setAdvanced}
                      onOpen={
                        nonMemberView || onOpenPlayer == null
                          ? undefined
                          : openStatsPlayer
                      }
                      instead={nonMemberView ? membershipAccess : undefined}
                    />
                  )}
                </Animated.View>
              </ComesIn>
            </Animated.View>
          </PinnedContent>
        </TabPages>
      )}
      <PinnedSpacer part={pinned.spacer} />
      {/* Kept while hidden, so it leaves along the path it came by. */}
      {onAddPlayer != null && (
        <ChoiceSheet
          visible={choosingPlayer}
          title={lstrings.people_add_player_title}
          choices={[
            {
              label: lstrings.people_add_existing_player,
              detail: lstrings.people_add_existing_player_detail,
              onPress: () => {
                setChoosingPlayer(false)
                onAddPlayer.existing()
              }
            },
            {
              label: lstrings.people_create_player,
              onPress: () => {
                setChoosingPlayer(false)
                onAddPlayer.create()
              }
            }
          ]}
          onClose={() => {
            setChoosingPlayer(false)
          }}
        />
      )}
    </Screen>
  )
}

/** A team's sections drawn even when empty, with their header and count. */
const TEAM_KEPT: readonly RosterSection[] = [
  'admin',
  'staff',
  'player',
  'spectator'
]

const NO_FIGURES: TeamFigures = {
  standing: undefined,
  batting: [],
  pitching: [],
  battingFlags: BASEBALL_STAT_FLAGS,
  pitchingFlags: BASEBALL_STAT_FLAGS
}

const NO_ROWS: readonly SponsoredRow[] = []

/** The row a list opens on, and a screen of those after it. */
export function rowsKeptDrawn(
  rows: ReadonlyArray<WithSponsored<GameSummary>>,
  anchorId: string | null,
  screenHeight: number
): string[] | undefined {
  const at = rows.findIndex(row => !isSponsored(row) && row.id === anchorId)
  if (at < 0) return undefined
  const screen = Math.ceil(screenHeight / ROW_HEIGHT.schedule)
  return rows.slice(at, at + 1 + screen).map(scheduleKey)
}

/**
 * The schedule in the order it is played, opened on its next game. That row
 * and the screen after it stay drawn, so the page lands on rows of their real
 * height, and older rows load as the reader goes up past the first.
 */
export function ScheduleRows(props: {
  client: TeamStationClient
  list: PagedRows<GameSummary>
  /** The team's league's sponsored rows, placed among its games. */
  sponsored?: readonly SponsoredRow[]
  teamId: string
  nonMemberView: boolean
  nextRow: PinnedHead['nextRow']
  onOpen: TeamScreenProps['onOpenGame']
  onCreateGame?: () => void
  /** Reads the team again, when its first read failed. */
  onRetry?: () => void
}): React.ReactElement {
  const { client, list, teamId, nonMemberView, nextRow, onOpen } = props
  const { rows, anchorId, loadMore, loadOlder, update, ends } = list
  const { onCreateGame, onRetry, sponsored = NO_ROWS } = props
  const rowViews = useSponsoredRowViews(sponsored)
  const { height } = useWindowDimensions()
  // Every game of the team's, in the order they are played.
  const items = useMemo(
    () =>
      withSponsoredRows(
        rows,
        sponsored,
        startOf,
        'asc',
        ends,
        rowWindow('all')
      ),
    [ends, rows, sponsored]
  )
  const alwaysRenderKeys = useMemo(
    () => rowsKeptDrawn(items, anchorId, height),
    [anchorId, height, items]
  )
  const answered = useCallback(
    (id: string, counts: PlayerRsvpCounts): void => {
      update(id, game => ({ ...game, playerRsvps: counts }))
    },
    [update]
  )
  const { ref: nextRowRef } = nextRow
  const renderRow = useCallback(
    (game: WithSponsored<GameSummary>) =>
      isSponsored(game) ? (
        <View testID="sponsored-row-cell">
          <SponsoredScheduleRow {...game.row} tracked={game.row} />
        </View>
      ) : (
        <ActiveView
          testID="scheduleGame"
          ref={game.id === anchorId ? nextRowRef : undefined}
        >
          {nonMemberView ? (
            // Visitors can open every published game without receiving
            // member-only RSVP controls.
            <GameCard
              game={game}
              mode="schedule"
              teamId={teamId}
              nonMemberView
              onOpen={onOpen}
            />
          ) : (
            <ScheduleCard
              client={client}
              game={game}
              teamId={teamId}
              onOpen={onOpen}
              onAnswered={answered}
            />
          )}
        </ActiveView>
      ),
    [anchorId, answered, client, nextRowRef, nonMemberView, onOpen, teamId]
  )
  const extraData = useMemo(
    () => ({ anchorId, nonMemberView }),
    [anchorId, nonMemberView]
  )
  const anchorMoved = useStableCallback((y: number): void => {
    const event = { nativeEvent: { layout: { x: 0, y, width: 0, height: 0 } } }
    nextRow.handleLayout?.(event as unknown as LayoutChangeEvent)
  })
  return (
    <PagedList
      data={items}
      keyOf={scheduleKey}
      renderItem={renderRow}
      extraData={extraData}
      estimatedItemSize={ROW_HEIGHT.schedule}
      separator={ROW_GAP}
      alwaysRenderKeys={alwaysRenderKeys}
      anchorKey={anchorId}
      onAnchorPosition={anchorMoved}
      onViewableKeys={rowViews}
      header={<PagedListStart list={list} />}
      empty={
        // The screen says what failed, above the pills.
        <PagedListEmpty
          list={list}
          loadingLabel="Loading games"
          saysFailure={false}
          onRetry={onRetry}
          none={<Empty text="No games scheduled." />}
        />
      }
      footer={
        <>
          <PagedListEnd list={list} />
          {onCreateGame != null && (
            <AfterRows gap={ROW_GAP}>
              <AddEventCard variant="game" onPress={onCreateGame} />
            </AfterRows>
          )}
        </>
      }
      onEndReached={() => {
        loadMore().catch(() => undefined)
      }}
      onStartReached={atRest => {
        loadOlder(atRest).catch(() => undefined)
      }}
    />
  )
}

/** The games with a video, newest first. */
function VideoRows(props: {
  list: PagedRows<GameSummary>
  teamId: string
  nonMemberView: boolean
  onOpen: TeamScreenProps['onOpenGame']
  /** Reads the team again, when its first read failed. */
  onRetry?: () => void
}): React.ReactElement {
  const { list, teamId, nonMemberView, onOpen, onRetry } = props
  const { rows, loadMore } = list
  const renderRow = useCallback(
    (game: GameSummary) => (
      <GameCard
        game={game}
        mode="videos"
        nonMemberView={nonMemberView}
        teamId={teamId}
        onOpen={onOpen}
      />
    ),
    [nonMemberView, onOpen, teamId]
  )
  return (
    <PagedList
      data={rows}
      keyOf={gameId}
      renderItem={renderRow}
      extraData={nonMemberView}
      estimatedItemSize={ROW_HEIGHT.videos}
      separator={ROW_GAP}
      empty={
        <PagedListEmpty
          list={list}
          loadingLabel="Loading games"
          saysFailure={false}
          onRetry={onRetry}
          none={<Empty text="No game has a video attached yet." />}
        />
      }
      footer={<PagedListEnd list={list} />}
      onEndReached={() => {
        loadMore().catch(() => undefined)
      }}
    />
  )
}

/** The line under a roster name; see `peopleSubtitle`. */
export const rosterSubtitle = peopleSubtitle
export { inheritedPill }

const GameCard = memo(function GameCard(props: {
  game: GameSummary
  mode: 'schedule' | 'videos'
  teamId: string
  nonMemberView?: boolean
  onOpen: (gameId: string, title: string, options?: GameListOpenOptions) => void
}): React.ReactElement {
  const { game, teamId, onOpen, mode, nonMemberView } = props
  const options = gameListOptions(game, mode, nonMemberView)
  const styles = getStyles(useTheme())
  const narrow = useBreakpoint() === 'phone'
  const result = resultFor(game, teamId)
  // The same row the videos list uses, written from this team's point of view.
  const lines = matchupLines(game, teamId)
  const detail = [
    narrow ? shortDateNoWeekday(game.startAt) : shortDate(game.startAt),
    shortTime(game.startAt),
    videoCountLabel(game.videoCount)
  ]
    .filter(part => part !== '')
    .join(' · ')

  return (
    <Card>
      {mode === 'schedule' ? (
        <ScheduleRow
          first={eventName(game) ?? lines.second}
          startAt={game.startAt}
          isGameLive={game.isGameLive}
          isUmpire={game.isUmpire}
          venue={game.venue}
          status={game.status}
          awayScore={game.awayScore}
          homeScore={game.homeScore}
          videoCount={game.videoCount}
          result={result}
          pendingApproval={game.pendingApproval}
          cancellationReason={game.cancellationReason}
          withdrawnByTeamName={game.withdrawnByTeamName}
          onPress={
            options == null
              ? undefined
              : () => {
                  onOpen(game.id, matchupTitle(lines), options)
                }
          }
        />
      ) : (
        <GameRow
          first={lines.first}
          second={lines.second}
          detail={detail}
          venue={game.venue}
          posterUrl={game.posterUrl}
          length={
            game.durationSec == null ? undefined : clock(game.durationSec)
          }
          badgeLabel={
            game.pendingApproval
              ? 'Pending approval'
              : game.status === 'cancelled'
                ? 'Canceled'
                : result?.label
          }
          badgeTone={
            game.pendingApproval ? 'neutral' : (result?.tone ?? 'neutral')
          }
          onPress={
            options == null
              ? undefined
              : () => {
                  onOpen(game.id, matchupTitle(lines), options)
                }
          }
        />
      )}
      {game.status === 'cancelled' &&
        game.cancellationReason === 'withdrawal' && (
          <Text style={styles.muted}>
            Withdrawal — {game.withdrawnByTeamName ?? 'A team'} withdrew
          </Text>
        )}
      {game.ingestStatus === 'scoreMismatch' && (
        <Text style={styles.warning}>
          The plays and the reported score disagree, so highlights are withheld.
        </Text>
      )}
    </Card>
  )
})

/**
 * A game on the team's schedule: the nav bar schedule's row, with the one
 * difference that the team's own name is not repeated on every line. The row
 * says only who it is against, and where — `@ Owls`, `vs Hawks`.
 */
const ScheduleCard = memo(function ScheduleCard(props: {
  client: TeamStationClient
  game: GameSummary
  teamId: string
  onOpen: TeamScreenProps['onOpenGame']
  onAnswered: (gameId: string, counts: PlayerRsvpCounts) => void
}): React.ReactElement {
  const { client, game, teamId, onOpen, onAnswered } = props
  const lines = matchupLines(game, teamId)
  // A pending game opens its proposal, and only for those allowed to see it.
  const options = gameListOptions(game, 'schedule')
  const rowProps = {
    first: eventName(game) ?? lines.second,
    startAt: game.startAt,
    isGameLive: game.isGameLive,
    isUmpire: game.isUmpire,
    venue: game.venue,
    status: game.status,
    awayScore: game.awayScore,
    homeScore: game.homeScore,
    videoCount: game.videoCount,
    result: resultFor(game, teamId),
    pendingApproval: game.pendingApproval,
    cancellationReason: game.cancellationReason,
    withdrawnByTeamName: game.withdrawnByTeamName,
    onPress:
      options == null
        ? undefined
        : () => {
            onOpen(game.id, matchupTitle(lines), options)
          }
  }
  return (
    <Card>
      {game.playerRsvps == null ? (
        <ScheduleRow {...rowProps} />
      ) : (
        <RsvpScheduleRow
          {...rowProps}
          footer={
            // Nothing to answer and nothing to count: the compact card.
            hasScheduleRsvpLine(game) ? (
              <ScheduleRsvpControl
                key={`${teamId}/${game.id}`}
                client={client}
                game={game}
                teamId={teamId}
                label={eventName(game) ?? lines.second}
                onAnswered={counts => {
                  onAnswered(game.id, counts)
                }}
              />
            ) : null
          }
        />
      )}
    </Card>
  )
})

function Empty(props: { text: string }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <Card>
      <Text style={styles.muted}>{props.text}</Text>
    </Card>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  headerHandoff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  headerName: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700',
    color: theme.headerTextColor,
    textAlign: 'center'
  },
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  // The gaps of the view that holds a tab (`PinnedContent`), inside it.
  tabContent: {
    gap: theme.rem(theme.spaceLgRem)
  },
  divider: {
    height: 1,
    backgroundColor: theme.defaultBorderColor
  },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  warning: {
    marginTop: theme.rem(theme.spaceSmRem),
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.8125),
    color: theme.liveColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  },
  // A held team's notice, as a held game's says it.
  held: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor,
    textAlign: 'center' as const
  }
}))

/**
 * The line under a staff name: `Coach · Scorekeeper`. The flags read as the
 * role switches name them; a function rather than a label table, which
 * Tess's sitemap would read as the team's tabs.
 */
export function staffSubtitle(person: StaffEntry): string {
  return person.roles
    .map(role => roleLabel(role, person.isHeadCoach))
    .join(' · ')
}

function roleLabel(role: Role, headCoach?: boolean): string {
  return role === 'admin' ? 'Admin' : positionLabel(role, headCoach)
}
