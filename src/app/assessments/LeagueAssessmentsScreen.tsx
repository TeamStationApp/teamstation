import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type {
  EnrollmentDecision,
  EnrollmentReview,
  PoolCandidate,
  RegistrationRow
} from '../../common/assessmentEnrollment'
import { HttpError } from '../../common/errors'
import type {
  AssessmentDetail,
  AssessmentResults,
  AssessmentSummary,
  ResultQuery
} from '../../common/leagueAssessments'
import { Button, ListCard, ListRow, Screen } from '../components'
import { CancelAction } from '../components/CancelAction'
import { PickerDialog } from '../components/PickerDialog'
import { useSceneShown } from '../components/sceneShown'
import { TextField } from '../components/TextField'
import { searchFieldOnTop } from '../screens/SearchFieldDock'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import { AssessmentEntry } from './AssessmentEntry'
import { AssessmentResultsView } from './AssessmentResultsView'
import type { EntryCell } from './entryQueue'
import { RegistrationMatchRows } from './PlayerRegistrationDialog'
import { PoolSearch } from './PoolSearch'
import { RubricEditor } from './RubricEditor'
import { shareAssessmentCsv } from './shareAssessmentCsv'

export type AssessmentPage =
  'overview' | 'entry' | 'results' | 'rubric' | 'players' | 'assessors'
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
  } | null>(null)
  const [rename, setRename] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [number, setNumber] = useState<{
    id: string
    text: string
    name: string
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  const [matchChoice, setMatchChoice] = useState<{
    rows: RegistrationRow[]
    review: EnrollmentReview
  } | null>(null)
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
        setNumber(null)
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
              userId,
              cell.reviewedDefinition
            ),
    [api, leagueId, recordId, userId]
  )
  const fail = useCallback((e: unknown): void => {
    if (alive.current)
      setError(
        e instanceof Error ? e.message : 'Could not load the assessment.'
      )
  }, [])
  useEffect(() => {
    alive.current = true
    if (shown) {
      load().catch(fail)
    }
    return () => {
      alive.current = false
      seq.current++
    }
  }, [fail, load, shown])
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
  const enroll = async (
    rows: RegistrationRow[],
    creating: boolean,
    choice?: EnrollmentDecision
  ): Promise<void> => {
    if (recordId == null) return
    const signature = JSON.stringify([recordId, creating, rows])
    if (enrollment.current?.signature !== signature)
      enrollment.current = { signature, offset: 0 }
    const operation = enrollment.current
    if (operation.manualReview != null && choice == null) {
      setMatchChoice({ rows, review: operation.manualReview })
      return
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
        if (enrollment.current !== operation || !alive.current) return
        const manual = reviewed.rows[0]
        if (creating && manual.matches.length > 0) {
          operation.manualReview = manual
          setMatchChoice({ rows, review: manual })
          return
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
        await api.enroll(
          leagueId,
          recordId,
          operation.chunk.key,
          operation.chunk.decisions
        )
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
    await load()
    enrollment.current = null
    setMatchChoice(null)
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
  const state = async (next: AssessmentSummary['state']): Promise<void> => {
    if (info == null) return
    await api.update(leagueId, info.id, { version: info.version, state: next })
    setClosing(false)
    await load()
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
      <ScrollView keyboardShouldPersistTaps="handled">
        <UmpireHeading>Player Assessments</UmpireHeading>
        {list?.canAdmin === true && (
          <Button
            label="Create assessment"
            onPress={() => {
              setCreate({ id: randomUuid(), name: '' })
            }}
          />
        )}
        <ListCard>
          {list?.assessments.map(item => (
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
        {list?.assessments.length === 0 && (
          <Text style={s.hint}>No assessments yet.</Text>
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
    (info.state === 'open' || info.state === 'completed')
  ) {
    searchPane = !searchFieldOnTop()
    content = (
      <AssessmentEntry
        data={data}
        userId={userId}
        onBack={onBack}
        queueOwner={api}
        onWrite={writeEntry}
        onDefinitionChange={() => {
          load().catch(fail)
        }}
      />
    )
  } else if (page === 'results' && data != null) {
    searchPane = !searchFieldOnTop()
    content = (
      <AssessmentResultsView
        data={data}
        userId={userId}
        onBack={onBack}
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
    (page === 'players' || page === 'assessors') &&
    info.canAdmin &&
    info.state !== 'closed'
  ) {
    const isPlayer = page === 'players'
    searchPane = !searchFieldOnTop()
    content = (
      <PoolSearch
        key={JSON.stringify([userId, leagueId, recordId, page])}
        client={client}
        leagueId={leagueId}
        role={isPlayer ? 'player' : 'assessor'}
        selectedIds={(isPlayer ? info.players : info.assessors).map(
          p => p.userId
        )}
        onBack={onBack}
        onAdd={async p => {
          await api.participant(leagueId, recordId, page, p.id, false, {
            version: info.version,
            ...(isPlayer ? { number: null } : {})
          })
          await load()
        }}
        onCreate={
          isPlayer
            ? async name => {
                await enroll([{ rowKey: '1', number: null, ...name }], true)
              }
            : undefined
        }
        onBulk={
          isPlayer
            ? async (items: PoolCandidate[]) => {
                await enroll(
                  items.map((p, i) => ({
                    candidateId: p.id,
                    rowKey: String(i + 1),
                    firstName: '',
                    lastName: '',
                    number: null
                  })),
                  false
                )
              }
            : undefined
        }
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
        <Text style={s.hint}>
          {info.state[0].toUpperCase() + info.state.slice(1)}
          {info.closedAt == null
            ? ''
            : ' · ' +
              info.closedBy +
              ' · ' +
              new Date(info.closedAt).toLocaleString()}
        </Text>
        {info.assigned && info.state === 'open' && (
          <Button
            label={
              (info.started ? 'Continue' : 'Start') + ' player assessments'
            }
            onPress={() => {
              open('entry')
            }}
          />
        )}
        <Button
          label="View assessment results"
          kind={
            info.assigned && info.state === 'open' ? 'secondary' : 'primary'
          }
          onPress={() => {
            open('results')
          }}
        />
        {info.assigned && info.myRatedPlayerCount != null && (
          <Text style={s.hint}>
            Your progress · {info.myRatedPlayerCount} of {info.playerCount}{' '}
            {info.playerCount === 1 ? 'player' : 'players'} rated by you
          </Text>
        )}
        {info.assigned && info.state === 'completed' && (
          <Button
            kind="secondary"
            label="Correct my readings"
            onPress={() => {
              open('entry')
            }}
          />
        )}
        {info.canAdmin && (
          <ListCard>
            {active &&
              row('Rename assessment', () => {
                setRename(info.name)
              })}
            {row(
              'Ratings',
              () => {
                open('rubric')
              },
              info.rubric.length + ' definitions'
            )}
            {active &&
              row('Add players', () => {
                open('players')
              })}
            {active &&
              row('Add assessors', () => {
                open('assessors')
              })}
            {active &&
              row('Automatic numbering', () => {
                act(async () => {
                  await api.number(leagueId, recordId, info.version)
                  await load()
                })
              })}
            {row('Duplicate setup', () => {
              setCreate({
                id: randomUuid(),
                name: info.name + ' copy',
                copyFrom: info.id
              })
            })}
          </ListCard>
        )}
        <Text style={[s.text, s.tableHeading]}>
          Players · {info.players.length}
        </Text>
        <ListCard>
          {info.players.map(p => (
            <ListRow
              key={p.userId}
              title={p.name}
              trailing={p.number == null ? '—' : '#' + p.number}
              onPress={
                info.canAdmin && active
                  ? () => {
                      setNumber({
                        id: p.userId,
                        text: String(p.number ?? ''),
                        name: p.name
                      })
                    }
                  : undefined
              }
            />
          ))}
        </ListCard>
        <Text style={[s.text, s.tableHeading]}>
          Assessors · {info.assessors.length}
        </Text>
        <ListCard>
          {info.assessors.map(p => (
            <ListRow
              key={p.userId}
              title={p.name}
              onPress={
                info.canAdmin && active
                  ? () => {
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
        {info.canAdmin && info.state === 'setup' && (
          <>
            {needsNumeric && (
              <Text style={s.hint}>
                Define at least one numeric rating before opening.
              </Text>
            )}
            <Button
              label="Open assessment"
              disabled={needsNumeric}
              busy={busy}
              onPress={() => {
                act(async () => {
                  await state('open')
                })
              }}
            />
          </>
        )}
        {info.canAdmin && info.state === 'open' && (
          <Button
            label="Mark completed"
            busy={busy}
            onPress={() => {
              act(async () => {
                await state('completed')
              })
            }}
          />
        )}
        {info.canAdmin &&
          (info.state === 'open' || info.state === 'completed') && (
            <Button
              label="Close assessment"
              kind="secondary"
              onPress={() => {
                setClosing(true)
              }}
            />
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
      {matchChoice != null && (
        <PickerDialog onClose={dismissMatch}>
          <UmpireHeading>Choose the player to enroll</UmpireHeading>
          <RegistrationMatchRows
            matches={matchChoice.review.matches}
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
              busy || enrollment.current?.chunk?.decisions[0].action === 'match'
            }
            onPress={() => {
              chooseMatch('create')
            }}
          />
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <CancelAction disabled={busy} onPress={dismissMatch} />
        </PickerDialog>
      )}
      {create != null && (
        <PickerDialog
          onClose={() => {
            setCreate(null)
          }}
        >
          <UmpireHeading>
            {create.copyFrom == null ? 'Create assessment' : 'Duplicate setup'}
          </UmpireHeading>
          <TextField
            label="Assessment name"
            value={create.name}
            onChangeText={name => {
              setCreate({ ...create, name })
            }}
          />
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Create"
            disabled={create.name.trim() === ''}
            busy={busy}
            onPress={() => {
              act(async () => {
                const made = await api.create(leagueId, create)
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
        </PickerDialog>
      )}
      {number != null && info != null && (
        <PickerDialog
          onClose={() => {
            setNumber(null)
          }}
        >
          <UmpireHeading>{number.name}</UmpireHeading>
          <TextField
            label="Tryout number"
            keyboardType="number-pad"
            value={number.text}
            onChangeText={text => {
              setNumber({ ...number, text })
            }}
          />
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Save number"
            disabled={!/^\d*$/.test(number.text)}
            busy={busy}
            onPress={() => {
              act(async () => {
                await api.participant(
                  leagueId,
                  info.id,
                  'players',
                  number.id,
                  false,
                  {
                    version: info.version,
                    number: number.text === '' ? null : Number(number.text)
                  }
                )
                setNumber(null)
                await load()
              })
            }}
          />
          <Button
            kind="text"
            label="Remove player"
            onPress={() => {
              setRemove({ kind: 'players', id: number.id, name: number.name })
              setNumber(null)
            }}
          />
          <CancelAction
            onPress={() => {
              setNumber(null)
            }}
          />
        </PickerDialog>
      )}
      {rename != null && info != null && (
        <PickerDialog
          onClose={() => {
            setRename(null)
          }}
        >
          <UmpireHeading>Rename assessment</UmpireHeading>
          <TextField
            label="Assessment name"
            value={rename}
            onChangeText={setRename}
          />
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Save name"
            disabled={rename.trim() === ''}
            busy={busy}
            onPress={() => {
              act(async () => {
                await api.update(leagueId, info.id, {
                  name: rename.trim(),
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
        </PickerDialog>
      )}
      {remove != null && info != null && (
        <PickerDialog
          onClose={() => {
            setRemove(null)
          }}
        >
          <UmpireHeading>
            Remove {remove.name} from this assessment?
          </UmpireHeading>
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Remove"
            color={theme.dangerColor}
            busy={busy}
            onPress={() => {
              act(async () => {
                await api.participant(
                  leagueId,
                  info.id,
                  remove.kind,
                  remove.id,
                  true,
                  { version: info.version }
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
        </PickerDialog>
      )}
      {closing && (
        <PickerDialog onClose={dismissClosure}>
          <UmpireHeading>Closing this assessment is permanent</UmpireHeading>
          <Text style={s.text}>
            The player pool, assessor assignments, rubric, readings, notes and
            inclusion will become read-only. This assessment cannot be reopened.
          </Text>
          {error !== '' && <Text style={s.error}>{error}</Text>}
          <Button
            label="Permanently close assessment"
            color={theme.dangerColor}
            busy={busy}
            onPress={() => {
              act(async () => {
                await state('closed')
              })
            }}
          />
          <CancelAction
            destructivePrimary
            disabled={busy}
            onPress={dismissClosure}
          />
        </PickerDialog>
      )}
    </Screen>
  )
}
