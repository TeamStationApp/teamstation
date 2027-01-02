import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, ScrollView, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type {
  EnrollmentDecision,
  EnrollmentReview,
  RegistrationRow
} from '../../common/assessmentEnrollment'
import { HttpError } from '../../common/errors'
import {
  asAssessmentList,
  assessmentsPath
} from '../../common/leagueAssessmentClient'
import type {
  AssessmentDetail,
  AssessmentList,
  AssessmentResults,
  AssessmentState,
  ResultQuery
} from '../../common/leagueAssessments'
import type { SeasonRef } from '../../common/seasons'
import { secureUuid } from '../../common/secureRandom'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  TextWidthButton
} from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { useSceneShown } from '../components/sceneShown'
import { StateCrossFade } from '../components/StateCrossFade'
import { useHeld, usePresence, useStateMotion } from '../components/stateMotion'
import { TextField } from '../components/TextField'
import { useRunPage } from '../screens/runPages'
import { searchFieldOnTop } from '../screens/SearchFieldDock'
import { SeasonPoolPicker } from '../screens/SeasonPoolPicker'
import { StoredFirst } from '../sync/storedFirst'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentPeople, NAMES_ALONE_MS } from './AssessmentPeople'
import { AssessmentResultsView } from './AssessmentResultsView'
import type { EntryCell } from './entryQueue'
import { PlayerMatchReview } from './PlayerMatchReview'
import {
  type PlayerDetails,
  PlayerRegistrationDialog
} from './PlayerRegistrationDialog'
import {
  type PoolChoice,
  type PoolDetail,
  PoolSearch,
  type RemovalWarning
} from './PoolSearch'
import { RubricEditor } from './RubricEditor'
import { shareAssessmentCsv } from './shareAssessmentCsv'

export type AssessmentPage =
  | 'overview'
  | 'entry'
  | 'results'
  | 'rubric'
  | 'players'
  | 'assessors'
  | 'playersAdd'
  | 'assessorsAdd'
  | 'playersSeason'

/**
 * The most removed players one results read asks about: well under the
 * server's cap, and a request line far below the header size limit.
 */
const RESULT_PLAYERS_CHUNK = 100

/** A player opened from the Players screen, with their league registration. */
interface PlayerEdit {
  id: string
  name: string
  number: number | null
  birthDate: string | null
  version: number
  /** The date this administrator chose, over another's newer one. */
  pendingDate?: string | null
  /**
   * The registration could not be read: the player's account is closed or
   * disabled while they stay enrolled. Their number and removal still work;
   * the birth date is neither shown nor saved.
   */
  registrationUnavailable?: boolean
}

/** For a list drawn with names alone, as a viewer's on an Add page's link. */
const NO_DETAILS: ReadonlyMap<string, PoolDetail> = new Map()

/** Each person's picture and affiliation line, by who they are. */
function poolDetails(
  people: Array<{
    userId: string
    avatarUrl: string | null
    associations: string
  }>
): ReadonlyMap<string, PoolDetail> {
  return new Map(
    people.map(p => [
      p.userId,
      { avatarUrl: p.avatarUrl, associations: p.associations }
    ])
  )
}

/** What `work` answers within `ms`, or undefined while it still runs then. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<undefined>(resolve => {
    timer = setTimeout(() => {
      resolve(undefined)
    }, ms)
  })
  try {
    return await Promise.race([work, limit])
  } finally {
    clearTimeout(timer)
  }
}

/** What the numbering row says once it has numbered `count` players. */
export function numberedMessage(count: number): string {
  return count === 0
    ? 'All players already have numbers.'
    : 'Numbered ' + count + (count === 1 ? ' player' : ' players')
}

interface Props {
  client: TeamStationClient
  leagueId: string
  /** The season whose assessments are listed, with no `recordId`. */
  seasonId?: string
  recordId?: string
  page: AssessmentPage
  userId: string
  /** The season of the assessment, once it is read. */
  onSeason?: (seasonId: string) => void
  onOpen: (id: string, page: AssessmentPage) => void
  onBack: () => void
  /** Holds the shell's moves until the check given it accepts. */
  onBeforeLeave?: (check: () => Promise<boolean>) => () => void
}
export function LeagueAssessmentsScreen({
  client,
  leagueId,
  seasonId,
  recordId,
  page,
  userId,
  onSeason,
  onOpen,
  onBack,
  onBeforeLeave
}: Props): React.ReactElement {
  const api = client.assessments
  useRunPage()
  const s = useUmpireStyles()
  const theme = useTheme()
  const shown = useSceneShown()
  const [list, setList] = useState<AssessmentList | null>(null)
  const [data, setData] = useState<AssessmentResults | null>(null)
  const [detail, setDetail] = useState<AssessmentDetail | null>(null)
  const info =
    page === 'entry' || page === 'results' ? data?.assessment : detail
  const [create, setCreate] = useState<{
    id: string
    name: string
    copyFrom?: string
    season: SeasonRef
  } | null>(null)
  const [remove, setRemove] = useState<{
    kind: 'players' | 'assessors'
    id: string
    name: string
    /** A player with saved ratings or notes: removing them deletes those. */
    warning?: RemovalWarning | null
  } | null>(null)
  const [rename, setRename] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [starting, setStarting] = useState(false)
  const [player, setPlayer] = useState<PlayerEdit | null>(null)
  const [numbered, setNumbered] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  const [matchChoice, setMatchChoice] = useState<{
    rows: RegistrationRow[]
    review: EnrollmentReview
  } | null>(null)
  // What appears, leaves or moves on the overview fades and slides into
  // place, and each dialog stays drawn while it scales away, showing what it
  // showed (`ui-state-animation`).
  const motion = useStateMotion()
  const shownMatch = useHeld(matchChoice)
  const shownCreate = useHeld(create)
  const shownPlayer = useHeld(player)
  const shownRename = useHeld(rename)
  const shownRemove = useHeld(remove)
  const startShown = usePresence(starting)
  const closeShown = usePresence(closing)
  /**
   * A dialog's error line: it grows in and collapses, and the centred dialog
   * and the buttons under the line move with its height.
   */
  const dialogError = (): React.ReactElement => (
    <Expanding
      testID="assessment-dialog-error"
      open={error !== ''}
      gap={theme.rem(1)}
    >
      <Text accessibilityRole="alert" style={s.error}>
        {error}
      </Text>
    </Expanding>
  )
  const alive = useRef(true)
  const seq = useRef(0)
  // The token of the results drawn, and whose they are.
  const held = useRef<{ id: string; token: string } | null>(null)
  // The Players and Assessors lists draw each person's picture and
  // affiliation line beside their name.
  const [listPeople, setListPeople] = useState<ReadonlyMap<
    string,
    PoolDetail
  > | null>(null)
  /**
   * Who the last read of them asked for; null while none has answered. The
   * first is read beside the assessment, and again only once the assessment
   * lists somebody new, before their row is drawn, unless that read is slow:
   * then the names go first.
   */
  const peopleAsked = useRef<ReadonlySet<string> | null>(null)
  const listRole =
    page === 'players' ? 'player' : page === 'assessors' ? 'assessor' : null
  // Only the page's own poll may be told that nothing changed: after a change
  // made here, and on coming back to the page, the results are read whole.
  const load = useCallback(
    async (poll = false) => {
      const generation = ++seq.current
      const current = (): boolean => alive.current && seq.current === generation
      /** Their pictures and lines, or null when they cannot be read. */
      const readList = async (): Promise<ReadonlyMap<
        string,
        PoolDetail
      > | null> =>
        listRole == null || recordId == null
          ? null
          : await api.people(leagueId, recordId, listRole).then(
              ({ people }) => poolDetails(people),
              () => null
            )
      try {
        if (recordId == null) {
          // What the phone stored of the list paints while the read is out.
          const stored = new StoredFirst()
          stored
            .paint(
              client,
              assessmentsPath(leagueId, { season: seasonId }),
              asAssessmentList,
              value => {
                setList(shown => shown ?? value)
              },
              () => alive.current && seq.current === generation
            )
            .catch(() => undefined)
          const collection = await api
            .list(leagueId, { season: seasonId })
            .finally(() => {
              stored.answered()
            })
          if (alive.current && seq.current === generation) setList(collection)
        } else if (page === 'results' || page === 'entry') {
          const since =
            poll && held.current?.id === recordId ? held.current.token : null
          // Entry draws the reader's own readings alone.
          const results =
            page === 'entry'
              ? await api.myResults(leagueId, recordId)
              : since == null
                ? await api.results(leagueId, recordId)
                : await api.resultsSince(leagueId, recordId, since)
          // Unchanged, what is drawn stays as it is, and nothing draws again.
          if (!current() || results == null) return
          held.current =
            page === 'entry' || results.token == null
              ? null
              : { id: recordId, token: results.token }
          setData(results)
        } else {
          const first =
            listRole != null && peopleAsked.current == null
              ? readList()
              : undefined
          const next = await api.detail(leagueId, recordId)
          if (!current()) return
          const listed = new Set(
            (listRole === 'assessor' ? next.assessors : next.players).map(
              p => p.userId
            )
          )
          const show = (read: ReadonlyMap<string, PoolDetail> | null): void => {
            if (read != null) peopleAsked.current = listed
            // Unread, the rows draw names alone, and the next load asks again.
            setListPeople(was => read ?? was ?? new Map())
          }
          const asked = peopleAsked.current
          if (asked != null && [...listed].some(id => !asked.has(id))) {
            // Whoever joined comes with their picture and line, or, when those
            // are slow, with their name alone: a save never looks lost.
            const read = readList()
            const soon = await within(read, NAMES_ALONE_MS)
            if (!current()) return
            if (soon !== undefined) show(soon)
            else
              read
                .then(slow => {
                  if (current()) show(slow)
                })
                .catch(() => undefined)
          } else
            first
              ?.then(read => {
                if (current()) show(read)
              })
              .catch(() => undefined)
          setDetail(next)
        }
      } catch (e) {
        if (!alive.current || seq.current !== generation) return
        if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
          setList(null)
          setDetail(null)
          held.current = null
          setData(null)
          setCreate(null)
          setRemove(null)
          setRename(null)
          setClosing(false)
          setStarting(false)
          setPlayer(null)
          setMatchChoice(null)
          enrollment.current = null
        }
        throw e
      }
    },
    [client, api, leagueId, seasonId, recordId, page, listRole]
  )
  const readSeason = info?.season.id
  useEffect(() => {
    if (readSeason != null) onSeason?.(readSeason)
    // Told once for each season read, not for each new callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readSeason])
  const writeEntry = useMemo(
    () =>
      recordId == null
        ? undefined
        : async (cell: EntryCell) =>
            await api.entry(
              leagueId,
              recordId,
              cell.playerId,
              cell.ratingId,
              cell.value,
              cell.version,
              userId
            ),
    [api, leagueId, recordId, userId]
  )
  const fail = useCallback((e: unknown): void => {
    if (alive.current)
      setError(
        e instanceof Error ? e.message : 'Could not load the assessment.'
      )
  }, [])
  // On Add players and Add assessors, the added people's pictures and lines
  // are read beside the assessment, not after it: PoolSearch's `details`
  // takes this read, started once with the page.
  const peopleRead = useRef<{
    key: string
    read: Promise<ReadonlyMap<string, PoolDetail>>
  } | null>(null)
  const readPeople = useCallback(async (): Promise<
    ReadonlyMap<string, PoolDetail>
  > => {
    const role = page === 'playersAdd' ? 'player' : 'assessor'
    const key = JSON.stringify([leagueId, recordId, role])
    if (peopleRead.current?.key !== key) {
      const read = api
        .people(leagueId, recordId ?? '', role)
        .then(({ people }): ReadonlyMap<string, PoolDetail> =>
          poolDetails(people)
        )
      peopleRead.current = { key, read }
      // A failed read is not kept: the next ask reads again.
      read.catch(() => {
        if (peopleRead.current?.read === read) peopleRead.current = null
      })
    }
    return await peopleRead.current.read
  }, [api, leagueId, recordId, page])
  useEffect(() => {
    alive.current = true
    if (shown) {
      load().catch(fail)
      if (
        recordId != null &&
        (page === 'playersAdd' || page === 'assessorsAdd')
      )
        readPeople().catch(() => {
          // PoolSearch reads the failure; its rows draw names alone.
        })
    }
    return () => {
      alive.current = false
      seq.current++
    }
  }, [fail, load, shown, recordId, page, readPeople])
  const liveResults =
    shown && page === 'results' && info != null && info.state !== 'closed'
  useEffect(() => {
    if (!liveResults) return
    let refreshing = false
    const refresh = (poll = false): void => {
      if (refreshing || AppState.currentState === 'background') return
      refreshing = true
      load(poll)
        .catch(fail)
        .finally(() => {
          refreshing = false
        })
    }
    const timer = setInterval(() => {
      refresh(true)
    }, 4000)
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') refresh()
    })
    return () => {
      clearInterval(timer)
      subscription.remove()
    }
  }, [fail, liveResults, load])
  const act = (work: () => Promise<void>): void => {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    work()
      .catch(fail)
      .finally(() => {
        saving.current = false
        if (alive.current) setBusy(false)
      })
  }
  // Keep the reviewed operation through a lost response. A retry after several
  // committed chunks starts at the first unacknowledged chunk.
  const enrollment = useRef<{
    signature: string
    offset: number
    manualReview?: EnrollmentReview
    chunk?: { key: string; decisions: EnrollmentDecision[] }
  } | null>(null)
  // Answers the version the last commit left the assessment at, or null
  // when it stopped short (a match to choose, or the screen gone). With
  // `reload` false the caller reloads the assessment itself.
  const enroll = async (
    rows: RegistrationRow[],
    creating: boolean,
    choice?: EnrollmentDecision,
    reload = true
  ): Promise<number | null> => {
    if (recordId == null) return null
    let version: number | null = null
    const signature = JSON.stringify([recordId, creating, rows])
    if (enrollment.current?.signature !== signature)
      enrollment.current = { signature, offset: 0 }
    const operation = enrollment.current
    if (operation.manualReview != null && choice == null) {
      setMatchChoice({ rows, review: operation.manualReview })
      return null
    }
    while (operation.offset < rows.length) {
      if (choice != null && operation.chunk == null)
        operation.chunk = { key: secureUuid(), decisions: [choice] }
      if (operation.chunk == null) {
        const reviewed = await api.preview(
          leagueId,
          recordId,
          rows.slice(operation.offset, operation.offset + 50)
        )
        if (enrollment.current !== operation || !alive.current) return null
        const manual = reviewed.rows[0]
        if (creating && manual.matches.length > 0) {
          operation.manualReview = manual
          setMatchChoice({ rows, review: manual })
          return null
        }
        operation.chunk = {
          key: secureUuid(),
          decisions: reviewed.rows.map((r, index) => ({
            ...rows[operation.offset + index],
            review: r.review,
            action: creating ? 'create' : 'match',
            userId: creating ? undefined : r.candidateId
          }))
        }
      }
      try {
        version = (
          await api.enroll(
            leagueId,
            recordId,
            operation.chunk.key,
            operation.chunk.decisions
          )
        ).version
      } catch (e) {
        if (e instanceof HttpError && e.status >= 400 && e.status < 500) {
          delete operation.chunk
          delete operation.manualReview
          setMatchChoice(null)
        }
        throw e
      }
      operation.offset += operation.chunk.decisions.length
      delete operation.chunk
    }
    if (reload) await load()
    enrollment.current = null
    setMatchChoice(null)
    return version
  }
  const dismissMatch = (): void => {
    if (busy) return
    if (enrollment.current?.chunk == null) enrollment.current = null
    setMatchChoice(null)
  }
  const chooseMatch = (action: 'match' | 'create', userId?: string): void => {
    if (matchChoice == null) return
    act(async () => {
      await enroll(matchChoice.rows, true, {
        ...matchChoice.rows[0],
        review: matchChoice.review.review,
        action,
        userId
      })
    })
  }
  const exportCsv = async (
    query: ResultQuery,
    columns: string[]
  ): Promise<void> => {
    const params = new URLSearchParams({
      format: 'csv-json',
      mine: query.mine == null ? '0' : '1',
      coverage: query.coverage ?? 'all',
      sort: query.sort ?? 'number',
      descending: query.descending === true ? '1' : '0',
      search: query.search ?? ''
    })
    for (const c of columns) params.append('column', c)
    const { csv } = await api.csv(leagueId, recordId!, params)
    await shareAssessmentCsv(csv, info?.name ?? 'Assessment results')
  }
  const dismissClosure = (): void => {
    if (!saving.current) setClosing(false)
  }
  const dismissStart = (): void => {
    if (!saving.current) setStarting(false)
  }
  const state = async (next: AssessmentState): Promise<void> => {
    if (info == null) return
    await api.update(leagueId, info.id, { version: info.version, state: next })
    setClosing(false)
    setStarting(false)
    await load()
  }
  // Those of `removed` with saved ratings or notes leave only once the
  // administrator confirms that these will be deleted with them.
  const ratedRemoval = async (
    assessmentId: string,
    removed: PoolChoice[]
  ): Promise<RemovalWarning | null> => {
    // Only the removed players' rows are read, not the whole pool's, a
    // bounded number of ids to each read so its request line stays short.
    const chunks: string[][] = []
    for (let at = 0; at < removed.length; at += RESULT_PLAYERS_CHUNK)
      chunks.push(removed.slice(at, at + RESULT_PLAYERS_CHUNK).map(p => p.id))
    // A few reads at most, ceil(removed / 100), asked together.
    const reads = await Promise.all(
      chunks.map(async ids => await api.results(leagueId, assessmentId, ids))
    )
    const withEntries = new Set(
      reads
        .flatMap(results => results.players)
        .filter(r =>
          r.observations.some(o => Object.keys(o.versions).length > 0)
        )
        .map(r => r.userId)
    )
    const rated = removed.filter(p => withEntries.has(p.id))
    if (rated.length === 0) return null
    return rated.length === 1
      ? {
          title: 'Remove ' + rated[0].name + '?',
          message:
            'Their ratings and notes on this assessment will be deleted.',
          choices: rated
        }
      : {
          title: 'Remove ' + rated.length + ' rated players?',
          message:
            'The ratings and notes of ' +
            rated
              .slice(0, -1)
              .map(p => p.name)
              .join(', ') +
            ' and ' +
            rated[rated.length - 1].name +
            ' on this assessment will be deleted.',
          choices: rated
        }
  }
  // Saves what changed: the tryout number, then the league registration's
  // birth date, offering the date again over another administrator's change.
  const savePlayer = async (
    record: AssessmentDetail,
    edit: PlayerEdit,
    details: PlayerDetails
  ): Promise<void> => {
    const chosen = details.number === '' ? null : Number(details.number)
    try {
      if (chosen !== edit.number) {
        await api.participant(leagueId, record.id, 'players', edit.id, false, {
          version: record.version,
          number: chosen
        })
        setPlayer({ ...edit, number: chosen })
      }
      if (
        edit.registrationUnavailable !== true &&
        details.date !== edit.birthDate
      ) {
        try {
          await client.updateLeaguePlayerRegistration(leagueId, edit.id, {
            birthDate: details.date,
            version: edit.version
          })
        } catch (e) {
          if (!(e instanceof HttpError) || e.code !== 'conflict') throw e
          const current = await client.leaguePlayerRegistration(
            leagueId,
            edit.id
          )
          setPlayer({
            ...edit,
            number: chosen,
            ...current,
            pendingDate: details.date
          })
          return
        }
      }
      setPlayer(null)
    } finally {
      await load()
    }
  }
  const open = (view: AssessmentPage): void => {
    if (recordId != null) onOpen(recordId, view)
  }
  const row = (
    title: string,
    press: () => void,
    subtitle?: string
  ): React.ReactElement => (
    <ListRow
      title={title}
      subtitle={subtitle}
      disabled={busy}
      onPress={press}
    />
  )
  // What the Players and Assessors rows do, through one reference, so those
  // lists keep the same functions and are not drawn again with the page.
  const listActions = useRef<{
    add: () => void
    addFromSeason?: () => void
    number: () => void
    open: (id: string) => void
  }>(undefined)
  const addPeople = useCallback((): void => {
    listActions.current?.add()
  }, [])
  const addSeasonPeople = useCallback((): void => {
    listActions.current?.addFromSeason?.()
  }, [])
  const numberPeople = useCallback((): void => {
    listActions.current?.number()
  }, [])
  const openPerson = useCallback((id: string): void => {
    listActions.current?.open(id)
  }, [])
  listActions.current = undefined
  let searchPane = false
  let content: React.ReactNode
  // What the body shows. A record's loading, failure and page cross-fade.
  const body =
    recordId == null
      ? 'list'
      : info != null
        ? 'page'
        : error === ''
          ? 'loading'
          : 'failed'
  if (recordId == null) {
    content = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.rem(0.7) }}
      >
        <UmpireHeading>Player Assessments</UmpireHeading>
        <StateCrossFade
          id={
            list == null
              ? 'loading' + error
              : list.assessments.length === 0
                ? 'none'
                : 'list'
          }
        >
          <View style={{ gap: theme.rem(0.7) }}>
            {list == null ? (
              <Text style={s.hint}>
                {error === '' ? 'Loading assessments…' : ''}
              </Text>
            ) : (
              <>
                {list.season != null && (
                  <Text style={s.hint}>{list.season.name}</Text>
                )}
                {list.assessments.length === 0 ? (
                  <Text style={s.hint}>No assessments yet.</Text>
                ) : (
                  <ListCard>
                    {list.assessments.map(item => (
                      <ListRow
                        key={item.id}
                        title={item.name}
                        subtitle={
                          item.playerCount +
                          ' players · ' +
                          item.assessorCount +
                          ' assessors'
                        }
                        badgeLabel={item.state}
                        onPress={() => {
                          onOpen(item.id, 'overview')
                        }}
                      />
                    ))}
                  </ListCard>
                )}
                {list.canAdmin && list.season != null && (
                  <TextWidthButton
                    label="Create assessment"
                    onPress={() => {
                      setError('')
                      try {
                        setCreate({
                          id: secureUuid(),
                          name: '',
                          season: list.season!
                        })
                      } catch (e: unknown) {
                        fail(e)
                      }
                    }}
                  />
                )}
              </>
            )}
          </View>
        </StateCrossFade>
      </ScrollView>
    )
  } else if (info == null) {
    content = (
      <Text style={s.hint}>{error === '' ? 'Loading assessment…' : ''}</Text>
    )
  } else if (
    page === 'entry' &&
    writeEntry != null &&
    data?.assessment.id === recordId &&
    info.assigned &&
    info.state === 'open'
  ) {
    searchPane = !searchFieldOnTop()
    content = (
      <AssessmentEntry
        data={data}
        userId={userId}
        queueOwner={api}
        onWrite={writeEntry}
      />
    )
  } else if (page === 'results' && data != null) {
    searchPane = !searchFieldOnTop()
    content = (
      <AssessmentResultsView
        data={data}
        userId={userId}
        onExport={exportCsv}
        onInclude={async (p, a, included, v) => {
          try {
            await api.include(leagueId, recordId, p, a, included, v)
          } catch (e) {
            if (e instanceof HttpError && e.code === 'conflict') await load()
            throw e
          }
          await load()
        }}
      />
    )
  } else if (page === 'rubric' && info.canAdmin) {
    content = (
      <RubricEditor
        assessment={info}
        onBack={onBack}
        onSave={async ratings => {
          await api.rubric(leagueId, recordId, {
            version: info.version,
            ratings
          })
        }}
      />
    )
  } else if (
    (page === 'playersAdd' || page === 'assessorsAdd') &&
    info.canAdmin &&
    info.state !== 'closed'
  ) {
    const isPlayer = page === 'playersAdd'
    const kind = isPlayer ? 'players' : 'assessors'
    searchPane = !searchFieldOnTop()
    content = (
      <PoolSearch
        key={JSON.stringify([userId, leagueId, recordId, page])}
        client={client}
        onBeforeLeave={onBeforeLeave}
        leagueId={leagueId}
        role={isPlayer ? 'player' : 'assessor'}
        selected={(isPlayer ? info.players : info.assessors).map(p => ({
          id: p.userId,
          name: p.name
        }))}
        details={readPeople}
        onBack={onBack}
        onDone={async ({ added, removed, confirmed }) => {
          // Each write moves the assessment on a version.
          let version = info.version
          try {
            if (isPlayer && added.length > 0) {
              // Players join as reviewed matches, 50 to one preview and
              // one commit, not one write each.
              const committed = await enroll(
                added.map((p, at) => ({
                  rowKey: String(at + 1),
                  candidateId: p.id,
                  firstName: '',
                  lastName: '',
                  number: null
                })),
                false,
                undefined,
                false
              )
              // Stopped short: the screen is gone.
              if (committed == null) return
              version = committed
            } else {
              for (const p of added)
                version = (
                  await api.participant(leagueId, recordId, kind, p.id, false, {
                    version
                  })
                ).version
            }
            for (const p of removed)
              version = (
                await api.participant(leagueId, recordId, kind, p.id, true, {
                  version,
                  // Confirmed: their ratings and notes go with them.
                  ...(confirmed.some(c => c.id === p.id)
                    ? { discardEntries: true }
                    : {})
                })
              ).version
          } finally {
            await load()
          }
        }}
        confirmRemoval={
          isPlayer
            ? async removed => await ratedRemoval(recordId, removed)
            : undefined
        }
        onCreate={
          isPlayer
            ? async name => {
                await enroll([{ rowKey: '1', number: null, ...name }], true)
              }
            : undefined
        }
      />
    )
  } else if (
    page === 'playersSeason' &&
    info.canAdmin &&
    info.state !== 'closed'
  ) {
    content = (
      <SeasonPoolPicker
        key={JSON.stringify([userId, leagueId, recordId])}
        client={client}
        seasonId={info.season.id}
        offer={{ forAssessment: recordId }}
        onAdd={async choice => {
          try {
            await api.addFromSeason(leagueId, recordId, {
              version: info.version,
              ...choice
            })
          } catch (e) {
            // Somebody else changed it: the next try has its new version.
            await load().catch(() => undefined)
            throw e
          }
        }}
        onBack={onBack}
      />
    )
  } else if (
    page === 'players' ||
    page === 'playersAdd' ||
    page === 'playersSeason'
  ) {
    const editable = info.canAdmin && info.state !== 'closed'
    listActions.current = {
      add: () => {
        open('playersAdd')
      },
      addFromSeason: () => {
        open('playersSeason')
      },
      number: () => {
        act(async () => {
          const done = await api.number(leagueId, recordId, info.version)
          // The row's message shows with the numbers it counts.
          try {
            await load()
          } finally {
            if (alive.current) setNumbered(numberedMessage(done.numbered))
          }
        })
      },
      open: id => {
        const p = info.players.find(one => one.userId === id)
        if (p == null) return
        act(async () => {
          const edit = { id, name: p.name, number: p.number }
          try {
            const saved = await client.leaguePlayerRegistration(leagueId, id)
            setPlayer({ ...edit, ...saved })
          } catch (e) {
            // A closed or disabled account stays enrolled but its
            // registration reads as not found: open the player for the
            // number and removal anyway.
            if (!(e instanceof HttpError) || e.status !== 404) throw e
            setPlayer({
              ...edit,
              birthDate: null,
              version: 0,
              registrationUnavailable: true
            })
          }
        })
      }
    }
    content = (
      <AssessmentPeople
        section="player"
        title="Players"
        addLabel="Add players"
        onAdd={editable ? addPeople : undefined}
        onAddFromSeason={editable ? addSeasonPeople : undefined}
        people={info.players}
        details={listRole == null ? NO_DETAILS : listPeople}
        numbered={numbered}
        busy={busy}
        onNumber={editable ? numberPeople : undefined}
        onOpen={editable ? openPerson : undefined}
        none="No players yet."
      />
    )
  } else if (page === 'assessors' || page === 'assessorsAdd') {
    const editable = info.canAdmin && info.state !== 'closed'
    listActions.current = {
      add: () => {
        open('assessorsAdd')
      },
      number: () => undefined,
      open: id => {
        // PersonRow has no disabled state: a press while a write runs does
        // nothing, as before.
        const p = info.assessors.find(one => one.userId === id)
        if (p == null || saving.current) return
        setRemove({ kind: 'assessors', id, name: p.name })
      }
    }
    content = (
      <AssessmentPeople
        section="staff"
        title="Assessors"
        addLabel="Add assessors"
        onAdd={editable ? addPeople : undefined}
        people={info.assessors}
        details={listRole == null ? NO_DETAILS : listPeople}
        numbered={null}
        busy={busy}
        onOpen={editable ? openPerson : undefined}
        none="No assessors yet."
      />
    )
  } else {
    const active = info.state !== 'closed'
    const needsNumeric = !info.rubric.some(
      r => r.type === 'integer' || r.type === 'decimal'
    )
    content = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.rem(0.7) }}
      >
        <UmpireHeading>{info.name}</UmpireHeading>
        {/* A new state's hint cross-fades with the old one. */}
        <Animated.Text
          key={info.state}
          entering={motion.entering}
          exiting={motion.exiting}
          style={s.hint}
        >
          {info.state[0].toUpperCase() + info.state.slice(1)}
          {info.closedAt == null
            ? ''
            : ' · ' +
              info.closedBy +
              ' · ' +
              new Date(info.closedAt).toLocaleString()}
        </Animated.Text>
        {info.canAdmin && (
          // Rename grows in and collapses with the assessment's state, and
          // the cards below move with the card's edge.
          <MotionListCard>
            {active && (
              <React.Fragment key="rename">
                {row('Rename assessment', () => {
                  setRename(info.name)
                })}
              </React.Fragment>
            )}
            <React.Fragment key="ratings">
              {row(
                'Ratings',
                () => {
                  open('rubric')
                },
                info.rubric.length + ' definitions'
              )}
            </React.Fragment>
            <React.Fragment key="duplicate">
              {row('Duplicate setup', () => {
                setError('')
                try {
                  setCreate({
                    id: secureUuid(),
                    name: info.name + ' copy',
                    copyFrom: info.id,
                    season: info.season
                  })
                } catch (e: unknown) {
                  fail(e)
                }
              })}
            </React.Fragment>
          </MotionListCard>
        )}
        <ListCard>
          {row('Players · ' + info.players.length, () => {
            open('players')
          })}
          {row('Assessors · ' + info.assessors.length, () => {
            open('assessors')
          })}
        </ListCard>
        <MotionListCard>
          {info.assigned && info.state === 'open' && (
            <ListRow
              key="entry"
              title="Do player assessments"
              subtitle="Start or continue assessing chosen players."
              subtitleNumberOfLines={2}
              disabled={busy}
              onPress={() => {
                open('entry')
              }}
            />
          )}
          <React.Fragment key="results">
            {row('View assessment results', () => {
              open('results')
            })}
          </React.Fragment>
        </MotionListCard>
        <Expanding
          gap={theme.rem(0.7)}
          open={
            info.assigned &&
            info.state === 'open' &&
            info.myRatedPlayerCount != null
          }
        >
          <Text style={s.hint}>
            Your progress · {info.myRatedPlayerCount} of {info.playerCount}{' '}
            {info.playerCount === 1 ? 'player' : 'players'} rated by you
          </Text>
        </Expanding>
        <Expanding
          gap={theme.rem(0.7)}
          open={info.canAdmin && info.state === 'setup' && needsNumeric}
        >
          <Text style={s.hint}>
            Define at least one numeric rating before starting.
          </Text>
        </Expanding>
        {/* The green action cross-fades from Start to Complete, and fades
away once the assessment is closed. */}
        {info.canAdmin && info.state === 'setup' && (
          <Animated.View
            key="start"
            entering={motion.entering}
            exiting={motion.exiting}
          >
            <TextWidthButton
              label="Start assessments"
              color={theme.addActionColor}
              disabled={needsNumeric}
              onPress={() => {
                setError('')
                setStarting(true)
              }}
            />
          </Animated.View>
        )}
        {info.canAdmin && info.state === 'open' && (
          <Animated.View
            key="finalize"
            entering={motion.entering}
            exiting={motion.exiting}
          >
            <TextWidthButton
              label="Complete and finalize assessment"
              color={theme.addActionColor}
              onPress={() => {
                setError('')
                setClosing(true)
              }}
            />
          </Animated.View>
        )}
      </ScrollView>
    )
  }
  return (
    <Screen
      scroll={false}
      contentStyle={{
        flex: 1,
        gap: theme.rem(0.6),
        ...(searchPane && { paddingBottom: 0 })
      }}
    >
      {/* Collapses gently, so Refresh at its foot fades with the error. */}
      <Expanding
        testID="assessment-error"
        open={error !== ''}
        gap={theme.rem(0.6)}
        gentleClose
      >
        <View>
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
          <Button
            kind="text"
            label="Refresh"
            onPress={() => {
              act(load)
            }}
          />
        </View>
      </Expanding>
      <StateCrossFade
        id={body}
        fill
        layerTestID={id => 'assessment-body-' + id}
      >
        {content}
      </StateCrossFade>
      {shownMatch != null && (
        <PickerDialog visible={matchChoice != null} onClose={dismissMatch}>
          <PlayerMatchReview
            heading="Choose the player to enroll"
            matches={shownMatch.review.matches}
            disabled={m =>
              busy ||
              (enrollment.current?.chunk != null &&
                enrollment.current.chunk.decisions[0].userId !== m.userId)
            }
            onChoose={m => {
              chooseMatch('match', m.userId)
            }}
            onFind={dismissMatch}
            findDisabled={busy || enrollment.current?.chunk != null}
            onCreate={() => {
              chooseMatch('create')
            }}
            createDisabled={
              busy || enrollment.current?.chunk?.decisions[0].action === 'match'
            }
            error={error}
            errorTestID="assessment-dialog-error"
            onCancel={dismissMatch}
            cancelDisabled={busy}
          />
        </PickerDialog>
      )}
      {shownCreate != null && (
        <PickerDialog
          visible={create != null}
          onClose={() => {
            setCreate(null)
          }}
        >
          <DialogStack>
            <UmpireHeading>
              {shownCreate.copyFrom == null
                ? 'Create assessment'
                : 'Duplicate setup'}
            </UmpireHeading>
            <Text style={s.hint}>{shownCreate.season.name}</Text>
            <TextField
              label="Assessment name"
              value={shownCreate.name}
              onChangeText={name => {
                setCreate({ ...shownCreate, name })
              }}
            />
            {dialogError()}
            <Button
              label="Create"
              disabled={shownCreate.name.trim() === ''}
              busy={busy}
              onPress={() => {
                const { season, ...setup } = shownCreate
                act(async () => {
                  const made = await api.create(leagueId, {
                    ...setup,
                    seasonId: season.id
                  })
                  setCreate(null)
                  onOpen(made.id, 'overview')
                })
              }}
            />
            <CancelAction
              onPress={() => {
                setCreate(null)
              }}
            />
          </DialogStack>
        </PickerDialog>
      )}
      {shownPlayer != null && info != null && (
        <PlayerRegistrationDialog
          // Each player opens a fresh dialog: one tapped while the last
          // still scales away must not inherit its number or date.
          key={shownPlayer.id}
          visible={player != null}
          kind="edit"
          dateUnavailable={shownPlayer.registrationUnavailable}
          playerName={shownPlayer.name}
          number={shownPlayer.number == null ? '' : String(shownPlayer.number)}
          savedDate={shownPlayer.birthDate}
          pendingDate={shownPlayer.pendingDate}
          busy={busy}
          error={error}
          onClose={() => {
            setPlayer(null)
            setError('')
          }}
          onSave={details => {
            act(async () => {
              await savePlayer(info, shownPlayer, details)
            })
          }}
          onRemove={() => {
            act(async () => {
              const choice = { id: shownPlayer.id, name: shownPlayer.name }
              setRemove({
                kind: 'players',
                ...choice,
                warning: await ratedRemoval(info.id, [choice])
              })
              setPlayer(null)
            })
          }}
        />
      )}
      {shownRename != null && info != null && (
        <PickerDialog
          visible={rename != null}
          onClose={() => {
            setRename(null)
          }}
        >
          <DialogStack>
            <UmpireHeading>Rename assessment</UmpireHeading>
            <TextField
              label="Assessment name"
              value={shownRename}
              onChangeText={setRename}
            />
            {dialogError()}
            <Button
              label="Save name"
              disabled={shownRename.trim() === ''}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await api.update(leagueId, info.id, {
                    name: shownRename.trim(),
                    version: info.version
                  })
                  setRename(null)
                  await load()
                })
              }}
            />
            <CancelAction
              onPress={() => {
                setRename(null)
              }}
            />
          </DialogStack>
        </PickerDialog>
      )}
      {shownRemove != null && info != null && (
        <PickerDialog
          visible={remove != null}
          onClose={() => {
            setRemove(null)
          }}
        >
          <DialogStack>
            <UmpireHeading>
              {shownRemove.warning?.title ??
                'Remove ' + shownRemove.name + ' from this assessment?'}
            </UmpireHeading>
            {shownRemove.warning != null && (
              <Text style={s.text}>{shownRemove.warning.message}</Text>
            )}
            {dialogError()}
            <Button
              label="Remove"
              color={theme.dangerColor}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await api.participant(
                    leagueId,
                    info.id,
                    shownRemove.kind,
                    shownRemove.id,
                    true,
                    {
                      version: info.version,
                      ...(shownRemove.warning == null
                        ? {}
                        : { discardEntries: true })
                    }
                  )
                  setRemove(null)
                  await load()
                })
              }}
            />
            <CancelAction
              destructivePrimary
              onPress={() => {
                setRemove(null)
              }}
            />
          </DialogStack>
        </PickerDialog>
      )}
      {startShown && (
        <PickerDialog visible={starting} onClose={dismissStart}>
          <DialogStack>
            <UmpireHeading>Start this assessment?</UmpireHeading>
            <Text style={s.text}>
              Once it starts, its ratings are locked and can't be changed.
              Assessors can then rate the chosen players.
            </Text>
            {dialogError()}
            <Button
              testID="assessment-start-confirm"
              label="Start assessments"
              color={theme.addActionColor}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await state('open')
                })
              }}
            />
            <CancelAction disabled={busy} onPress={dismissStart} />
          </DialogStack>
        </PickerDialog>
      )}
      {closeShown && (
        <PickerDialog visible={closing} onClose={dismissClosure}>
          <DialogStack>
            <UmpireHeading>
              Completing this assessment is permanent
            </UmpireHeading>
            <Text style={s.text}>
              The player pool, assessor assignments, ratings, readings, notes
              and inclusion will become read-only. This assessment cannot be
              reopened.
            </Text>
            {dialogError()}
            <Button
              small
              testID="assessment-finalize-confirm"
              label="Complete and finalize assessment"
              color={theme.addActionColor}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await state('closed')
                })
              }}
            />
            <CancelAction disabled={busy} onPress={dismissClosure} />
          </DialogStack>
        </PickerDialog>
      )}
    </Screen>
  )
}
