import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, Text, View } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import type { ManagePage, TeamStationClient } from '../../common/api'
import { Button, DangerText, Emblem, SectionHeader } from '../components'
import { ActionList, ActionRow } from '../components/ActionRow'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { calendarDate } from './format'
import { ManagePlayers } from './ManagePlayers'

type Invitation = ManagePage['pending'][number]
const NO_INVITATIONS: Invitation[] = []
const invitationKey = (invite: Invitation): string => invite.inviteId

/** What the last read of a group's people gave. */
interface Standing {
  page?: ManagePage
  error: string
}

/**
 * A group's invitations not answered yet, a team's players, and why a read
 * of them failed, each a direct child of its page, whose `gap` (`page`'s)
 * they come and go with: the invitations and the error grow in and shrink
 * out, moving what is below them.
 */
export function InvitationsWaiting({
  client,
  scopeKind,
  scopeId,
  onChanged,
  onArranged,
  layout
}: {
  client: TeamStationClient
  scopeKind: 'team' | 'division' | 'league'
  scopeId: string
  onChanged?: () => void
  /**
   * Told in the update that changes them which of its lines stand, as a key,
   * for the page to move what is below them (`useMovedTransition`).
   */
  onArranged?: (lines: string) => void
  /** The page's move for its own parts, as lines come and go above them. */
  layout?: BaseAnimationBuilder
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [{ page, error }, setStanding] = useState<Standing>({ error: '' })
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [resent, setResent] = useState('')
  const begin = useLatestRequest()
  const beginWrite = useLatestRequest()
  const working = useRef(false)
  const keys = useRef(new Map<string, string>())
  const confirmation = useConfirmedAction(
    client,
    `${scopeKind}:${scopeId}:${page?.pending.map(p => p.inviteId).join(',') ?? ''}`
  )
  const standing = useRef<Standing>({ error: '' })
  const arranged = useRef(onArranged)
  arranged.current = onArranged
  const put = useCallback((change: Partial<Standing>) => {
    standing.current = { ...standing.current, ...change }
    setStanding(standing.current)
    const { page, error } = standing.current
    const lines = [...(page?.pending ?? []).map(invitationKey), error]
    arranged.current?.(lines.join(' ').trim())
  }, [])
  useEffect(() => {
    put({ page: undefined })
    setResent('')
    setBusy(false)
    working.current = false
    beginWrite()
    keys.current.clear()
  }, [client, scopeKind, scopeId, beginWrite, put])
  // People added on the screen pushed over this one, whichever way it left.
  const reveals = useSceneReveals()
  useEffect(() => {
    const current = begin()
    client.managePage(scopeKind, scopeId).then(
      value => {
        if (current()) put({ page: value, error: '' })
      },
      () => {
        if (current()) put({ error: 'People could not load. Try again.' })
      }
    )
  }, [client, scopeKind, scopeId, revision, reveals, begin, put])
  const refresh = (): void => {
    setRevision(value => value + 1)
    onChanged?.()
  }
  const resend = async (invite: Invitation): Promise<void> => {
    if (working.current || confirmation.busy || invite.requestId == null) return
    working.current = true
    const current = beginWrite()
    setBusy(true)
    put({ error: '' })
    try {
      let key = keys.current.get(invite.requestId)
      if (key == null) {
        key = `resend-${Date.now()}-${Math.random().toString(36).slice(2)}`
        keys.current.set(invite.requestId, key)
      }
      await client.decideRelationship(invite.requestId, 'resend', key)
      if (current()) {
        setResent(invite.email)
        refresh()
      }
    } catch (caught) {
      if (current())
        put({
          error:
            caught instanceof Error
              ? caught.message
              : 'Invitation could not be changed. Try again.'
        })
    } finally {
      if (current()) {
        working.current = false
        setBusy(false)
      }
    }
  }
  const pending = page?.pending ?? NO_INVITATIONS
  const rows = useLeaving(pending, invitationKey)
  const some = pending.length > 0
  // One that joins a section already on show grows in by itself; the first
  // ones come with the section.
  const stood = useRef(some)
  useEffect(() => {
    stood.current = some
  })
  const gap = styles.page.gap
  // The section moves as lines come and go above it, its rows only as one of
  // them does: on the web a row given both would move twice over, and a
  // section whose rows change its size would be drawn squashed.
  const rowsMove = useMovedTransition(pending.map(invitationKey).join(' '))
  const sectionMoves =
    Platform.OS === 'web' && rowsMove != null ? undefined : layout
  return (
    <>
      <Reveal shown={some} gapBefore={gap} layout={sectionMoves}>
        <View style={styles.section}>
          <SectionHeader
            title="Invitations waiting"
            note={String(pending.length)}
          />
          <ActionList>
            {rows.entries.map(({ key, item: invite, shown, fresh }) => (
              <Reveal
                key={key}
                shown={shown}
                appear={fresh && stood.current}
                layout={rowsMove}
                onGone={() => {
                  rows.gone(key)
                }}
              >
                <ActionRow
                  title={invite.email}
                  detail={`Invited ${calendarDate(invite.invitedAt)}, not joined yet${resent === invite.email ? ' · Sent again' : ''}`}
                  leading={<Emblem fallback="" icon="mail" />}
                  end={
                    <View>
                      {invite.requestId != null && (
                        <Button
                          label="Resend"
                          style={{ paddingHorizontal: 0, minWidth: 48 }}
                          accessibilityLabel={`Resend invitation to ${invite.email}`}
                          kind="text"
                          disabled={busy || confirmation.busy}
                          onPress={() => {
                            resend(invite).catch(() => undefined)
                          }}
                        />
                      )}
                      <DangerText
                        label="Withdraw"
                        accessibilityLabel={`Withdraw invitation to ${invite.email}`}
                        disabled={busy || confirmation.busy}
                        style={{ minWidth: 48, alignItems: 'center' }}
                        onPress={() => {
                          confirmation.open({
                            title: `Withdraw invitation to ${invite.email}?`,
                            detail: `They will no longer be able to join ${page?.scope.name ?? ''} using this invitation. Existing memberships stay unchanged.`,
                            label: 'Withdraw',
                            accessibilityLabel: 'Confirm withdrawal',
                            run: async current => {
                              await client.revokeInvite(invite.inviteId)
                              if (current()) refresh()
                            }
                          })
                        }}
                      />
                    </View>
                  }
                />
              </Reveal>
            ))}
          </ActionList>
        </View>
      </Reveal>
      {scopeKind === 'team' && page != null && (
        <Animated.View layout={layout}>
          <ManagePlayers
            client={client}
            teamId={scopeId}
            teamName={page.scope.name}
            people={page.people}
            onChanged={refresh}
          />
        </Animated.View>
      )}
      {confirmation.sheet}
      <Reveal
        shown={error !== ''}
        gapBefore={gap}
        layout={layout}
        style={styles.page}
      >
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
        <Button
          label="Retry people"
          onPress={() => {
            setRevision(value => value + 1)
          }}
        />
      </Reveal>
    </>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  section: { gap: theme.rem(0.75) },
  error: { color: theme.dangerColor }
}))
