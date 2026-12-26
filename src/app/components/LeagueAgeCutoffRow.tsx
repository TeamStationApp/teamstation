import React, { useRef, useState } from 'react'
import { Text } from 'react-native'

import { useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { CalendarPicker } from './EventScheduleFields'
import { Expanding } from './Expanding'
import { ListRow } from './ListRow'
import { MotionListCard } from './MotionListCard'
import { DialogStack, PickerDialog } from './PickerDialog'
import { StateCrossFade } from './StateCrossFade'
import {
  MOVE_MS,
  REDUCED_MS,
  useLastDefined,
  useStateMotion
} from './stateMotion'

/** Both admin entry points edit the same league-wide reference date. */
export function LeagueAgeCutoffRow({
  value,
  suggestedYear,
  onSave,
  disabled,
  eased
}: {
  value: string | null
  suggestedYear: number
  onSave: (value: string | null) => Promise<void>
  disabled?: boolean
  /** Eases the day chosen in its calendar (`CalendarPicker`). */
  eased?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const [page, setPage] = useState<'edit' | 'calendar' | null>(null)
  // The page it showed goes on showing while the dialog scales away.
  const shown = useLastDefined(page) ?? 'edit'
  const motion = useStateMotion()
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
      {/* Drawn while closed too, so it scales away when it closes. */}
      <PickerDialog visible={page != null} onClose={close}>
        {/* The page and its calendar cross-fade, and the dialog's height eases
            from one to the other, clipped meanwhile. */}
        <Expanding
          open
          resize
          ms={motion.reducedMotion ? REDUCED_MS : MOVE_MS}
          style={{ overflow: 'hidden' }}
        >
          <StateCrossFade
            id={shown}
            layerTestID={id => 'league-age-cutoff-page-' + id}
          >
            {shown === 'calendar' ? (
              <CalendarPicker
                minYear={1}
                keepDayOnYearChange
                eased={eased}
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
                {/* A chosen or cleared date cross-fades, and Clear comes and goes
                    with it. */}
                <MotionListCard>
                  <StateCrossFade key="date" id={choice ?? ''}>
                    <ListRow
                      testID="league-age-cutoff-date"
                      title="Choose date"
                      detail={choice ?? 'Not set'}
                      disabled={busy}
                      onPress={() => {
                        setPage('calendar')
                      }}
                    />
                  </StateCrossFade>
                  <ListRow
                    key="suggest"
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
                      key="clear"
                      testID="league-age-cutoff-clear"
                      title="Clear cutoff"
                      disabled={busy}
                      onPress={() => {
                        setChoice(null)
                      }}
                    />
                  )}
                </MotionListCard>
                <Expanding
                  testID="league-age-cutoff-error"
                  open={error !== ''}
                  gap={theme.rem(1)}
                >
                  <Text
                    accessibilityRole="alert"
                    style={{ color: theme.dangerColor }}
                  >
                    {error}
                  </Text>
                </Expanding>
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
          </StateCrossFade>
        </Expanding>
      </PickerDialog>
    </>
  )
}
