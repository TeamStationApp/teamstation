import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, type ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { SetupField } from '../../common/divisionScheduling'
import {
  asPracticeSettings,
  MAX_SHARE_TEAMS,
  PRACTICE_MINUTES,
  type PracticeBlock,
  type PracticeSettings
} from '../../common/practiceSettings'
import { namedByVenue, placeLabel } from '../../common/venues'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  StepHeader,
  stepNumbers
} from '../components'
import { CardThemeScope } from '../components/ActionRow'
import { BlackoutDatesEditor } from '../components/BlackoutDatesEditor'
import { BluePillButton } from '../components/BluePillButton'
import { CheckRow } from '../components/CheckRow'
import { ChoiceSheet } from '../components/ChoiceSheet'
import {
  allDay,
  type DateWindowRange,
  DateWindowsEditor,
  sameJson
} from '../components/DateWindowsEditor'
import { scrollPageToKeyboard } from '../components/GridNumberCell'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { FieldPickerScene } from './FieldPickerScene'
import { PreferredTimesTable } from './schedulingMock/PreferredTimesTable'
import {
  savePracticeDraft,
  waitForPracticeSettings
} from './practiceSettingsWrites'

type Field = Pick<
  SetupField,
  'id' | 'name' | 'venueName' | 'byVenue' | 'deleted'
>

const lengths = Array.from(
  { length: (PRACTICE_MINUTES.max - PRACTICE_MINUTES.min) / 30 + 1 },
  (_, i) => PRACTICE_MINUTES.min + i * 30
)

/** How many other teams may share a team's practice slot: none up to the most. */
const shares = Array.from({ length: MAX_SHARE_TEAMS + 1 }, (_, i) => i)

/** `shown` when `next` says the same, so what draws it does not draw again. */
function kept<T>(shown: T, next: T): T {
  return sameJson(shown, next) ? shown : next
}

/**
 * `next` with the blackouts `shown` has when they say the same: an edit
 * elsewhere, or a save's answer (the server's parse, all new objects), draws
 * no blackout. The windows' editor keeps its windows itself.
 */
function keepUnchanged(
  shown: PracticeSettings,
  next: PracticeSettings
): PracticeSettings {
  return {
    ...next,
    blackouts: kept(shown.blackouts, next.blackouts),
    timedBlackouts: kept(shown.timedBlackouts, next.timedBlackouts)
  }
}

/** A window the calendar adds: every day on, all day, one weekday practice. */
function makeBlock(range: DateWindowRange): PracticeBlock {
  return {
    ...allDay(range),
    // The calendar always gives a practice window its last day.
    until: range.until!,
    weekdayPractices: 1,
    weekendPractices: 0
  }
}

/** Throws why a division's practices can't keep these windows. */
function checkBlocks(blocks: PracticeBlock[]): void {
  asPracticeSettings({ blocks })
}

/** A window's own rows: how many practices a week it holds. */
function practiceRows(
  block: PracticeBlock,
  update: (patch: Partial<PracticeBlock>) => void
): React.ReactElement[] {
  return [
    <SettingStepperRow
      key="weekday"
      label="Weekday practices per week"
      steps={[0, 1, 2, 3, 4, 5, 6, 7]}
      value={block.weekdayPractices}
      onChange={weekdayPractices => {
        update({ weekdayPractices })
      }}
    />,
    <SettingStepperRow
      key="weekend"
      label="Weekend practices per week"
      steps={[0, 1, 2]}
      value={block.weekendPractices}
      onChange={weekendPractices => {
        update({ weekendPractices })
      }}
    />
  ]
}

const blockTestID = (index: number): string => `practice-block-${index + 1}`

/** Every step the screen shows, numbered in this order. */
const STEPS = stepNumbers(['fields', 'windows', 'blackouts', 'preferences'])

/** UI MOCKUP ONLY: a window's own practice settings, held in memory by its first day. */
interface WindowPractice {
  minutes: number
  sameSlot: boolean
  shareTeams: number
}

/**
 * The name of what opens the registry: the first step's header action while
 * it lists a field, or the pill under it while it lists none.
 */
const ADD_FIELD_NAME = 'Add a practice field from the registry'

/** Show edits immediately and save validated snapshots in order for each division. */
export function DivisionPracticesScreen({
  client,
  leagueId,
  divisionId
}: {
  client: TeamStationClient
  leagueId: string
  divisionId: string
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const handoff = useTitleHandoff('Schedule Practices')
  const [settings, setSettings] = useState<PracticeSettings>()
  const [fields, setFields] = useState<Field[]>([])
  const [division, setDivision] = useState<{ name: string; start: string; teams: string[] }>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [picking, setPicking] = useState(false)
  // The window whose practice length is being chosen, by its first day.
  const [length, setLength] = useState<string>()
  const [perWindow, setPerWindow] = useState<Record<string, WindowPractice>>({})
  const session = useRef<
    | {
        /** The division it edits, which the screen may since have left. */
        divisionId: string
        saved: PracticeSettings
        draft: PracticeSettings
        /** The fields its edits chose that no answer has listed yet. */
        added: string[]
      }
    | undefined
  >(undefined)
  // The session the effect's cleanup closed, so a save asked in a cleanup
  // (a week's, as the screen goes) still goes out.
  const closed = useRef<typeof session.current>(undefined)
  // How many saves sent from this screen are unanswered: the weeks read busy
  // until none is.
  const [unanswered, setUnanswered] = useState(0)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const count = (step: number): void => {
    if (open.current) setUnanswered(sent => sent + step)
  }
  // A week's field low on the screen scrolls above a phone's keyboard.
  const page = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const scrollToKeyboard = useMemo(() => scrollPageToKeyboard(page), [])
  useEffect(() => {
    let active = true
    setSettings(undefined)
    setError('')
    Promise.all([
      client.scheduleSetup(leagueId),
      waitForPracticeSettings(client, [divisionId]).then(
        async () => await client.practiceSettings(divisionId)
      )
    ])
      .then(([setup, { selectedFields, ...saved }]) => {
        if (!active) return
        const division = setup.divisions.find(item => item.id === divisionId)
        if (division == null)
          throw new Error('This division is no longer part of the league.')
        setDivision({
          name: division.name,
          start: division.divisionDates?.startsOn ?? division.settings.startsOn,
          teams: division.teams.map(team => team.name)
        })
        setFields([
          ...new Map(
            [...setup.fields, ...selectedFields].map(field => [field.id, field])
          ).values()
        ])
        session.current = { divisionId, saved, draft: saved, added: [] }
        setSettings(saved)
      })
      .catch((cause: unknown) => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : 'The practice settings could not load.'
          )
      })
    return () => {
      active = false
      closed.current = session.current
      session.current = undefined
    }
  }, [client, leagueId, divisionId, retry])
  /** Saves the draft with `change` made, whether the screen is still open or not. */
  const persist = (
    change: (before: PracticeSettings) => PracticeSettings
  ): void => {
    const target = session.current ?? closed.current
    if (target == null) return
    const showError = (cause: unknown): void => {
      setError(
        cause instanceof Error
          ? cause.message
          : 'The practice settings could not be saved.'
      )
    }
    let next: PracticeSettings
    try {
      next = keepUnchanged(
        target.draft,
        asPracticeSettings(change(target.draft))
      )
    } catch (cause) {
      showError(cause)
      return
    }
    // The fields an edit chose join the league's list with the save. One
    // the screen held from before is not named, so one another admin turned
    // off since stays off: the answer leaves it out, and so does the screen.
    target.added = [
      ...target.added,
      ...next.fieldIds.filter(
        id => !target.draft.fieldIds.includes(id) && !target.added.includes(id)
      )
    ]
    const addedFieldIds = next.fieldIds.filter(id => target.added.includes(id))
    target.draft = next
    setSettings(next)
    setError('')
    count(1)
    savePracticeDraft(client, target.divisionId, next, addedFieldIds).then(
      saved => {
        count(-1)
        target.added = target.added.filter(id => !saved.fieldIds.includes(id))
        target.saved = keepUnchanged(target.draft, saved)
        if (session.current === target && target.draft === next) {
          target.draft = target.saved
          setSettings(target.saved)
        }
      },
      (cause: unknown) => {
        count(-1)
        if (session.current === target && target.draft === next) {
          target.draft = target.saved
          setSettings(target.saved)
          showError(cause)
        }
      }
    )
  }
  // A field gone from the registry stays listed while it is still chosen, so
  // it can be let go.
  const listed =
    settings == null
      ? []
      : fields.filter(
          field => !field.deleted || settings.fieldIds.includes(field.id)
        )
  const pickField = (): void => {
    setPicking(true)
  }
  const toggle = (field: Field): void => {
    const id = field.id
    persist(before => ({
      ...before,
      fieldIds: before.fieldIds.includes(id)
        ? before.fieldIds.filter(
            selected =>
              selected !== id &&
              (!field.deleted ||
                fields.some(other => other.id === selected && !other.deleted))
          )
        : [...before.fieldIds, id]
    }))
  }
  return (
    <Screen scrollRef={page} onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref}>
          <Text accessibilityRole="header" style={styles.title}>
            Schedule Practices
          </Text>
          {division != null && <Text style={styles.meta}>{division.name}</Text>}
        </View>
        {error !== '' && (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        )}
        {settings == null || division == null ? (
          error === '' ? (
            <ActivityIndicator accessibilityLabel="Loading practice settings" />
          ) : (
            <Button
              label="Retry"
              onPress={() => {
                setRetry(n => n + 1)
              }}
            />
          )
        ) : (
          <>
            <StepHeader
              step={STEPS.fields}
              title="Select practice fields"
              // With no row, the pill below adds the first field.
              actions={
                listed.length > 0
                  ? [
                      {
                        label: 'Add field',
                        accessibilityLabel: ADD_FIELD_NAME,
                        onPress: pickField
                      }
                    ]
                  : undefined
              }
            />
            {listed.length > 0 ? (
              <CardThemeScope>
                <ListCard>
                  {listed.map(field => (
                    <CheckRow
                      key={field.id}
                      label={placeLabel(field)}
                      // The label names the venue, so a live field needs no
                      // detail.
                      detail={field.deleted ? 'Unavailable' : undefined}
                      checked={settings.fieldIds.includes(field.id)}
                      onToggle={() => {
                        toggle(field)
                      }}
                    />
                  ))}
                </ListCard>
              </CardThemeScope>
            ) : (
              <BluePillButton
                label="Add Field"
                accessibilityLabel={ADD_FIELD_NAME}
                onPress={pickField}
              />
            )}
            <StepHeader
              step={STEPS.windows}
              title="Date windows"
              note={String(settings.blocks.length)}
            />
            <DateWindowsEditor
              label="Date window"
              today={division.start}
              value={settings.blocks}
              empty="No date windows. No practices can be scheduled."
              requireEnd
              minuteStep={30}
              make={makeBlock}
              validate={checkBlocks}
              rows={(block, update) => {
                const own: WindowPractice = perWindow[block.from] ?? {
                  minutes: settings.practiceMinutes,
                  sameSlot: settings.sameSlot,
                  shareTeams: settings.shareTeams
                }
                const put = (patch: Partial<WindowPractice>): void => {
                  setPerWindow(current => ({
                    ...current,
                    [block.from]: { ...own, ...patch }
                  }))
                }
                return [
                  ...practiceRows(block, update),
                  <PracticeLengthRow
                    key="length"
                    minutes={own.minutes}
                    onPress={() => {
                      setLength(block.from)
                    }}
                  />,
                  <SettingToggleRow
                    key="sameSlot"
                    label="Prefer same day each week"
                    value={own.sameSlot}
                    onChange={sameSlot => {
                      put({ sameSlot })
                    }}
                  />,
                  <SettingStepperRow
                    key="share"
                    label="Number of other teams to share practice time and field"
                    steps={shares}
                    value={own.shareTeams}
                    onChange={shareTeams => {
                      put({ shareTeams })
                    }}
                  />
                ]
              }}
              testID={blockTestID}
              saving={unanswered > 0}
              scrollToKeyboard={scrollToKeyboard}
              onChange={blocks => {
                persist(before => ({ ...before, blocks }))
              }}
            />
            <StepHeader
              step={STEPS.blackouts}
              title="Blackout dates"
              note={String(
                settings.blackouts.length + settings.timedBlackouts.length
              )}
            />
            <BlackoutDatesEditor
              today={division.start}
              value={settings.blackouts}
              timedValue={settings.timedBlackouts}
              onChange={blackouts => {
                persist(before => ({ ...before, blackouts }))
              }}
              onTimedChange={timedBlackouts => {
                persist(before => ({ ...before, timedBlackouts }))
              }}
            />
            <StepHeader
              step={STEPS.preferences}
              title="Preferred practice times"
              note={String(division.teams.length)}
            />
            <Text style={styles.preferenceNote}>
              Preferences, not promises: the scheduler uses them when it can
              and cannot guarantee them.
            </Text>
            <PreferredTimesTable teams={division.teams} />
          </>
        )}
      </View>
      {picking && (
        <FieldPickerScene
          client={client}
          onClose={() => {
            setPicking(false)
          }}
          onChooseField={(field, venue) => {
            setPicking(false)
            setFields(previous =>
              previous.some(item => item.id === field.id)
                ? previous
                : [
                    ...previous,
                    {
                      id: field.id,
                      name: field.name,
                      venueName: venue.name,
                      byVenue: namedByVenue(field, venue.fields),
                      deleted: false
                    }
                  ]
            )
            persist(before => ({
              ...before,
              fieldIds: [...new Set([...before.fieldIds, field.id])]
            }))
          }}
        />
      )}
      {length != null && settings != null && (
        <ChoiceSheet
          title="Practice length"
          scrollable
          choices={lengths.map(minutes => ({
            label: `${minutes} minutes`,
            selected:
              (perWindow[length]?.minutes ?? settings.practiceMinutes) ===
              minutes,
            onPress: () => {
              setPerWindow(current => ({
                ...current,
                [length]: {
                  minutes,
                  sameSlot: current[length]?.sameSlot ?? settings.sameSlot,
                  shareTeams:
                    current[length]?.shareTeams ?? settings.shareTeams
                }
              }))
            }
          }))}
          onClose={() => {
            setLength(undefined)
          }}
        />
      )}
    </Screen>
  )
}

/**
 * The practice length's row, its value drawn in the colours of the card it
 * sits on rather than the screen's.
 */
function PracticeLengthRow({
  minutes,
  onPress
}: {
  minutes: number
  onPress: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <ListRow
      title="Practice length"
      accessibilityLabel="Practice length"
      end={<Text style={styles.value}>{minutes} minutes</Text>}
      onPress={onPress}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  value: {
    maxWidth: '60%' as const,
    textAlign: 'right' as const,
    color: theme.linkTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1)
  },
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: { fontFamily: theme.regularTextFont, color: theme.secondaryTextColor },
  error: { color: theme.dangerColor },
  preferenceNote: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
