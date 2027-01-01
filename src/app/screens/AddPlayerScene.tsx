import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import {
  ROSTER_CANDIDATE_MAX,
  type RosterCandidate,
  type TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { playerAddToldWords } from '../../common/notifications'
import {
  emptyPlayerForm,
  playerFormError,
  type PlayerFormValue
} from '../../common/playerForm'
import { STORED_PLAYER_POSITIONS } from '../../common/playerSettings'
import { Button, Card } from '../components'
import { CandidateCard } from '../components/CandidateCard'
import { PlayerForm } from '../components/PlayerForm'
import { useOfferedPositions } from '../hooks/useOfferedPositions'
import { useRosterCandidates } from '../hooks/useRosterCandidates'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { KeyboardForm } from './KeyboardForm'
import { PersonSearch, PersonSearchScene } from './PersonSearchScene'
import { dismissKeyboard } from './SearchDock'

/**
 * Team settings' Add Player: a scene that slides up over team settings
 * (`PersonSearchScene`), listing the players a roster manager may put on the
 * team, nearest first. It finds players only. Choosing one shows Add to
 * Roster in the same scene: their short name and hands greyed, the jersey
 * and positions theirs to set. There is no pool player here: that is a
 * game's. Cancel changes nothing. Its host hears of an add or a Cancel once
 * the scene has slid away.
 */
export function AddPlayerScene({
  client,
  teamId,
  onAdded,
  onCancel
}: {
  client: TeamStationClient
  teamId: string
  /** The player went on the roster: the line team settings shows for it. */
  onAdded: (message: string) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<RosterCandidate>()
  const [value, setValue] = useState<PlayerFormValue>(emptyPlayerForm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  /** Its way out has begun; told to its host once it has gone. */
  const [leaving, setLeaving] = useState<() => void>()
  const leave = (then: () => void): void => {
    setLeaving(held => held ?? then)
  }
  const saving = useRef(false)
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    []
  )
  const offered = useOfferedPositions(client, teamId)
  const list = useRosterCandidates({ client, teamId, query })

  const choose = (candidate: RosterCandidate): void => {
    // The list's keyboard goes away with its own animation as the form comes
    // in, rather than standing over a form that has not asked for it.
    dismissKeyboard()
    setChosen(candidate)
    setValue({
      ...emptyPlayerForm(),
      firstName: candidate.shortParts.first,
      lastName: candidate.shortParts.last,
      throws: candidate.throws,
      bats: candidate.bats
    })
    setError(undefined)
    setPending(false)
  }
  const problem = playerFormError(value, { nameRequired: false })
  const add = async (candidate: RosterCandidate): Promise<void> => {
    if (saving.current || problem != null) return
    saving.current = true
    setBusy(true)
    setError(undefined)
    try {
      const jersey = value.jersey.trim()
      const answer = await client.addExistingRosterPlayer(teamId, {
        userId: candidate.userId,
        jersey: jersey === '' ? null : jersey,
        positions: STORED_PLAYER_POSITIONS.filter(position =>
          value.positions.includes(position)
        )
      })
      if (!mounted.current) return
      if ('pendingRequestId' in answer) setPending(true)
      else {
        const line =
          answer.unchanged === true
            ? `${candidate.shortName} is already on the roster`
            : answer.noticeId == null
              ? `Added ${candidate.shortName} to the roster`
              : `Added ${candidate.shortName} to the roster. ${playerAddToldWords(answer.told)}`
        leave(() => {
          onAdded(line)
        })
      }
    } catch (caught) {
      setError(
        caught instanceof HttpError
          ? caught.message
          : 'Unable to add the player. Please try again.'
      )
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  const cancel = (): void => {
    leave(onCancel)
  }
  // Back or Esc does what Cancel does, and waits for an add as Cancel does.
  const back = (): void => {
    if (busy) return
    if (chosen == null) cancel()
    else setChosen(undefined)
  }

  const footer = list.updating ? (
    <ActivityIndicator
      testID="Candidates loading more"
      color={theme.activeColor}
      style={styles.more}
    />
  ) : list.error != null ? (
    <View>
      <Text accessibilityRole="alert" style={styles.line}>
        {list.error}
      </Text>
      <Button
        label="Retry"
        accessibilityLabel="Retry"
        onPress={() => {
          list.retry()
        }}
      />
    </View>
  ) : list.capped ? (
    <Text style={styles.line}>
      {sprintf(lstrings.candidates_capped, ROSTER_CANDIDATE_MAX)}
    </Text>
  ) : null

  return (
    <PersonSearchScene
      visible={leaving == null}
      name="Add Player"
      busy={busy}
      onBack={back}
      onDismiss={cancel}
      onGone={() => {
        leaving?.()
      }}
    >
      <PersonSearch
        title={chosen == null ? 'Add Player' : 'Add to Roster'}
        busy={busy}
        onCancel={back}
        query={query}
        onQuery={setQuery}
        found={list}
        keyOf={candidate => candidate.userId}
        renderItem={candidate => (
          <CandidateCard
            candidate={candidate}
            onPress={() => {
              choose(candidate)
            }}
          />
        )}
        none="No players on your teams, division or league yet. Type three letters to search all players."
        footer={footer}
        form={
          chosen == null ? undefined : (
            <KeyboardForm style={styles.form}>
              <Card>
                <PlayerForm
                  value={value}
                  onChange={setValue}
                  disabled={busy || pending}
                  offeredPositions={offered}
                  fields={{
                    name: 'readOnly',
                    hands: 'readOnly',
                    jersey: true,
                    positions: true
                  }}
                />
              </Card>
              {pending && (
                <Text accessibilityRole="alert" style={styles.note}>
                  This needs approval first. We sent the request.
                </Text>
              )}
              {(error ?? problem) != null && (
                <Text accessibilityRole="alert" style={styles.error}>
                  {error ?? problem}
                </Text>
              )}
              <Button
                label="Add to Roster"
                accessibilityLabel="Add to Roster"
                busy={busy}
                disabled={busy || pending || problem != null}
                onPress={() => {
                  add(chosen).catch(() => undefined)
                }}
              />
            </KeyboardForm>
          )
        }
      />
    </PersonSearchScene>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  form: { padding: theme.rem(1), gap: theme.rem(1) },
  more: { paddingVertical: 16 },
  line: {
    paddingVertical: 24,
    paddingHorizontal: 12,
    textAlign: 'center' as const,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  note: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
