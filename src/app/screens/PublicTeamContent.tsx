import React, { memo, useCallback, useMemo } from 'react'
import { Text, View } from 'react-native'

import type { GamesPageQuery, TeamStationClient } from '../../common/api'
import { localityLabel } from '../../common/locality'
import type { GroupDetail, PublicGame } from '../../common/publicGroups'
import { ROLE_FLAGS } from '../../common/roles'
import type { SponsorRowsQuery } from '../../common/sponsors/types'
import { Card, GameRow, ScheduleRow, SectionHeader } from '../components'
import { listGap } from '../components/listGap'
import { PagedList } from '../components/PagedList'
import { PagedListEmpty, PagedListEnd } from '../components/PagedListEnd'
import { PeopleCard, type PersonPresentation } from '../components/PeopleList'
import { Reveal } from '../components/Reveal'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { type PagedRows, usePagedList } from '../hooks/usePagedList'
import { useScreenScope } from '../hooks/useScreenScope'
import { videoCountLabel } from '../locales/strings'
import {
  isSponsored,
  keyWithSponsored,
  type WithSponsored,
  withSponsoredRows
} from '../sponsors/sponsoredRows'
import { SponsoredScheduleRow } from '../sponsors/SponsoredScheduleRow'
import { useSponsoredRowViews } from '../sponsors/sponsorRowEvents'
import { useSponsoredRows } from '../sponsors/useSponsoredRows'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { shortDate, shortTime } from './format'
import { type GameListOpenOptions, gameListOptions } from './gameListOptions'
import { rowWindow } from './whenFilter'

type OpenGame = (
  id: string,
  title: string,
  options?: GameListOpenOptions
) => void

/** A row's height before it has been measured, as each list draws them. */
const ROW_HEIGHT = { schedule: 150, videos: 110 }
/** A list's space between its cards; the page ends at its last card. */
const ROW_GAP = listGap(() => 0.75)

/** The space between the parts of the page, and of a section. */
const PAGE_GAP_REM = 0.75

/** The order `publicGames` lists a team's games in. */
const SCHEDULE_QUERY: GamesPageQuery = { order: 'asc' }
const VIDEOS_QUERY: GamesPageQuery = { order: 'asc', hasVideo: true }

const gameId = (game: PublicGame): string => game.id
const scheduleKey = keyWithSponsored(gameId)
const startOf = (game: PublicGame): string | null => game.startAt
const matchup = (game: PublicGame): string =>
  `${game.awayTeam.name} at ${game.homeTeam.name}`

/**
 * A team for somebody not signed in: the already-public projection alone, and
 * no private collection loaded. Anybody signed in, member or not, gets the
 * team's own page instead, in the non-member view when not a member.
 */
export function PublicTeamContent({
  client,
  detail,
  tab,
  membershipAccess,
  onOpenGame
}: {
  client: TeamStationClient
  detail: GroupDetail
  membershipAccess?: React.ReactNode
  tab: 'videos' | 'schedule' | 'team' | 'stats'
  onOpenGame?: OpenGame
}): React.ReactElement {
  const styles = getStyles(useTheme())
  if (tab === 'stats')
    return (
      <>
        {membershipAccess ?? (
          <Text style={styles.hint}>
            Team membership is required to view statistics.
          </Text>
        )}
      </>
    )
  if (tab === 'videos')
    return (
      <PublicVideos
        client={client}
        teamId={detail.group.id}
        onOpenGame={onOpenGame}
      />
    )
  if (tab === 'schedule')
    return (
      <PublicSchedule
        client={client}
        teamId={detail.group.id}
        onOpenGame={onOpenGame}
      />
    )
  return (
    <View style={styles.section}>
      <SectionHeader title="Team information" />
      <Text style={styles.hint}>
        {detail.group.locality == null
          ? 'Location not set'
          : localityLabel(detail.group.locality)}
      </Text>
      {detail.group.external && (
        <Text style={styles.hint}>Placeholder team</Text>
      )}
      {detail.parents.length === 0 && !detail.group.external && (
        <Text style={styles.hint}>Standalone team</Text>
      )}
      {detail.parents.map(parent => (
        <Text key={`${parent.kind}:${parent.id}`} style={styles.hint}>
          Parent {parent.kind}: {parent.name}
        </Text>
      ))}
      {detail.custodian != null && (
        <Text style={styles.hint}>Managed by {detail.custodian.name}</Text>
      )}
      {detail.participatingDivisions.map(division => (
        <Text key={division.id} style={styles.hint}>
          Participating division: {division.name}
        </Text>
      ))}
      <PublicStaff staff={detail.staff} />
    </View>
  )
}

type PublicPerson = PersonPresentation & {
  /** Names the person's row among their section's. */
  key: string
}
const publicKey = (person: PublicPerson): string => person.key

/**
 * One section's people, as their rows show them. An older server sends no
 * ids: a person is then told by their name, and by how many of that name come
 * before them. Encoded, as a row's key holds no space.
 */
function publicPeople(
  staff: GroupDetail['staff'],
  section: 'admin' | 'staff'
): PublicPerson[] {
  const named = new Map<string, number>()
  return staff
    .filter(person => person.roles.includes('admin') === (section === 'admin'))
    .map(person => {
      const before = named.get(person.name) ?? 0
      if (person.userId === '') named.set(person.name, before + 1)
      return {
        key:
          person.userId === ''
            ? `${encodeURIComponent(person.name)}:${before}`
            : person.userId,
        userId: person.userId,
        shortName: person.name,
        section,
        isHeadCoach: person.isHeadCoach,
        staffRoles: ROLE_FLAGS.filter(role => person.roles.includes(role)),
        avatarUrl: person.avatarUrl,
        inheritedFrom: person.inheritedFrom ?? null,
        jersey: null,
        positions: []
      }
    })
}

/**
 * The team's Admins and Staff, as rows that open nothing. When the server's
 * page takes the stored one's place, a section grows in with its first person
 * and collapses with its last, as does the line that says there is nobody.
 */
function PublicStaff({
  staff
}: {
  staff: GroupDetail['staff']
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(PAGE_GAP_REM)
  const sections = useMemo(
    () =>
      (['admin', 'staff'] as const).map(section => ({
        section,
        people: publicPeople(staff, section)
      })),
    [staff]
  )
  return (
    <>
      {sections.map(({ section, people }) => (
        <Reveal
          key={section}
          testID="public-staff"
          shown={people.length > 0}
          gapBefore={gap}
          followsWidth
          style={styles.section}
        >
          <SectionHeader
            title={section === 'admin' ? 'Admins' : 'Staff'}
            note={String(people.length)}
          />
          <PeopleCard people={people} keyOf={publicKey} />
        </Reveal>
      ))}
      <Reveal shown={staff.length === 0} gapBefore={gap}>
        <Text style={styles.hint}>No public staff listed.</Text>
      </Reveal>
    </>
  )
}

/**
 * A list of the team's public games, read while it is on show, with `also`
 * read beside it each time.
 */
function usePublicGames(
  client: TeamStationClient,
  teamId: string,
  query: GamesPageQuery,
  also?: () => Promise<void>
): PagedRows<PublicGame> {
  const list = usePagedList<PublicGame>({
    listKey: `${teamId}:${query.hasVideo === true ? 'videos' : 'schedule'}`,
    auto: false,
    keyOf: gameId,
    read: async cursor =>
      await client.publicGamesPage(
        'team',
        teamId,
        cursor == null ? query : { ...query, cursor }
      )
  })
  const { refresh } = list
  const read = useCallback(async (): Promise<void> => {
    await Promise.all([refresh(), also?.()])
  }, [also, refresh])
  useNoticedRead(useScreenScope(read, client))
  return list
}

/** Where a list's rows would be: a spinner, why not, or that there are none. */
function NoRows(props: {
  list: PagedRows<PublicGame>
  none: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <PagedListEmpty
      list={props.list}
      loadingLabel="Loading games"
      failure="Cannot load games"
      none={<Text style={styles.hint}>{props.none}</Text>}
    />
  )
}

/** Every game of the team's with a video, a list of its own. */
function PublicVideos(props: {
  client: TeamStationClient
  teamId: string
  onOpenGame?: OpenGame
}): React.ReactElement {
  const { client, teamId, onOpenGame } = props
  const list = usePublicGames(client, teamId, VIDEOS_QUERY)
  const { rows, counts, loadMore } = list
  const styles = getStyles(useTheme())
  const renderRow = useCallback(
    (game: PublicGame) => (
      <View testID={`public-game-${game.id}`}>
        <PublicVideoRow game={game} onOpenGame={onOpenGame} />
      </View>
    ),
    [onOpenGame]
  )
  return (
    <View style={styles.section}>
      <SectionHeader
        title="Game video library"
        note={counts == null ? undefined : `${counts.withVideo} with video`}
      />
      <PagedList
        data={rows}
        keyOf={gameId}
        renderItem={renderRow}
        estimatedItemSize={ROW_HEIGHT.videos}
        separator={ROW_GAP}
        empty={<NoRows list={list} none="No game has a video attached yet." />}
        footer={<PagedListEnd list={list} />}
        onEndReached={() => {
          loadMore().catch(() => undefined)
        }}
      />
    </View>
  )
}

/** The team's games in the order they are played. */
function PublicSchedule(props: {
  client: TeamStationClient
  teamId: string
  onOpenGame?: OpenGame
}): React.ReactElement {
  const { client, teamId, onOpenGame } = props
  // The team's league sponsors its public Schedule too, signed out or not.
  const sponsorQuery = useMemo<SponsorRowsQuery>(
    () => ({ team: teamId, public: true }),
    [teamId]
  )
  const sponsored = useSponsoredRows(client, sponsorQuery)
  const rowViews = useSponsoredRowViews(sponsored.rows)
  const list = usePublicGames(client, teamId, SCHEDULE_QUERY, sponsored.refresh)
  const { rows, loadMore, ends } = list
  const styles = getStyles(useTheme())
  // Every game of the team's, in the order they are played.
  const items = useMemo(
    () =>
      withSponsoredRows(
        rows,
        sponsored.rows,
        startOf,
        'asc',
        ends,
        rowWindow('all')
      ),
    [ends, rows, sponsored.rows]
  )
  const renderRow = useCallback(
    (game: WithSponsored<PublicGame>) =>
      isSponsored(game) ? (
        <View testID="sponsored-row-cell">
          <SponsoredScheduleRow {...game.row} tracked={game.row} />
        </View>
      ) : (
        <View testID={`public-game-${game.id}`}>
          <PublicScheduleRow game={game} onOpenGame={onOpenGame} />
        </View>
      ),
    [onOpenGame]
  )
  return (
    <View style={styles.section}>
      <SectionHeader title="Schedule and results" />
      <PagedList
        data={items}
        keyOf={scheduleKey}
        renderItem={renderRow}
        estimatedItemSize={ROW_HEIGHT.schedule}
        separator={ROW_GAP}
        onViewableKeys={rowViews}
        empty={<NoRows list={list} none="No games scheduled." />}
        footer={<PagedListEnd list={list} />}
        onEndReached={() => {
          loadMore().catch(() => undefined)
        }}
      />
    </View>
  )
}

const PublicVideoRow = memo(function PublicVideoRow(props: {
  game: PublicGame
  onOpenGame?: OpenGame
}): React.ReactElement {
  const { game, onOpenGame } = props
  return (
    <Card>
      <GameRow
        first={game.awayTeam.name}
        second={`at ${game.homeTeam.name}`}
        detail={[
          shortDate(game.startAt),
          shortTime(game.startAt),
          videoCountLabel(game.videoCount ?? 0)
        ].join(' · ')}
        onPress={() =>
          onOpenGame?.(game.id, matchup(game), {
            tab: 'watch',
            autoPlay: false
          })
        }
      />
    </Card>
  )
})

const PublicScheduleRow = memo(function PublicScheduleRow(props: {
  game: PublicGame
  onOpenGame?: OpenGame
}): React.ReactElement {
  const { game, onOpenGame } = props
  const styles = getStyles(useTheme())
  const options = gameListOptions(game, 'schedule', true)
  return (
    <Card style={styles.card}>
      <ScheduleRow
        first={game.awayTeam.name}
        second={`at ${game.homeTeam.name}`}
        startAt={game.startAt}
        isGameLive={game.isGameLive}
        isUmpire={game.isUmpire}
        venue={game.venue}
        status={game.status}
        pendingApproval={game.pendingApproval}
        cancellationReason={game.cancellationReason}
        withdrawnByTeamName={game.withdrawnByTeamName}
        awayScore={game.awayScore}
        homeScore={game.homeScore}
        videoCount={game.videoCount ?? 0}
        onPress={
          options == null || onOpenGame == null
            ? undefined
            : () => {
                onOpenGame(game.id, matchup(game), options)
              }
        }
      />
    </Card>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(PAGE_GAP_REM) },
  card: { gap: theme.rem(0.5) },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  },
  name: {
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1)
  },
  hint: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  }
}))
