import React, { useState } from 'react'
import { Text } from 'react-native'

import { localCalendarDate } from '../../common/leagueAge'
import { emptyPlayerForm, playerFormError } from '../../common/playerForm'
import { Button, ListCard, ListRow } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CalendarPicker } from '../components/EventScheduleFields'
import { Expanding } from '../components/Expanding'
import { MotionListCard } from '../components/MotionListCard'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import { PlayerForm } from '../components/PlayerForm'
import { StateCrossFade } from '../components/StateCrossFade'
import { MOVE_MS, REDUCED_MS, useStateMotion } from '../components/stateMotion'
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
  | {
      kind: 'create'
      onCreate: (player: NewLeaguePlayer) => void
      /** The names the form opens with, such as those just searched for. */
      name?: Pick<NewLeaguePlayer, 'firstName' | 'lastName'>
      /** What creates the player; `Add to pool` by default. */
      saveLabel?: string
      /** Takes the form's place, such as the players who have that name. */
      review?: React.ReactElement
    }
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
            team or division to identify the player in pool search.
          </Text>
          <Button
            label="Find by team or division"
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
  const [form, setForm] = useState(() => ({
    ...emptyPlayerForm(),
    ...(props.kind === 'create' && props.name)
  }))
  const [date, setDate] = useState(
    props.kind === 'edit' ? props.savedDate : null
  )
  const [number, setNumber] = useState(
    props.kind === 'edit' ? props.number : ''
  )
  const [choosing, setChoosing] = useState(false)
  // The error line grows in and collapses, and the dialog moves with its
  // height (`ui-state-animation`).
  const motion = useStateMotion()
  const alert = (text: string): React.ReactElement => (
    <Expanding
      testID="assessment-dialog-error"
      open={text !== ''}
      gap={theme.rem(1)}
    >
      <Text accessibilityRole="alert" style={s.error}>
        {text}
      </Text>
    </Expanding>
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
  // Its three pages: the form, its calendar, and the choice after another
  // administrator's change, which comes again should they change it again.
  let page = choosing ? 'calendar' : 'form'
  let body: React.ReactNode
  if (props.kind === 'edit' && props.pendingDate !== undefined) {
    const pendingDate = props.pendingDate
    page = 'conflict:' + (props.savedDate ?? '')
    body = (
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
        <Button
          label="Apply my change"
          busy={props.busy}
          onPress={() => {
            props.onSave({ number, date: pendingDate })
          }}
        />
        <CancelAction
          label="Keep saved date"
          disabled={props.busy}
          onPress={close}
        />
      </DialogStack>
    )
  } else if (props.kind === 'create' && props.review != null) {
    page = 'review'
    body = props.review
  } else if (choosing) {
    body = (
      <CalendarPicker
        value={date ?? today}
        onChoose={value => {
          setDate(value)
          setChoosing(false)
        }}
        onCancel={close}
      />
    )
  } else {
    body = (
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
          // A cleared date cross-fades to Not set as its Clear row collapses.
          <MotionListCard>
            <StateCrossFade key="date" id={date ?? ''}>
              <ListRow
                testID="registration-birth-date"
                title="Birth date (optional)"
                detail={date ?? 'Not set'}
                disabled={props.busy}
                onPress={() => {
                  setChoosing(true)
                }}
              />
            </StateCrossFade>
            {date != null && (
              <ListRow
                key="clear"
                testID="registration-birth-date-clear"
                title="Clear birth date"
                disabled={props.busy}
                onPress={() => {
                  setDate(null)
                }}
              />
            )}
          </MotionListCard>
        )}
        {alert(error)}
        <Button
          testID="registration-save"
          label={
            props.kind === 'create'
              ? (props.saveLabel ?? 'Add to pool')
              : 'Save'
          }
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
        {props.kind === 'edit' && (
          <Button
            kind="text"
            label="Remove player"
            textColor={theme.dangerColor}
            disabled={props.busy}
            onPress={props.onRemove}
          />
        )}
        <CancelAction disabled={props.busy} onPress={close} />
      </DialogStack>
    )
  }
  return (
    <PickerDialog visible={props.visible} onClose={close}>
      {/* The pages cross-fade, and the dialog's height eases from one to the
          next, as the Create draft dialog's do. It always clips, so the
          taller page never spills into the dialog's scroller. */}
      <Expanding
        open
        resize
        ms={motion.reducedMotion ? REDUCED_MS : MOVE_MS}
        style={{ overflow: 'hidden' }}
      >
        <StateCrossFade id={page} layerTestID={id => 'registration-page-' + id}>
          {body}
        </StateCrossFade>
      </Expanding>
    </PickerDialog>
  )
}
