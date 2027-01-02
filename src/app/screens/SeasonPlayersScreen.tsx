import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { RosterCandidate, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import {
  asSeasonPlayerMatch,
  type SeasonPlayer,
  type SeasonPlayerMatch,
  seasonTeamsLine
} from '../../common/seasons'
import { secureUuid } from '../../common/secureRandom'
import {
  type PoolChoice,
  type PoolList,
  type PoolPerson,
  PoolSearch,
  type RemovalWarning
} from '../assessments/PoolSearch'
import { Screen } from '../components'
import { StateCrossFade } from '../components/StateCrossFade'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { searchFieldOnTop } from './SearchFieldDock'

export interface SeasonPlayersScreenProps {
  client: TeamStationClient
  seasonId: string
  /** Leaves the screen: after Save, or on Cancel. */
  onBack: () => void
  /** Holds the shell's moves until the check given it accepts. */
  onBeforeLeave?: (check: () => Promise<boolean>) => () => void
}

/** The players one read of the whole season answers: the server's most. */
const LIST_PAGE = 100
/** The players one read of a search answers, of the season or the league. */
const SEARCH_PAGE = 50
/** The most characters of a name the server takes. */
const QUERY_MAX = 100

/**
 * Where a search goes on: among the season's players, then among the league's
 * others. Null is the end of one, and empty its start.
 */
interface SearchPlace {
  season: string | null
  league: string | null
}

interface PeoplePage {
  items: PoolPerson[]
  nextCursor: string | null
}

function personOf(player: SeasonPlayer): PoolPerson {
  return {
    id: player.userId,
    name: player.name,
    avatarUrl: player.avatarUrl,
    associations: seasonTeamsLine(player.teams),
    added: true,
    // Whoever is there by a team alone leaves by that team.
    removable: player.added
  }
}

function personOffered(candidate: RosterCandidate): PoolPerson {
  return {
    id: candidate.userId,
    name: candidate.shortName,
    avatarUrl: candidate.avatarUrl,
    associations: candidate.affiliations,
    added: false,
    removable: true
  }
}

/** The players of the same name a refused create answers, if it does. */
function matchesOf(error: unknown): SeasonPlayerMatch[] | undefined {
  if (!(error instanceof HttpError) || !isRecord(error.details)) return
  const { matches } = error.details
  if (!Array.isArray(matches)) return
  try {
    return matches.map(match => asSeasonPlayerMatch(match))
  } catch {
    return undefined
  }
}

/**
 * Everybody in a season, for its league's administrators: whoever plays on
 * one of its teams and whoever was added straight to it, each once, by name.
 * It is the Add Players screen of assessments and drafts (`PoolSearch`): they
 * search the season and the rest of the league, switch people on and off, and
 * Save sends it all as one request. Creating a player writes at once.
 */
export function SeasonPlayersScreen({
  client,
  seasonId,
  onBack,
  onBeforeLeave
}: SeasonPlayersScreenProps): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [name, setName] = useState('')
  const [total, setTotal] = useState<number>()
  const [refused, setRefused] = useState(false)
  /** Of those read, whoever is on a team of the season. */
  const rostered = useRef(new Set<string>())
  /** The league's first page of a search, read before its place in the list. */
  const ahead = useRef<{ q: string; page: PeoplePage }>(undefined)
  /** The last Save sent, and its key: the same changes go again under it. */
  const sent = useRef<{ changes: string; key: string }>(undefined)

  useEffect(() => {
    let current = true
    client.season(seasonId).then(
      season => {
        if (current) setName(season.name)
      },
      // The line goes without it: what failed, the list says.
      () => undefined
    )
    return () => {
      current = false
    }
  }, [client, seasonId])

  const read = useCallback<PoolList['read']>(
    async (text, after, signal) => {
      const q = text.slice(0, QUERY_MAX)
      const season = async (cursor: string): Promise<PeoplePage> => {
        const page = await client.seasonPlayers(seasonId, {
          q,
          cursor: cursor === '' ? undefined : cursor,
          limit: q === '' ? LIST_PAGE : SEARCH_PAGE,
          signal
        })
        if (page.total != null) setTotal(page.total)
        for (const player of page.items)
          if (player.teams.length > 0) rostered.current.add(player.userId)
        return { ...page, items: page.items.map(personOf) }
      }
      const league = async (cursor: string): Promise<PeoplePage> => {
        if (after != null && cursor === '' && ahead.current?.q === q)
          return ahead.current.page
        const page = await client.seasonCandidates(seasonId, {
          q,
          after: cursor === '' ? undefined : cursor,
          limit: SEARCH_PAGE,
          signal
        })
        return { ...page, items: page.items.map(personOffered) }
      }
      try {
        if (q === '') return await season(after ?? '')
        const at: SearchPlace =
          after == null ? { season: '', league: '' } : JSON.parse(after)
        // The first page of each is asked at once. The league's is kept for
        // its turn when the season has more of its own to show before it.
        const [own, others] = await Promise.all([
          at.season == null ? null : season(at.season),
          at.season == null || after == null ? league(at.league ?? '') : null
        ])
        const more = own?.nextCursor ?? null
        if (after == null && others != null && !signal.aborted)
          ahead.current = { q, page: others }
        const next: SearchPlace = {
          season: more,
          league: more != null || others == null ? '' : others.nextCursor
        }
        return {
          items: [
            ...(own?.items ?? []),
            ...(more == null ? (others?.items ?? []) : [])
          ],
          nextCursor:
            next.season == null && next.league == null
              ? null
              : JSON.stringify(next)
        }
      } catch (error) {
        if (!(error instanceof HttpError && error.status === 403)) throw error
        // The whole page says so, and the list keeps its words as it goes.
        setRefused(true)
        return await new Promise(() => undefined)
      }
    },
    [client, seasonId]
  )

  const subtitle = [
    ...(name === '' ? [] : [name]),
    ...(total == null
      ? []
      : [
          `${total.toLocaleString('en-US')} ${total === 1 ? 'player' : 'players'}`
        ])
  ].join(' · ')
  return (
    <Screen
      scroll={false}
      contentStyle={{
        flex: 1,
        gap: theme.rem(0.6),
        ...(!searchFieldOnTop() && !refused && { paddingBottom: 0 })
      }}
    >
      <StateCrossFade fill id={refused ? 'refused' : 'players'}>
        {refused ? (
          <View style={{ gap: theme.rem(0.45) }}>
            <UmpireHeading>Players</UmpireHeading>
            <Text accessibilityRole="alert" style={s.hint}>
              Only this league’s administrators can see a season’s players.
            </Text>
          </View>
        ) : (
          <PoolSearch
            client={client}
            onBeforeLeave={onBeforeLeave}
            role="player"
            title="Players"
            subtitle={subtitle}
            createLabel="Add to season"
            list={{ read, nobody: 'No players in this season yet' }}
            onBack={onBack}
            onDone={async ({ added, removed }) => {
              const body = {
                add: added.map(player => player.id),
                remove: removed.map(player => player.id)
              }
              const changes = JSON.stringify(body)
              if (sent.current?.changes !== changes)
                sent.current = { changes, key: secureUuid() }
              await client.saveSeasonPlayers(seasonId, body, sent.current.key)
            }}
            confirmRemoval={async removed =>
              stayWarning(
                removed.filter(player => rostered.current.has(player.id))
              )
            }
            onCreate={async (player, operationId, choice) => {
              try {
                const made = await client.createSeasonPlayer(seasonId, {
                  name: player,
                  operationId,
                  ...choice
                })
                if (made.teams.length > 0) rostered.current.add(made.userId)
                // Nobody in the season already can be chosen, so it is one more.
                setTotal(held => (held == null ? held : held + 1))
                return { person: personOf(made) }
              } catch (error) {
                const matches = matchesOf(error)
                if (matches == null) throw error
                return { matches }
              }
            }}
          />
        )}
      </StateCrossFade>
    </Screen>
  )
}

/** What Save asks before it takes back people a team of the season has. */
function stayWarning(choices: PoolChoice[]): RemovalWarning | null {
  if (choices.length === 0) return null
  return {
    title:
      choices.length === 1
        ? `Remove ${choices[0].name} from this season?`
        : `Remove ${choices.length} players from this season?`,
    message:
      (choices.length === 1
        ? ''
        : choices.map(player => player.name).join(', ') + '. ') +
      'They stay in the season while they are on one of its teams.',
    choices
  }
}
