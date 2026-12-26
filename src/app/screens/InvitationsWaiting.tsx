import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { ManagePage, TeamStationClient } from '../../common/api'
import { Button, DangerText, Emblem } from '../components'
import { ActionRow } from '../components/ActionRow'
import { CardDivider } from '../components/Card'
import { EasedHeader } from '../components/EasedHeader'
import { EasedSwap } from '../components/EasedSwap'
import { Expanding } from '../components/Expanding'
import { EASED_ROWS, KeptRows } from '../components/KeptRows'
import { useSceneReveals } from '../components/sceneShown'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { calendarDate } from './format'
import { ManagePlayers } from './ManagePlayers'

/** Memoized: the settings around it are drawn again for each letter typed. */
export const InvitationsWaiting = React.memo(function InvitationsWaiting({
  client,
  scopeKind,
  scopeId,
  onChanged,
  onNotice,
  gap = 0
}: {
  client: TeamStationClient
  scopeKind: 'team' | 'division' | 'league'
  scopeId: string
  onChanged?: () => void
  /** Says over the page what was done. */
  onNotice?: (message: string) => void
  /**
   * The gap its container puts between children: each of its sections is one
   * of them, and comes and goes with it.
   */
  gap?: number
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [page, setPage] = useState<ManagePage>()
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [resent, setResent] = useState('')
  const begin = useLatestRequest()
  const beginWrite = useLatestRequest()
  const working = useRef(false)
  const keys = useRef(new Map<string, string>())
  const confirmation = useConfirmedAction(
    client,
    `${scopeKind}:${scopeId}:${page?.pending.map(p => p.inviteId).join(',') ?? ''}`
  )
  useEffect(() => {
    setPage(undefined)
    setResent('')
    setBusy(false)
    working.current = false
    beginWrite()
    keys.current.clear()
  }, [client, scopeKind, scopeId, beginWrite])
  // People added on the screen pushed over this one, whichever way it left.
  const reveals = useSceneReveals()
  useEffect(() => {
    const current = begin()
    client.managePage(scopeKind, scopeId).then(
      value => {
        if (current()) {
          setPage(value)
          setError('')
        }
      },
      () => {
        if (current()) setError('People could not load. Try again.')
      }
    )
  }, [client, scopeKind, scopeId, revision, reveals, begin])
  const refresh = (): void => {
    setRevision(value => value + 1)
    onChanged?.()
  }
  const resend = async (
    invite: ManagePage['pending'][number]
  ): Promise<void> => {
    if (working.current || confirmation.busy || invite.requestId == null) return
    working.current = true
    const current = beginWrite()
    setBusy(true)
    setError('')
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
        setError(
          caught instanceof Error
            ? caught.message
            : 'Invitation could not be changed. Try again.'
        )
    } finally {
      if (current()) {
        working.current = false
        setBusy(false)
      }
    }
  }
  const pending = page?.pending ?? []
  return (
    // Each section is a child of the page of its own: what is below moves
    // down with it as its read brings it.
    <>
      <Expanding quiet open={pending.length > 0} gap={gap}>
        <View style={styles.section}>
          <EasedHeader
            title="Invitations waiting"
            note={String(pending.length)}
          />
          <View>
            <KeptRows>
              {pending.map((invite, index) => {
                const detail = `Invited ${calendarDate(invite.invitedAt)}, not joined yet${resent === invite.email ? ' · Sent again' : ''}`
                const row = (
                  <ActionRow
                    title={invite.email}
                    detail={detail}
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
                )
                return (
                  <View key={invite.inviteId}>
                    {index > 0 && <CardDivider />}
                    {index < EASED_ROWS ? (
                      <EasedSwap id={detail} sequential>
                        {row}
                      </EasedSwap>
                    ) : (
                      row
                    )}
                  </View>
                )
              })}
            </KeptRows>
          </View>
        </View>
      </Expanding>
      <Expanding quiet open={page != null && scopeKind === 'team'} gap={gap}>
        <ManagePlayers
          client={client}
          teamId={scopeId}
          teamName={page?.scope.name ?? ''}
          people={page?.people ?? []}
          onChanged={refresh}
          onNotice={onNotice}
        />
      </Expanding>
      {confirmation.sheet}
      <EasedSwap id={error} open={error !== ''} gap={gap}>
        <View style={styles.failed}>
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
          <Button
            label="Retry people"
            onPress={() => {
              setRevision(value => value + 1)
            }}
          />
        </View>
      </EasedSwap>
    </>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  failed: { gap: theme.rem(1.25) },
  section: { gap: theme.rem(0.75) },
  error: { color: theme.dangerColor }
}))
