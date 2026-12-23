import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { Sheet } from './Sheet'

export interface ConfirmedAction {
  title: string
  detail: string
  sheetLabel?: string
  dismissLabel?: string
  fallback?: string
  testID?: string
  label: string
  accessibilityLabel?: string
  run: (current: () => boolean) => Promise<void>
}
/**
 * One owner/visit, one confirmed write; obsolete responses cannot affect a new
 * visit. Closed, the sheet leaves as it came, as it last stood.
 */
export function useConfirmedAction(
  owner: unknown,
  identity: string
): {
  open: (action: ConfirmedAction) => void
  busy: boolean
  sheet: React.ReactNode
} {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [action, setAction] = useState<
    ConfirmedAction & { visit: { owner: unknown; identity: string } }
  >()
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  // Its write went through: it leaves with its button still at work.
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const generation = useRef(0)
  const alive = useRef(true)
  const visit = useRef({ owner, identity })
  // Invalidate during render, before an old promise can complete between commit/effect.
  if (visit.current.owner !== owner || visit.current.identity !== identity) {
    visit.current = { owner, identity }
    generation.current++
    lock.current = false
  }
  useEffect(() => {
    setAction(undefined)
    setVisible(false)
    setBusy(false)
    setError('')
  }, [owner, identity])
  useEffect(() => {
    alive.current = true
    const requests = generation
    return () => {
      alive.current = false
      requests.current++
    }
  }, [])
  const close = (): void => {
    if (lock.current) return
    generation.current++
    setVisible(false)
  }
  const confirm = async (): Promise<void> => {
    if (lock.current || action?.visit !== visit.current) return
    lock.current = true
    const token = ++generation.current
    const current = (): boolean => alive.current && generation.current === token
    setBusy(true)
    setError('')
    try {
      await action.run(current)
      if (current()) {
        setDone(true)
        setVisible(false)
      }
    } catch (caught) {
      if (current())
        setError(
          caught instanceof Error
            ? caught.message
            : (action.fallback ?? 'The change could not be saved. Try again.')
        )
    } finally {
      if (current()) {
        lock.current = false
        setBusy(false)
      }
    }
  }
  return {
    busy,
    open: next => {
      if (lock.current) return
      generation.current++
      setError('')
      setDone(false)
      setAction({ ...next, visit: visit.current })
      setVisible(true)
    },
    sheet:
      action?.visit !== visit.current ? null : (
        <Sheet
          visible={visible}
          onClose={close}
          closeLabel={action.dismissLabel ?? 'Cancel confirmation'}
          closeRole="button"
          closable={!busy}
          bottom={theme.rem(2)}
          style={styles.sheet}
        >
          <View
            style={styles.content}
            accessibilityLabel={action.sheetLabel ?? 'Confirm change'}
          >
            <Text style={styles.title}>{action.title}</Text>
            <Text style={styles.detail}>{action.detail}</Text>
            {error !== '' && (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            )}
            <Button
              testID={action.testID}
              label={action.label}
              accessibilityLabel={action.accessibilityLabel}
              color={theme.dangerColor}
              busy={busy || done}
              onPress={() => {
                confirm().catch(() => undefined)
              }}
            />
            <CancelAction
              destructivePrimary
              label="Cancel"
              disabled={busy}
              onPress={close}
            />
          </View>
        </Sheet>
      )
  }
}
const getStyles = cacheStyles((theme: Theme) => ({
  sheet: {
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(1.25),
    borderTopLeftRadius: theme.rem(1),
    borderTopRightRadius: theme.rem(1)
  },
  content: { gap: theme.rem(0.75) },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.125)
  },
  detail: {
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35)
  },
  error: { color: theme.dangerColor }
}))
