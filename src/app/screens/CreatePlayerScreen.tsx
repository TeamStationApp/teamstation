import React, { useEffect, useRef, useState } from 'react'
import { Platform, Pressable, Text, TextInput, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import {
  emptyPlayerForm,
  playerFormError,
  type PlayerFormValue
} from '../../common/playerForm'
import { Button, Card, Screen } from '../components'
import { useModalPresence } from '../components/modalPresence'
import { PlayerForm } from '../components/PlayerForm'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useSceneTop } from '../components/sceneTop'
import { useOfferedPositions } from '../hooks/useOfferedPositions'
import { useTessOverlay } from '../tess/TessOverlay'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

type FocusedInput = ReturnType<typeof TextInput.State.currentlyFocusedInput>

/**
 * Team settings' Create Player: a new player on the team's roster, on the
 * app-theme player form. Create Player makes them and returns to team
 * settings; Create Player and Add Another makes them and starts the form
 * again at First name. A refusal stays above the actions, with the form as
 * typed.
 */
export function CreatePlayerScreen({
  client,
  teamId,
  covered = false,
  onCreated
}: {
  client: TeamStationClient
  teamId: string
  /** The shell draws something over it that is not a `Modal`: Tess, a menu. */
  covered?: boolean
  /** Each player made, by name, and whether the form is staying for another. */
  onCreated: (name: string, another: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [value, setValue] = useState(emptyPlayerForm)
  const offered = useOfferedPositions(client, teamId)
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const saving = useRef(false)
  const first = useRef<React.ComponentRef<typeof TextInput>>(null)
  const problem = playerFormError(value, { nameRequired: true })
  // First name takes focus again once the form can be typed in: a phone refuses
  // focus to a field that is still disabled. The second frame after the commit
  // that enables it: Android runs a focus ahead of the changes that wait with
  // it, and the first frame can be asked for before that commit's changes are
  // queued, so a focus sent in it can find the field disabled and be lost. Not
  // once the coach has gone on: the screen stays mounted under the next one,
  // Tess, a table she opened at full size, a menu or a dialog, and its keyboard
  // would rise over them. Nor when they have gone to another field since the
  // press, as in Tess's column on a wide iPad; a field that had the focus
  // before it gives way.
  const refocus = useRef(false)
  const top = useSceneTop()
  const modals = useModalPresence()
  const overlay = useTessOverlay()
  const onShow = useRef(true)
  const pressedFrom = useRef<FocusedInput>(null)
  onShow.current = top && !covered
  useEffect(() => {
    if (busy || !refocus.current) return
    refocus.current = false
    const move = (): void => {
      if (!onShow.current || modals.open() > 0 || modals.claimed()) return
      if (overlay?.isOpen() === true) return
      const typing = TextInput.State.currentlyFocusedInput()
      if (typing != null && typing !== pressedFrom.current) return
      // Android keeps the focus on a field it disables, its keyboard gone,
      // and React Native sends no focus to a field it thinks has it.
      first.current?.blur()
      first.current?.focus()
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(move)
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [busy, modals, overlay])

  const create = async (another: boolean): Promise<void> => {
    if (saving.current) return
    setSubmitted(true)
    if (problem != null) return
    saving.current = true
    if (Platform.OS !== 'web')
      pressedFrom.current = TextInput.State.currentlyFocusedInput()
    setBusy(true)
    setError(undefined)
    const body = bodyOf(value)
    try {
      await client.createRosterPlayer(teamId, body)
      const name = [body.firstName, body.lastName].filter(Boolean).join(' ')
      if (another) {
        setValue(emptyPlayerForm())
        setSubmitted(false)
        // A browser's field takes focus while it is read-only.
        if (Platform.OS === 'web') first.current?.focus()
        else refocus.current = true
      }
      onCreated(name, another)
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message !== ''
          ? caught.message
          : 'Unable to create the player. Please try again.'
      )
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const shown = error ?? (submitted ? problem : undefined)
  const moved = useMovedTransition(shown == null ? 'form' : 'refused')
  return (
    <Screen>
      <View style={styles.page}>
        <Text style={styles.title} accessibilityRole="header">
          Create Player
        </Text>
        <Card>
          <PlayerForm
            value={value}
            onChange={setValue}
            disabled={busy}
            firstRef={first}
            offeredPositions={offered}
            fields={{
              name: 'edit',
              hands: 'edit',
              jersey: true,
              positions: true
            }}
          />
        </Card>
        <Reveal
          shown={shown != null}
          resizes
          gapBefore={theme.rem(PAGE_GAP_REM)}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {shown}
          </Text>
        </Reveal>
        <Animated.View layout={moved} style={styles.page}>
          <Button
            label="Create Player"
            accessibilityLabel="Create Player"
            busy={busy}
            disabled={busy}
            onPress={() => {
              create(false).catch(() => undefined)
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Create Player and Add Another"
            disabled={busy}
            onPress={() => {
              create(true).catch(() => undefined)
            }}
            style={styles.another}
          >
            <Text style={styles.anotherText}>
              Create Player and Add Another
            </Text>
          </Pressable>
        </Animated.View>
      </View>
    </Screen>
  )
}

/** What `POST /teams/:teamId/roster-players` stores for the form. */
export function bodyOf(value: PlayerFormValue): {
  firstName: string
  lastName: string
  jersey: string | null
  bats: 'left' | 'right' | 'switch'
  throws: 'left' | 'right'
  positions: PlayerFormValue['positions']
} {
  const jersey = value.jersey.trim()
  return {
    firstName: value.firstName.trim(),
    lastName: value.lastName.trim(),
    jersey: jersey === '' ? null : jersey,
    bats: value.bats ?? 'right',
    throws: value.throws ?? 'right',
    positions: value.positions
  }
}

/** The page's gap, which the refusal line brings and takes with it. */
const PAGE_GAP_REM = 1.25

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(PAGE_GAP_REM) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor },
  another: {
    minHeight: 44,
    alignItems: 'center' as const,
    justifyContent: 'center' as const
  },
  anotherText: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.linkTextColor
  }
}))
