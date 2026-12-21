/**
 * UI MOCKUP ONLY: Schedule Practices step 4, teams × weekdays. Each cell is a
 * check box and a two-line time. Tapping an empty cell checks it all day;
 * tapping a time opens a two-line entry with its text selected, where Enter
 * on the first line goes to the second and Enter on the second commits.
 * "4:30-7" reads as 4:30 PM to 7:00 PM. Held in memory only.
 */
import React, { useEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, TextInput, View } from 'react-native'

import { CheckBox } from '../../components/CheckRow'
import { selectAllAfterFocus } from '../../components/GridNumberCell'
import { cacheStyles, type Theme, useTheme } from '../../theme/ThemeContext'
import { MockTable, type TableColumn, type TableRow } from './MockTable'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const PREF_COLUMN_REM = 8.25

interface Pref {
  on: boolean
  /** Minutes from midnight; 0–1440 is all day. */
  start: number
  end: number
}

function clock(minutes: number): string {
  const m = minutes % 1440
  const h = Math.floor(m / 60)
  const mm = m % 60
  const ampm = h < 12 ? 'AM' : 'PM'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(mm).padStart(2, '0')} ${ampm}`
}

function allDay(pref: Pref): boolean {
  return pref.start === 0 && pref.end === 1440
}

/** One side of a range: an hour, minutes and an AM/PM marker, if any. */
function side(text: string): { h: number; m: number; ampm?: 'am' | 'pm' } | undefined {
  const match = /^\s*(\d{1,2})(?::?(\d{2}))?\s*(a|am|p|pm|noon)?\s*$/i.exec(text)
  if (match == null) return undefined
  const h = Number(match[1])
  const m = match[2] == null ? 0 : Number(match[2])
  if (h < 1 || h > 12 || m > 59) return undefined
  const mark = match[3]?.toLowerCase()
  return {
    h,
    m,
    ampm: mark == null ? undefined : mark.startsWith('a') ? 'am' : 'pm'
  }
}

function toMinutes(s: { h: number; m: number; ampm?: 'am' | 'pm' }, mark?: 'am' | 'pm'): number {
  // An hour from 1 to 9 with no marker is PM, 10 and 11 are AM, 12 is noon.
  const ampm = s.ampm ?? mark ?? (s.h >= 1 && s.h <= 9 ? 'pm' : s.h === 12 ? 'pm' : 'am')
  const h24 = (s.h % 12) + (ampm === 'pm' ? 12 : 0)
  // Snapped to 30 minutes.
  return Math.round((h24 * 60 + s.m) / 30) * 30
}

/** "4:30-7", "1-9 PM", "10 to 11", two lines: start and end in minutes. */
export function parseTimeRange(text: string): { start: number; end: number } | undefined {
  const parts = text.split(/\n|\s*[-–—]\s*|\s+to\s+/i).filter(part => part.trim() !== '')
  if (parts.length !== 2) return undefined
  const a = side(parts[0])
  const b = side(parts[1])
  if (a == null || b == null) return undefined
  // A marker on one side applies to the other when it has none.
  const start = toMinutes(a, a.ampm ?? b.ampm)
  let end = toMinutes(b, b.ampm ?? a.ampm)
  if (end === 0) end = 1440
  if (end <= start) return undefined
  return { start, end }
}

export function PreferredTimesTable({ teams }: { teams: string[] }): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [prefs, setPrefs] = useState<Record<string, Pref>>({})
  const [editing, setEditing] = useState<string>()
  const rows: TableRow[] = teams.map(team => ({ id: team, name: team }))
  const columns: TableColumn[] = DAYS.map(day => ({
    id: day,
    title: day,
    widthRem: PREF_COLUMN_REM
  }))
  const put = (key: string, pref: Pref): void => {
    setPrefs(current => ({ ...current, [key]: pref }))
  }
  return (
    <MockTable
      nameTitle="Team"
      rows={rows}
      columns={columns}
      cell={(row, column) => {
        const key = `${row.id}|${column.id}`
        const pref = prefs[key]
        return (
          <View style={[styles.slot, { width: theme.rem(PREF_COLUMN_REM) }]}>
            {pref == null ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${row.name} ${column.title}: no preference`}
                style={({ pressed }) => [styles.box, styles.empty, pressed && styles.pressed]}
                onPress={() => {
                  put(key, { on: true, start: 0, end: 1440 })
                }}
              />
            ) : (
              <View style={styles.box}>
                <CheckBox
                  label={`${row.name} ${column.title}: preferred`}
                  checked={pref.on}
                  onToggle={() => {
                    put(key, { ...pref, on: !pref.on })
                  }}
                />
                <View style={styles.divider} />
                {editing === key ? (
                  <TimeEntry
                    pref={pref}
                    onDone={next => {
                      if (next != null) put(key, { ...pref, ...next })
                      setEditing(undefined)
                    }}
                  />
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${row.name} ${column.title}: ${allDay(pref) ? 'all day' : `${clock(pref.start)} to ${clock(pref.end)}`}`}
                    style={({ pressed }) => [styles.time, pressed && styles.pressed]}
                    onPress={() => {
                      setEditing(key)
                    }}
                  >
                    <Text style={[styles.timeText, !pref.on && styles.off]}>
                      {allDay(pref) ? 'All' : clock(pref.start)}
                    </Text>
                    <Text style={[styles.timeText, !pref.on && styles.off]}>
                      {allDay(pref) ? 'day' : clock(pref.end)}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        )
      }}
    />
  )
}

/** The two-line entry: start over end, its whole text selected. */
function TimeEntry({
  pref,
  onDone
}: {
  pref: Pref
  onDone: (next: { start: number; end: number } | undefined) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const start = allDay(pref) ? '12:00 AM' : clock(pref.start)
  const end = allDay(pref) ? '12:00 AM' : clock(pref.end)
  const [text, setText] = useState(`${start}\n${end}`)
  const [refused, setRefused] = useState(false)
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const closed = useRef(false)
  useEffect(() => {
    input.current?.focus()
    selectAllAfterFocus(input.current, () => text.length)
    // Selected once, as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const commit = (): void => {
    if (closed.current) return
    if (text.trim() === '12:00 AM\n12:00 AM'.trim()) {
      closed.current = true
      onDone({ start: 0, end: 1440 })
      return
    }
    const parsed = parseTimeRange(text)
    if (parsed == null) {
      setRefused(true)
      return
    }
    closed.current = true
    onDone(parsed)
  }
  return (
    <TextInput
      ref={input}
      multiline
      value={text}
      accessibilityLabel="Preferred practice time, start and end"
      onChangeText={next => {
        setRefused(false)
        setText(next)
      }}
      onKeyPress={event => {
        if (Platform.OS !== 'web') return
        const key = (event.nativeEvent as unknown as { key: string }).key
        if (key === 'Escape') {
          closed.current = true
          onDone(undefined)
        }
        // Enter on the second line commits; on the first it starts the second.
        if (key === 'Enter' && text.includes('\n')) {
          ;(event as unknown as { preventDefault?: () => void }).preventDefault?.()
          commit()
        }
      }}
      onBlur={commit}
      style={[styles.entry, refused && styles.refused]}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  slot: {
    alignSelf: 'stretch' as const,
    paddingHorizontal: theme.rem(0.25),
    paddingVertical: theme.rem(0.375),
    justifyContent: 'center' as const
  },
  box: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    minHeight: theme.rem(3),
    paddingHorizontal: theme.rem(theme.spaceXsRem),
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.inputBorderColor,
    backgroundColor: theme.inputBackgroundColor,
    gap: theme.rem(0.25)
  },
  empty: { borderStyle: 'dashed' as const },
  divider: {
    width: 1,
    alignSelf: 'stretch' as const,
    backgroundColor: theme.inputBorderColor
  },
  time: { flex: 1, justifyContent: 'center' as const, alignItems: 'center' as const },
  timeText: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.inputTextColor
  },
  off: { color: theme.tertiaryTextColor },
  entry: {
    flex: 1,
    alignSelf: 'stretch' as const,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.inputTextColor,
    textAlign: 'center' as const,
    padding: 0,
    borderWidth: 1,
    borderColor: theme.inputFocusBorderColor
  },
  refused: { borderColor: theme.dangerColor, borderWidth: 2 },
  pressed: { opacity: 0.6 }
}))
