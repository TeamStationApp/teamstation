import React, { useRef, useState } from 'react'
import { Text } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { CalendarPicker } from './EventScheduleFields'
import { ListCard } from './ListCard'
import { ListRow } from './ListRow'
import { DialogStack, PickerDialog } from './PickerDialog'

/** Both admin entry points edit the same league-wide reference date. */
export function LeagueAgeCutoffRow({
  value,
  suggestedYear,
  onSave,
  disabled
}: {
  value: string | null
  suggestedYear: number
  onSave: (value: string | null) => Promise<void>
  disabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const [page, setPage] = useState<'edit' | 'calendar' | null>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const suggestion = String(suggestedYear).padStart(4, '0') + '-08-31'
  const close = (): void => {
    if (!saving.current) setPage(null)
  }
  const save = (): void => {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    Promise.resolve(choice)
      .then(onSave)
      .then(() => {
        setPage(null)
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : 'Could not save the cutoff.')
      })
      .finally(() => {
        saving.current = false
        setBusy(false)
      })
  }
  return (
    <>
      <ListRow
        testID="league-age-cutoff-row"
        title="League age cutoff"
        detail={value ?? 'Not set'}
        disabled={disabled}
        onPress={() => {
          setChoice(value)
          setError('')
          setPage('edit')
        }}
      />
      {page != null && (
        <PickerDialog onClose={close}>
          {page === 'calendar' ? (
            <CalendarPicker
              minYear={1}
              keepDayOnYearChange
              value={choice ?? suggestion}
              onChoose={date => {
                setChoice(date)
                setPage('edit')
              }}
              onCancel={() => {
                setPage('edit')
              }}
            />
          ) : (
            <DialogStack>
              <Text
                accessibilityRole="header"
                style={{
                  color: theme.primaryTextColor,
                  fontFamily: theme.boldTextFont
                }}
              >
                League age cutoff
              </Text>
              <Text style={{ color: theme.primaryTextColor }}>
                This date sets league age for every draft in this league.
              </Text>
              <ListCard>
                <ListRow
                  testID="league-age-cutoff-date"
                  title="Choose date"
                  detail={choice ?? 'Not set'}
                  disabled={busy}
                  onPress={() => {
                    setPage('calendar')
                  }}
                />
                <ListRow
                  testID="league-age-cutoff-suggest"
                  title={'Use August 31, ' + suggestedYear}
                  detail="Suggested baseball cutoff"
                  disabled={busy}
                  onPress={() => {
                    setChoice(suggestion)
                  }}
                />
                {choice != null && (
                  <ListRow
                    testID="league-age-cutoff-clear"
                    title="Clear cutoff"
                    disabled={busy}
                    onPress={() => {
                      setChoice(null)
                    }}
                  />
                )}
              </ListCard>
              {error !== '' && (
                <Text
                  accessibilityRole="alert"
                  style={{ color: theme.dangerColor }}
                >
                  {error}
                </Text>
              )}
              <Button
                testID="league-age-cutoff-save"
                label="Save"
                busy={busy}
                disabled={choice === value}
                onPress={save}
              />
              <CancelAction disabled={busy} onPress={close} />
            </DialogStack>
          )}
        </PickerDialog>
      )}
    </>
  )
}
