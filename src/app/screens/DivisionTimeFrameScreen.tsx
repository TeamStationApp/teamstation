import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  formatDateRange,
  presetFrame,
  presetOf,
  type SeasonName
} from '../../common/seasonTimeFrames'
import { Button, ListCard, ListRow, Screen } from '../components'
import { DateRangePicker } from '../components/DateRangePicker'
import { PickerDialog } from '../components/PickerDialog'
import { PillButton } from '../components/PillTabs'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { Wheel } from '../components/Wheel'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** How far either side of the years in play the year wheel reaches. */
export const YEAR_REACH = 50

/**
 * The years the year wheel offers: `YEAR_REACH` either side of the years in
 * play (the one on the pill, this one), inside the calendar's own year
 * field's bounds, 1900 to 9999. A window, so the wheel mounts a hundred-odd
 * rows rather than eight thousand.
 */
export function timeFrameYears(...years: number[]): number[] {
  const first = Math.max(1900, Math.min(...years) - YEAR_REACH)
  const last = Math.min(9999, Math.max(...years) + YEAR_REACH)
  return Array.from({ length: last - first + 1 }, (unused, i) => first + i)
}

interface Range {
  startsOn: string
  endsOn: string
}

/** Whose dates the screen sets: a division's, or a league season's. */
export interface TimeFrameTarget {
  kind: 'division' | 'season'
  id: string
}

/**
 * How a division's dates stand against its season's: taken from it, set over
 * it, or a division with no season, whose dates are simply its own.
 */
type SeasonDates = 'from' | 'overridden' | 'none'

/**
 * A division's or a season's date range, from its settings' Time frame row: a
 * year over a two by two of seasons, or Custom dates. Save writes the range
 * and goes back.
 *
 * A division that takes its season's dates shows them, From the season, and
 * Override, which opens the editor; its Save sets the override. An overridden
 * division can take its season's dates back. Nothing is saved until the read
 * says which of these the division is, and a season's dates are offered for
 * change only to its league's admins.
 */
export function DivisionTimeFrameScreen({
  client,
  target,
  onSaved,
  now = () => new Date()
}: {
  client: TeamStationClient
  target: TimeFrameTarget
  onSaved: () => void
  /** The clock the year opens on when the stored dates are no one season. */
  now?: () => Date
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const handoff = useTitleHandoff('Set date range')
  const { kind, id } = target
  const [year, setYear] = useState(() => now().getFullYear())
  const [season, setSeason] = useState<SeasonName | null>(null)
  const [draft, setDraft] = useState<Range | null>(null)
  const [stored, setStored] = useState<Range | null>(null)
  /** Undefined until the read answers: until then nothing is saved. */
  const [seasonDates, setSeasonDates] = useState<SeasonDates | undefined>()
  /** A season's read says whether the person may change its dates. */
  const [manage, setManage] = useState(true)
  const [overriding, setOverriding] = useState(false)
  const [wheelYear, setWheelYear] = useState<number | null>(null)
  const [custom, setCustom] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  /** The person chose something: the stored range, arriving late, is not put back. */
  const touched = useRef(false)
  useEffect(() => {
    let live = true
    const read = async (): Promise<{
      range: { startsOn: string | null; endsOn: string | null }
      dates: SeasonDates
      canManage: boolean
    }> => {
      if (kind === 'season') {
        const season = await client.season(id)
        return { range: season, dates: 'none', canManage: season.canManage }
      }
      const { group } = await client.group({ kind: 'division', id })
      return {
        range: { startsOn: group.startsOn, endsOn: group.endsOn },
        dates:
          group.season == null
            ? 'none'
            : group.datesOverridden === true
              ? 'overridden'
              : 'from',
        canManage: true
      }
    }
    read().then(
      ({ range, dates, canManage }) => {
        if (!live) return
        setSeasonDates(dates)
        setManage(canManage)
        const { startsOn, endsOn } = range
        if (startsOn == null || endsOn == null) return
        setStored({ startsOn, endsOn })
        if (touched.current) return
        setDraft({ startsOn, endsOn })
        const preset = presetOf(startsOn, endsOn)
        if (preset != null) {
          setYear(preset.year)
          setSeason(preset.season)
        }
      },
      (caught: unknown) => {
        if (live)
          setError(
            caught instanceof Error
              ? caught.message
              : `The ${kind} did not load.`
          )
      }
    )
    return () => {
      live = false
    }
  }, [client, kind, id])
  const choose = (name: SeasonName): void => {
    touched.current = true
    setSeason(name)
    setDraft(presetFrame(year, name))
  }
  /** A season pill's pressed state, selection and accessible name. */
  const seasonProps = (
    name: SeasonName
  ): Pick<
    React.ComponentProps<typeof PillButton>,
    'accessibilityLabel' | 'selected' | 'onPress' | 'role'
  > => ({
    // A tab: the one season chosen reads as selected.
    role: 'tab',
    accessibilityLabel: `${name} ${year}`,
    selected: season === name,
    onPress: () => {
      choose(name)
    }
  })
  const save = async (): Promise<void> => {
    if (draft == null || seasonDates == null || saving) return
    setSaving(true)
    setError('')
    try {
      // A season division's own dates set its override.
      if (kind === 'season') await client.updateSeason(id, draft)
      else await client.updateGroup({ kind: 'division', id }, draft)
      onSaved()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'The dates were not saved.'
      )
      setSaving(false)
    }
  }
  /** An overridden division takes its season's dates back. */
  const takeSeasonDates = async (): Promise<void> => {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await client.updateGroup(
        { kind: 'division', id },
        { datesOverridden: false }
      )
      onSaved()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'The dates were not saved.'
      )
      setSaving(false)
    }
  }
  // Taken from the season, the dates are shown until Override opens them.
  const fromSeason = seasonDates === 'from' && !overriding
  if (!manage)
    return (
      <Screen onScroll={handoff.handleScroll}>
        <View style={styles.page}>
          <View ref={handoff.ref} collapsable={false}>
            <Text style={styles.title} accessibilityRole="header">
              Set date range
            </Text>
          </View>
          <Text style={styles.hint}>
            Only a current administrator can change these settings.
          </Text>
        </View>
      </Screen>
    )
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            Set date range
          </Text>
        </View>
        {fromSeason && (
          <>
            <ListCard>
              <ListRow
                title={
                  stored == null
                    ? 'Loading…'
                    : formatDateRange(stored.startsOn, stored.endsOn)
                }
                subtitle="From the season"
              />
            </ListCard>
            <Button
              label="Override"
              kind="secondary"
              onPress={() => {
                setOverriding(true)
              }}
            />
          </>
        )}
        {!fromSeason && (
          <View testID="time-frame-presets" style={styles.presets}>
            <View style={styles.year}>
              <PillButton
                label={String(year)}
                accessibilityLabel={`Year ${year}`}
                selected={false}
                onPress={() => {
                  setWheelYear(year)
                }}
              />
            </View>
            {/* Two by two: Winter and Spring, then Summer and Fall. */}
            <View style={styles.row}>
              <View style={styles.cell}>
                <PillButton label="Winter" {...seasonProps('Winter')} />
              </View>
              <View style={styles.cell}>
                <PillButton label="Spring" {...seasonProps('Spring')} />
              </View>
            </View>
            <View style={styles.row}>
              <View style={styles.cell}>
                <PillButton label="Summer" {...seasonProps('Summer')} />
              </View>
              <View style={styles.cell}>
                <PillButton label="Fall" {...seasonProps('Fall')} />
              </View>
            </View>
          </View>
        )}
        {!fromSeason && (
          <ListCard>
            <ListRow
              title="Custom"
              subtitle={
                draft != null && season == null
                  ? formatDateRange(draft.startsOn, draft.endsOn)
                  : undefined
              }
              onPress={() => {
                setCustom(open => !open)
              }}
            />
            {custom && (
              <DateRangePicker
                // It reads `initial` when it mounts: a season or a year chosen
                // while it is open shows there too. With no range yet, it opens
                // on the same clock as the year.
                key={
                  draft == null ? 'none' : `${draft.startsOn}:${draft.endsOn}`
                }
                initial={draft ?? undefined}
                now={now()}
                onChoose={range => {
                  touched.current = true
                  setDraft(range)
                  const preset = presetOf(range.startsOn, range.endsOn)
                  setSeason(preset?.year === year ? preset.season : null)
                }}
                onCancel={() => {
                  setCustom(false)
                }}
              />
            )}
          </ListCard>
        )}
        <Text style={styles.hint}>
          {kind === 'season'
            ? 'Its divisions take these dates, unless one overrides them. Editing them does not move scheduled games.'
            : 'Editing this reference time frame does not move scheduled games.'}
        </Text>
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {!fromSeason && (
          <Button
            label="Save"
            busy={saving}
            disabled={draft == null || seasonDates == null}
            onPress={() => {
              save().catch(() => undefined)
            }}
          />
        )}
        {seasonDates === 'overridden' && (
          <Button
            label="Use the season's dates"
            kind="secondary"
            disabled={saving}
            onPress={() => {
              takeSeasonDates().catch(() => undefined)
            }}
          />
        )}
      </View>
      {wheelYear != null && (
        <PickerDialog
          onClose={() => {
            setWheelYear(null)
          }}
        >
          <View style={styles.wheel}>
            <Wheel
              label="Year"
              testID="time-frame-year"
              options={timeFrameYears(year, now().getFullYear())}
              value={wheelYear}
              onChange={setWheelYear}
            />
          </View>
          <Button
            label="Done"
            onPress={() => {
              touched.current = true
              setYear(wheelYear)
              if (season != null) setDraft(presetFrame(wheelYear, season))
              setWheelYear(null)
            }}
          />
        </PickerDialog>
      )}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // The screen's own padding is the page's, as on division settings, so the
  // date picker under Custom has the full width for its seven columns.
  page: {
    gap: theme.rem(1)
  },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5)
  },
  presets: {
    gap: theme.rem(0.25)
  },
  // The year sits centred over the gap between the top two pills.
  year: {
    alignItems: 'center' as const
  },
  row: {
    flexDirection: 'row' as const,
    gap: theme.rem(0.75)
  },
  cell: {
    flex: 1
  },
  wheel: {
    alignItems: 'center' as const,
    marginBottom: theme.rem(1)
  },
  hint: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont
  },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont
  }
}))
