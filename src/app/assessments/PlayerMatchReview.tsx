import React from 'react'
import { Text } from 'react-native'

import { HttpError } from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { Button } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { DialogStack } from '../components/PickerDialog'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import {
  type NewLeaguePlayer,
  RegistrationMatchRows
} from './PlayerRegistrationDialog'

/** A player the league has under the name entered for a new one. */
export interface PlayerMatch {
  sources?: string[]
  userId: string
  name: string
  registrationVersion: number
  /** Whether they are where the new player was to be added already. */
  enrolled?: boolean
}

export type PlayerMatchChoice =
  | { matchUserId: string; registrationVersion: number }
  | { createDistinct: true }

/** A new player held while an administrator says whether they are one of these. */
export interface HeldNewPlayer {
  name: NewLeaguePlayer
  operationId: string
  matches: PlayerMatch[]
  /** The choice being saved. */
  choice?: PlayerMatchChoice
}

/** The matches a refused creation lists, or undefined for another failure. */
export function playerMatchesOf(error: unknown): PlayerMatch[] | undefined {
  if (
    !(error instanceof HttpError) ||
    error.code !== 'conflict' ||
    !isRecord(error.details)
  )
    return
  const { matches } = error.details
  if (
    !Array.isArray(matches) ||
    !matches.every(
      (item): item is PlayerMatch =>
        isRecord(item) &&
        typeof item.userId === 'string' &&
        typeof item.name === 'string' &&
        typeof item.registrationVersion === 'number' &&
        (item.enrolled === undefined || typeof item.enrolled === 'boolean') &&
        (item.sources === undefined ||
          (Array.isArray(item.sources) &&
            item.sources.every(
              (source: unknown) => typeof source === 'string'
            )))
    )
  )
    return
  return matches
}

/**
 * What a dialog shows for a new player whose name the league has: the
 * players of that name to choose from, or a different person after all.
 */
export function PlayerMatchReview({
  held,
  busy,
  error,
  errorTestID,
  onChoose,
  onFind,
  onCancel
}: {
  held: HeldNewPlayer
  busy: boolean
  error: string
  errorTestID: string
  onChoose: (choice: PlayerMatchChoice) => void
  /** To find them by team or division, where the matches read alike. */
  onFind: () => void
  onCancel: () => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const { choice, matches, name } = held
  return (
    <DialogStack>
      <UmpireHeading>Choose the player to add</UmpireHeading>
      <RegistrationMatchRows
        matches={matches}
        disabled={match =>
          busy ||
          match.enrolled === true ||
          (choice != null &&
            (!('matchUserId' in choice) || choice.matchUserId !== match.userId))
        }
        onChoose={match => {
          onChoose({
            matchUserId: match.userId,
            registrationVersion: match.registrationVersion
          })
        }}
        onFind={onFind}
        findDisabled={busy || choice != null}
      />
      {name.birthDate != null && (
        <Text style={s.text}>Registration birth date · {name.birthDate}</Text>
      )}
      <Button
        kind="secondary"
        label="Create a different player"
        disabled={busy || (choice != null && !('createDistinct' in choice))}
        onPress={() => {
          onChoose({ createDistinct: true })
        }}
      />
      <Expanding testID={errorTestID} open={error !== ''} gap={theme.rem(1)}>
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      </Expanding>
      <CancelAction disabled={busy} onPress={onCancel} />
    </DialogStack>
  )
}
