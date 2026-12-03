import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Switch, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { divisionFields } from '../../common/autoScheduler/divisionZones'
import {
  asWindowPeriods,
  copyWindowPeriods,
  liveFieldIds,
  type ScheduleSettings,
  type ScheduleSetup,
  type SetupDivision,
  setupFieldDetail
} from '../../common/divisionScheduling'
import type { WindowPeriod } from '../../common/fieldAvailability'
import { FIELD_SIZES, fieldSizeLabel } from '../../common/venues'
import {
  Button,
  HandoffView,
  ListCard,
  Screen,
  SectionHeader,
  useHandoff,
  useHeaderHandoff,
  useHeaderSlot
} from '../components'
import { ActionList, ActionRow } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { DangerText } from '../components/DangerText'
import { TimeWindowsEditor } from '../components/TimeWindowsEditor'
import { WINDOW_OPEN_DEFAULT } from '../components/WeeklyHoursEditor'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'

function plural(count: number, one: string): string {
  return `${count} ${count === 1 ? one : `${one}s`}`
}

/**
 * One division of a league's next schedule: its game windows, which can
 * change on dates during the division, its blackout days, and which of its
 * teams are exhibition teams.
 */
export function ScheduleDivisionScreen({
  client,
  leagueId,
  divisionId
}: {
  client: TeamStationClient
  leagueId: string
  divisionId: string
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [division, setDivision] = useState<SetupDivision | null>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState<ScheduleSetup>()
  const [picking, setPicking] = useState(false)
  const currentDivision = useRef(division)
  currentDivision.current = division
  const active = useRef(true)
  const screenKey = `${leagueId}:${divisionId}`
  const currentKey = useRef(screenKey)
  currentKey.current = screenKey
  const writes = useRef<Promise<void>>(Promise.resolve())
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [leagueId, divisionId])
  const { headerHeight } = useHeaderSlot()
  const handoff = useHandoff(headerHeight)
  const progress = handoff.progress
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            Division Scheduling Constraints
          </Text>
        </HandoffView>
      ),
      [progress, styles.headerTitle]
    )
  )
  const [revision, setRevision] = useState(0)
  // The league's other divisions with game windows, newest first.
  const [sources, setSources] = useState<SetupDivision[]>([])
  const [copying, setCopying] = useState(false)
  const [replacing, setReplacing] = useState<SetupDivision | null>(null)
  const begin = useLatestRequest()
  useEffect(() => {
    const current = begin()
    setError('')
    setDivision(undefined)
    setBusy(false)
    setNotice('')
    client.scheduleSetup(leagueId).then(
      setup => {
        if (!current()) return
        setSetup(setup)
        setDivision(
          setup.divisions.find(item => item.id === divisionId) ?? null
        )
        setSources(
          setup.divisions
            .filter(
              item => item.id !== divisionId && item.settings.windows.length > 0
            )
            .sort((a, b) =>
              a.settings.startsOn === b.settings.startsOn
                ? a.name.localeCompare(b.name)
                : b.settings.startsOn.localeCompare(a.settings.startsOn)
            )
        )
      },
      () => {
        if (current()) setError('The division could not load. Try again.')
      }
    )
  }, [client, leagueId, divisionId, revision, begin])
  const run = useCallback(
    async (work: () => Promise<void>, done: string): Promise<void> => {
      const key = currentKey.current
      const current = (): boolean =>
        active.current && currentKey.current === key
      setBusy(true)
      setError('')
      setNotice('')
      try {
        await work()
        if (current()) setNotice(done)
      } catch (failure) {
        if (current())
          setError(
            failure instanceof Error && failure.message !== ''
              ? failure.message
              : 'That could not be saved. Try again.'
          )
      } finally {
        if (current()) setBusy(false)
      }
    },
    []
  )
  if (division == null)
    return (
      <Screen>
        <View style={styles.page}>
          {division === null ? (
            <Text style={styles.meta}>
              This division is no longer part of the league.
            </Text>
          ) : error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading the division" />
          ) : (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
              <Button
                label="Retry"
                onPress={() => {
                  setRevision(value => value + 1)
                }}
              />
            </>
          )}
        </View>
      </Screen>
    )
  const settings = division.settings
  // A change worked out from the settings as they are when it is written,
  // so one that waited behind another write builds on that write.
  type Changes =
    | Partial<ScheduleSettings>
    | ((current: ScheduleSettings) => Partial<ScheduleSettings>)
  const persist = async (changes: Changes): Promise<void> => {
    const pending = writes.current
      .catch(() => undefined)
      .then(async () => {
        if (!active.current || currentKey.current !== screenKey) return
        const before = currentDivision.current
        if (before?.id !== divisionId) return
        const saved = await client.saveScheduleSettings(before.id, {
          ...before.settings,
          ...(typeof changes === 'function'
            ? changes(before.settings)
            : changes)
        })
        if (active.current && currentKey.current === screenKey) {
          const next = { ...before, saved: true, settings: saved.settings }
          currentDivision.current = next
          setDivision(next)
        }
      })
    writes.current = pending
    await pending
  }
  const save = (changes: Changes, done: string): void => {
    run(async () => {
      await persist(changes)
    }, done).catch(() => undefined)
  }
  const setWindows = (windows: WindowPeriod[], done: string): void => {
    // The periods are checked here as the server checks them, so a date
    // that would overlap another period says why without a round trip.
    try {
      asWindowPeriods(windows)
    } catch (failure) {
      setNotice('')
      setError(`${(failure as Error).message}.`)
      return
    }
    save({ windows }, done)
  }
  const copyFrom = (source: SetupDivision): void => {
    // The copy keeps its place after this division's first window day, and is
    // cut only at the division's own last day: the windows it replaces don't
    // bound it.
    const windows = copyWindowPeriods(source.settings, {
      startsOn: settings.startsOn,
      endsOn: division.divisionDates?.endsOn ?? settings.endsOn
    })
    if (windows.length === 0) {
      setNotice('')
      setError(`${source.name}’s windows all fall after this division ends.`)
      return
    }
    setWindows(windows, `Game windows copied from ${source.name}.`)
  }
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Division Scheduling Constraints
          </Text>
          <Text style={styles.meta}>{division.name}</Text>
        </View>
        <Text style={styles.meta}>Times are local to each field.</Text>
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {notice !== '' && (
          <Text accessibilityLiveRegion="polite" style={styles.notice}>
            {notice}
          </Text>
        )}
        <SectionHeader
          title="Time Windows"
          note={String(settings.windows.length)}
        />
        <Text style={styles.meta}>
          When games may be played each week. A period is in force from its
          start through its end date or, with none, until the next period
          begins. Days no period covers have no games.
        </Text>
        <TimeWindowsEditor
          label="Windows"
          openDefault={WINDOW_OPEN_DEFAULT}
          value={settings.windows}
          today={settings.startsOn}
          // The division's own last day: its settings' dates are its windows'.
          endDate={division.divisionDates?.endsOn ?? settings.endsOn}
          requireEnd
          disabled={busy}
          onChange={windows => {
            setWindows(windows, 'Time windows saved.')
          }}
        />
        {sources.length > 0 && (
          <Button
            label="Copy from another division"
            kind="secondary"
            disabled={busy}
            onPress={() => {
              setCopying(true)
            }}
          />
        )}
        <SectionHeader
          title="Blackout days"
          note={String(settings.blackouts.length)}
        />
        <BlackoutDatesEditor
          value={settings.blackouts}
          disabled={busy}
          today={settings.startsOn}
          empty="No blackout days. Games may be played any day of the division."
          onChange={blackouts => {
            save({ blackouts }, 'Blackout days saved.')
          }}
        />
        <SectionHeader title="Choose required field size" />
        <ActionList bounded>
          {FIELD_SIZES.map(size => (
            <ActionRow
              key={size}
              title={fieldSizeLabel(size)}
              end={
                <Switch
                  accessibilityLabel={`Required field size ${fieldSizeLabel(size)}`}
                  value={settings.fieldSize === size}
                  disabled={busy}
                  onValueChange={() => {
                    if (settings.fieldSize !== size)
                      save(
                        current => ({
                          fieldSize: size,
                          fieldIds: (current.fieldIds ?? []).filter(
                            id =>
                              setup?.fields.some(
                                field =>
                                  field.id === id &&
                                  !field.deleted &&
                                  field.sizes.includes(size)
                              ) === true
                          )
                        }),
                        'Field size saved.'
                      )
                  }}
                />
              }
            />
          ))}
        </ActionList>
        <SectionHeader
          title="Select fields to use"
          actions={[
            {
              label: 'Add field',
              accessibilityLabel: 'Add a field from the registry',
              onPress: () => {
                setPicking(true)
              }
            }
          ]}
        />
        <ListCard>
          {setup?.fields.map(field => {
            const compatible =
              !field.deleted && field.sizes.includes(settings.fieldSize)
            return (
              <View
                key={field.id}
                style={!compatible ? styles.unavailable : undefined}
              >
                <CheckRow
                  label={`${field.name}, ${field.venueName}`}
                  detail={setupFieldDetail(field)}
                  checked={settings.fieldIds?.includes(field.id) ?? false}
                  disabled={busy || !compatible}
                  onToggle={() => {
                    const selecting =
                      settings.fieldIds?.includes(field.id) !== true
                    save(
                      current => ({
                        fieldIds: selecting
                          ? [
                              ...new Set([
                                ...(current.fieldIds ?? []),
                                field.id
                              ])
                            ]
                          : (current.fieldIds ?? []).filter(
                              id => id !== field.id
                            )
                      }),
                      'Fields saved.'
                    )
                  }}
                />
                {!compatible &&
                  settings.fieldIds?.includes(field.id) === true && (
                    <DangerText
                      label="Remove selection"
                      accessibilityLabel={`Remove unavailable selection ${field.name}`}
                      disabled={busy}
                      onPress={() => {
                        save(
                          current => ({
                            fieldIds: (current.fieldIds ?? []).filter(id =>
                              divisionFields(
                                setup.fields.filter(
                                  available => !available.deleted
                                ),
                                current
                              ).some(available => available.id === id)
                            )
                          }),
                          'Fields saved.'
                        )
                      }}
                    />
                  )}
                {!field.ours && setup.addedFieldIds.includes(field.id) && (
                  <DangerText
                    label="Remove"
                    accessibilityLabel={`Remove ${field.name}, ${field.venueName} from the list`}
                    disabled={busy}
                    onPress={() => {
                      run(async () => {
                        await persist(current => ({
                          fieldIds: (current.fieldIds ?? []).filter(
                            id => id !== field.id
                          )
                        }))
                        const next = await client.saveScheduleSetup(leagueId, {
                          divisionIds: setup.divisionIds,
                          fieldIds: liveFieldIds(setup).filter(
                            id => id !== field.id
                          ),
                          // Named, so another admin's added field stays.
                          removedFieldIds: [field.id]
                        })
                        if (active.current && currentKey.current === screenKey)
                          setSetup(next)
                      }, 'Field removed.').catch(() => undefined)
                    }}
                  />
                )}
              </View>
            )
          })}
        </ListCard>
        <SectionHeader
          title="Exhibition teams"
          note={String(division.exhibitionTeams)}
        />
        <Text style={styles.meta}>
          Check the teams that play only exhibition games. Each other team plays
          its exhibition games against them.
        </Text>
        {division.teams.length === 0 ? (
          <Text style={styles.meta}>This division has no teams yet.</Text>
        ) : (
          <ListCard>
            {division.teams.map(team => (
              <CheckRow
                key={team.id}
                label={team.name}
                detail={team.exhibition ? 'Exhibition team' : 'Participant'}
                checked={team.exhibition}
                disabled={busy}
                onToggle={() => {
                  run(async () => {
                    await client.setExhibitionTeam(
                      division.id,
                      team.id,
                      !team.exhibition
                    )
                    const teams = division.teams.map(item =>
                      item.id === team.id
                        ? { ...item, exhibition: !team.exhibition }
                        : item
                    )
                    const flagged = teams.filter(item => item.exhibition).length
                    if (!active.current || currentKey.current !== screenKey)
                      return
                    setDivision({
                      ...currentDivision.current!,
                      teams,
                      exhibitionTeams: flagged,
                      participants: teams.length - flagged
                    })
                  }, `${team.name} saved.`).catch(() => undefined)
                }}
              />
            ))}
          </ListCard>
        )}
      </View>
      {picking && setup != null && (
        <FieldPickerScene
          client={client}
          onClose={() => {
            setPicking(false)
          }}
          onChooseField={chosen => {
            setPicking(false)
            run(async () => {
              const next = await client.saveScheduleSetup(leagueId, {
                divisionIds: setup.divisionIds,
                fieldIds: liveFieldIds(setup),
                addedFieldIds: [chosen.id],
                removedFieldIds: []
              })
              if (active.current && currentKey.current === screenKey)
                setSetup(next)
              await persist(current =>
                chosen.sizes.includes(current.fieldSize)
                  ? {
                      fieldIds: [
                        ...new Set([...(current.fieldIds ?? []), chosen.id])
                      ]
                    }
                  : {}
              )
            }, 'Field added.').catch(() => undefined)
          }}
        />
      )}
      {/*
        Picking a source over windows the division has turns this same sheet
        into the confirmation, rather than closing it and opening another:
        iOS presents one modal at a time, and won't present a second while
        the first is still sliding away.
      */}
      {(copying || replacing != null) && (
        <ChoiceSheet
          {...(replacing == null
            ? {
                title: 'Copy game windows from',
                choices: sources.map(source => ({
                  label: source.name,
                  detail: `${source.year} · ${plural(source.settings.windows.length, 'period')}`,
                  onPress: () => {
                    if (settings.windows.length > 0) setReplacing(source)
                    else copyFrom(source)
                  }
                }))
              }
            : {
                title: 'Replace this division’s game windows?',
                choices: [
                  {
                    label: 'Replace game windows',
                    detail: `${replacing.name}’s windows take the place of this division’s ${plural(settings.windows.length, 'period')}.`,
                    destructive: true,
                    onPress: () => {
                      copyFrom(replacing)
                    }
                  }
                ]
              })}
          onClose={() => {
            setCopying(false)
            setReplacing(null)
          }}
        />
      )}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  headerTitle: {
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  unavailable: { opacity: 0.4 },
  page: { gap: theme.rem(1), paddingBottom: theme.rem(6) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  notice: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  }
}))
