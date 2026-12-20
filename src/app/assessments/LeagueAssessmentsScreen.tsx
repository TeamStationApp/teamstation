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
import type {
  AssessmentDetail,
  AssessmentResults,
  AssessmentSummary,
  ResultQuery
} from '../../common/leagueAssessments'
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
import { PersonRow } from '../components/PeopleList'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { useSceneShown } from '../components/sceneShown'
import { useHeld, usePresence, useStateMotion } from '../components/stateMotion'
import { TextField } from '../components/TextField'
import { searchFieldOnTop } from '../screens/SearchFieldDock'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentResultsView } from './AssessmentResultsView'
import type { EntryCell } from './entryQueue'
import {
  type PlayerDetails,
  PlayerRegistrationDialog,
  RegistrationMatchRows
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

/** What the numbering row says once it has numbered `count` players. */
export function numberedMessage(count: number): string {
  return count === 0
    ? 'All players already have numbers.'
    : 'Numbered ' + count + (count === 1 ? ' player' : ' players')
}

interface Props {
  client: TeamStationClient
  leagueId: string
  recordId?: string
  page: AssessmentPage
  userId: string
  onOpen: (id: string, page: AssessmentPage) => void
  onBack: () => void
}
export function LeagueAssessmentsScreen({
  client,
  leagueId,
  recordId,
  page,
  userId,
  onOpen,
  onBack
}: Props): React.ReactElement {
  const api = client.assessments
  const s = useUmpireStyles()
  const theme = useTheme()
  const shown = useSceneShown()
  const [list, setList] = useState<{
    canAdmin: boolean
    assessments: AssessmentSummary[]
  } | null>(null)
  const [data, setData] = useState<AssessmentResults | null>(null)
  const [detail, setDetail] = useState<AssessmentDetail | null>(null)
  const info =
    page === 'entry' || page === 'results' ? data?.assessment : detail
  const [create, setCreate] = useState<{
    id: string
    name: string
    copyFrom?: string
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
  /** A dialog's error line, growing in above what it pushes down. */
  const dialogError = (): React.ReactNode =>
    error !== '' && (
      <Animated.Text
        entering={motion.entering}
        exiting={motion.exiting}
        layout={motion.layout}
        style={s.error}
      >
        {error}
      </Animated.Text>
    )
  /** What sits under a line that comes and goes, moving with it. */
  const moves = (node: React.ReactNode): React.ReactElement => (
    <Animated.View layout={motion.layout}>{node}</Animated.View>
  )
  const alive = useRef(true)
  const seq = useRef(0)
  const load = useCallback(async () => {
    const generation = ++seq.current
    try {
      if (recordId == null) {
        const collection = await api.list(leagueId)
        if (alive.current && seq.current === generation) setList(collection)
      } else if (page === 'results' || page === 'entry') {
        const results = await api.results(leagueId, recordId)
        if (alive.current && seq.current === generation) setData(results)
      } else {
        const next = await api.detail(leagueId, recordId)
        if (alive.current && seq.current === generation) setDetail(next)
      }
    } catch (e) {
      if (!alive.current || seq.current !== generation) return
      if (e instanceof HttpError && [401, 403, 404].includes(e.status)) {
        setList(null)
        setDetail(null)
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
  }, [api, leagueId, recordId, page])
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
        .then(
          ({ people }): ReadonlyMap<string, PoolDetail> =>
            new Map(
              people.map(p => [
                p.userId,
                { avatarUrl: p.avatarUrl, associations: p.associations }
              ])
            )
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
  // The Players and Assessors lists draw each person's picture and
  // affiliation line beside their name, read again as the people change.
  const [listPeople, setListPeople] = useState<ReadonlyMap<
    string,
    PoolDetail
  > | null>(null)
  // Only the lists read them here: an Add page's search reads the same
  // people once, through `readPeople`.
  const listRole =
    page === 'players' ? 'player' : page === 'assessors' ? 'assessor' : null
  const listVersion = detail?.version
  useEffect(() => {
    if (!shown || recordId == null || listRole == null) return
    let current = true
    api
      .people(leagueId, recordId, listRole)
      .then(({ people }) => {
        if (current)
          setListPeople(
            new Map(
              people.map(p => [
                p.userId,
                { avatarUrl: p.avatarUrl, associations: p.associations }
              ])
            )
          )
      })
      .catch(() => {
        // The rows draw names alone without it.
      })
    return () => {
      current = false
    }
  }, [api, leagueId, recordId, listRole, listVersion, shown])
  const liveResults =
    shown && page === 'results' && info != null && info.state !== 'closed'
  useEffect(() => {
    if (!liveResults) return
    let refreshing = false
    const refresh = (): void => {
      if (refreshing || AppState.currentState === 'background') return
      refreshing = true
      load()
        .catch(fail)
        .finally(() => {
          refreshing = false
        })
    }
    const timer = setInterval(refresh, 4000)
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
        operation.chunk = { key: randomUuid(), decisions: [choice] }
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
          key: randomUuid(),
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
  const state = async (next: AssessmentSummary['state']): Promise<void> => {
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
  let searchPane = false
  let content: React.ReactNode
  if (recordId == null) {
    content = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.rem(0.7) }}
      >
        <UmpireHeading>Player Assessments</UmpireHeading>
        {list != null && list.assessments.length > 0 && (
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
        {list?.assessments.length === 0 && (
          <Text style={s.hint}>No assessments yet.</Text>
        )}
        {list?.canAdmin === true && (
          <TextWidthButton
            label="Create assessment"
            onPress={() => {
              setCreate({ id: randomUuid(), name: '' })
            }}
          />
        )}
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
        onBack={onBack}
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
  } else if (page === 'players' || page === 'playersAdd') {
    const editable = info.canAdmin && info.state !== 'closed'
    content = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.rem(0.7) }}
      >
        <UmpireHeading>Players</UmpireHeading>
        {editable && (
          <Button
            label="Add players"
            onPress={() => {
              open('playersAdd')
            }}
          />
        )}
        {(editable || info.players.length > 0) && (
          <ListCard>
            {editable && (
              <ListRow
                title="Number unnumbered players"
                subtitle={numbered ?? undefined}
                disabled={busy}
                onPress={() => {
                  act(async () => {
                    const done = await api.number(
                      leagueId,
                      recordId,
                      info.version
                    )
                    setNumbered(numberedMessage(done.numbered))
                    await load()
                  })
                }}
              />
            )}
            {info.players.map(p => (
              <PersonRow
                key={p.userId}
                person={{
                  userId: p.userId,
                  shortName:
                    p.number == null ? p.name : p.name + ' #' + p.number,
                  section: 'player',
                  staffRoles: [],
                  positions: [],
                  avatarUrl: listPeople?.get(p.userId)?.avatarUrl ?? null,
                  inheritedFrom: null,
                  jersey: null,
                  affiliations: listPeople?.get(p.userId)?.associations
                }}
                onPress={
                  editable
                    ? () => {
                        act(async () => {
                          const edit = {
                            id: p.userId,
                            name: p.name,
                            number: p.number
                          }
                          try {
                            const saved = await client.leaguePlayerRegistration(
                              leagueId,
                              p.userId
                            )
                            setPlayer({ ...edit, ...saved })
                          } catch (e) {
                            // A closed or disabled account stays enrolled
                            // but its registration reads as not found: open
                            // the player for the number and removal anyway.
                            if (!(e instanceof HttpError) || e.status !== 404)
                              throw e
                            setPlayer({
                              ...edit,
                              birthDate: null,
                              version: 0,
                              registrationUnavailable: true
                            })
                          }
                        })
                      }
                    : undefined
                }
              />
            ))}
          </ListCard>
        )}
        {info.players.length === 0 && (
          <Text style={s.hint}>No players yet.</Text>
        )}
      </ScrollView>
    )
  } else if (page === 'assessors' || page === 'assessorsAdd') {
    const editable = info.canAdmin && info.state !== 'closed'
    content = (
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.rem(0.7) }}
      >
        <UmpireHeading>Assessors</UmpireHeading>
        {editable && (
          <Button
            label="Add assessors"
            onPress={() => {
              open('assessorsAdd')
            }}
          />
        )}
        {info.assessors.length > 0 ? (
          <ListCard>
            {info.assessors.map(p => (
              <PersonRow
                key={p.userId}
                person={{
                  userId: p.userId,
                  shortName: p.name,
                  section: 'staff',
                  staffRoles: [],
                  positions: [],
                  avatarUrl: listPeople?.get(p.userId)?.avatarUrl ?? null,
                  inheritedFrom: null,
                  jersey: null,
                  affiliations: listPeople?.get(p.userId)?.associations
                }}
                onPress={
                  editable
                    ? () => {
                        // PersonRow has no disabled state: a press while a
                        // write runs does nothing, as before.
                        if (saving.current) return
                        setRemove({
                          kind: 'assessors',
                          id: p.userId,
                          name: p.name
                        })
                      }
                    : undefined
                }
              />
            ))}
          </ListCard>
        ) : (
          <Text style={s.hint}>No assessors yet.</Text>
        )}
      </ScrollView>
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
                setCreate({
                  id: randomUuid(),
                  name: info.name + ' copy',
                  copyFrom: info.id
                })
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
      {error !== '' && (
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
      )}
      {content}
      {shownMatch != null && (
        <PickerDialog visible={matchChoice != null} onClose={dismissMatch}>
          <DialogStack>
            <UmpireHeading>Choose the player to enroll</UmpireHeading>
            <RegistrationMatchRows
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
            />
            <Button
              kind="secondary"
              label="Create a different player with this name"
              disabled={
                busy ||
                enrollment.current?.chunk?.decisions[0].action === 'match'
              }
              onPress={() => {
                chooseMatch('create')
              }}
            />
            {dialogError()}
            {moves(<CancelAction disabled={busy} onPress={dismissMatch} />)}
          </DialogStack>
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
            <TextField
              label="Assessment name"
              value={shownCreate.name}
              onChangeText={name => {
                setCreate({ ...shownCreate, name })
              }}
            />
            {dialogError()}
            {moves(
              <Button
                label="Create"
                disabled={shownCreate.name.trim() === ''}
                busy={busy}
                onPress={() => {
                  act(async () => {
                    const made = await api.create(leagueId, shownCreate)
                    setCreate(null)
                    onOpen(made.id, 'overview')
                  })
                }}
              />
            )}
            {moves(
              <CancelAction
                onPress={() => {
                  setCreate(null)
                }}
              />
            )}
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
            {moves(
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
            )}
            {moves(
              <CancelAction
                onPress={() => {
                  setRename(null)
                }}
              />
            )}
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
            <Animated.View layout={motion.layout}>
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
            </Animated.View>
            {moves(
              <CancelAction
                destructivePrimary
                onPress={() => {
                  setRemove(null)
                }}
              />
            )}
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
            <Animated.View layout={motion.layout}>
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
            </Animated.View>
            {moves(<CancelAction disabled={busy} onPress={dismissStart} />)}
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
            <Animated.View layout={motion.layout}>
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
            </Animated.View>
            {moves(<CancelAction disabled={busy} onPress={dismissClosure} />)}
          </DialogStack>
        </PickerDialog>
      )}
    </Screen>
  )
}
