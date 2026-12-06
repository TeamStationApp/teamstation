import React, { useState } from 'react'
import { Text } from 'react-native'

import { emptyPlayerForm, playerFormError } from '../../common/playerForm'
import { Button, ListCard, ListRow } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CalendarPicker } from '../components/EventScheduleFields'
import { PickerDialog } from '../components/PickerDialog'
import { PlayerForm } from '../components/PlayerForm'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

export interface NewLeaguePlayer {
  firstName: string
  lastName: string
  birthDate?: string
}

type Props = {
  busy: boolean
  error: string
  onClose: () => void
} & (
  | { kind: 'create'; onCreate: (player: NewLeaguePlayer) => void }
  | {
      kind: 'edit'
      playerName: string
      savedDate: string | null
      pendingDate?: string | null
      onSave: (date: string | null) => void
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
  const [form, setForm] = useState(emptyPlayerForm)
  const [date, setDate] = useState(
    props.kind === 'edit' ? props.savedDate : null
  )
  const [choosing, setChoosing] = useState(false)
  const today = new Date().toISOString().slice(0, 10)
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
      <PickerDialog onClose={close}>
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
        {error !== '' && (
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
        )}
        <Button
          label="Apply my change"
          busy={props.busy}
          onPress={() => {
            props.onSave(pendingDate)
          }}
        />
        <CancelAction
          label="Keep saved date"
          disabled={props.busy}
          onPress={close}
        />
      </PickerDialog>
    )
  }
  return (
    <PickerDialog onClose={close}>
      {choosing ? (
        <CalendarPicker
          value={date ?? today}
          onChoose={value => {
            setDate(value)
            setChoosing(false)
          }}
          onCancel={close}
        />
      ) : (
        <>
          <UmpireHeading>
            {props.kind === 'create' ? 'Create player' : props.playerName}
          </UmpireHeading>
          {props.kind === 'create' && (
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
          )}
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
              <ListRow
                testID="registration-birth-date-clear"
                title="Clear birth date"
                disabled={props.busy}
                onPress={() => {
                  setDate(null)
                }}
              />
            )}
          </ListCard>
          {error !== '' && (
            <Text accessibilityRole="alert" style={s.error}>
              {error}
            </Text>
          )}
          <Button
            testID="registration-save"
            label={props.kind === 'create' ? 'Add to pool' : 'Save'}
            disabled={
              future ||
              (props.kind === 'create'
                ? playerFormError(form, { nameRequired: true }) != null
                : date === props.savedDate)
            }
            busy={props.busy}
            onPress={() => {
              if (props.kind === 'edit') props.onSave(date)
              else
                props.onCreate({
                  firstName: form.firstName,
                  lastName: form.lastName,
                  ...(date == null ? {} : { birthDate: date })
                })
            }}
          />
          <CancelAction disabled={props.busy} onPress={close} />
        </>
      )}
    </PickerDialog>
  )
}
