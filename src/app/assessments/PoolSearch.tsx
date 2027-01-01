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

import type { Page, TeamStationClient } from '../../common/api'
import type { PoolCandidate } from '../../common/assessmentEnrollment'
import type { DraftTeamCandidate } from '../../common/leagueDrafts'
import {
  SEARCH_TEXT_MAX,
  type SearchPersonResult,
  type SearchResult
} from '../../common/search/types'
import type { SearchSocketStatus } from '../../common/searchSocket'
import { secureUuid } from '../../common/secureRandom'
import { Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { listGap } from '../components/listGap'
import { useModalMayOpen } from '../components/modalPresence'
import { PagedListEmpty, PagedListEnd } from '../components/PagedListEnd'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { RoundIconButton } from '../components/RoundIconButton'
import { SaveAction } from '../components/SaveAction'
import { useSceneShown } from '../components/sceneShown'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { SearchResultRow } from '../components/SearchResultRow'
import { StateCrossFade } from '../components/StateCrossFade'
import {
  EXIT_MS,
  type StateMotion,
  useLastDefined,
  usePresence,
  useStateMotion
} from '../components/stateMotion'
import { useSearchSocket } from '../hooks/searchSocketFactory'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { usePagedList } from '../hooks/usePagedList'
import { useReadSignal } from '../hooks/useReadSignal'
import { CANDIDATE_DEBOUNCE_MS } from '../hooks/useRosterCandidates'
import { dismissKeyboard } from '../screens/SearchDock'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { useUnsavedWarning } from '../umpires/UmpireSelector'
import { PlayerMatchReview } from './PlayerMatchReview'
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

/** Somebody a caller's own list answers. */
export interface PoolPerson extends PoolChoice {
  /** Already added: their switch is on. */
  added: boolean
  /** Whether that switch may be turned off. */
  removable: boolean
}

/** A list its caller reads, in place of the league's own search. */
export interface PoolList {
  /**
   * A page of those `text` finds, or with no text of everybody added: the
   * first with `after` null, else the one its `nextCursor` names.
   */
  read: (
    text: string,
    after: string | null,
    signal: AbortSignal
  ) => Promise<{ items: PoolPerson[]; nextCursor: string | null }>
  /** What it says when nobody is added. */
  nobody: string
}

/** One of the players a create finds of the name entered. */
export interface PoolMatch {
  userId: string
  name: string
  registrationVersion: number
  sources?: string[]
  enrolled: boolean
}

/** Whom a create means, once its matches have been shown. */
export type PoolMatchChoice =
  | { matchUserId: string; registrationVersion: number }
  | { createDistinct: true }

/** What a create of a `list` answers: the player, or whom it may mean. */
export type PoolCreated = { person: PoolPerson } | { matches: PoolMatch[] }

interface Props {
  client: TeamStationClient
  /** Whose people or teams are searched; a `list` searches for itself. */
  leagueId?: string
  seasonId?: string
  role: Role
  /** Those already added, listed with their red X; a `list` reads its own. */
  selected?: readonly PoolChoice[]
  /** Reads the rows here, for the whole list and for each search. */
  list?: PoolList
  /** The heading, else what `role` adds. */
  title?: string
  /** A line under the heading. */
  subtitle?: string
  /** What the create dialog's button says. */
  createLabel?: string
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
  /** Holds the shell's moves until the check given it accepts. */
  onBeforeLeave?: (check: () => Promise<boolean>) => () => void
  /** Applies the adds and removals staged here. */
  onDone: (changes: PoolChanges) => Promise<void>
  /** What to confirm before these removals, or null for nothing. */
  confirmRemoval?: (removed: PoolChoice[]) => Promise<RemovalWarning | null>
  /**
   * Creates a player. With a `list` it answers the player, who is drawn first,
   * or the matches to choose among, and is then called with the choice.
   */
  onCreate?: (
    name: NewLeaguePlayer,
    operationId: string,
    choice?: PoolMatchChoice
  ) => Promise<PoolCreated> | Promise<void>
}

/** What a `list` has drawn last, kept until the next answer lands. */
interface Drawn {
  /** Whether it is a search's, or everybody added. */
  search: boolean
  people: readonly PoolPerson[]
  state: 'players' | 'loading' | 'failed' | 'nobody' | 'no match'
}

const NOBODY: readonly PoolChoice[] = []
/** Nothing found: one array, so that what is made of it is not made again. */
const NONE_FOUND: Row[] = []
const personId = (person: PoolPerson): string => person.id

/** A typed name in the form's two parts: its last word is the last name. */
function typedName(text: string): { firstName: string; lastName: string } {
  const words = text.split(/\s+/)
  const lastName = words.pop() ?? ''
  return { firstName: words.join(' '), lastName }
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
 *
 * With a `list` its caller reads the rows (a season's players): everybody
 * added is read a page at a time, a search asks the same reader and opens no
 * socket, and its loading, failed and empty states stand in the list's place.
 */
export function PoolSearch({
  client,
  leagueId,
  seasonId,
  role,
  selected = NOBODY,
  list: own,
  title: heading,
  subtitle,
  createLabel,
  removable = true,
  details,
  onBack,
  onBeforeLeave,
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
  // The text `items` answer, null until the first page lands.
  const [itemsFor, setItemsFor] = useState<string | null>(null)
  const [next, setNext] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState<{
    /** Kept from the first press until the dialog closes. */
    operationId: string
    /** What was typed in the search, which a `list` takes as the name. */
    name?: { firstName: string; lastName: string }
  } | null>(null)
  // The players of the name entered, to choose among, kept as it closes.
  const [review, setReview] = useState<{
    player: NewLeaguePlayer
    matches: PoolMatch[]
  } | null>(null)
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
  // A caller's own list: whoever it has answered, as they were read, and of
  // them those made here.
  const people = useRef(new Map<string, PoolPerson>())
  const created = useRef(new Set<string>())
  const working = useRef(false)
  const generation = useRef(0)
  const text = query.trim().slice(0, SEARCH_TEXT_MAX)
  // Teams come from the pool route, so their page opens no socket. Undefined
  // while it is being made: nothing is asked yet.
  const peopleSocket = useSearchSocket(client, role !== 'team' && own == null)
  const viaHttp = own == null && peopleSocket === null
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
  const asking = `${createdCount} ${text}`
  const paused = useDebouncedValue(asking, CANDIDATE_DEBOUNCE_MS)
  const pausedText = paused.slice(paused.indexOf(' ') + 1)
  useEffect(() => {
    if (peopleSocket == null || text === '' || text !== pausedText) return
    const seq = peopleSocket.search({
      text,
      location: null,
      mode: 'people',
      forLeague: leagueId!,
      leagueRole: role === 'assessor' ? 'assessor' : 'player'
    })
    asked.current = { seq, text }
    setError('')
  }, [peopleSocket, text, pausedText, leagueId, role, createdCount])
  const fetchPage = useCallback(
    async (
      after?: string
    ): Promise<{ items: Candidate[]; nextCursor: string | null }> => {
      const params = new URLSearchParams({ q: text, limit: '50' })
      if (after != null) params.set('after', after)
      if (role === 'team')
        return await client.drafts.teams(leagueId!, seasonId!, params)
      return await client.assessments.search(leagueId!, role, params)
    },
    [client, leagueId, seasonId, text, role]
  )
  useEffect(() => {
    if (!viaHttp) return
    const id = ++generation.current
    // The last page stays drawn until this one lands, so the rows that are
    // in both stay mounted; only its cursor, which this text cannot use, goes.
    setNext(null)
    setError('')
    const timer = setTimeout(
      () => {
        fetchPage()
          .then(page => {
            if (id === generation.current) {
              setItems(page.items)
              setNext(page.nextCursor)
              setItemsFor(text)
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
  const hasOwn = own != null
  // Everybody added stays read while a search is asked beside it, so
  // clearing the field draws them at once.
  const everybodySignal = useReadSignal('everybody')
  const foundSignal = useReadSignal(pausedText)
  const readOwn = async (
    asked: string,
    cursor: string | null,
    signal: AbortSignal
  ): Promise<Page<PoolPerson>> => {
    const page = await own!.read(asked, cursor, signal)
    for (const person of page.items) people.current.set(person.id, person)
    return { ...page, prevCursor: null, anchorId: null, counts: null }
  }
  const everybody = usePagedList<PoolPerson>({
    listKey: 'everybody',
    keyOf: personId,
    auto: hasOwn,
    read: async cursor => await readOwn('', cursor, everybodySignal())
  })
  const ownFound = usePagedList<PoolPerson>({
    // Whoever is made here is found by the next search of the same text. The
    // count waits with the text: making them clears the field, and the text
    // that was in it is not asked again. Without a `list` nothing is read
    // here, so its key stays, and a pause in typing draws nothing again.
    listKey: hasOwn ? paused : '',
    keyOf: personId,
    auto: hasOwn && pausedText !== '',
    read: async cursor => await readOwn(pausedText, cursor, foundSignal())
  })
  const selectedIds = useMemo(
    () => new Set(selected.map(choice => choice.id)),
    [selected]
  )
  const isAdded = useCallback(
    (id: string): boolean =>
      people.current.get(id)?.added ?? selectedIds.has(id),
    [selectedIds]
  )
  const isOn = useCallback(
    (id: string): boolean => staged.get(id)?.on ?? isAdded(id),
    [staged, isAdded]
  )
  const stage = (choice: PoolChoice, on: boolean): void => {
    setStaged(old => new Map(old).set(choice.id, { choice, on }))
  }
  const changed = [...staged.values()].some(
    ({ choice, on }) => on !== isAdded(choice.id)
  )
  useUnsavedWarning(changed)
  // Leaving with changes not saved is asked about first; Cancel says what it
  // does, and is not.
  const [leaveAsked, setLeaveAsked] = useState(false)
  // One more with each answer: a Save can end before the question it answers
  // is drawn, and then nothing else here changes.
  const [answers, setAnswers] = useState(0)
  // Every other dialog goes first, this screen's or its caller's: iOS drops a
  // modal presented over another, or while one is going. Open, the question
  // stays so: it is counted itself.
  const mayOpen = useModalMayOpen()
  const clearToAsk = !usePresence(warning != null || creating != null)
  const [questionOpen, setQuestionOpen] = useState(false)
  useEffect(() => {
    if (!leaveAsked) setQuestionOpen(false)
    else if (clearToAsk && mayOpen) setQuestionOpen(true)
  }, [leaveAsked, clearToAsk, mayOpen])
  const askingShown = usePresence(leaveAsked && questionOpen)
  const question = useRef<
    | {
        answer: Promise<boolean>
        settle: (accepted: boolean) => void
        leave?: boolean
      }
    | undefined
  >(undefined)
  // Going, by an answer, Cancel or a Save: nothing more is asked.
  const gone = useRef(false)
  const askNow = useRef({ changed, leaveField: (): void => undefined })
  const beforeLeave = useCallback(async (): Promise<boolean> => {
    // Browser Back again under the question: the first press has it.
    if (question.current != null) return false
    if (gone.current || !askNow.current.changed) return true
    let settle: (accepted: boolean) => void = () => undefined
    const answer = new Promise<boolean>(resolve => {
      settle = resolve
    })
    question.current = { answer, settle }
    askNow.current.leaveField()
    setWarning(null)
    setCreating(null)
    setLeaveAsked(true)
    return await answer
  }, [])
  const answerLeave = (leave: boolean): void => {
    // The first choice stands.
    if (question.current != null) question.current.leave ??= leave
    setLeaveAsked(false)
    setAnswers(count => count + 1)
  }
  // Answered once the dialog has gone, so no screen moves under it and the
  // next dialog has room.
  useEffect(() => {
    const asked = question.current
    if (leaveAsked || askingShown || !mayOpen || asked?.leave == null) return
    question.current = undefined
    gone.current = asked.leave
    asked.settle(asked.leave)
  }, [leaveAsked, askingShown, mayOpen, answers])
  useEffect(
    () => () => {
      question.current?.settle(false)
    },
    []
  )
  // Only while on show: kept beneath another screen, it gates no move made
  // there. A Save under way keeps it, as its answer can come before the end.
  const onShow = useSceneShown()
  const holdsLeave = onShow && (changed || busy)
  useEffect(() => {
    if (!holdsLeave) return
    gone.current = false
    return onBeforeLeave?.(beforeLeave)
  }, [holdsLeave, staged, onBeforeLeave, beforeLeave])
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
  // What the caller's own list draws: everybody added, or what a search found.
  // While a search is asked, what stood before it stays.
  const ownList = text === '' ? everybody : ownFound
  const ownAnswered = text === '' || paused === asking
  const ownState = ((): Drawn['state'] => {
    if (!ownAnswered || ownList.loading) return 'loading'
    if (ownList.rows.length > 0) return 'players'
    if (ownList.error != null || ownList.failed) return 'failed'
    return text === '' ? 'nobody' : 'no match'
  })()
  const drawnBefore = useRef<Drawn>({
    search: false,
    people: [],
    state: 'loading'
  })
  const waits =
    text !== '' &&
    ownState === 'loading' &&
    drawnBefore.current.state !== 'loading' &&
    drawnBefore.current.state !== 'failed'
  const ownDrawn: Drawn = waits
    ? drawnBefore.current
    : { search: text !== '', people: ownList.rows, state: ownState }
  drawnBefore.current = ownDrawn
  const answered = answer?.text === text
  // What is listed goes by whether anything is typed, not by each letter,
  // and a caller's own list by its answers alone.
  const cleared = hasOwn || text === ''
  // The last answer stays drawn until the next one lands, as on the Search
  // screen: a row in both stays mounted and redraws in place, and only one
  // new to the list fades in. With the field empty the engine finds nobody.
  const found = useMemo(
    () =>
      viaHttp
        ? items.map(item =>
            rowFor(item, role, () => rowOfCandidate(item, role))
          )
        : cleared || answer == null
          ? NONE_FOUND
          : answer.results.flatMap(result =>
              result.kind === 'person'
                ? [rowFor(result, null, () => rowOfResult(result))]
                : []
            ),
    [viaHttp, items, role, cleared, answer, rowFor]
  )
  // Whether the list draws the answer to the text in the field.
  const settled =
    own != null
      ? !waits && ownState !== 'loading'
      : viaHttp
        ? itemsFor === text
        : text === '' || answered
  const { search: ownSearch, people: ownPeople } = ownDrawn
  const listed = useMemo(
    () =>
      new Set(
        !hasOwn
          ? found.map(row => row.choice.id)
          : ownSearch
            ? ownPeople.map(personId)
            : []
      ),
    [hasOwn, found, ownSearch, ownPeople]
  )
  // With the field empty, those added, already or here, come first, drawn
  // with what they were found with or what `details` read for them.
  const rows = useMemo(() => {
    if (hasOwn) {
      const rowOf = (person: PoolChoice): Row =>
        rowFor(person, role, () => rowOfCandidate(candidateOf(person), role))
      if (ownSearch) return ownPeople.map(rowOf)
      const stays = (id: string): boolean => isOn(id) || leaving.has(id)
      // Whoever was added or made here stands first, the latest at the top.
      const first = [...staged.values()]
        .map(change => change.choice)
        .filter(
          ({ id }) => stays(id) && (created.current.has(id) || !isAdded(id))
        )
        .reverse()
      const above = new Set(first.map(choice => choice.id))
      return [
        ...first,
        ...ownPeople.filter(({ id }) => stays(id) && !above.has(id))
      ].map(rowOf)
    }
    const kept = new Map<string, PoolChoice>()
    if (cleared)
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
      ...found
    ]
  }, [
    hasOwn,
    ownSearch,
    ownPeople,
    isAdded,
    cleared,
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
  const mode = (hasOwn ? !ownSearch : text === '') ? 'added' : 'found'
  const seen = useRef<{ mode: string; ids: ReadonlySet<string> } | null>(null)
  // Read through a ref, so `fresh`, and with it `renderItem`, keeps its
  // identity when the seen rows are replaced after each settled render. A
  // row's memo ignores `fresh`; it matters only as a cell mounts. A cell
  // mounted by the render that brings its row reads the rows from before it;
  // one the list mounts later, as it scrolls, reads that row among the seen.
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
    if (settled || seen.current?.mode !== mode) {
      const ids = new Set(rows.map(row => row.choice.id))
      seen.current = { mode, ids }
      before.current = ids
    }
  })
  // Everybody read is switched off: nobody is left once there is no more to
  // read, and until then the next page is read, with no list to ask for it.
  const emptied = rows.length === 0 && ownDrawn.state === 'players'
  const emptiedState = everybody.ends.end
    ? 'nobody'
    : everybody.failed
      ? 'failed'
      : 'loading'
  const state =
    rows.length > 0 ? 'players' : emptied ? emptiedState : ownDrawn.state
  const readsOn =
    emptied && emptiedState === 'loading' && !everybody.loadingMore
  const { loadMore: readEverybodyOn } = everybody
  useEffect(() => {
    if (readsOn) readEverybodyOn().catch(() => undefined)
  }, [readsOn, readEverybodyOn])
  // One list for both: when it turns, its contents are swapped and it fades
  // in on the UI thread, so the rows in both keep their cells. Where the
  // caller's own list gives way to words, or they to it, their cross-fade
  // moves it, and it does not blink out first.
  const listShown = useSharedValue(1)
  const hasList = !hasOwn || state === 'players'
  const listWas = useRef({ mode, hasList })
  useLayoutEffect(() => {
    const was = listWas.current
    listWas.current = { mode, hasList }
    if (was.mode === mode || !was.hasList || !hasList) return
    listShown.value = 0
    listShown.value = motion.timing(1)
  }, [mode, hasList, listShown, motion])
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
        mode === 'added' && !listed.has(id) && leaving.has(id) && !isOn(id)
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
          removable={
            !isAdded(id) || (people.current.get(id)?.removable ?? removable)
          }
          onChoose={onChoose}
          onRemove={onRemove}
        />
      )
    },
    [
      mode,
      listed,
      leaving,
      isOn,
      motion,
      fresh,
      pick,
      busy,
      removable,
      isAdded,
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
  /**
   * Puts Android's keyboard away before a dialog opens. A field left with the
   * cursor has its keyboard back as the dialog closes, before the dock can
   * follow it there, and is then behind it. An iPhone's rises with it, ready
   * for the next name.
   */
  const leaveField = (): void => {
    if (Platform.OS === 'android') dismissKeyboard()
  }
  askNow.current = { changed, leaveField }
  const goBack = (): void => {
    gone.current = true
    onBack()
  }
  const apply = async (changes: PoolChanges): Promise<void> => {
    await onDone(changes)
    const asked = question.current
    if (asked != null) {
      // Saved while it asked: nothing is left to ask, and the move it held is
      // let go before this one. Left already, there is none to make.
      answerLeave(false)
      await asked.answer
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    if (!gone.current) goBack()
  }
  const save = (): void => {
    act(async () => {
      // Only a Leave from now on stops it: an earlier one may have led back here.
      gone.current = false
      const changes: PoolChanges = { added: [], removed: [], confirmed: [] }
      for (const { choice, on } of staged.values())
        if (on !== isAdded(choice.id))
          (on ? changes.added : changes.removed).push({
            id: choice.id,
            name: choice.name
          })
      const warn =
        changes.removed.length === 0 || confirmRemoval == null
          ? null
          : await confirmRemoval(changes.removed)
      // A Back asked while that was read: its answer comes first, and Leave
      // writes nothing.
      await question.current?.answer
      if (gone.current) return
      if (warn != null) {
        leaveField()
        setWarning({ warning: warn, changes })
      } else await apply(changes)
    })
  }
  const create = (player: NewLeaguePlayer, choice?: PoolMatchChoice): void => {
    const { operationId } = creating ?? shownCreating!
    act(async () => {
      const answer = await onCreate!(player, operationId, choice)
      if (answer != null && 'matches' in answer) {
        setReview({ player, matches: answer.matches })
        return
      }
      if (answer != null) {
        const { person } = answer
        people.current.set(person.id, person)
        created.current.add(person.id)
        setStaged(old => {
          const next = new Map(old)
          next.delete(person.id)
          return next.set(person.id, { choice: person, on: true })
        })
        setQuery('')
        setPicked(null)
      }
      setCreating(null)
      setCreatedCount(count => count + 1)
    })
  }
  const closeCreate = (): void => {
    setCreating(null)
    setError('')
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
            let operationId: string
            try {
              operationId = secureUuid()
            } catch (e: unknown) {
              fail(e)
              return
            }
            setReview(null)
            leaveField()
            setCreating({
              operationId,
              ...(own != null && text !== '' && { name: typedName(text) })
            })
          }}
        />
      </View>
    ) : (
      field
    )
  )
  const title =
    heading ??
    (role === 'team'
      ? 'Add teams'
      : role === 'assessor'
        ? 'Add assessors'
        : 'Add players')
  const offline = peopleSocket != null && status === 'offline'
  // Whoever was added here stands over a first page that could not be read,
  // whose Retry is then the list's foot.
  const ownEnd =
    ownList.rows.length === 0 && ownList.error != null
      ? {
          ...ownList,
          failed: true,
          failedWay: 'next' as const,
          retry: ownList.refresh
        }
      : ownList
  const ownStates = (
    <PagedListEmpty
      list={{
        loading: state === 'loading',
        empty: state !== 'failed',
        error: state === 'failed' ? (ownList.error ?? true) : undefined,
        refresh: emptied ? everybody.retry : ownList.refresh
      }}
      loadingWords={<Text style={s.hint}>Loading players…</Text>}
      failure="The players could not load."
      none={
        <Text style={s.hint}>
          {state === 'no match' ? 'Nothing matches.' : own?.nobody}
        </Text>
      }
    />
  )
  const drawnRows = (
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
        onEndReached={
          own == null
            ? undefined
            : () => {
                // The list reports its end again as the foot changes height,
                // so a page that failed waits for its Retry.
                if (settled && !ownList.failed)
                  ownList.loadMore().catch(() => undefined)
              }
        }
        onEndReachedThreshold={1}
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
            {hasOwn && <PagedListEnd list={ownEnd} />}
            {search.clearance}
          </>
        }
      />
    </Animated.View>
  )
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
          onPress={goBack}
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
      {own == null ? (
        drawnRows
      ) : (
        <StateCrossFade fill id={state} layerTestID={id => 'pool-list-' + id}>
          {state === 'players' ? drawnRows : ownStates}
        </StateCrossFade>
      )}
      {search.dock}
      {shownCreating != null && onCreate != null && (
        <PlayerRegistrationDialog
          // A fresh form for each creation, kept through its retries.
          key={shownCreating.operationId}
          kind="create"
          visible={creating != null}
          busy={busy}
          error={error}
          onClose={closeCreate}
          name={shownCreating.name}
          label={createLabel}
          onCreate={create}
          review={
            review == null ? undefined : (
              <PlayerMatchReview
                heading="Choose the player to add"
                matches={review.matches}
                birthDate={review.player.birthDate}
                disabled={match => busy || match.enrolled}
                onChoose={match => {
                  create(review.player, {
                    matchUserId: match.userId,
                    registrationVersion: match.registrationVersion
                  })
                }}
                onFind={() => {
                  closeCreate()
                  const { firstName, lastName } = review.player
                  setQuery(`${firstName} ${lastName}`.trim())
                  setPicked(null)
                }}
                findDisabled={busy}
                onCreate={() => {
                  create(review.player, { createDistinct: true })
                }}
                createDisabled={busy}
                error={error}
                errorTestID="pool-match-error"
                onCancel={closeCreate}
                cancelDisabled={busy}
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
      <PickerDialog
        visible={leaveAsked && questionOpen}
        onClose={() => {
          answerLeave(false)
        }}
      >
        <DialogStack>
          <UmpireHeading>Leave without saving?</UmpireHeading>
          <Text style={s.text}>Your changes on this screen are not saved.</Text>
          <Button
            label="Leave"
            color={theme.dangerColor}
            onPress={() => {
              answerLeave(true)
            }}
          />
          <CancelAction
            destructivePrimary
            label="Keep editing"
            onPress={() => {
              answerLeave(false)
            }}
          />
        </DialogStack>
      </PickerDialog>
    </View>
  )
}

/** A row's cell key: the person or team it is. */
const keyOf = (row: Row): string => row.choice.id

/** The space between the list's cards; the list ends at its last card. */
const ROW_GAP = listGap(theme => theme.spaceSmRem)
