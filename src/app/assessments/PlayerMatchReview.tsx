import React from 'react'
import { Text } from 'react-native'

import { Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { DialogStack } from '../components/PickerDialog'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import {
  type MatchRow,
  RegistrationMatchRows
} from './PlayerRegistrationDialog'

/**
 * Asks which of the league's players of a name is meant, or whether it is
 * somebody else: a dialog's content, the same wherever a player is created by
 * name (an assessment, a draft, a season).
 */
export function PlayerMatchReview<T extends MatchRow>({
  heading,
  matches,
  birthDate,
  disabled,
  onChoose,
  onFind,
  findDisabled,
  onCreate,
  createDisabled,
  error,
  errorTestID,
  onCancel,
  cancelDisabled
}: {
  /** What choosing one does, as "Choose the player to add". */
  heading: string
  matches: T[]
  /** The birth date entered, which is saved for whoever is chosen. */
  birthDate?: string | null
  disabled: (match: T) => boolean
  onChoose: (match: T) => void
  /** Looks for them in the search instead, where two cannot be told apart. */
  onFind: () => void
  findDisabled: boolean
  /** Makes somebody else of the same name. */
  onCreate: () => void
  createDisabled: boolean
  error: string
  errorTestID: string
  onCancel: () => void
  cancelDisabled: boolean
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  return (
    <DialogStack>
      <UmpireHeading>{heading}</UmpireHeading>
      <RegistrationMatchRows
        matches={matches}
        disabled={disabled}
        onChoose={onChoose}
        onFind={onFind}
        findDisabled={findDisabled}
      />
      {birthDate != null && (
        <Text style={s.text}>Registration birth date · {birthDate}</Text>
      )}
      <Button
        kind="secondary"
        label="Create a different player"
        disabled={createDisabled}
        onPress={onCreate}
      />
      <Expanding testID={errorTestID} open={error !== ''} gap={theme.rem(1)}>
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <CancelAction disabled={cancelDisabled} onPress={onCancel} />
    </DialogStack>
  )
}
