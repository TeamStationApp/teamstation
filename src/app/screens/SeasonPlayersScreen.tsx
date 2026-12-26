import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { type SeasonPlayer, seasonTeamsLine } from '../../common/seasons'
import {
  type PoolChanges,
  type PoolChoice,
  type PoolList,
  type PoolPage,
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
}

/** The rows of one read of the whole list, the most the server answers. */
const LIST_PAGE = 100
/** The rows of one read of a search, of the season's and of the others'. */
const SEARCH_PAGE = 50
/** The most characters of a name the server takes. */
const QUERY_MAX = 100

const choiceOf = (player: SeasonPlayer): PoolChoice => ({
  id: player.userId,
  name: player.name,
  avatarUrl: player.avatarUrl,
  associations: seasonTeamsLine(player.teams)
})

/**
 * The next page that holds somebody, from `cursor` on (null: the list has been
 * read), or the last: a page of a search may hold nobody and still have a next.
 */
async function pastEmpty(
  cursor: string | null | undefined,
  read: (cursor: string | undefined) => Promise<PoolPage>
): Promise<PoolPage> {
  if (cursor === null) return { items: [], nextCursor: null }
  let page = await read(cursor)
  while (page.items.length === 0 && page.nextCursor != null)
    page = await read(page.nextCursor)
  return page
}

/** Where a search stands in each of its two lists: null once one is read. */
interface SearchCursor {
  inside: string | null
  outside: string | null
}

/**
 * Everybody in a season, for its league's administrators, on the screen that
 * adds players to an assessment or a draft (`PoolSearch`): whoever plays on
 * one of its teams and whoever was added straight to it, each once, by name.
 * A search finds them and the league's other players, who are switched on to
 * add them; somebody new is created beside it. Whoever was added may be
 * switched off again, and whoever is in the season by a team alone may not.
 */
export function SeasonPlayersScreen({
  client,
  seasonId,
  onBack
}: SeasonPlayersScreenProps): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const [name, setName] = useState('')
  const [total, setTotal] = useState<number>()
  const [refused, setRefused] = useState(false)
  /** Those put in the season here, whom no read may have answered yet. */
  const [joined, setJoined] = useState<PoolChoice[]>([])
  /** Those of the season a team of it has, by what was last read of them. */
  const rostered = useRef(new Set<string>())
  /** Those a save took out before a later part of it failed. */
  const gone = useRef(new Set<string>())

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

  const list = useMemo<PoolList>(() => {
    /** Those of the season, as rows, and where the next of them start. */
    const inside = async (
      cursor: string | undefined,
      limit: number,
      q?: string
    ): Promise<PoolPage> => {
      const page = await client.seasonPlayers(seasonId, { q, cursor, limit })
      if (page.total != null) setTotal(page.total)
      return {
        items: page.items.map((player): PoolPerson => {
          if (player.teams.length > 0) rostered.current.add(player.userId)
          else rostered.current.delete(player.userId)
          return {
            ...choiceOf(player),
            added: true,
            // Somebody in it by a team alone leaves it with the team.
            removable: player.added
          }
        }),
        nextCursor: page.nextCursor
      }
    }
    /** The league's people who are not in it. */
    const outside = async (
      after: string | undefined,
      q: string
    ): Promise<PoolPage> => {
      const page = await client.seasonCandidates(seasonId, {
        q,
        after,
        limit: SEARCH_PAGE
      })
      return {
        items: page.items.map(person => ({
          id: person.userId,
          name: person.shortName,
          avatarUrl: person.avatarUrl,
          associations: person.affiliations,
          added: false
        })),
        nextCursor: page.nextCursor
      }
    }
    const search = async (q: string, after?: string): Promise<PoolPage> => {
      const at: SearchCursor | undefined =
        after == null ? undefined : (JSON.parse(after) as SearchCursor)
      const [own, others] = await Promise.all([
        pastEmpty(
          at?.inside,
          async cursor => await inside(cursor, SEARCH_PAGE, q)
        ),
        pastEmpty(at?.outside, async cursor => await outside(cursor, q))
      ])
      const next: SearchCursor = {
        inside: own.nextCursor,
        outside: others.nextCursor
      }
      return {
        items: [...own.items, ...others.items],
        nextCursor:
          (next.inside ?? next.outside) == null ? null : JSON.stringify(next)
      }
    }
    return {
      nobody: 'No players in this season yet',
      read: async (text, after) => {
        const q = text.slice(0, QUERY_MAX)
        try {
          return q === ''
            ? await inside(after, LIST_PAGE)
            : await search(q, after)
        } catch (caught) {
          if (caught instanceof HttpError && caught.status === 403)
            setRefused(true)
          throw caught
        }
      }
    }
  }, [client, seasonId])

  /** They are in the season now, saved, whatever is still staged. */
  const join = (player: SeasonPlayer): void => {
    gone.current.delete(player.userId)
    if (player.teams.length > 0) rostered.current.add(player.userId)
    setJoined(held => [...held, choiceOf(player)])
  }
  const save = async ({ added, removed }: PoolChanges): Promise<void> => {
    // The removals first: one of somebody a draft has picked is refused.
    for (const { id } of removed) {
      if (gone.current.has(id)) continue
      await client.removeSeasonPlayer(seasonId, id)
      gone.current.add(id)
    }
    for (const choice of added) {
      // Should the next one fail, they are not added a second time.
      join(await client.addSeasonPlayer(seasonId, choice.id))
    }
  }

  const line = [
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
        // The docked search reaches down to the window's foot.
        ...(!searchFieldOnTop() && !refused && { paddingBottom: 0 })
      }}
    >
      <StateCrossFade id={refused ? 'refused' : 'players'} fill>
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
            list={list}
            role="player"
            title="Players"
            subtitle={line}
            selected={joined}
            createLabel="Add to season"
            onBack={onBack}
            onDone={save}
            confirmRemoval={async removed =>
              teamRemoval(removed.filter(({ id }) => rostered.current.has(id)))
            }
            onCreate={async (name, operationId, choice) => {
              join(
                await client.createSeasonPlayer(seasonId, {
                  name,
                  operationId,
                  ...choice
                })
              )
            }}
          />
        )}
      </StateCrossFade>
    </Screen>
  )
}

/** What to say before taking back those a team of the season has as well. */
function teamRemoval(choices: PoolChoice[]): RemovalWarning | null {
  if (choices.length === 0) return null
  const one = choices.length === 1
  return {
    title: one
      ? `Remove ${choices[0].name} from this season?`
      : `Remove ${choices.length} players from this season?`,
    message: one
      ? 'They stay in the season while they are on one of its teams.'
      : `${choices.map(choice => choice.name).join(', ')} stay in the season while they are on one of its teams.`,
    choices
  }
}
