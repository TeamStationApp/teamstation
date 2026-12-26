import React, { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { releaseChat } from '../chat/engine/links'
import type { ChatKeyStore } from '../chat/keyRecord'
import { keyStore } from '../chat/keyStore'
import { Button } from '../components'
import { EasedSwap } from '../components/EasedSwap'
import { Modal } from '../components/Modal'
import { StateCrossFade } from '../components/StateCrossFade'
import { lstrings } from '../locales/strings'
import { SlideToStop } from '../stream/overlay/SlideToStop'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface DeleteAccountSheetProps {
  client: TeamStationClient
  /** The account being deleted. Its chat keys are wiped once that succeeds. */
  userId: string
  /** This device's chat key store; the platform's own by default. */
  store?: ChatKeyStore
  onCancel: () => void
  /** The account is gone, or the session that would delete it: sign in. */
  onLeave: () => void
}

/**
 * Deleting an account cannot be undone, so it takes a slide, not a tap: the
 * same red track that stops a recording, under the warning, with Cancel as a
 * blue pill beneath it. A failed delete says so and the track comes back. A
 * session that has ended cannot say whether the delete went through, so the
 * sheet says only that, and that signing in again finishes it either way.
 */
export function DeleteAccountSheet(
  props: DeleteAccountSheetProps
): React.ReactElement {
  const { client, userId, store = keyStore, onCancel, onLeave } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(SHEET_GAP_REM)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [ended, setEnded] = useState(false)
  // Why the server refused, under the failure itself, when it said.
  const [error, setError] = useState('')
  // A new key fades in a knob back at the start after a failure.
  const [attempt, setAttempt] = useState(0)
  const working = useRef(false)

  const cancel = (): void => {
    if (working.current) return
    if (ended) onLeave()
    else onCancel()
  }
  const remove = (): void => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setFailed(false)
    setError('')
    client.deleteAccount().then(
      () => {
        // Stop an enrolment that is still saving, then drop this account's
        // slot and its legacy record. Another account's legacy record stays.
        releaseChat(store)
          .then(async () => {
            await store.wipe(userId)
          })
          .then(async () => await store.discardLegacy?.(userId))
          .then(
            () => {
              working.current = false
              onLeave()
            },
            () => {
              working.current = false
              onLeave()
            }
          )
      },
      (failure: unknown) => {
        working.current = false
        setBusy(false)
        // Refused for want of a session: either this delete went through and
        // its answer was lost, or the session ended before it. Signing in
        // again tells them apart, since a deleted account's addresses no
        // longer reach it.
        if (failure instanceof HttpError && failure.code === 'unauthorized') {
          setEnded(true)
          return
        }
        setAttempt(value => value + 1)
        setError(failure instanceof Error ? failure.message : '')
        setFailed(true)
      }
    )
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={cancel}>
      <View style={styles.scrim}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={lstrings.account_delete_cancel}
          disabled={busy}
          style={styles.behind}
          onPress={cancel}
        />
        <View style={styles.sheet} accessibilityLabel={lstrings.account_delete}>
          <Text style={styles.message}>{lstrings.account_delete_confirm}</Text>
          <EasedSwap id="ended" open={ended} gap={gap} style={styles.line}>
            <Text accessibilityRole="alert" style={styles.error}>
              {lstrings.account_delete_session_ended}
            </Text>
          </EasedSwap>
          <EasedSwap id={error} open={failed} gap={gap} style={styles.line}>
            <Text accessibilityRole="alert" style={styles.error}>
              {lstrings.account_delete_failed}
              {error === '' ? '' : `\n${error}`}
            </Text>
          </EasedSwap>
          <EasedSwap id={ended ? 'ended' : 'slide'} style={styles.line}>
            {ended ? (
              <Button
                testID="delete-account-sign-in"
                label={lstrings.account_delete_sign_in}
                color={theme.linkTextColor}
                textColor="#FFFFFF"
                style={styles.cancel}
                onPress={onLeave}
              />
            ) : (
              <View style={styles.actions}>
                <View style={[styles.slide, busy && styles.busy]}>
                  <StateCrossFade id={String(attempt)}>
                    <SlideToStop
                      key={attempt}
                      testID="delete-account-slide"
                      label={lstrings.account_delete_slide}
                      glyph="chevron"
                      onStop={remove}
                    />
                  </StateCrossFade>
                </View>
                <Button
                  testID="delete-account-cancel"
                  label={lstrings.account_delete_cancel}
                  color={theme.linkTextColor}
                  textColor="#FFFFFF"
                  disabled={busy}
                  style={styles.cancel}
                  onPress={cancel}
                />
              </View>
            )}
          </EasedSwap>
        </View>
      </View>
    </Modal>
  )
}

const SHEET_GAP_REM = 1

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    alignItems: 'center',
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(1.25),
    paddingBottom: theme.rem(2),
    gap: theme.rem(SHEET_GAP_REM),
    borderTopLeftRadius: theme.rem(1),
    borderTopRightRadius: theme.rem(1)
  },
  message: {
    alignSelf: 'stretch',
    textAlign: 'center',
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125),
    lineHeight: theme.rem(1.6)
  },
  error: { color: theme.dangerColor, textAlign: 'center' },
  line: { alignSelf: 'stretch' },
  actions: { alignItems: 'center', gap: theme.rem(SHEET_GAP_REM) },
  slide: { marginTop: theme.rem(0.5) },
  busy: { opacity: 0.5, pointerEvents: 'none' },
  cancel: { alignSelf: 'center' }
}))
