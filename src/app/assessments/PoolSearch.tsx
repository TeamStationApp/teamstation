import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  PoolCandidate,
  PoolCandidatePage
} from '../../common/assessmentEnrollment'
import { emptyPlayerForm, playerFormError } from '../../common/playerForm'
import { asPublicGroup, type PublicGroup } from '../../common/publicGroups'
import { Button, ListCard, ListRow } from '../components'
import { Badge } from '../components/Badge'
import { CancelAction } from '../components/CancelAction'
import { ChoiceScene } from '../components/ChoiceScene'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { PickerDialog } from '../components/PickerDialog'
import { PlayerForm } from '../components/PlayerForm'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { TextField } from '../components/TextField'
import { useInsets } from '../platform/safeArea'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from '../screens/SearchFieldDock'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

type GroupChoice = Pick<PublicGroup, 'id' | 'name'>
type Role = 'player' | 'assessor' | 'team'
interface Name {
  firstName: string
  lastName: string
}
interface Props {
  client: TeamStationClient
  leagueId: string
  seasonId?: string
  role: Role
  selectedIds: readonly string[]
  onBack: () => void
  onAdd: (item: PoolCandidate) => Promise<void>
  onCreate?: (name: Name, operationId: string) => Promise<void>
  onBulk?: (items: PoolCandidate[]) => Promise<void>
}
export function PoolSearch({
  client,
  leagueId,
  seasonId,
  role,
  selectedIds,
  onBack,
  onAdd,
  onCreate,
  onBulk
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const insets = useInsets()
  const top = searchFieldOnTop()
  const [query, setQuery] = useState('')
  const [team, setTeam] = useState<GroupChoice | null>(null)
  const [season, setSeason] = useState<GroupChoice | null>(null)
  const [division, setDivision] = useState('')
  const [select, setSelect] = useState<'team' | 'season' | 'division' | null>(
    null
  )
  const [groups, setGroups] = useState<GroupChoice[]>([])
  const [items, setItems] = useState<PoolCandidate[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [height, setHeight] = useState(SEARCH_FIELD_HEIGHT)
  const [creating, setCreating] = useState<string | null>(null)
  const [form, setForm] = useState(emptyPlayerForm)
  const working = useRef(false)
  const [review, setReview] = useState<PoolCandidate[] | null>(null)
  const generation = useRef(0)
  const fetchPage = useCallback(
    async (after?: string): Promise<PoolCandidatePage> => {
      const params = new URLSearchParams({ q: query, limit: '50' })
      if (after != null) params.set('after', after)
      if (role === 'team')
        return await client.assessments.teams(leagueId, seasonId!, params)
      if (team != null) params.set('sourceTeam', team.id)
      if (season != null) params.set('sourceSeason', season.id)
      if (division.trim() !== '') params.set('sourceDivision', division.trim())
      return await client.assessments.search(leagueId, role, params)
    },
    [client, leagueId, seasonId, query, role, team, season, division]
  )
  const fail = (e: unknown): void => {
    setError(e instanceof Error ? e.message : 'Could not complete the request.')
  }
  useEffect(() => {
    if (select !== 'team' && select !== 'season') return
    let live = true
    setGroups([])
    const choices =
      select === 'team'
        ? client.assessments.priorTeams(leagueId)
        : client
            .group({ kind: 'league', id: leagueId })
            .then(g => g.children.filter(c => c.kind === 'season'))
    choices
      .then(found => {
        if (live) setGroups(found)
      })
      .catch((e: unknown) => {
        if (live) {
          setSelect(null)
          fail(e)
        }
      })
    return () => {
      live = false
    }
  }, [client, leagueId, select])
  useEffect(() => {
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
      query.trim() === '' ? 0 : CANDIDATE_DEBOUNCE_MS
    )
    return () => {
      generation.current++
      clearTimeout(timer)
    }
  }, [fetchPage, query])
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
  const selected = new Set(selectedIds)
  const more = async (): Promise<void> => {
    if (next == null) return
    const id = generation.current
    const page = await fetchPage(next)
    if (generation.current === id) {
      setItems(old => [...old, ...page.items])
      setNext(page.nextCursor)
    }
  }
  const all = async (): Promise<void> => {
    const id = generation.current
    const found = [...items]
    let cursor = next
    while (cursor != null) {
      const page = await fetchPage(cursor)
      if (id !== generation.current) return
      found.push(...page.items)
      cursor = page.nextCursor
    }
    setReview(found.filter(r => !selected.has(r.id)))
  }
  const field = (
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
  const filters =
    role === 'player' &&
    (team != null ||
      season != null ||
      division.trim() !== '' ||
      query.trim() !== '')
  const title =
    role === 'team'
      ? 'Add teams'
      : role === 'assessor'
        ? 'Add assessors'
        : 'Add players'
  return (
    <View style={{ flex: 1, gap: theme.rem(0.45) }}>
      <View style={s.row}>
        <Button compact kind="text" label="Done" onPress={onBack} />
        <UmpireHeading>{title}</UmpireHeading>
      </View>
      {top && field}
      {role === 'player' && (
        <View style={s.row}>
          <Button
            compact
            kind="secondary"
            label={team?.name ?? 'Prior team'}
            onPress={() => {
              setSelect('team')
            }}
          />
          <Button
            compact
            kind="secondary"
            label={season?.name ?? 'Prior season'}
            onPress={() => {
              setSelect('season')
            }}
          />
          <Button
            compact
            kind="secondary"
            label={division === '' ? 'Division' : division}
            onPress={() => {
              setSelect('division')
            }}
          />
        </View>
      )}
      {error !== '' && (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      )}
      <ScrollView
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
      >
        {role === 'team' ? (
          <View style={{ gap: theme.rem(theme.spaceSmRem) }}>
            {items.map(item => (
              <GroupSearchCard
                key={item.id}
                group={asPublicGroup({
                  kind: 'team',
                  id: item.id,
                  name: item.name,
                  leagueId,
                  parentNames: item.sources
                })}
                accessibilityLabel={[item.name, ...item.sources].join(', ')}
                disabled={busy || selected.has(item.id)}
                action={
                  selected.has(item.id) ? (
                    <Badge label="Added" compact />
                  ) : undefined
                }
                onPress={() => {
                  act(async () => {
                    await onAdd(item)
                  })
                }}
              />
            ))}
          </View>
        ) : (
          <ListCard>
            {items.map(item => (
              <ListRow
                key={item.id}
                title={item.name}
                subtitle={item.sources.join(' · ')}
                badgeLabel={selected.has(item.id) ? 'Added' : undefined}
                disabled={busy || selected.has(item.id)}
                onPress={() => {
                  act(async () => {
                    await onAdd(item)
                  })
                }}
              />
            ))}
          </ListCard>
        )}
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
        {filters && onBulk != null && items.length > 0 && (
          <Button
            label="Review all matching players"
            kind="secondary"
            busy={busy}
            onPress={() => {
              act(all)
            }}
          />
        )}
        {role === 'player' && onCreate != null && (
          <Button
            kind="text"
            label="Create player"
            onPress={() => {
              setForm(emptyPlayerForm())
              setCreating(randomUuid())
            }}
          />
        )}
        {!top && (
          <SearchFieldClearance dockHeight={height} under={insets.bottom} />
        )}
      </ScrollView>
      {!top && (
        <SearchFieldDock
          active
          bottom={insets.bottom + 12}
          side={{ left: 12, right: 12 }}
          onHeight={setHeight}
          field={field}
        />
      )}
      {(select === 'team' || select === 'season') && (
        <ChoiceScene
          title={select === 'team' ? 'Prior team' : 'Prior season'}
          onClose={() => {
            setSelect(null)
          }}
          choices={[
            {
              id: 'all',
              label: 'All',
              selected: (select === 'team' ? team : season) == null,
              onPress: () => {
                select === 'team' ? setTeam(null) : setSeason(null)
              }
            },
            ...groups.map(g => ({
              id: 'group-' + g.id,
              label: g.name,
              selected: g.id === (select === 'team' ? team : season)?.id,
              onPress: () => {
                select === 'team' ? setTeam(g) : setSeason(g)
              }
            }))
          ]}
        />
      )}
      {select === 'division' && (
        <PickerDialog
          onClose={() => {
            setSelect(null)
          }}
        >
          <TextField
            label="Division"
            value={division}
            onChangeText={setDivision}
          />
          <Button
            label="Done"
            onPress={() => {
              setSelect(null)
            }}
          />
        </PickerDialog>
      )}
      {creating != null && (
        <PickerDialog
          onClose={() => {
            setCreating(null)
          }}
        >
          <UmpireHeading>Create player</UmpireHeading>
          <PlayerForm
            value={form}
            onChange={setForm}
            fields={{
              name: 'edit',
              hands: 'hidden',
              jersey: false,
              positions: false
            }}
          />
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Add to pool"
            disabled={playerFormError(form, { nameRequired: true }) != null}
            busy={busy}
            onPress={() => {
              act(async () => {
                await onCreate?.(
                  {
                    firstName: form.firstName,
                    lastName: form.lastName
                  },
                  creating
                )
                setCreating(null)
              })
            }}
          />
          <CancelAction
            onPress={() => {
              setCreating(null)
            }}
          />
        </PickerDialog>
      )}
      {review != null && (
        <PickerDialog
          onClose={() => {
            if (!working.current) setReview(null)
          }}
        >
          <UmpireHeading>Review {review.length} players</UmpireHeading>
          {review.map(r => (
            <ListRow
              key={r.id}
              title={r.name}
              subtitle={r.sources.join(' · ')}
            />
          ))}
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Add selected players"
            busy={busy}
            disabled={review.length === 0}
            onPress={() => {
              act(async () => {
                await onBulk?.(review)
                setReview(null)
              })
            }}
          />
          <CancelAction
            disabled={busy}
            onPress={() => {
              if (!working.current) setReview(null)
            }}
          />
        </PickerDialog>
      )}
    </View>
  )
}
