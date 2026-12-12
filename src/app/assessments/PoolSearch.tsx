import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { PoolCandidate } from '../../common/assessmentEnrollment'
import type { DraftTeamCandidate } from '../../common/leagueDrafts'
import { SEARCH_TEXT_MAX, type SearchResult } from '../../common/search/types'
import type { SearchSocketStatus } from '../../common/searchSocket'
import { ActionButton, Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { SearchField } from '../components/SearchField'
import { SearchResultRow } from '../components/SearchResultRow'
import { useSearchSocket } from '../hooks/searchSocketFactory'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import {
  type NewLeaguePlayer,
  PlayerRegistrationDialog
} from './PlayerRegistrationDialog'
import { useLeagueSearchField } from './useLeagueSearchField'

type Role = 'player' | 'assessor' | 'team'

/** A person or team the screen adds or removes. */
export interface PoolChoice {
  id: string
  name: string
}

/** What Done applies: those switched on here, and those switched off. */
export interface PoolChanges {
  added: PoolChoice[]
  removed: PoolChoice[]
  /** Of those removed, the ones a warning named and the user confirmed. */
  confirmed: PoolChoice[]
}

/** The confirmation Done asks for before it removes. */
export interface RemovalWarning {
  title: string
  message: string
  /** Those it warns about, handed on as confirmed once it is accepted. */
  choices: PoolChoice[]
}

interface Props {
  client: TeamStationClient
  leagueId: string
  seasonId?: string
  role: Role
  /** Those already added, listed with their switch on. */
  selected: readonly PoolChoice[]
  /** Whether one already added may be switched off here. */
  removable?: boolean
  /** Leaves the screen: after Done, or on Cancel. */
  onBack: () => void
  /** Applies the adds and removals switched here. */
  onDone: (changes: PoolChanges) => Promise<void>
  /** What to confirm before these removals, or null for nothing. */
  confirmRemoval?: (removed: PoolChoice[]) => Promise<RemovalWarning | null>
  onCreate?: (name: NewLeaguePlayer, operationId: string) => Promise<void>
}

/** A row of the list: the Search screen's result, and the choice it is. */
interface Row {
  result: SearchResult
  choice: PoolChoice
  label: string
}

/** A pool route's row: a draft team's carries what Search draws it with. */
type Candidate = PoolCandidate &
  Partial<Pick<DraftTeamCandidate, 'imageUrl' | 'cityLine' | 'associations'>>

function rowOfCandidate(item: Candidate, role: Role): Row {
  const associations = item.associations ?? item.sources.join(' · ')
  return {
    result:
      role === 'team'
        ? {
            kind: 'team',
            id: item.id,
            name: item.name,
            imageUrl: item.imageUrl ?? null,
            cityLine: item.cityLine ?? null,
            associations,
            follow: null
          }
        : {
            kind: 'person',
            userId: item.id,
            name: item.name,
            avatarUrl: null,
            associations
          },
    choice: { id: item.id, name: item.name },
    label: [
      item.name,
      ...(item.associations == null
        ? item.sources
        : [item.associations].filter(line => line !== ''))
    ].join(', ')
  }
}

function rowOfResult(result: SearchResult): Row[] {
  if (result.kind !== 'person') return []
  return [
    {
      result,
      choice: { id: result.userId, name: result.name },
      label: [result.name, result.associations]
        .filter(line => line !== '')
        .join(', ')
    }
  ]
}

/**
 * Adds league players, assessors or draft teams, and takes them off again.
 *
 * People are found by the Search screen's engine, over its socket, among
 * those associated with the league (`forLeague`, `leagueRole`), and drawn
 * with its own `SearchResultRow`; teams, and people where the app has no
 * socket, come from the pool routes. With the field empty the engine finds
 * nobody, so those already added (and any switched here) are listed.
 *
 * Each row's switch, in the chevron's place, starts on for one already added.
 * Flipping it only stages an add or a removal, kept across searches; Done
 * applies them all (after `confirmRemoval`'s warning, when it gives one), and
 * Cancel leaves with nothing written.
 */
export function PoolSearch({
  client,
  leagueId,
  seasonId,
  role,
  selected,
  removable = true,
  onBack,
  onDone,
  confirmRemoval,
  onCreate
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [query, setQuery] = useState('')
  const [createdCount, setCreatedCount] = useState(0)
  // Each switch flipped here, by id, until Done.
  const [staged, setStaged] = useState<
    ReadonlyMap<string, { choice: PoolChoice; on: boolean }>
  >(new Map())
  const [items, setItems] = useState<Candidate[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState<string | null>(null)
  const [warning, setWarning] = useState<{
    warning: RemovalWarning
    changes: PoolChanges
  } | null>(null)
  const working = useRef(false)
  const generation = useRef(0)
  const text = query.trim().slice(0, SEARCH_TEXT_MAX)
  const socket = useSearchSocket(client)
  // Undefined while it is being made: nothing is asked yet.
  const peopleSocket = role === 'team' ? null : socket
  const viaHttp = peopleSocket === null
  const [status, setStatus] = useState<SearchSocketStatus>('connecting')
  const [answer, setAnswer] = useState<{
    text: string
    results: SearchResult[]
  }>()
  // The latest ask: its seq, and the text it asked.
  const asked = useRef({ seq: 0, text: '' })
  const fail = (e: unknown): void => {
    setError(e instanceof Error ? e.message : 'Could not complete the request.')
  }
  useEffect(() => {
    if (peopleSocket == null) return
    setStatus(peopleSocket.status)
    const stops = [
      peopleSocket.onStatus(nextStatus => {
        setStatus(nextStatus)
        // The server no longer takes the session: told as a REST 401 is.
        if (nextStatus === 'unauthorized') client.onSessionRefused?.()
      }),
      peopleSocket.onResults(results => {
        // Only the latest ask is answered: one resent after a reconnect too.
        asked.current = { ...asked.current, seq: results.seq }
        setAnswer({ text: asked.current.text, results: results.results })
        setError('')
      }),
      peopleSocket.onError(refused => {
        setError(refused.message)
      })
    ]
    return () => {
      for (const stop of stops) stop()
    }
  }, [peopleSocket, client])
  useEffect(() => {
    if (peopleSocket == null || text === '') return
    const seq = peopleSocket.search({
      text,
      location: null,
      mode: 'people',
      forLeague: leagueId,
      leagueRole: role === 'assessor' ? 'assessor' : 'player'
    })
    asked.current = { seq, text }
    setError('')
  }, [peopleSocket, text, leagueId, role, createdCount])
  const fetchPage = useCallback(
    async (
      after?: string
    ): Promise<{ items: Candidate[]; nextCursor: string | null }> => {
      const params = new URLSearchParams({ q: text, limit: '50' })
      if (after != null) params.set('after', after)
      if (role === 'team')
        return await client.drafts.teams(leagueId, seasonId!, params)
      return await client.assessments.search(leagueId, role, params)
    },
    [client, leagueId, seasonId, text, role]
  )
  useEffect(() => {
    if (!viaHttp) return
    const id = ++generation.current
    setItems([])
    setNext(null)
    setError('')
    const timer = setTimeout(
      () => {
        fetchPage()
          .then(page => {
            if (id === generation.current) {
              setItems(page.items)
              setNext(page.nextCursor)
            }
          })
          .catch((e: unknown) => {
            if (id === generation.current) fail(e)
          })
      },
      text === '' ? 0 : CANDIDATE_DEBOUNCE_MS
    )
    return () => {
      generation.current++
      clearTimeout(timer)
    }
  }, [viaHttp, fetchPage, text, createdCount])
  const act = (work: () => Promise<void>): void => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    work()
      .catch(fail)
      .finally(() => {
        working.current = false
        setBusy(false)
      })
  }
  const more = async (): Promise<void> => {
    if (next == null) return
    const id = generation.current
    const page = await fetchPage(next)
    if (generation.current === id) {
      setItems(old => [...old, ...page.items])
      setNext(page.nextCursor)
    }
  }
  const added = new Set(selected.map(choice => choice.id))
  const isOn = (id: string): boolean => staged.get(id)?.on ?? added.has(id)
  const flip = (choice: PoolChoice, on: boolean): void => {
    setStaged(old => new Map(old).set(choice.id, { choice, on }))
  }
  const answered = answer?.text === text
  const found = viaHttp
    ? items.map(item => rowOfCandidate(item, role))
    : answered
      ? answer.results.flatMap(rowOfResult)
      : []
  // With the field empty, those already added, and those switched here,
  // come first.
  const listed = new Set(found.map(row => row.choice.id))
  const kept = new Map<string, PoolChoice>()
  if (text === '')
    for (const choice of [
      ...selected,
      ...[...staged.values()].map(change => change.choice)
    ])
      if (!listed.has(choice.id)) kept.set(choice.id, choice)
  const rows = [
    ...[...kept.values()].map(choice =>
      rowOfCandidate({ ...choice, sources: [] }, role)
    ),
    ...found
  ]
  const apply = async (changes: PoolChanges): Promise<void> => {
    await onDone(changes)
    onBack()
  }
  const done = (): void => {
    act(async () => {
      const changes: PoolChanges = { added: [], removed: [], confirmed: [] }
      for (const { choice, on } of staged.values())
        if (on !== added.has(choice.id))
          (on ? changes.added : changes.removed).push(choice)
      if (changes.added.length === 0 && changes.removed.length === 0) {
        onBack()
        return
      }
      const warn =
        changes.removed.length === 0 || confirmRemoval == null
          ? null
          : await confirmRemoval(changes.removed)
      if (warn != null) setWarning({ warning: warn, changes })
      else await apply(changes)
    })
  }
  const search = useLeagueSearchField(
    <SearchField
      testID="pool-search"
      placeholder={
        'Search ' +
        (role === 'team'
          ? 'teams'
          : role === 'assessor'
            ? 'assessors'
            : 'players')
      }
      value={query}
      onChangeText={setQuery}
    />
  )
  const title =
    role === 'team'
      ? 'Add teams'
      : role === 'assessor'
        ? 'Add assessors'
        : 'Add players'
  const offline = peopleSocket != null && status === 'offline'
  return (
    <View style={{ flex: 1, gap: theme.rem(0.45) }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.rem(0.5)
        }}
      >
        <View style={{ flex: 1 }}>
          <UmpireHeading>{title}</UmpireHeading>
        </View>
        <Button
          compact
          kind="text"
          label="Cancel"
          textColor={theme.dangerColor}
          disabled={busy}
          onPress={onBack}
        />
        <ActionButton compact label="Done" busy={busy} onPress={done} />
      </View>
      {search.inline}
      {offline && text !== '' && (
        <Text accessibilityRole="alert" style={s.hint}>
          Search needs a connection.
        </Text>
      )}
      {error !== '' && (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      )}
      <ScrollView
        keyboardDismissMode="on-drag"
        onScrollBeginDrag={search.handleScrollBeginDrag}
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
      >
        {answered && text !== '' && found.length === 0 && error === '' && (
          <Text style={s.hint}>Nothing matches.</Text>
        )}
        <View style={{ gap: theme.rem(theme.spaceSmRem) }}>
          {rows.map(row => (
            <SearchResultRow
              key={row.choice.id}
              result={row.result}
              accessibilityLabel={row.label}
              toggle={{
                value: isOn(row.choice.id),
                accessibilityLabel: 'Add ' + row.choice.name,
                disabled: busy || (!removable && added.has(row.choice.id)),
                onValueChange: on => {
                  flip(row.choice, on)
                }
              }}
            />
          ))}
        </View>
        {next != null && (
          <Button
            kind="text"
            label="Show more"
            busy={busy}
            onPress={() => {
              act(more)
            }}
          />
        )}
        {role === 'player' && onCreate != null && (
          <Button
            kind="text"
            label="Create player"
            disabled={busy}
            onPress={() => {
              setError('')
              setCreating(randomUuid())
            }}
          />
        )}
        {search.clearance}
      </ScrollView>
      {search.dock}
      {creating != null && onCreate != null && (
        <PlayerRegistrationDialog
          kind="create"
          busy={busy}
          error={error}
          onClose={() => {
            setCreating(null)
            setError('')
          }}
          onCreate={player => {
            act(async () => {
              await onCreate(player, creating)
              setCreating(null)
              setCreatedCount(count => count + 1)
            })
          }}
        />
      )}
      {warning != null && (
        <PickerDialog
          onClose={() => {
            if (!working.current) setWarning(null)
          }}
        >
          <DialogStack>
            <UmpireHeading>{warning.warning.title}</UmpireHeading>
            <Text style={s.text}>{warning.warning.message}</Text>
            {error !== '' && <Text style={s.error}>{error}</Text>}
            <Button
              label="Remove"
              color={theme.dangerColor}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await apply({
                    ...warning.changes,
                    confirmed: warning.warning.choices
                  })
                })
              }}
            />
            <CancelAction
              destructivePrimary
              disabled={busy}
              onPress={() => {
                setWarning(null)
              }}
            />
          </DialogStack>
        </PickerDialog>
      )}
    </View>
  )
}
