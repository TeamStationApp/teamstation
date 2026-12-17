import React, { useState } from 'react'
import { Text } from 'react-native'
import Animated from 'react-native-reanimated'

import { localCalendarDate } from '../../common/leagueAge'
import { emptyPlayerForm, playerFormError } from '../../common/playerForm'
import { Button, ListCard, ListRow } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CalendarPicker } from '../components/EventScheduleFields'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { PlayerForm } from '../components/PlayerForm'
import { useStateMotion } from '../components/stateMotion'
import { TextField } from '../components/TextField'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

export interface NewLeaguePlayer {
  firstName: string
  lastName: string
  birthDate?: string
}

/** What the player dialog saves: the tryout number's text and the birth date. */
export interface PlayerDetails {
  number: string
  date: string | null
}

type Props = {
  /** Whether it is open; kept drawn with this off, it scales away. */
  visible?: boolean
  busy: boolean
  error: string
  onClose: () => void
  /** The clock "today" is read from; the device's own unless a test sets it. */
  now?: () => Date
} & (
  | { kind: 'create'; onCreate: (player: NewLeaguePlayer) => void }
  | {
      /**
       * An assessment's player: the tryout number, the league registration's
       * birth date, and the way to remove the player.
       */
      kind: 'edit'
      playerName: string
      /** The saved tryout number, as its field reads it. */
      number: string
      savedDate: string | null
      /**
       * Set after another administrator changed the registration: the date
       * this one chose, offered again over the saved one.
       */
      pendingDate?: string | null
      /**
       * The registration could not be read (a closed or disabled account):
       * the birth date shows as unavailable and cannot be chosen.
       */
      dateUnavailable?: boolean
      onSave: (details: PlayerDetails) => void
      onRemove: () => void
    }
)

interface MatchRow {
  userId: string
  name: string
  sources?: string[]
  enrolled?: boolean
  number?: number | null
}

/** Only offer a direct write when the information shown distinguishes the person. */
export function RegistrationMatchRows<T extends MatchRow>({
  matches,
  disabled,
  onChoose,
  onFind,
  findDisabled
}: {
  matches: T[]
  disabled: (match: T) => boolean
  onChoose: (match: T) => void
  onFind: () => void
  findDisabled: boolean
}): React.ReactElement {
  const s = useUmpireStyles()
  const rows = matches.map(match => {
    const detail = [
      match.enrolled === true ? 'Already enrolled' : 'Existing player'
    ]
    if (matches.length > 1 && match.number != null)
      detail.push('#' + match.number)
    detail.push(...(match.sources ?? []))
    const subtitle = detail.join(' · ')
    return {
      match,
      subtitle,
      label: JSON.stringify([match.name, subtitle]).toLowerCase()
    }
  })
  const labels = rows.map(row => row.label)
  const distinct = rows.filter(
    row => labels.indexOf(row.label) === labels.lastIndexOf(row.label)
  )
  return (
    <>
      {distinct.length > 0 && (
        <ListCard>
          {distinct.map(({ match, subtitle }) => (
            <ListRow
              key={match.userId}
              title={match.name}
              subtitle={subtitle}
              disabled={disabled(match)}
              onPress={() => {
                onChoose(match)
              }}
            />
          ))}
        </ListCard>
      )}
      {distinct.length < rows.length && (
        <>
          <Text style={s.hint}>
            Some players have the same name and registration details. Use their
            team or season to identify the player in pool search.
          </Text>
          <Button
            label="Find by team or season"
            kind="secondary"
            disabled={findDisabled}
            onPress={onFind}
          />
        </>
      )}
    </>
  )
}

export function PlayerRegistrationDialog(props: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [form, setForm] = useState(emptyPlayerForm)
  const [date, setDate] = useState(
    props.kind === 'edit' ? props.savedDate : null
  )
  const [number, setNumber] = useState(
    props.kind === 'edit' ? props.number : ''
  )
  const [choosing, setChoosing] = useState(false)
  // The error line grows in and what is under it moves down; the calendar
  // cross-fades with the form (`ui-state-animation`).
  const motion = useStateMotion()
  const alert = (text: string): React.ReactNode =>
    text !== '' && (
      <Animated.Text
        entering={motion.entering}
        exiting={motion.exiting}
        layout={motion.layout}
        accessibilityRole="alert"
        style={s.error}
      >
        {text}
      </Animated.Text>
    )
  // Today where the device is: the UTC date is a day off for the evening
  // west of UTC and the morning east of it.
  const today = localCalendarDate(props.now?.())
  const future = date != null && date > today
  const error = future ? 'Choose a birth date on or before today.' : props.error
  const close = (): void => {
    if (props.busy) return
    if (choosing) setChoosing(false)
    else props.onClose()
  }
  if (props.kind === 'edit' && props.pendingDate !== undefined) {
    const pendingDate = props.pendingDate
    return (
      <PickerDialog visible={props.visible} onClose={close}>
        <DialogStack>
          <UmpireHeading>{props.playerName}</UmpireHeading>
          <Text style={s.text}>
            Another administrator changed this registration.
          </Text>
          <ListCard>
            <ListRow
              title="Current birth date"
              detail={props.savedDate ?? 'Not set'}
            />
            <ListRow
              title="Your change"
              detail={pendingDate ?? 'Clear birth date'}
            />
          </ListCard>
          {alert(error)}
          <Animated.View layout={motion.layout}>
            <Button
              label="Apply my change"
              busy={props.busy}
              onPress={() => {
                props.onSave({ number, date: pendingDate })
              }}
            />
          </Animated.View>
          <Animated.View layout={motion.layout}>
            <CancelAction
              label="Keep saved date"
              disabled={props.busy}
              onPress={close}
            />
          </Animated.View>
        </DialogStack>
      </PickerDialog>
    )
  }
  return (
    <PickerDialog visible={props.visible} onClose={close}>
      {choosing ? (
        <Animated.View
          key="calendar"
          entering={motion.entering}
          exiting={motion.exiting}
        >
          <CalendarPicker
            value={date ?? today}
            onChoose={value => {
              setDate(value)
              setChoosing(false)
            }}
            onCancel={close}
          />
        </Animated.View>
      ) : (
        <Animated.View
          key="form"
          entering={motion.entering}
          exiting={motion.exiting}
        >
          <DialogStack>
            <UmpireHeading>
              {props.kind === 'create' ? 'Create player' : props.playerName}
            </UmpireHeading>
            {props.kind === 'create' ? (
              <PlayerForm
                value={form}
                onChange={setForm}
                fields={{
                  name: 'edit',
                  hands: 'hidden',
                  jersey: false,
                  positions: false
                }}
              />
            ) : (
              <TextField
                label="Tryout number"
                keyboardType="number-pad"
                value={number}
                onChangeText={setNumber}
              />
            )}
            {props.kind === 'edit' && props.dateUnavailable === true ? (
              <Text testID="registration-birth-date-unavailable" style={s.hint}>
                Birth date unavailable: this player’s account is closed.
              </Text>
            ) : (
              <ListCard>
                <ListRow
                  testID="registration-birth-date"
                  title="Birth date (optional)"
                  detail={date ?? 'Not set'}
                  disabled={props.busy}
                  onPress={() => {
                    setChoosing(true)
                  }}
                />
                {date != null && (
                  <Animated.View
                    entering={motion.entering}
                    exiting={motion.exiting}
                  >
                    <ListRow
                      testID="registration-birth-date-clear"
                      title="Clear birth date"
                      disabled={props.busy}
                      onPress={() => {
                        setDate(null)
                      }}
                    />
                  </Animated.View>
                )}
              </ListCard>
            )}
            {alert(error)}
            <Animated.View layout={motion.layout}>
              <Button
                testID="registration-save"
                label={props.kind === 'create' ? 'Add to pool' : 'Save'}
                disabled={
                  future ||
                  (props.kind === 'create'
                    ? playerFormError(form, { nameRequired: true }) != null
                    : !/^\d*$/.test(number) ||
                      (date === props.savedDate && number === props.number))
                }
                busy={props.busy}
                onPress={() => {
                  if (props.kind === 'edit') props.onSave({ number, date })
                  else
                    props.onCreate({
                      firstName: form.firstName,
                      lastName: form.lastName,
                      ...(date == null ? {} : { birthDate: date })
                    })
                }}
              />
            </Animated.View>
            {props.kind === 'edit' && (
              <Animated.View layout={motion.layout}>
                <Button
                  kind="text"
                  label="Remove player"
                  textColor={theme.dangerColor}
                  disabled={props.busy}
                  onPress={props.onRemove}
                />
              </Animated.View>
            )}
            <Animated.View layout={motion.layout}>
              <CancelAction disabled={props.busy} onPress={close} />
            </Animated.View>
          </DialogStack>
        </Animated.View>
      )}
    </PickerDialog>
  )
}
