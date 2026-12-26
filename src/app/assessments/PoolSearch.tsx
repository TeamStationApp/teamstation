import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  type FlatList,
  type ListRenderItemInfo,
  Platform,
  Switch,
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
import {
  SEARCH_TEXT_MAX,
  type SearchPersonResult,
  type SearchResult
} from '../../common/search/types'
import type { SearchSocketStatus } from '../../common/searchSocket'
import { Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { listGap } from '../components/listGap'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { RoundIconButton } from '../components/RoundIconButton'
import { SaveAction } from '../components/SaveAction'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { SearchResultRow } from '../components/SearchResultRow'
import {
  EXIT_MS,
  type StateMotion,
  useLastDefined,
  useStateMotion
} from '../components/stateMotion'
import { useSearchSocket } from '../hooks/searchSocketFactory'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { useUnsavedWarning } from '../umpires/UmpireSelector'
import {
  type HeldNewPlayer,
  type PlayerMatchChoice,
  playerMatchesOf,
  PlayerMatchReview
} from './PlayerMatchReview'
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

/** A person of a list the caller reads, as `PoolList` answers one. */
export interface PoolPerson extends PoolChoice {
  /** Whether they are on the list; anybody else may be added to it. */
  added: boolean
  /** Whether one on the list may be taken off it here; they may by default. */
  removable?: boolean
}

export interface PoolPage {
  items: PoolPerson[]
  nextCursor: string | null
}

/**
 * A list the caller reads a page at a time, such as a season's players, in
 * place of a league's pool: with nothing typed everybody on it, and for a
 * name those on it who match, then those who may be added. `read` keeps its
 * identity for as long as it reads the same list.
 */
export interface PoolList {
  read: (text: string, after?: string) => Promise<PoolPage>
  /** What stands in the list's place while nobody is on it. */
  nobody: string
}

/** The confirmation Save asks for before it removes. */
export interface RemovalWarning {
  title: string
  message: string
  /** Those it warns about, handed on as confirmed once it is accepted. */
  choices: PoolChoice[]
}

type Props = {
  client: TeamStationClient
  role: Role
  /** The heading, in place of `Add players` and the like. */
  title?: string
  /** A line under the heading. */
  subtitle?: string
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
  /**
   * Creates a player, at once. Refused for players the league has by that
   * name (`playerMatchesOf`), it is asked again with the choice made of them.
   */
  onCreate?: (
    name: NewLeaguePlayer,
    operationId: string,
    choice?: PlayerMatchChoice
  ) => Promise<void>
  /** What creates a player; `Add to pool` by default. */
  createLabel?: string
} & (
  | {
      /** The league whose people, or a season of whose teams, are searched. */
      leagueId: string
      seasonId?: string
      list?: undefined
    }
  | { list: PoolList; leagueId?: undefined; seasonId?: undefined }
)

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

interface PoolListRowProps {
  row: Row
  motion: StateMotion
  /** Joined a list already showing: it fades in as it mounts. */
  fresh: boolean
  /** Its removal is staged and it is fading out of the added list. */
  going: boolean
  selected: boolean
  disabled: boolean
  /** Added or staged: its switch is on. */
  on: boolean
  /** Whether its switch, once on, may be turned off. */
  removable: boolean
  onChoose: (row: Row) => void
  onRemove: (row: Row) => void
}

/**
 * Whether a row draws the same: `fresh` only chooses the fade it mounts
 * with, so once it is drawn a change of it alone redraws nothing.
 */
function sameRow(a: PoolListRowProps, b: PoolListRowProps): boolean {
  return (
    a.row === b.row &&
    a.motion === b.motion &&
    a.going === b.going &&
    a.selected === b.selected &&
    a.disabled === b.disabled &&
    a.on === b.on &&
    a.removable === b.removable &&
    a.onChoose === b.onChoose &&
    a.onRemove === b.onRemove
  )
}

/**
 * One row of the list, drawn again only when what it shows changes: a
 * keyboard pick redraws the two rows whose `selected` flips, and a red X
 * the one that fades, not every mounted row. `row` keeps its identity
 * while its content does (`PoolSearch`'s row cache), and `onChoose` and
 * `onRemove` are the same functions on every render.
 */
const PoolListRow = memo(function PoolListRow(
  props: PoolListRowProps
): React.ReactElement {
  const { row, disabled, on, onChoose, onRemove } = props
  const theme = useTheme()
  const locked = disabled || (on && !props.removable)
  // Pinned to the row's top-right corner, inset as the row's content is,
  // and drawn at three quarters size from that corner, so the row grows no
  // taller; the hit slop keeps the shrunk switch a usable target.
  const inset = theme.rem(theme.cardContentInsetRem)
  return (
    <PoolRow motion={props.motion} fresh={props.fresh} leaving={props.going}>
      <SearchResultRow
        result={row.result}
        accessibilityLabel={row.label}
        kindPill={false}
        selected={props.selected}
        disabled={disabled}
        endSpace={theme.rem(2.5)}
        onAdd={() => {
          onChoose(row)
        }}
        corner={
          <Switch
            testID="pool-row-switch"
            accessibilityLabel={(on ? 'Remove ' : 'Add ') + row.choice.name}
            accessibilityState={{ checked: on, disabled: locked }}
            value={on}
            disabled={locked}
            hitSlop={10}
            onValueChange={value => {
              if (value) onChoose(row)
              else onRemove(row)
            }}
            style={[poolRowStyles.switch, { top: inset, right: inset }]}
          />
        }
      />
    </PoolRow>
  )
}, sameRow)

const poolRowStyles = {
  switch: {
    position: 'absolute' as const,
    transform: [{ scale: 0.75 }],
    transformOrigin: 'top right'
  }
}

/** A pool route's row: a draft team's carries what Search draws it with. */
type Candidate = PoolCandidate &
  Partial<Pick<DraftTeamCandidate, 'imageUrl' | 'cityLine' | 'associations'>> &
  Pick<PoolChoice, 'avatarUrl'>

/** A caller's list with nothing typed, as far as it has been read. */
interface HeldList {
  /** The read it is of: a player created since makes it stale. */
  read: number
  items: Candidate[]
  next: string | null
}

/** What was typed, as the names of somebody new: the last word is the surname. */
function namesTyped(query: string): { firstName: string; lastName: string } {
  const words = query.trim().split(/\s+/)
  return {
    firstName: words.slice(0, Math.max(1, words.length - 1)).join(' '),
    lastName: words.length > 1 ? words[words.length - 1] : ''
  }
}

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

function rowOfResult(result: SearchPersonResult): Row {
  return {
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
}

/**
 * Adds league players, assessors or draft teams, and takes them off again;
 * with `list`, does the same for a list its caller reads, a season's players.
 *
 * People are found by the Search screen's engine, over its socket, among
 * those associated with the league (`forLeague`, `leagueRole`), and drawn
 * with its own `SearchResultRow`; teams, and people where the app has no
 * socket, come from the pool routes. With the field empty the engine finds
 * nobody, so those already added (and any switched here) are listed. A
 * caller's `list` is read a page at a time instead, more of it as it is
 * scrolled, and is still there when the field is emptied.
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
  list: source,
  role,
  title,
  subtitle,
  selected,
  removable = true,
  details,
  onBack,
  onDone,
  confirmRemoval,
  onCreate,
  createLabel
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
  // The text `items` answer, null until the first page lands.
  const [itemsFor, setItemsFor] = useState<string | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState<{
    operationId: string
    name: { firstName: string; lastName: string }
  } | null>(null)
  // A new player whose name the league has, held for the choice of whom.
  const [held, setHeld] = useState<HeldNewPlayer | null>(null)
  // Everybody the caller's list has answered for, on it, and whether each
  // may be taken off: a search draws people the list has not come to yet.
  const [onList, setOnList] = useState<ReadonlyMap<string, boolean>>(new Map())
  const whole = useRef<HeldList | null>(null)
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
  // Teams come from the pool route and a caller's list from its own read, so
  // neither opens a socket. Undefined while it is being made: nothing is
  // asked yet.
  const peopleSocket = useSearchSocket(
    client,
    role !== 'team' && source == null
  )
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
  // The socket is asked once typing pauses, as the pool route is. Text the
  // field already held when it last paused (back after a clear, say) is
  // asked at once, and so is a re-ask for the same text.
  const pausedText = useDebouncedValue(text, CANDIDATE_DEBOUNCE_MS)
  useEffect(() => {
    if (
      peopleSocket == null ||
      leagueId == null ||
      text === '' ||
      text !== pausedText
    )
      return
    const seq = peopleSocket.search({
      text,
      location: null,
      mode: 'people',
      forLeague: leagueId,
      leagueRole: role === 'assessor' ? 'assessor' : 'player'
    })
    asked.current = { seq, text }
    setError('')
  }, [peopleSocket, text, pausedText, leagueId, role, createdCount])
  const fetchPage = useCallback(
    async (
      after?: string
    ): Promise<{ items: Candidate[]; nextCursor: string | null }> => {
      if (source != null) {
        const page = await source.read(text, after)
        setOnList(old => {
          const now = new Map(old)
          for (const { id, added, removable: free = true } of page.items)
            if (added) now.set(id, free)
            else now.delete(id)
          return now
        })
        return { ...page, items: page.items.map(candidateOf) }
      }
      const params = new URLSearchParams({ q: text, limit: '50' })
      if (after != null) params.set('after', after)
      if (role === 'team')
        return await client.drafts.teams(leagueId, seasonId!, params)
      return await client.assessments.search(leagueId, role, params)
    },
    [client, leagueId, seasonId, source, text, role]
  )
  useEffect(() => {
    if (!viaHttp) return
    const id = ++generation.current
    // The last page stays drawn until this one lands, so the rows that are
    // in both stay mounted; only its cursor, which this text cannot use, goes.
    setNext(null)
    setError('')
    // The caller's list is there as it was when the field is emptied.
    if (source != null && text === '' && whole.current?.read === createdCount) {
      setItems(whole.current.items)
      setNext(whole.current.next)
      setItemsFor('')
      return
    }
    const timer = setTimeout(
      () => {
        fetchPage()
          .then(page => {
            if (id === generation.current) {
              setItems(page.items)
              setNext(page.nextCursor)
              setItemsFor(text)
              if (source != null && text === '')
                whole.current = {
                  read: createdCount,
                  items: page.items,
                  next: page.nextCursor
                }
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
  }, [viaHttp, fetchPage, source, text, createdCount])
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
      if (text === '' && whole.current != null)
        whole.current = {
          ...whole.current,
          items: [...whole.current.items, ...page.items],
          next: page.nextCursor
        }
    }
  }
  // A caller's list reads on as its end comes near, one page at a time and
  // with nothing held up meanwhile; one that failed waits for Show more.
  const reading = useRef(false)
  const readOn = (): void => {
    if (source == null || next == null || error !== '' || reading.current)
      return
    reading.current = true
    more()
      .catch(fail)
      .finally(() => {
        reading.current = false
      })
  }
  const added = useMemo(
    () => new Set([...selected.map(choice => choice.id), ...onList.keys()]),
    [selected, onList]
  )
  const isOn = useCallback(
    (id: string): boolean => staged.get(id)?.on ?? added.has(id),
    [staged, added]
  )
  const stage = (choice: PoolChoice, on: boolean): void => {
    setStaged(old => new Map(old).set(choice.id, { choice, on }))
  }
  const changed = [...staged.values()].some(
    ({ choice, on }) => on !== added.has(choice.id)
  )
  useUnsavedWarning(changed)
  // Each row is built once for what it is drawn from (a found result, a
  // pool route's item, or one added with the details read for it), so a
  // row whose content is unchanged keeps its identity and its memoized
  // component skips the render.
  const built = useRef(new WeakMap<object, { extra: unknown; row: Row }>())
  const rowFor = useCallback(
    (from: object, extra: unknown, build: () => Row): Row => {
      const was = built.current.get(from)
      if (was != null && was.extra === extra) return was.row
      const row = build()
      built.current.set(from, { extra, row })
      return row
    },
    []
  )
  const answered = answer?.text === text
  // The last answer stays drawn until the next one lands, as on the Search
  // screen: a row in both stays mounted and redraws in place, and only one
  // new to the list fades in. With the field empty the engine finds nobody.
  const found = useMemo(
    () =>
      viaHttp
        ? items.map(item =>
            rowFor(item, role, () => rowOfCandidate(item, role))
          )
        : text === '' || answer == null
          ? []
          : answer.results.flatMap(result =>
              result.kind === 'person'
                ? [rowFor(result, null, () => rowOfResult(result))]
                : []
            ),
    [viaHttp, items, role, text, answer, rowFor]
  )
  // Whether the list draws the answer to the text in the field.
  const settled = viaHttp ? itemsFor === text : text === '' || answered
  const listed = useMemo(
    () => new Set(found.map(row => row.choice.id)),
    [found]
  )
  // Of a caller's list, one switched off fades out of it as one added does.
  const wholeList = source != null && text === ''
  // With the field empty, those added, already or here, come first, drawn
  // with what they were found with or what `details` read for them.
  const rows = useMemo(() => {
    const kept = new Map<string, PoolChoice>()
    if (text === '')
      for (const choice of [
        ...selected,
        ...[...staged.values()].map(change => change.choice)
      ])
        if (
          !listed.has(choice.id) &&
          (isOn(choice.id) || leaving.has(choice.id))
        )
          kept.set(choice.id, choice)
    return [
      ...[...kept.values()].map(choice => {
        const detail = known.get(choice.id)
        return rowFor(choice, detail, () =>
          rowOfCandidate(candidateOf({ ...choice, ...detail }), role)
        )
      }),
      ...(wholeList
        ? found.filter(
            ({ choice }) => isOn(choice.id) || leaving.has(choice.id)
          )
        : found)
    ]
  }, [
    wholeList,
    text,
    selected,
    staged,
    listed,
    isOn,
    leaving,
    known,
    found,
    role,
    rowFor
  ])
  const pick = picked != null && picked < rows.length ? picked : null
  // The list draws found rows or, with the field empty, those added. When it
  // turns from one to the other it fades in afresh; within one, a row that
  // joins it fades in. A list that has only just drawn fades in nothing.
  const mode = text === '' ? 'added' : 'found'
  const seen = useRef<{ mode: string; ids: ReadonlySet<string> } | null>(null)
  // Read through a ref, so `fresh`, and with it `renderItem`, keeps its
  // identity when the seen rows are replaced after each settled render. A
  // row's memo ignores `fresh`; it matters only as a cell mounts, and the
  // cell reads it in the same render this assignment is made in.
  const before = useRef<ReadonlySet<string> | null>(null)
  before.current = seen.current?.mode === mode ? seen.current.ids : null
  const fresh = useCallback((id: string): boolean => {
    const ids = before.current
    return ids != null && !ids.has(id)
  }, [])
  useEffect(() => {
    // Only a drawn answer counts as seen: rows kept from the last answer
    // while the next is pending do not make the next one's rows fresh. A
    // list that has just turned is seen as it first draws, so the rows of
    // its first answer fade in.
    if (settled || seen.current?.mode !== mode)
      seen.current = { mode, ids: new Set(rows.map(row => row.choice.id)) }
  })
  // One list for both: when it turns, its contents are swapped and it fades
  // in on the UI thread, so the rows in both keep their cells.
  const listShown = useSharedValue(1)
  const listMode = useRef(mode)
  useLayoutEffect(() => {
    if (listMode.current === mode) return
    listMode.current = mode
    listShown.value = 0
    listShown.value = motion.timing(1)
  }, [mode, listShown, motion])
  const listFade = useAnimatedStyle(() => ({ opacity: listShown.value }))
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
    setAnswer(undefined)
    setPicked(null)
    input.current?.focus()
  }
  // The rows' handlers, the same on every render, reach the latest state.
  const latest = useRef({ choose, stage, leave })
  latest.current = { choose, stage, leave }
  const onChoose = useCallback((row: Row): void => {
    latest.current.choose(row)
  }, [])
  const onRemove = useCallback((row: Row): void => {
    latest.current.stage(row.choice, false)
    latest.current.leave(row.choice.id)
  }, [])
  const renderItem = useCallback(
    (info: ListRenderItemInfo<Row>): React.ReactElement => {
      const row = info.item
      const id = row.choice.id
      // Only a row the empty field lists for being added fades out when its
      // X is pressed; one a search or the pool route lists stays, ready to
      // add again.
      const going =
        mode === 'added' &&
        (wholeList || !listed.has(id)) &&
        leaving.has(id) &&
        !isOn(id)
      const on = isOn(id) || going
      return (
        <PoolListRow
          row={row}
          motion={motion}
          fresh={fresh(id)}
          going={going}
          selected={info.index === pick}
          disabled={busy || going}
          on={on}
          removable={onList.get(id) ?? (removable || !added.has(id))}
          onChoose={onChoose}
          onRemove={onRemove}
        />
      )
    },
    [
      mode,
      wholeList,
      onList,
      listed,
      leaving,
      isOn,
      motion,
      fresh,
      pick,
      busy,
      removable,
      added,
      onChoose,
      onRemove
    ]
  )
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
  /** Creates who was entered, or shows those of that name to choose from. */
  const create = (
    player: NewLeaguePlayer,
    operationId: string,
    choice?: PlayerMatchChoice
  ): void => {
    act(async () => {
      if (choice != null)
        setHeld(now => (now == null ? now : { ...now, choice }))
      try {
        await onCreate?.(player, operationId, choice)
      } catch (e) {
        const matches = playerMatchesOf(e)
        if (matches != null) {
          setHeld({ name: player, operationId, matches })
          return
        }
        // Every match is open to choose again.
        setHeld(now => (now == null ? now : { ...now, choice: undefined }))
        throw e
      }
      setCreating(null)
      setCreatedCount(count => count + 1)
      // On a caller's list they stand in it, with nothing typed.
      if (source != null) setQuery('')
    })
  }
  const closeCreate = (): void => {
    setCreating(null)
    setError('')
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
        // A search begun afresh draws no earlier search's rows.
        if (next.trim() === '') setAnswer(undefined)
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
            setHeld(null)
            setCreating({ operationId: randomUuid(), name: namesTyped(query) })
          }}
        />
      </View>
    ) : (
      field
    )
  )
  const heading =
    title ??
    (role === 'team'
      ? 'Add teams'
      : role === 'assessor'
        ? 'Add assessors'
        : 'Add players')
  // What a caller's list says in place of its rows.
  const words =
    source == null || rows.length > 0 || error !== ''
      ? undefined
      : itemsFor == null
        ? 'Loading players…'
        : !settled
          ? undefined
          : text === ''
            ? source.nobody
            : 'Nothing matches.'
  const shownWords = useLastDefined(words)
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
          <UmpireHeading>{heading}</UmpireHeading>
          {subtitle != null && (
            <InPlaceFade id={subtitle}>
              <Text style={s.hint}>{subtitle === '' ? ' ' : subtitle}</Text>
            </InPlaceFade>
          )}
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
      <Expanding
        testID="pool-search-error"
        gap={theme.rem(0.45)}
        open={error !== ''}
      >
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <Expanding
        testID="pool-search-retry"
        gap={theme.rem(0.45)}
        open={source != null && error !== '' && !settled}
      >
        <Button
          kind="text"
          label="Retry"
          onPress={() => {
            setCreatedCount(count => count + 1)
          }}
        />
      </Expanding>
      <Expanding
        testID="pool-search-words"
        gap={theme.rem(0.45)}
        open={words != null}
      >
        <Text style={s.hint}>{shownWords}</Text>
      </Expanding>
      <Animated.View style={[{ flex: 1 }, listFade]}>
        <Animated.FlatList
          ref={list}
          testID="pool-search-list"
          data={rows}
          keyExtractor={keyOf}
          // The rows below one that comes or goes move to their places.
          itemLayoutAnimation={motion.layout}
          // A list that has just drawn fades in as one.
          skipEnteringExitingAnimations
          // React Native's own FlatList default, which Reanimated's raises.
          scrollEventThrottle={50}
          initialNumToRender={12}
          windowSize={5}
          ItemSeparatorComponent={ROW_GAP}
          // React Native Web dismisses on every scroll, the list's own
          // scroll to the arrow-key choice included, which blurred the field
          // and left the arrow keys with nowhere to go. A drag still
          // dismisses there through onScrollBeginDrag.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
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
          renderItem={renderItem}
          onEndReached={source == null ? undefined : readOn}
          ListFooterComponent={
            <>
              {next != null && (source == null || error !== '') && (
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
          // A fresh form for each creation, kept through its retries.
          key={shownCreating.operationId}
          kind="create"
          visible={creating != null}
          name={shownCreating.name}
          saveLabel={createLabel}
          busy={busy}
          error={error}
          onClose={closeCreate}
          onCreate={player => {
            create(player, shownCreating.operationId)
          }}
          review={
            held == null ? undefined : (
              <PlayerMatchReview
                held={held}
                busy={busy}
                error={error}
                errorTestID="pool-player-matches-error"
                onChoose={choice => {
                  create(held.name, held.operationId, choice)
                }}
                onFind={() => {
                  closeCreate()
                  setQuery(
                    `${held.name.firstName} ${held.name.lastName}`.trim()
                  )
                }}
                onCancel={closeCreate}
              />
            )
          }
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
            <Expanding
              testID="assessment-dialog-error"
              open={error !== ''}
              gap={theme.rem(1)}
            >
              <Text accessibilityRole="alert" style={s.error}>
                {error}
              </Text>
            </Expanding>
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

/** A row's cell key: the person or team it is. */
const keyOf = (row: Row): string => row.choice.id

/** The space between the list's cards; the list ends at its last card. */
const ROW_GAP = listGap(theme => theme.spaceSmRem)
