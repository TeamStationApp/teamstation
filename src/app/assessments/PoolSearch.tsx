import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  type FlatList,
  Platform,
  Text,
  type TextInput,
  type TextInputKeyPressEvent,
  View
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { PoolCandidate } from '../../common/assessmentEnrollment'
import type { DraftTeamCandidate } from '../../common/leagueDrafts'
import { SEARCH_TEXT_MAX, type SearchResult } from '../../common/search/types'
import type { SearchSocketStatus } from '../../common/searchSocket'
import { Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { listGap } from '../components/listGap'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { RoundIconButton } from '../components/RoundIconButton'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { SearchResultRow } from '../components/SearchResultRow'
import {
  EXIT_MS,
  type StateMotion,
  useLastDefined,
  useStateMotion
} from '../components/stateMotion'
import { useSearchSocket } from '../hooks/searchSocketFactory'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { useUnsavedWarning } from '../umpires/UmpireSelector'
import {
  type NewLeaguePlayer,
  PlayerRegistrationDialog
} from './PlayerRegistrationDialog'
import { useLeagueSearchField } from './useLeagueSearchField'

type Role = 'player' | 'assessor' | 'team'

/**
 * A person or team the screen adds or removes, with what its row draws: a
 * person's avatar, or a team's emblem and city, and its associations.
 */
export interface PoolChoice {
  id: string
  name: string
  avatarUrl?: string | null
  imageUrl?: string | null
  cityLine?: string | null
  associations?: string
}

/** What a page reads for those already added, by id, to draw their rows. */
export interface PoolDetail {
  avatarUrl?: string | null
  imageUrl?: string | null
  cityLine?: string | null
  associations: string
}

/** What Save applies: those added here, and those removed. */
export interface PoolChanges {
  added: PoolChoice[]
  removed: PoolChoice[]
  /** Of those removed, the ones a warning named and the user confirmed. */
  confirmed: PoolChoice[]
}

/** The confirmation Save asks for before it removes. */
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
  /** Those already added, listed with their red X. */
  selected: readonly PoolChoice[]
  /** Whether one already added may be removed here. */
  removable?: boolean
  /**
   * Reads the avatars or emblems and associations of those already added,
   * once, when the page opens. Until it answers, or if it fails, their rows
   * draw their names alone.
   */
  details?: () => Promise<ReadonlyMap<string, PoolDetail>>
  /** Leaves the screen: after Save, or on Cancel. */
  onBack: () => void
  /** Applies the adds and removals staged here. */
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

/**
 * A row of the list as it comes and goes (`ui-state-animation`): one that
 * joins a list already showing fades in, and one whose red X was pressed
 * fades out where it is before the rows below move up into its place
 * (`itemLayoutAnimation`).
 */
function PoolRow(props: {
  motion: StateMotion
  /** Joined a list already showing. */
  fresh: boolean
  /** Its removal is staged; it fades out, then the list lets it go. */
  leaving: boolean
  children: React.ReactNode
}): React.ReactElement {
  const { motion, fresh, leaving, children } = props
  const shown = useSharedValue(1)
  useEffect(() => {
    // A row drawn whole stays as it is; nothing eases on mount.
    if (leaving || shown.value !== 1)
      shown.value = motion.timing(leaving ? 0 : 1)
  }, [leaving, shown, motion])
  const fade = useAnimatedStyle(() => ({ opacity: shown.value }))
  // The entering fade and the leaving fade sit on separate views, so the
  // layout animation never overwrites the opacity the row eases itself.
  return (
    <Animated.View entering={fresh ? motion.entering : undefined}>
      <Animated.View
        style={[fade, leaving && { pointerEvents: 'none' as const }]}
      >
        {children}
      </Animated.View>
    </Animated.View>
  )
}

/**
 * Save, whose fill moves between the idle grey (disabled, at half) and the
 * score colour as the staged set changes: the enabled button fades in over
 * the idle one on the UI thread, so the change eases rather than swapping.
 * The idle face is drawn only to be seen; it is hidden from assistive tech
 * and takes no touch.
 */
function SaveAction(props: {
  changed: boolean
  busy: boolean
  onPress: () => void
}): React.ReactElement {
  const { changed, busy, onPress } = props
  const theme = useTheme()
  const motion = useStateMotion()
  const on = useSharedValue(changed ? 1 : 0)
  useEffect(() => {
    on.value = motion.timing(changed ? 1 : 0)
  }, [changed, on, motion])
  const face = useAnimatedStyle(() => ({ opacity: on.value }))
  return (
    <View>
      <View
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ pointerEvents: 'none' }}
      >
        <Button
          compact
          label="Save"
          disabled
          color={theme.idleActionColor}
          onPress={() => undefined}
        />
      </View>
      <Animated.View
        style={[
          {
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            pointerEvents: changed ? 'auto' : 'none'
          },
          face
        ]}
      >
        <Button
          compact
          label="Save"
          disabled={!changed || busy}
          busy={busy}
          color={theme.scoreActionColor}
          onPress={onPress}
        />
      </Animated.View>
    </View>
  )
}

/** A pool route's row: a draft team's carries what Search draws it with. */
type Candidate = PoolCandidate &
  Partial<Pick<DraftTeamCandidate, 'imageUrl' | 'cityLine' | 'associations'>> &
  Pick<PoolChoice, 'avatarUrl'>

/** A choice as the pool route answers one, to draw it as a row. */
function candidateOf(choice: PoolChoice): Candidate {
  return { ...choice, sources: [] }
}

function rowOfCandidate(item: Candidate, role: Role): Row {
  const associations = item.associations ?? item.sources.join(' · ')
  const choice: PoolChoice = { id: item.id, name: item.name, associations }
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
            avatarUrl: item.avatarUrl ?? null,
            associations
          },
    choice:
      role === 'team'
        ? {
            ...choice,
            imageUrl: item.imageUrl ?? null,
            cityLine: item.cityLine ?? null
          }
        : { ...choice, avatarUrl: item.avatarUrl ?? null },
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
      choice: {
        id: result.userId,
        name: result.name,
        avatarUrl: result.avatarUrl,
        associations: result.associations
      },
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
 * Every row, found or already added, is the Search row with its avatar or
 * emblem and its associations on one line, and no kind pill: these searches
 * answer one kind. Pressing a row not yet added stages it, clears the field
 * and keeps the keyboard up in it for the next name; one already added has a
 * red X, which stages its removal. On the web, Arrow Down and Arrow Up pick a
 * result while the cursor stays in the field, and Enter adds the pick as a
 * press does. Nothing is written until Save, which is grey and disabled
 * until the staged set differs from the saved one, and applies them all
 * (after `confirmRemoval`'s warning, when it gives one); Cancel leaves with
 * nothing written.
 */
export function PoolSearch({
  client,
  leagueId,
  seasonId,
  role,
  selected,
  removable = true,
  details,
  onBack,
  onDone,
  confirmRemoval,
  onCreate
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const motion = useStateMotion()
  const [query, setQuery] = useState('')
  const [createdCount, setCreatedCount] = useState(0)
  // The row the keyboard picked, an index into those shown.
  const [picked, setPicked] = useState<number | null>(null)
  const [known, setKnown] = useState<ReadonlyMap<string, PoolDetail>>(new Map())
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const list = useRef<FlatList<Row>>(null)
  // Each add or removal staged here, by id, until Save.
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
  // What the removal warning showed, kept while it closes.
  const shownWarning = useLastDefined(warning)
  // The create dialog stays drawn, so it scales away when it closes.
  const shownCreating = useLastDefined(creating)
  // Rows whose red X was pressed, drawn until they have faded out. Their
  // removal is staged at the press; only the drawing lags.
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const leaveTimers = useRef(new Set<ReturnType<typeof setTimeout>>())
  useEffect(() => {
    const timers = leaveTimers.current
    return () => {
      for (const timer of timers) clearTimeout(timer)
    }
  }, [])
  const leave = (id: string): void => {
    setLeaving(old => new Set(old).add(id))
    const timer = setTimeout(() => {
      leaveTimers.current.delete(timer)
      setLeaving(old => {
        const kept = new Set(old)
        kept.delete(id)
        return kept
      })
    }, EXIT_MS)
    leaveTimers.current.add(timer)
  }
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
  // Read once on mount: a parent re-rendering with a new function (the
  // draft board's refresh) never reads them again.
  const detailsRef = useRef(details)
  detailsRef.current = details
  useEffect(() => {
    let live = true
    detailsRef
      .current?.()
      .then(answer => {
        if (live) setKnown(answer)
      })
      .catch(() => {
        // Without them the rows still draw their names.
      })
    return () => {
      live = false
    }
  }, [])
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
  const stage = (choice: PoolChoice, on: boolean): void => {
    setStaged(old => new Map(old).set(choice.id, { choice, on }))
  }
  const changed = [...staged.values()].some(
    ({ choice, on }) => on !== added.has(choice.id)
  )
  useUnsavedWarning(changed)
  const answered = answer?.text === text
  const found = viaHttp
    ? items.map(item => rowOfCandidate(item, role))
    : answered
      ? answer.results.flatMap(rowOfResult)
      : []
  // With the field empty, those added, already or here, come first, drawn
  // with what they were found with or what `details` read for them.
  const listed = new Set(found.map(row => row.choice.id))
  const kept = new Map<string, PoolChoice>()
  if (text === '')
    for (const choice of [
      ...selected,
      ...[...staged.values()].map(change => change.choice)
    ])
      if (!listed.has(choice.id) && (isOn(choice.id) || leaving.has(choice.id)))
        kept.set(choice.id, { ...choice, ...known.get(choice.id) })
  const rows = [
    ...[...kept.values()].map(choice =>
      rowOfCandidate(candidateOf(choice), role)
    ),
    ...found
  ]
  const pick = picked != null && picked < rows.length ? picked : null
  // The list draws found rows or, with the field empty, those added. When it
  // turns from one to the other the two cross-fade; within one, a row that
  // joins it fades in. A list that has only just drawn fades in nothing.
  const mode = text === '' ? 'added' : 'found'
  const seen = useRef<{ mode: string; ids: ReadonlySet<string> } | null>(null)
  const before = seen.current?.mode === mode ? seen.current.ids : null
  const fresh = (id: string): boolean => before != null && !before.has(id)
  useEffect(() => {
    seen.current = { mode, ids: new Set(rows.map(row => row.choice.id)) }
  })
  useEffect(() => {
    if (pick != null)
      list.current?.scrollToIndex({
        index: pick,
        viewPosition: 0.5,
        animated: false
      })
  }, [pick])
  // A press adds one not yet added, and keeps one that is; either way the
  // field is cleared and keeps the keyboard, ready for the next name.
  const choose = (row: Row): void => {
    if (!isOn(row.choice.id)) stage(row.choice, true)
    setQuery('')
    setPicked(null)
    input.current?.focus()
  }
  const onKeyPress = (event: TextInputKeyPressEvent): void => {
    const { key } = event.nativeEvent
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      if (rows.length === 0) return
      setPicked(
        key === 'ArrowDown'
          ? pick == null
            ? 0
            : Math.min(pick + 1, rows.length - 1)
          : pick == null || pick === 0
            ? null
            : pick - 1
      )
    } else if (key === 'Enter') {
      // Never submitted or blurred: the next name is typed at once.
      event.preventDefault()
      if (pick != null && !busy) choose(rows[pick])
    }
  }
  const apply = async (changes: PoolChanges): Promise<void> => {
    await onDone(changes)
    onBack()
  }
  const save = (): void => {
    act(async () => {
      const changes: PoolChanges = { added: [], removed: [], confirmed: [] }
      for (const { choice, on } of staged.values())
        if (on !== added.has(choice.id))
          (on ? changes.added : changes.removed).push({
            id: choice.id,
            name: choice.name
          })
      const warn =
        changes.removed.length === 0 || confirmRemoval == null
          ? null
          : await confirmRemoval(changes.removed)
      if (warn != null) setWarning({ warning: warn, changes })
      else await apply(changes)
    })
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
      onChangeText={next => {
        setQuery(next)
        setPicked(null)
      }}
      inputRef={input}
      onKeyPress={Platform.OS === 'web' ? onKeyPress : undefined}
    />
  )
  const search = useLeagueSearchField(
    role === 'player' && onCreate != null ? (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.rem(0.5)
        }}
      >
        <View style={{ flex: 1 }}>{field}</View>
        <RoundIconButton
          icon="add"
          size={SEARCH_FIELD_HEIGHT}
          color={theme.addActionColor}
          accessibilityLabel="Create player"
          testID="pool-create-player"
          disabled={busy}
          onPress={() => {
            setError('')
            setCreating(randomUuid())
          }}
        />
      </View>
    ) : (
      field
    )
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
        <SaveAction changed={changed} busy={busy} onPress={save} />
      </View>
      {search.inline}
      {/* Each line grows in and collapses, and the list below moves with
          it. */}
      <Expanding gap={theme.rem(0.45)} open={offline && text !== ''}>
        <Text accessibilityRole="alert" style={s.hint}>
          Search needs a connection.
        </Text>
      </Expanding>
      <Expanding gap={theme.rem(0.45)} open={error !== ''}>
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <Animated.View
        key={mode}
        entering={motion.entering}
        exiting={motion.exiting}
        style={{ flex: 1 }}
      >
        <Animated.FlatList
          ref={list}
          testID="pool-search-list"
          data={rows}
          keyExtractor={row => row.choice.id}
          // The rows below one that comes or goes move to their places.
          itemLayoutAnimation={motion.layout}
          // A list that has just drawn, or is going, moves as one.
          skipEnteringExitingAnimations
          // React Native's own FlatList default, which Reanimated's raises.
          scrollEventThrottle={50}
          initialNumToRender={12}
          windowSize={5}
          ItemSeparatorComponent={ROW_GAP}
          keyboardDismissMode="on-drag"
          onScrollBeginDrag={search.handleScrollBeginDrag}
          keyboardShouldPersistTaps="handled"
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            list.current?.scrollToOffset({
              offset: index * averageItemLength,
              animated: false
            })
          }}
          style={{ flex: 1 }}
          ListHeaderComponent={
            answered && text !== '' && found.length === 0 && error === '' ? (
              <Text style={s.hint}>Nothing matches.</Text>
            ) : undefined
          }
          renderItem={({ item: row, index }) => {
            // Only a row the empty field lists for being added fades out
            // when its X is pressed; one a search or the pool route lists
            // stays, ready to add again.
            const going =
              mode === 'added' &&
              !listed.has(row.choice.id) &&
              leaving.has(row.choice.id) &&
              !isOn(row.choice.id)
            const on = isOn(row.choice.id) || going
            return (
              <PoolRow
                motion={motion}
                fresh={fresh(row.choice.id)}
                leaving={going}
              >
                <SearchResultRow
                  result={row.result}
                  accessibilityLabel={row.label}
                  kindPill={false}
                  selected={index === pick}
                  disabled={busy || going}
                  onAdd={() => {
                    choose(row)
                  }}
                  remove={
                    on && (removable || !added.has(row.choice.id))
                      ? {
                          accessibilityLabel: 'Remove ' + row.choice.name,
                          disabled: busy || going,
                          onPress: () => {
                            stage(row.choice, false)
                            leave(row.choice.id)
                          }
                        }
                      : undefined
                  }
                />
              </PoolRow>
            )
          }}
          ListFooterComponent={
            <>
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
              {search.clearance}
            </>
          }
        />
      </Animated.View>
      {search.dock}
      {shownCreating != null && onCreate != null && (
        <PlayerRegistrationDialog
          kind="create"
          visible={creating != null}
          busy={busy}
          error={error}
          onClose={() => {
            setCreating(null)
            setError('')
          }}
          onCreate={player => {
            act(async () => {
              await onCreate(player, creating ?? shownCreating)
              setCreating(null)
              setCreatedCount(count => count + 1)
            })
          }}
        />
      )}
      {shownWarning != null && (
        <PickerDialog
          visible={warning != null}
          onClose={() => {
            if (!working.current) setWarning(null)
          }}
        >
          <DialogStack>
            <UmpireHeading>{shownWarning.warning.title}</UmpireHeading>
            <Text style={s.text}>{shownWarning.warning.message}</Text>
            {error !== '' && (
              <Animated.Text
                entering={motion.entering}
                layout={motion.layout}
                style={s.error}
              >
                {error}
              </Animated.Text>
            )}
            <Animated.View layout={motion.layout}>
              <Button
                label="Remove"
                color={theme.dangerColor}
                busy={busy}
                onPress={() => {
                  act(async () => {
                    await apply({
                      ...shownWarning.changes,
                      confirmed: shownWarning.warning.choices
                    })
                  })
                }}
              />
            </Animated.View>
            <Animated.View layout={motion.layout}>
              <CancelAction
                destructivePrimary
                disabled={busy}
                onPress={() => {
                  setWarning(null)
                }}
              />
            </Animated.View>
          </DialogStack>
        </PickerDialog>
      )}
    </View>
  )
}

/** The space between the list's cards; the list ends at its last card. */
const ROW_GAP = listGap(theme => theme.spaceSmRem)
