import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Platform, Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import {
  asDivisionGame,
  type BattingRow,
  type DivisionGame,
  type DivisionSummary,
  type GamesPageQuery,
  type ListCounts,
  type Page,
  type PitchingRow,
  type StandingsRow,
  type TeamStationClient,
  type TeamSummary
} from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import { localityLabel } from '../../common/locality'
import {
  asPublicGame,
  type GroupDetail,
  type PublicGame
} from '../../common/publicGroups'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import type {
  SponsoredRow,
  SponsorRowsQuery
} from '../../common/sponsors/types'
import { type TabCorrection, useChatsTabGate } from '../chat/AgeGate'
import { type ChatLink, ChatLinks } from '../chat/ChatLinks'
import {
  Button,
  Card,
  GameRow,
  GroupEmblem,
  HandoffView,
  ManageGear,
  PillTabs,
  ScheduleRow,
  SectionHeader,
  SettingsGear,
  StatGrid,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot,
  usePaneWidth
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { EasedHeader } from '../components/EasedHeader'
import { EasedSwap } from '../components/EasedSwap'
import { Expanding } from '../components/Expanding'
import { FollowButton } from '../components/FollowButton'
import { HeroSlug } from '../components/HeroSlug'
import { InPlaceFade } from '../components/InPlaceFade'
import { KindOverFollow, KindPill } from '../components/KindPill'
import { AfterRows, listGap } from '../components/listGap'
import { listState } from '../components/listStates'
import { MotionListCard } from '../components/MotionListCard'
import { MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { PagedList } from '../components/PagedList'
import { PagedListEmpty, PagedListEnd } from '../components/PagedListEnd'
import { Reveal } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { columnSpace } from '../components/Screen'
import { SegmentedPill } from '../components/SegmentedPill'
import { StateCrossFade } from '../components/StateCrossFade'
import { StatisticsTable } from '../components/StatisticsTable'
import { StickySectionLayout } from '../components/StickySectionLayout'
import { TabPages } from '../components/TabPages'
import { useReducedSwap } from '../components/useReducedSwap'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { type PagedRows, usePagedList } from '../hooks/usePagedList'
import { useScreenScope } from '../hooks/useScreenScope'
import { useStableCallback } from '../hooks/useStableCallback'
import { columnsForWidth } from '../layout/grid'
import { gameCountLabel, videoCountLabel } from '../locales/strings'
import {
  isSponsored,
  keyWithSponsored,
  sponsoredRowsKey,
  type WithSponsored,
  withSponsoredRows
} from '../sponsors/sponsoredRows'
import { SponsoredScheduleRow } from '../sponsors/SponsoredScheduleRow'
import { useSponsoredRowViews } from '../sponsors/sponsorRowEvents'
import { useSponsoredRows } from '../sponsors/useSponsoredRows'
import {
  divisionScope,
  groupScope,
  storedSchedule
} from '../sync/scheduleReads'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { DivisionStandings } from './DivisionStandings'
import {
  clock,
  matchupLines,
  matchupTitle,
  shortDate,
  shortTime
} from './format'
import { type GameListOpenOptions, gameListOptions } from './gameListOptions'
import { GroupRelationshipRow } from './GroupRelationshipRow'
import { LevelPeopleTab } from './LevelPeopleTab'
import { DivisionOrgs } from './OrgsTab'
import { battingColumns, pitchingColumns } from './statColumns'
import { StatsKey } from './StatsKey'
import { useBreakParent } from './useBreakParent'
import { countFor, rowWindow, type When } from './whenFilter'

/** What a division's administrator can do from its Teams tab. */
export interface DivisionManagement {
  /** Ask an existing team in, as a managed child or as a competitor. */
  onAddTeam: (relationship: 'parent' | 'participation') => void
  onCreateTeam: () => void
  onCreatePlaceholder?: () => void
  onOpenRequest?: (id: string) => void
  /** After a relationship is broken: load the page again. */
  onChanged: () => void
}

export interface DivisionPresentationProps {
  client: TeamStationClient
  chats?: ChatLink[]
  onOpenChat?: (chat: ChatLink) => void
  onLoadChatPreview?: (ids: string[]) => void
  division: DivisionSummary
  onOpenGame: (
    gameId: string,
    title: string,
    options?: GameListOpenOptions
  ) => void
  onOpenTeam: (team: TeamSummary) => void
  onOpenPlayer?: (
    userId: string,
    name: string,
    from?: { divisionId?: string }
  ) => void
  /** Somebody on the People tab who is not a player, as their profile. */
  onOpenPerson?: (userId: string, name: string) => void
  /** The group's Add People screen, from Add Staff and Add Spectator. */
  onAddPeople?: (role?: 'admin') => void
  onSettings?: () => void
  /** The division's season, from the hero's season row and the Orgs tab. */
  onOpenSeason?: (seasonId: string) => void
  /** The division's league, from the Orgs tab. */
  onOpenLeague?: (leagueId: string) => void
  initialTab?: string
  onTab?: (tab: string, correcting?: TabCorrection) => void
  initialWhen?: When
  onWhen?: (when: When) => void
  /** Public callers supply the server's private-view permission. */
  publicDetail?: GroupDetail
  /** Keeps Follow's room until the reader's follows are read. */
  signedIn?: boolean
  /** Given only to the division's administrators. */
  management?: DivisionManagement
  scheduleActions?: React.ReactNode
}

type TabId =
  | 'standings'
  | 'schedule'
  | 'stats'
  | 'videos'
  | 'teams'
  | 'chats'
  | 'people'
  | 'orgs'
const TABS = [
  { id: 'standings' as const, label: 'Standings' },
  { id: 'schedule' as const, label: 'Schedule' },
  { id: 'stats' as const, label: 'Stats' },
  { id: 'videos' as const, label: 'Videos' },
  { id: 'teams' as const, label: 'Teams' }
]
const PEOPLE_TAB = { id: 'people' as const, label: 'People' }
const ORGS_TAB = { id: 'orgs' as const, label: 'Orgs' }
const WHEN_TABS = [
  { id: 'past' as const, label: 'Past' },
  { id: 'upcoming' as const, label: 'Upcoming' },
  { id: 'all' as const, label: 'All' }
]
const EXHIBITION_TABS = [
  { id: 'inSeason' as const, label: 'In-Season' },
  { id: 'all' as const, label: 'Include Exhibitions' }
] as const

/** A list of the division's: one of the Schedule's pills, or Videos. */
type ListId = When | 'videos'

/** The public and private projections share exactly what a schedule row needs. */
type ScheduleGame = Pick<
  DivisionGame,
  | 'id'
  | 'homeTeamId'
  | 'awayTeamId'
  | 'homeTeamName'
  | 'awayTeamName'
  | 'startAt'
  | 'venue'
  | 'status'
  | 'awayScore'
  | 'homeScore'
  | 'videoCount'
  | 'pendingApproval'
  | 'pendingRequestId'
  | 'cancellationReason'
  | 'withdrawnByTeamName'
  | 'isGameLive'
  | 'isUmpire'
  | 'eventKind'
  | 'eventType'
  | 'title'
> &
  Partial<Pick<DivisionGame, 'isLive'>>

function publicScheduleGame(game: PublicGame): ScheduleGame {
  return {
    ...game,
    homeTeamId: game.homeTeam.id,
    awayTeamId: game.awayTeam.id,
    homeTeamName: game.homeTeam.name,
    awayTeamName: game.awayTeam.name
  }
}

/** Each list's own filter, nearest to now first in both directions. */
const LIST_QUERY: Record<ListId, GamesPageQuery> = {
  past: { when: 'past', order: 'desc' },
  upcoming: { when: 'upcoming', order: 'asc' },
  all: { order: 'desc' },
  videos: { hasVideo: true, order: 'desc' }
}

/** A row's height before it has been measured, as each list draws them. */
const ROW_HEIGHT = { schedule: 140, videos: 130 }
/** A list's space between its cards; the page ends at its last card. */
const SCHEDULE_GAP = listGap(theme => theme.spaceLgRem)
/** Between lines of video cards: the old 0.25 rem below each card (the cell keeps the 0.25 above). */
const VIDEO_GAP = listGap(() => 0.25)

const gameId = (game: { id: string }): string => game.id
const scheduleKey = keyWithSponsored(gameId)
const startOf = (game: ScheduleGame): string | null => game.startAt

/** One of the division's lists, read by `read` when the screen asks. */
function useDivisionList<T extends { id: string }>(
  listKey: string,
  id: ListId,
  read: (query: GamesPageQuery) => Promise<Page<T>>
): PagedRows<T> {
  return usePagedList<T>({
    listKey: `${listKey}:${id}`,
    auto: false,
    keyOf: gameId,
    read: async cursor =>
      await read({ ...LIST_QUERY[id], ...(cursor == null ? {} : { cursor }) })
  })
}

function useDivisionLists<T extends { id: string }>(
  listKey: string,
  read: (query: GamesPageQuery) => Promise<Page<T>>
): Record<ListId, PagedRows<T>> {
  return {
    past: useDivisionList(listKey, 'past', read),
    upcoming: useDivisionList(listKey, 'upcoming', read),
    all: useDivisionList(listKey, 'all', read),
    videos: useDivisionList(listKey, 'videos', read)
  }
}

/**
 * A tab's tables, counting the games its pill chose. The other pill's take
 * their place as they are read, not as it is tapped, and a read that fails
 * leaves the ones on show under its error.
 */
function GamesTable({
  shownExhibitions,
  loading,
  error,
  retry,
  onRetry,
  children
}: {
  /** Whether the tables on show count exhibitions; none before the first read. */
  shownExhibitions: boolean | undefined
  loading: string
  error: string
  retry: string
  onRetry: () => void
  children: React.ReactNode
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(theme.spaceMdRem)
  return (
    <>
      <Reveal shown={error !== ''} gapBefore={gap} style={styles.section}>
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
        <Button
          label={retry}
          accessibilityLabel={retry}
          kind="secondary"
          onPress={onRetry}
        />
      </Reveal>
      <MovedReveal
        resizes
        shown={shownExhibitions != null || error === ''}
        size={String(shownExhibitions)}
        gapBefore={gap}
      >
        <InPlaceFade id={String(shownExhibitions ?? 'loading')}>
          {shownExhibitions == null ? (
            <Text style={styles.muted}>{loading}</Text>
          ) : (
            <View style={styles.section}>{children}</View>
          )}
        </InPlaceFade>
      </MovedReveal>
    </>
  )
}

/** One presentation for authorized deep links and public home/discovery links. */
export function DivisionPresentation(
  props: DivisionPresentationProps
): React.ReactElement {
  const {
    client,
    division,
    publicDetail,
    onOpenGame,
    onOpenTeam,
    initialTab,
    onTab,
    initialWhen,
    onWhen
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const width = usePaneWidth()
  const mayView = publicDetail?.canViewPrivate ?? true
  const management = props.management
  // Its members and role holders read the division's people, as the server
  // says on the group's page. Opened from anywhere else, such as Home, the
  // division alone is read for that (`divisionBrief`), without its teams or
  // games; until a read answers, the People tab an address asks for is left
  // alone rather than corrected away.
  const [loadedPeople, setLoadedPeople] = useState<boolean | undefined>()
  // The same read names its league, whose emblem the season row shows, and
  // says which league and season it belongs to, which a move, Leave or Join
  // changes after the summary was taken.
  const [loadedLeague, setLoadedLeague] = useState<GroupDetail['parents'][0]>()
  const [loadedGroup, setLoadedGroup] = useState<GroupDetail['group']>()
  const [loadedSlug, setLoadedSlug] = useState<string>()
  const groupRead = useRef<{ client: TeamStationClient; id: string }>(null)
  // The division's Settings, or its season moved on a screen pushed over this
  // page, changes what it shows.
  const reveals = useSceneReveals()
  const beginGroup = useLatestRequest()
  const isPublic = publicDetail != null
  const readGroup = useCallback(async (): Promise<void> => {
    const current = beginGroup()
    if (isPublic) return
    // Read again when shown again: what it showed stays until the answer.
    const again =
      groupRead.current?.client === client &&
      groupRead.current.id === division.id
    if (!again) {
      setLoadedPeople(undefined)
      setLoadedLeague(undefined)
      setLoadedGroup(undefined)
      setLoadedSlug(undefined)
    }
    try {
      const detail = await client.divisionBrief(division.id)
      if (!current()) return
      groupRead.current = { client, id: division.id }
      setLoadedPeople(detail.canSeePeople)
      setLoadedLeague(detail.parents.find(parent => parent.kind === 'league'))
      setLoadedGroup(detail.group)
      setLoadedSlug(detail.slug)
    } catch {
      // Nothing answered: what a read showed stays, and before the first one
      // the tab the address asks for is still waited for.
    }
  }, [beginGroup, client, isPublic, division.id])
  // Read as the page is shown, and on a notice of the division: another
  // administrator moves it too. A notice of its games, one or all, changes
  // none of this: it lets those pass. The first read goes with the page's
  // others, not after the acknowledgement, which reads once more: the first
  // may have failed, or missed a move.
  useNoticedRead(
    useScreenScope(readGroup, client, undefined, {
      passGameNotices: true,
      passes: notice => notice.ofGames === true,
      readAtOnce: true
    })
  )
  const seesPeople =
    publicDetail != null
      ? publicDetail.canSeePeople === true
      : loadedPeople === true
  // The division's tile: its league's colour, and its league's picture when it
  // has none of its own. The public page's group says both; a member's, the
  // group read above once it answers, and the summary until then.
  const leagueId =
    publicDetail == null && loadedGroup != null
      ? (loadedGroup.leagueId ?? null)
      : (publicDetail?.group.leagueId ?? division.leagueId)
  const leagueMark =
    publicDetail == null && loadedGroup != null
      ? loadedGroup.leaguePictureUrl
      : (publicDetail?.group.leaguePictureUrl ?? division.leaguePictureUrl)
  const hasLeague = leagueId != null
  // A tab only that read can offer is waited for: People, and Orgs where the
  // summary names no league.
  const waitingForGroup =
    publicDetail == null &&
    loadedPeople == null &&
    (initialTab === 'people' || (initialTab === 'orgs' && !hasLeague))
  const tabs = [
    ...(mayView
      ? TABS
      : TABS.filter(item => item.id === 'schedule' || item.id === 'teams')),
    { id: 'chats' as const, label: 'Chats' },
    ...(seesPeople ? [PEOPLE_TAB] : []),
    // The league and season it belongs to; a division with no league has none.
    ...(hasLeague ? [ORGS_TAB] : [])
  ]
  const defaultTab = mayView ? 'standings' : 'schedule'
  const allowedTab = (id?: string): TabId =>
    tabs.some(item => item.id === id) ? (id as TabId) : defaultTab
  const [tab, setTab] = useState<TabId>(allowedTab(initialTab))
  const [when, setWhen] = useState<When>(initialWhen ?? 'past')
  const [includeExhibitions, setIncludeExhibitions] = useState(false)
  const memberLists = useDivisionLists<DivisionGame>(
    `member:${division.id}`,
    async query => await client.divisionGamesPage(division.id, query)
  )
  const publicLists = useDivisionLists<ScheduleGame>(
    `public:${division.id}`,
    async query => {
      const page = await client.publicGamesPage('division', division.id, query)
      return { ...page, items: page.items.map(publicScheduleGame) }
    }
  )
  // The latest handler under one identity, so the schedule's cards, kept
  // built across pill changes, are not drawn again for a new one.
  const openGame = useStableCallback(onOpenGame)
  const [teams, setTeams] = useState<TeamSummary[]>([])
  // Each table on show, and the games it counts: it stands until the other
  // pill's has been read. None before the first read.
  const [standings, setStandings] = useState<{
    rows: StandingsRow[]
    shownExhibitions: boolean
  }>()
  const [stats, setStats] = useState<{
    batting: BattingRow[]
    pitching: PitchingRow[]
    shownExhibitions: boolean
  }>()
  const [loading, setLoading] = useState(mayView)
  const [error, setError] = useState('')
  // What the group's page said when the teams on show were read: a team that
  // leaves keeps its place and its Leave until the read that takes its row.
  const [listedDetail, setListedDetail] = useState(publicDetail)
  const [standingsError, setStandingsError] = useState('')
  const [statsError, setStatsError] = useState('')
  const [divisionRetry, setDivisionRetry] = useState(0)
  const [standingsRetry, setStandingsRetry] = useState(0)
  const [statsRetry, setStatsRetry] = useState(0)
  const divisionLoaded = useRef<{ client: TeamStationClient; id: string }>(null)
  /** The read of the teams that failed last, until one answers. */
  const divisionFailed = useRef<{
    client: TeamStationClient
    id: string
    retry: number
  }>(null)
  const standingsLoaded = useRef<{ client: TeamStationClient; id: string }>(
    null
  )
  const statsLoaded = useRef<{ client: TeamStationClient; id: string }>(null)
  const { headerHeight } = useHeaderSlot()
  const handoff = useHandoff(headerHeight)
  const progress = handoff.progress
  const mark = publicDetail?.group.imageUrl ?? division.logoUrl
  // Its season, from the same three.
  const season =
    publicDetail != null
      ? publicDetail.group.season
      : loadedGroup == null
        ? division.season
        : loadedGroup.season
  const league =
    publicDetail?.parents.find(parent => parent.kind === 'league') ??
    loadedLeague
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress} style={styles.headerHandoff}>
          <GroupEmblem
            kind="division"
            id={division.id}
            leagueId={leagueId}
            name={division.name}
            uri={mark}
            leagueUri={leagueMark}
            size={1.75}
          />
          <Text style={styles.headerName} numberOfLines={1}>
            {division.name}
          </Text>
        </HandoffView>
      ),
      [
        leagueId,
        leagueMark,
        mark,
        progress,
        division.id,
        division.name,
        styles.headerHandoff,
        styles.headerName
      ]
    )
  )

  /** The address's tab, left for one the person chose. */
  const left = useRef<{ id: string; tab?: string }>(null)
  useEffect(() => {
    if (left.current?.id !== division.id || left.current.tab !== initialTab)
      left.current = null
    // A read that answers late does not take back the tab chosen meanwhile.
    if (left.current != null && allowedTab(tab) === tab) return
    const next = allowedTab(initialTab)
    setTab(next)
    if (!waitingForGroup && initialTab != null && initialTab !== next)
      onTab?.(next, true)
    // Tab validity changes when the server revokes private access.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab, mayView, seesPeople, waitingForGroup, division.id])
  useEffect(() => {
    if (initialWhen != null) setWhen(initialWhen)
  }, [initialWhen])

  // The list on show is read the first time it is, and again each time the
  // division is: a pill chosen after that reads as it arrives, and until then
  // keeps what it holds.
  const listId: ListId = mayView && tab === 'videos' ? 'videos' : when
  const shownList = mayView ? memberLists[listId] : publicLists[listId]
  const { refresh: readList } = shownList
  const paintMember = memberLists[listId].paint
  const paintPublic = publicLists[listId].paint
  /** The list's games as the phone last stored them, until the read returns. */
  const paintList = useCallback(async (): Promise<void> => {
    const query = LIST_QUERY[listId]
    if (mayView) {
      const stored = await storedSchedule(
        client,
        divisionScope(division.id),
        query,
        asDivisionGame
      )
      if (stored != null) paintMember(stored)
    } else {
      const stored = await storedSchedule(
        client,
        groupScope(division.id),
        query,
        asPublicGame
      )
      if (stored != null)
        paintPublic({ ...stored, items: stored.items.map(publicScheduleGame) })
    }
  }, [client, listId, mayView, paintMember, paintPublic, division.id])
  const readTurn = useMemo(
    () => ({
      client,
      mayView,
      publicDetail,
      reveals,
      id: division.id,
      divisionRetry
    }),
    [client, mayView, publicDetail, reveals, division.id, divisionRetry]
  )
  // The leagues of the division's teams sponsor its Schedule, read as the
  // games are: a member's way, or the public page's.
  const sponsorQuery = useMemo<SponsorRowsQuery>(
    () => ({ division: division.id, ...(mayView ? {} : { public: true }) }),
    [mayView, division.id]
  )
  const sponsored = useSponsoredRows(client, sponsorQuery)
  const { refresh: readSponsored } = sponsored
  useEffect(() => {
    readSponsored().catch(() => undefined)
  }, [readSponsored, readTurn])
  const read = useRef(new Map<ListId, object>())
  useEffect(() => {
    if (read.current.get(listId) === readTurn) return
    read.current.set(listId, readTurn)
    // The stored paint starts first; the read it stands in for goes at
    // once, and its answer replaces the paint whenever it lands.
    paintList().catch(() => undefined)
    readList().catch(() => undefined)
  }, [listId, paintList, readList, readTurn])

  useEffect(() => {
    let active = true
    if (!mayView) {
      setError('')
      divisionLoaded.current = null
      divisionFailed.current = null
      standingsLoaded.current = null
      statsLoaded.current = null
      setTeams([])
      setStandings(undefined)
      setStats(undefined)
      setLoading(false)
      return
    }
    const hasLoaded =
      divisionLoaded.current?.client === client &&
      divisionLoaded.current.id === division.id
    // Read again by itself, as when it is shown again, a page that failed
    // keeps saying so until the answer; asked to retry, it says it is loading.
    const failed = divisionFailed.current
    const keeps =
      failed?.client === client &&
      failed.id === division.id &&
      failed.retry === divisionRetry
    if (!keeps) {
      setError('')
      setLoading(!hasLoaded)
    }
    client
      .divisionTeams(division.id)
      .then(loadedTeams => {
        if (active) {
          divisionLoaded.current = { client, id: division.id }
          divisionFailed.current = null
          setError('')
          setTeams(loadedTeams)
        }
      })
      .catch((caught: unknown) => {
        if (!active) return
        divisionFailed.current = {
          client,
          id: division.id,
          retry: divisionRetry
        }
        setError(
          caught instanceof Error ? caught.message : 'Cannot load division'
        )
      })
      .finally(() => {
        if (!active) return
        setListedDetail(publicDetail)
        setLoading(false)
      })
    return () => {
      active = false
    }
  }, [client, mayView, publicDetail, reveals, division.id, divisionRetry])

  useEffect(() => {
    if (!mayView) return
    let active = true
    if (
      standingsLoaded.current?.client !== client ||
      standingsLoaded.current.id !== division.id
    )
      setStandings(undefined)
    setStandingsError('')
    client
      .standings(division.id, { includeExhibitions })
      .then(rows => {
        if (active) {
          standingsLoaded.current = { client, id: division.id }
          setStandings({ rows, shownExhibitions: includeExhibitions })
        }
      })
      .catch((caught: unknown) => {
        if (active)
          setStandingsError(
            caught instanceof Error ? caught.message : 'Cannot load standings'
          )
      })
    return () => {
      active = false
    }
  }, [
    client,
    includeExhibitions,
    mayView,
    publicDetail,
    reveals,
    division.id,
    standingsRetry
  ])

  useEffect(() => {
    if (!mayView || tab !== 'stats') return
    let active = true
    if (
      statsLoaded.current?.client !== client ||
      statsLoaded.current.id !== division.id
    )
      setStats(undefined)
    setStatsError('')
    client
      .divisionStats(division.id, { includeExhibitions })
      .then(({ batting, pitching }) => {
        if (active) {
          statsLoaded.current = { client, id: division.id }
          setStats({ batting, pitching, shownExhibitions: includeExhibitions })
        }
      })
      .catch((caught: unknown) => {
        if (active)
          setStatsError(
            caught instanceof Error ? caught.message : 'Cannot load statistics'
          )
      })
    return () => {
      active = false
    }
  }, [
    client,
    includeExhibitions,
    mayView,
    publicDetail,
    division.id,
    tab,
    statsRetry
  ])

  // Every list's are the division's, whichever of them has been read.
  const lists: Array<{ counts: ListCounts | null }> = Object.values(
    mayView ? memberLists : publicLists
  )
  const counts =
    shownList.counts ?? lists.find(list => list.counts != null)?.counts
  const listError =
    shownList.error == null
      ? ''
      : shownList.error instanceof Error
        ? shownList.error.message
        : 'Cannot load division'
  const shownError = error !== '' ? error : listError
  // The first of the division's games are in, however its pills go after that.
  // The schedule and Videos wait on their own list alone, which paints from
  // the phone's stored games: never on the division's teams, a read that with
  // no signal answers only once its deadline has passed.
  const listOpening = mayView && counts == null && shownList.loading
  const opening =
    listOpening || (loading && tab !== 'schedule' && tab !== 'videos')
  const chooseTab = (next: TabId, correcting?: TabCorrection): void => {
    if (correcting == null) left.current = { id: division.id, tab: initialTab }
    setTab(next)
    onTab?.(next, correcting)
  }
  // Not Now on the age sheet returns to the tab chosen before Chats.
  useChatsTabGate(tab, defaultTab, chooseTab)
  // A read that takes the division out of its league takes Orgs with it.
  const orgsGone = tab === 'orgs' && !hasLeague
  useEffect(() => {
    if (orgsGone) chooseTab(defaultTab, true)
    // chooseTab is made afresh each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgsGone])
  const chooseWhen = (next: When): void => {
    setWhen(next)
    onWhen?.(next)
  }
  const openStanding = (id: string): void => {
    const team = teams.find(team => team.id === id)
    if (team != null) onOpenTeam(team)
  }
  const openPlayer =
    props.onOpenPlayer == null
      ? undefined
      : (row: { userId: string; shortName?: string }): void => {
          props.onOpenPlayer?.(row.userId, row.shortName ?? 'Unknown', {
            divisionId: division.id
          })
        }
  const [choosing, setChoosing] = useState<'add' | 'create'>()
  const breaker = useBreakParent(
    client,
    () => {
      management?.onChanged()
    },
    { danger: true, cancelLabel: 'Cancel' }
  )
  // What a review that could not be read said, above the teams. With Reduce
  // Motion they take it inside one fade, rather than jumping.
  const { drawn: breakError, fade: teamsFade } = useReducedSwap(
    breaker.error,
    breaker.error
  )
  const divisionRef: GroupRef = { kind: 'division', id: division.id }
  const listedBeside = mayView ? listedDetail : publicDetail
  const childTeamIds = new Set(
    (listedBeside?.children ?? [])
      .filter(child => child.kind === 'team')
      .map(child => child.id)
  )
  const localities = new Map(
    [
      ...(listedBeside?.competingTeams ?? []),
      ...(listedBeside?.children ?? [])
    ].map(team => [team.id, team.locality])
  )
  const teamCards = (list: TeamSummary[]): React.ReactNode => (
    <CardThemeScope>
      <MotionListCard quiet>
        {list.map(team => {
          const locality = localities.get(team.id)
          const record =
            team.record == null
              ? (team.shortName ?? undefined)
              : `${team.record.w}–${team.record.l}${team.record.t > 0 ? `–${team.record.t}` : ''}`
          return (
            <GroupRelationshipRow
              key={team.id}
              group={{
                id: team.id,
                kind: 'team',
                name: team.name,
                imageUrl: team.logoUrl
              }}
              detail={[
                team.kind === 'external' ? 'Placeholder team' : undefined,
                record,
                locality == null ? undefined : localityLabel(locality)
              ]
                .filter(Boolean)
                .join(' · ')}
              onOpen={() => {
                onOpenTeam(team)
              }}
              label={`Leave ${team.name} from ${division.name}`}
              disabled={breaker.busy}
              onLeave={
                management == null || !childTeamIds.has(team.id)
                  ? undefined
                  : () => {
                      breaker.review({ kind: 'team', id: team.id }, divisionRef)
                    }
              }
            />
          )
        })}
      </MotionListCard>
    </CardThemeScope>
  )
  const teamActions =
    management == null
      ? undefined
      : [
          {
            label: 'Add',
            accessibilityLabel: 'Add team',
            onPress: () => {
              setChoosing('add')
            }
          },
          {
            label: 'Create',
            accessibilityLabel: 'Create team',
            onPress: () => {
              if (management.onCreatePlaceholder == null)
                management.onCreateTeam()
              else setChoosing('create')
            }
          }
        ]
  const categories = [
    { id: 'inSeason', title: 'Teams' },
    { id: 'exhibition', title: 'Exhibition Teams' },
    { id: 'unscheduled', title: 'Unscheduled' }
  ] as const
  const publicTeams =
    publicDetail == null
      ? []
      : [
          ...new Map(
            [
              ...publicDetail.competingTeams,
              ...publicDetail.children.filter(group => group.kind === 'team')
            ].map(team => [team.id, team])
          ).values()
        ]

  const teamsIn = (
    category: (typeof categories)[number]['id']
  ): TeamSummary[] =>
    teams.filter(team => (team.divisionCategory ?? 'unscheduled') === category)
  const inSeason = teamsIn('inSeason')
  const teamsHeaded =
    !mayView ||
    (!loading &&
      (teamActions != null || teams.length === 0 || inSeason.length > 0))
  // Its numbers come with the reads below it, and change as a team leaves.
  const figures = [
    {
      label: 'Teams',
      value: String(loading || error !== '' ? division.teams : teams.length)
    },
    { label: 'Games', value: String(counts?.total ?? division.games) },
    { label: 'Videos', value: String(counts?.videos ?? division.videos) }
  ]
  return (
    <StickySectionLayout
      pagedList
      onScroll={handoff.handleScroll}
      wide={tab === 'videos'}
      hero={
        <Card style={styles.identity} ref={handoff.ref}>
          <View style={styles.identityHead}>
            <View style={styles.identityTop}>
              <GroupEmblem
                kind="division"
                id={division.id}
                leagueId={leagueId}
                name={division.name}
                uri={mark}
                leagueUri={leagueMark}
                size={2.25}
              />
              <Text style={styles.divisionName}>{division.name}</Text>
              {props.onSettings == null &&
              publicDetail != null &&
              !publicDetail.canViewPrivate ? (
                // A visitor who neither runs this division nor belongs to it can
                // follow it where an administrator has the gear.
                <KindOverFollow label="Division">
                  <FollowButton
                    client={client}
                    group={{ kind: 'division', id: division.id }}
                    name={division.name}
                    room={props.signedIn === true}
                  />
                </KindOverFollow>
              ) : (
                <KindPill label="Division" />
              )}
              {props.onSettings != null &&
                (publicDetail == null ? (
                  <ManageGear
                    client={client}
                    scopeType="division"
                    scopeId={division.id}
                    onPress={props.onSettings}
                    accessibilityLabel="Division settings"
                    room
                  />
                ) : (
                  <SettingsGear
                    label="Division settings"
                    onPress={props.onSettings}
                  />
                ))}
            </View>
            {/* A re-read that gives or takes the season grows it in or
              collapses it, the card's lines below moving with it. */}
            <Reveal
              shown={season != null}
              gapBefore={theme.rem(theme.spaceMdRem)}
            >
              {season != null && (
                <SeasonRow
                  season={season}
                  league={{
                    id: leagueId ?? league?.id ?? null,
                    name: league?.name ?? '',
                    uri: league?.imageUrl ?? leagueMark
                  }}
                  onOpen={
                    props.onOpenSeason == null
                      ? undefined
                      : () => {
                          props.onOpenSeason?.(season.id)
                        }
                  }
                />
              )}
            </Reveal>
          </View>
          <Text style={styles.divisionMeta}>
            {publicDetail == null
              ? `${division.year}${division.term == null ? '' : ` · ${division.term}`}${division.ageGroup == null ? '' : ` · ${division.ageGroup}`}`
              : seasonPeriodLabel(
                  publicDetail.group.startsOn,
                  publicDetail.group.endsOn
                )}
          </Text>
          {mayView && (
            <StateCrossFade id={figures.map(({ value }) => value).join(' ')}>
              <StatGrid columns={3} stats={figures} />
            </StateCrossFade>
          )}
          <HeroSlug
            of="group"
            name={division.name}
            slug={isPublic ? publicDetail.slug : loadedSlug}
            room={!isPublic && loadedGroup == null}
            gap={theme.rem(theme.spaceMdRem)}
          />
        </Card>
      }
      sections={
        // The read that says the reader sees its people adds People, which
        // moves Orgs: the pills change over unseen.
        <StateCrossFade id={tabs.map(({ id }) => id).join(' ')} sequential>
          <PillTabs
            tabs={tabs}
            selected={tab}
            onSelect={chooseTab}
            accessibilityLabel="Division sections"
          />
        </StateCrossFade>
      }
    >
      <EasedSwap
        id={shownError}
        open={shownError !== ''}
        gap={columnSpace(theme)}
      >
        <View style={styles.section}>
          <Text accessibilityRole="alert" style={styles.error}>
            {shownError}
          </Text>
          <Button
            label="Retry division"
            accessibilityLabel="Retry division"
            kind="secondary"
            onPress={() => {
              setDivisionRetry(value => value + 1)
            }}
          />
        </View>
      </EasedSwap>
      <EasedSwap id="loading" open={opening} gap={columnSpace(theme)}>
        <Text style={styles.muted}>Loading…</Text>
      </EasedSwap>
      {/* Kept built: its schedule and standings run the length of a division. */}
      <TabPages keep page={tab} index={tabs.findIndex(item => item.id === tab)}>
        <View key={tab} style={styles.page}>
          {mayView && (tab === 'standings' || tab === 'stats') && (
            <MoveScope
              style={styles.section}
              arrangement={tab === 'standings' ? standingsError : statsError}
            >
              <SegmentedPill
                options={EXHIBITION_TABS}
                selected={includeExhibitions ? 'all' : 'inSeason'}
                onSelect={next => {
                  setIncludeExhibitions(next === 'all')
                }}
                accessibilityLabel={
                  tab === 'standings' ? 'Standings games' : 'Statistics games'
                }
              />
              {tab === 'standings' ? (
                <GamesTable
                  shownExhibitions={standings?.shownExhibitions}
                  loading="Loading standings…"
                  error={standingsError}
                  retry="Retry standings"
                  onRetry={() => {
                    setStandingsRetry(value => value + 1)
                  }}
                >
                  <SectionHeader
                    title="Standings"
                    note={`${standings?.rows.length ?? 0} ${standings?.rows.length === 1 ? 'team' : 'teams'}`}
                  />
                  {standings == null || standings.rows.length === 0 ? (
                    <Card>
                      <Text style={styles.muted}>
                        No games have been scored in this division yet.
                      </Text>
                    </Card>
                  ) : (
                    <DivisionStandings
                      rows={standings.rows}
                      onOpen={openStanding}
                    />
                  )}
                </GamesTable>
              ) : (
                <GamesTable
                  shownExhibitions={stats?.shownExhibitions}
                  loading="Loading statistics…"
                  error={statsError}
                  retry="Retry stats"
                  onRetry={() => {
                    setStatsRetry(value => value + 1)
                  }}
                >
                  <SectionHeader
                    title="Batting"
                    note={`${stats?.batting.length ?? 0} players`}
                  />
                  {stats == null || stats.batting.length === 0 ? (
                    <Card>
                      <Text style={styles.muted}>
                        No batting statistics yet.
                      </Text>
                    </Card>
                  ) : (
                    <Card flush>
                      <StatisticsTable
                        rows={stats.batting}
                        columns={battingColumns}
                        onOpen={openPlayer}
                      />
                      <StatsKey kind="batting" />
                    </Card>
                  )}
                  <SectionHeader
                    title="Pitching"
                    note={`${stats?.pitching.length ?? 0} players`}
                  />
                  {stats == null || stats.pitching.length === 0 ? (
                    <Card>
                      <Text style={styles.muted}>
                        No pitching statistics yet.
                      </Text>
                    </Card>
                  ) : (
                    <Card flush>
                      <StatisticsTable
                        rows={stats.pitching}
                        columns={pitchingColumns}
                        onOpen={openPlayer}
                      />
                      <StatsKey kind="pitching" />
                    </Card>
                  )}
                </GamesTable>
              )}
            </MoveScope>
          )}
          {tab === 'schedule' && (
            <InPlaceFade id={opening ? 'opening' : 'open'} glass>
              {!opening && (
                <View style={styles.section}>
                  <PillTabs
                    tabs={WHEN_TABS}
                    selected={when}
                    onSelect={chooseWhen}
                    accessibilityLabel="Which games"
                  />
                  <TabPages
                    keep
                    page={when}
                    index={WHEN_TABS.findIndex(item => item.id === when)}
                  >
                    <View key={when} style={styles.page}>
                      <EasedHeader
                        title="Schedule"
                        note={
                          counts == null
                            ? undefined
                            : gameCountLabel(countFor(counts, when))
                        }
                      />
                      <DivisionGames
                        key={mayView ? 'member' : 'public'}
                        list={mayView ? memberLists[when] : publicLists[when]}
                        when={when}
                        sponsored={sponsored.rows}
                        nonMemberView={!mayView}
                        footer={props.scheduleActions}
                        onOpenGame={openGame}
                      />
                    </View>
                  </TabPages>
                </View>
              )}
            </InPlaceFade>
          )}
          {mayView && tab === 'videos' && (
            <InPlaceFade id={opening ? 'opening' : 'open'}>
              {!opening && (
                <View style={styles.section}>
                  <EasedHeader
                    title="Game videos"
                    note={
                      counts == null
                        ? undefined
                        : gameCountLabel(counts.withVideo)
                    }
                  />
                  <DivisionVideos
                    list={memberLists.videos}
                    columns={columnsForWidth(width)}
                    onOpenGame={openGame}
                  />
                </View>
              )}
            </InPlaceFade>
          )}
          {tab === 'teams' && (
            <Animated.View style={[styles.section, teamsFade]}>
              <EasedSwap
                id={breakError}
                open={breakError !== ''}
                gap={theme.rem(theme.spaceMdRem)}
              >
                <Text accessibilityRole="alert" style={styles.error}>
                  {breakError}
                </Text>
              </EasedSwap>
              {/* The teams' read opens the list, a team that leaves closes its
                  row, and the last of a category takes its heading along. */}
              <Expanding
                quiet
                open={teamsHeaded}
                gap={theme.rem(theme.spaceMdRem)}
              >
                <EasedHeader
                  title="Teams"
                  note={String(mayView ? inSeason.length : publicTeams.length)}
                  actions={teamActions}
                />
              </Expanding>
              {mayView ? (
                <>
                  <Expanding
                    quiet
                    open={!loading && teams.length === 0}
                    gap={theme.rem(theme.spaceMdRem)}
                  >
                    <Card>
                      <Text style={styles.muted}>
                        No teams in this division yet.
                      </Text>
                    </Card>
                  </Expanding>
                  {categories.map(category => {
                    const list = teamsIn(category.id)
                    return (
                      <Expanding
                        key={category.id}
                        quiet
                        open={!loading && list.length > 0}
                        gap={theme.rem(theme.spaceMdRem)}
                      >
                        <View style={styles.section}>
                          {category.id !== 'inSeason' && (
                            <EasedHeader
                              title={category.title}
                              note={String(list.length)}
                            />
                          )}
                          {category.id === 'unscheduled' && (
                            <Text style={styles.muted}>
                              These teams are in the division but don&apos;t
                              have scheduled games.
                            </Text>
                          )}
                          {teamCards(list)}
                        </View>
                      </Expanding>
                    )
                  })}
                </>
              ) : (
                <Expanding
                  quiet
                  open={publicTeams.length > 0}
                  gap={theme.rem(theme.spaceMdRem)}
                >
                  {teamCards(
                    publicTeams.map(team => ({
                      id: team.id,
                      name: team.name,
                      shortName: null,
                      logoPath: null,
                      logoUrl: team.imageUrl,
                      canViewPrivate: false,
                      record: null,
                      kind: team.external ? 'external' : 'full',
                      divisionCategory: 'unscheduled'
                    }))
                  )}
                </Expanding>
              )}
            </Animated.View>
          )}
          {tab === 'chats' && (
            <ChatLinks
              chats={props.chats ?? []}
              onOpen={props.onOpenChat}
              onLoadPreview={props.onLoadChatPreview}
            />
          )}
          {tab === 'orgs' && hasLeague && (
            <DivisionOrgs
              // Drawn once the read that names it holds it: a member's own
              // read still out, or failed, draws no row rather than a blank one.
              league={
                league == null
                  ? null
                  : {
                      id: league.id,
                      name: league.name,
                      imageUrl: league.imageUrl ?? leagueMark ?? null
                    }
              }
              season={season ?? null}
              onOpenLeague={props.onOpenLeague}
              onOpenSeason={props.onOpenSeason}
            />
          )}
          {tab === 'people' && seesPeople && (
            <LevelPeopleTab
              client={client}
              kind="division"
              id={division.id}
              onOpenPlayer={props.onOpenPlayer}
              onOpenPerson={props.onOpenPerson}
              name={division.name}
              onAddPeople={props.onAddPeople}
            />
          )}
        </View>
      </TabPages>
      {breaker.sheet}
      {/* Kept while hidden, so each leaves along the path it came by. */}
      {management != null && (
        <ChoiceSheet
          visible={choosing === 'add'}
          title="Add a team"
          choices={[
            {
              label: 'Team this division manages',
              detail: `${division.name} becomes the team's parent: its administrators manage the team, and the team plays in ${division.name}.`,
              onPress: () => {
                management.onAddTeam('parent')
              }
            },
            {
              label: 'Team that competes',
              detail:
                'The team plays in this division and keeps its own management.',
              onPress: () => {
                management.onAddTeam('participation')
              }
            }
          ]}
          onClose={() => {
            setChoosing(undefined)
          }}
        />
      )}
      {management != null && (
        <ChoiceSheet
          visible={choosing === 'create'}
          title="Create"
          choices={[
            {
              label: 'Team',
              detail: `A team managed by ${division.name} that plays in it.`,
              onPress: management.onCreateTeam
            },
            {
              label: 'Placeholder team',
              detail: `A stand-in for a team without its own administrator, kept by ${division.name}.`,
              onPress: () => {
                management.onCreatePlaceholder?.()
              }
            }
          ]}
          onClose={() => {
            setChoosing(undefined)
          }}
        />
      )}
    </StickySectionLayout>
  )
}

/**
 * The hero's way to the division's season: its league's emblem and the
 * season's name, on one row under the division's name.
 */
function SeasonRow({
  season,
  league,
  onOpen
}: {
  season: { id: string; name: string }
  league: { id: string | null; name: string; uri: string | null | undefined }
  onOpen?: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const content = (
    <>
      {/* The league read after the row is drawn gives its emblem its name:
          the tile cross-fades to the league's own. */}
      <InPlaceFade id={`${league.name}\n${league.uri ?? ''}`} hold>
        <GroupEmblem
          kind="league"
          id={league.id}
          name={league.name}
          uri={league.uri}
          size={1.25}
        />
      </InPlaceFade>
      <Text style={styles.seasonName} numberOfLines={1}>
        {`${season.name} • Season`}
      </Text>
    </>
  )
  if (onOpen == null) return <View style={styles.seasonRow}>{content}</View>
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open season ${season.name}`}
      onPress={onOpen}
      // The card's line spacing, with a full-size target to tap: a slop on
      // the phones, and in a browser, which has none, room of its own that
      // its margins give back.
      hitSlop={{ top: 12, bottom: 12, left: 0, right: 12 }}
      style={({ pressed }) => [
        styles.seasonRow,
        Platform.OS === 'web' && styles.seasonTarget,
        pressed && styles.pressed
      ]}
    >
      {content}
    </Pressable>
  )
}

/** A pill's list of a division's games, from either access projection. */
function DivisionGames(props: {
  list: Pick<
    PagedRows<ScheduleGame>,
    | 'rows'
    | 'loadMore'
    | 'loading'
    | 'empty'
    | 'error'
    | 'refresh'
    | 'loadingMore'
    | 'failed'
    | 'failedWay'
    | 'retry'
    | 'ends'
  >
  /** The pill the list is, which sets its order and its sponsored rows. */
  when: When
  /** The division's leagues' sponsored rows, placed among its games. */
  sponsored: readonly SponsoredRow[]
  nonMemberView: boolean
  footer: React.ReactNode
  onOpenGame: DivisionPresentationProps['onOpenGame']
}): React.ReactElement {
  const { list, when, sponsored, footer, onOpenGame, nonMemberView } = props
  const { rows, loadMore, ends } = list
  const styles = getStyles(useTheme())
  const rowViews = useSponsoredRowViews(sponsored)
  const items = useMemo(
    () =>
      withSponsoredRows(
        rows,
        sponsored,
        startOf,
        LIST_QUERY[when].order ?? 'desc',
        ends,
        rowWindow(when)
      ),
    [ends, rows, sponsored, when]
  )
  const renderRow = useCallback(
    (game: WithSponsored<ScheduleGame>) =>
      isSponsored(game) ? (
        <View testID="sponsored-row-cell">
          <SponsoredScheduleRow {...game.row} tracked={game.row} />
        </View>
      ) : (
        <View
          testID={
            nonMemberView ? `public-game-${game.id}` : 'division-game-cell'
          }
        >
          <DivisionGameCard game={game} onOpenGame={onOpenGame} />
        </View>
      ),
    [onOpenGame, nonMemberView]
  )
  return (
    // Its first answer takes the spinner's place, and the sponsors', a read of
    // their own, take theirs among the games, each unseen.
    <StateCrossFade id={listState(list)} sequential>
      <StateCrossFade id={sponsoredRowsKey(sponsored)} sequential>
        <PagedList
          data={items}
          keyOf={scheduleKey}
          renderItem={renderRow}
          estimatedItemSize={ROW_HEIGHT.schedule}
          separator={SCHEDULE_GAP}
          onViewableKeys={rowViews}
          // A list that could not be read says so above the pills.
          empty={
            <PagedListEmpty
              list={list}
              loadingLabel="Loading games"
              saysFailure={false}
              none={
                nonMemberView ? null : (
                  <Card>
                    <Text style={styles.muted}>Nothing here yet.</Text>
                  </Card>
                )
              }
            />
          }
          footer={
            <>
              <PagedListEnd list={list} />
              {/* A member's or visitor's division has no actions: `false`, not
              a footer, and no gap for one. */}
              {footer != null &&
                typeof footer !== 'boolean' &&
                footer !== '' && (
                  <AfterRows gap={SCHEDULE_GAP}>{footer}</AfterRows>
                )}
            </>
          }
          onEndReached={() => {
            loadMore().catch(() => undefined)
          }}
        />
      </StateCrossFade>
    </StateCrossFade>
  )
}

/** The division's recorded games, a grid on a wide window, newest first. */
function DivisionVideos(props: {
  list: PagedRows<DivisionGame>
  columns: number
  onOpenGame: DivisionPresentationProps['onOpenGame']
}): React.ReactElement {
  const { list, columns, onOpenGame } = props
  const { rows, loadMore } = list
  const styles = getStyles(useTheme())
  const renderRow = useCallback(
    (game: DivisionGame) => (
      <View style={styles.videoCell}>
        <DivisionVideoCard game={game} onOpenGame={onOpenGame} />
      </View>
    ),
    [onOpenGame, styles.videoCell]
  )
  return (
    <StateCrossFade id={listState(list)} sequential>
      <PagedList
        data={rows}
        keyOf={gameId}
        renderItem={renderRow}
        numColumns={columns}
        estimatedItemSize={ROW_HEIGHT.videos}
        separator={VIDEO_GAP}
        empty={
          <PagedListEmpty
            list={list}
            loadingLabel="Loading games"
            saysFailure={false}
            none={
              <Card>
                <Text style={styles.muted}>No recorded games here yet.</Text>
              </Card>
            }
          />
        }
        footer={<PagedListEnd list={list} />}
        onEndReached={() => {
          loadMore().catch(() => undefined)
        }}
      />
    </StateCrossFade>
  )
}

const DivisionVideoCard = memo(function DivisionVideoCard(props: {
  game: DivisionGame
  onOpenGame: DivisionPresentationProps['onOpenGame']
}): React.ReactElement {
  const { game, onOpenGame } = props
  const lines = matchupLines(game)
  return (
    <Card>
      <GameRow
        first={lines.first}
        second={lines.second}
        detail={`${shortDate(game.startAt)}${game.startAt == null ? '' : ` · ${shortTime(game.startAt)}`} · ${videoCountLabel(game.videoCount)}`}
        length={game.durationSec == null ? undefined : clock(game.durationSec)}
        venue={game.venue}
        posterUrl={game.posterUrl ?? undefined}
        badgeLabel={game.pendingApproval ? 'Pending approval' : undefined}
        onPress={() => {
          onOpenGame(game.id, matchupTitle(lines), {
            autoPlay: true
          })
        }}
      />
    </Card>
  )
})

/**
 * A game on the division's schedule. Drawn again only when its game changes:
 * the schedule's pages are kept built across pill changes, and a division's
 * worth of rows drawn on every one would hold the next tap up.
 */
const DivisionGameCard = memo(function DivisionGameCard(props: {
  game: ScheduleGame
  onOpenGame: DivisionPresentationProps['onOpenGame']
}): React.ReactElement {
  const { game, onOpenGame } = props
  const lines = matchupLines(game)
  const options = gameListOptions(game, 'schedule')
  return (
    <Card>
      <ScheduleRow
        first={lines.first}
        second={lines.second}
        startAt={game.startAt}
        isGameLive={game.isGameLive}
        isUmpire={game.isUmpire}
        venue={game.venue}
        status={game.status}
        awayScore={game.awayScore}
        homeScore={game.homeScore}
        isLive={game.isLive}
        videoCount={game.videoCount}
        pendingApproval={game.pendingApproval}
        cancellationReason={game.cancellationReason}
        withdrawnByTeamName={game.withdrawnByTeamName}
        onPress={
          options == null
            ? undefined
            : () => {
                onOpenGame(game.id, matchupTitle(lines), options)
              }
        }
      />
    </Card>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  // One pill's sections, spaced as the screen spaces them.
  page: {
    gap: theme.rem(theme.spaceLgRem)
  },
  headerHandoff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  headerName: {
    color: theme.headerTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700'
  },
  identity: { gap: theme.rem(theme.spaceMdRem) },
  // The card's own spacing, which the season row between them goes along.
  identityHead: { gap: theme.rem(theme.spaceMdRem) },
  identityTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceSmRem)
  },
  divisionName: {
    flex: 1,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  divisionMeta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  seasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: theme.rem(theme.spaceXsRem)
  },
  // 44 points high in a browser, laid out as tall as the row alone.
  seasonTarget: {
    paddingVertical: 12,
    marginVertical: -12,
    paddingRight: 12,
    marginRight: -12
  },
  seasonName: {
    flexShrink: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.linkTextColor
  },
  pressed: { opacity: 0.6 },
  section: { gap: theme.rem(theme.spaceMdRem) },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  gear: {
    width: theme.rem(2),
    height: theme.rem(2),
    borderRadius: theme.rem(1),
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.containerBackgroundColor
  },
  // Its cards' own sides and top, as before; the rest of the gap between
  // lines of them is the separator.
  videoCell: {
    paddingHorizontal: theme.rem(0.25),
    paddingTop: theme.rem(0.25)
  }
}))
