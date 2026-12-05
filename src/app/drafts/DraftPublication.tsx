import React, { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DraftPlacementPreview } from '../../common/leagueDraftClient'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { CancelAction } from '../components/CancelAction'
import { PickerDialog } from '../components/PickerDialog'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

interface Props {
  client: TeamStationClient
  board: DraftBoard
  mode: 'publish' | 'announce'
  onDone: () => Promise<void>
  onCancel: () => void
}
export function DraftPublication({
  client,
  board,
  mode,
  onDone,
  onCancel
}: Props): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [review, setReview] = useState<DraftPlacementPreview | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const publish = mode === 'publish'
  useEffect(() => {
    let current = true
    setReview(null)
    setConfirm(false)
    setError('')
    client.drafts
      .review(board.leagueId, board.id, mode)
      .then(data => {
        if (current) setReview(data)
      })
      .catch((e: unknown) => {
        if (current)
          setError(
            e instanceof Error ? e.message : 'Could not load the review.'
          )
      })
    return () => {
      current = false
    }
  }, [client, board.leagueId, board.id, mode, reload])
  const finish = async (): Promise<void> => {
    if (review == null || busy) return
    setBusy(true)
    setError('')
    try {
      await client.drafts.confirmReview(
        board.leagueId,
        board.id,
        mode,
        review.version,
        review.token
      )
      await onDone()
    } catch (e) {
      setConfirm(false)
      setError(
        e instanceof Error
          ? e.message
          : 'Could not confirm. Refresh the review before trying again.'
      )
    } finally {
      setBusy(false)
    }
  }
  const action = publish ? 'Publish placements' : 'Send family announcements'
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ gap: theme.rem(0.65) }}
    >
      <UmpireHeading>
        {publish ? 'Review roster placements' : 'Review family announcements'}
      </UmpireHeading>
      <Text style={s.hint}>
        {board.name} · {board.seasonName}
      </Text>
      {error !== '' && (
        <View>
          <Text style={s.error} accessibilityRole="alert">
            {error}
          </Text>
          <Button
            label="Refresh review"
            kind="text"
            onPress={() => {
              setReload(v => v + 1)
            }}
          />
        </View>
      )}
      {review == null && error === '' && (
        <Text style={s.hint}>Loading review…</Text>
      )}
      {review != null && (
        <>
          {publish && (
            <Text style={s.text}>
              {review.unpicked} players remain unpicked.
            </Text>
          )}
          <ListCard>
            {review.rows.map(row => (
              <ListRow
                key={row.pickId}
                title={row.playerName}
                subtitle={row.teamName}
                detail={
                  publish
                    ? {
                        existing: 'Already on roster',
                        add: 'Add to roster',
                        approval: 'Approval required'
                      }[row.status]
                    : row.recipients.length === 0
                      ? 'No recipients'
                      : row.recipients
                          .map(p => p.name + (p.sent ? ' · Sent' : ''))
                          .join(', ')
                }
              />
            ))}
          </ListCard>
          {review.rows.length === 0 && (
            <Text style={s.hint}>
              {publish
                ? 'There are no confirmed picks.'
                : 'There are no effective placements to announce.'}
            </Text>
          )}
          <Button
            label={action}
            disabled={
              busy ||
              (!publish &&
                !review.rows.some(row => row.recipients.some(p => !p.sent)))
            }
            onPress={() => {
              setConfirm(true)
            }}
          />
        </>
      )}
      <Button label="Back" kind="text" disabled={busy} onPress={onCancel} />
      {confirm && (
        <PickerDialog
          onClose={() => {
            if (!busy) setConfirm(false)
          }}
        >
          <UmpireHeading>{action}?</UmpireHeading>
          <Text style={s.text}>
            {publish
              ? 'Apply the reviewed placements and request any approvals shown.'
              : 'Notify the listed players and guardians about their team placement.'}
          </Text>
          <Button
            label={publish ? 'Confirm publication' : 'Confirm send'}
            busy={busy}
            onPress={() => {
              finish().catch(() => undefined)
            }}
          />
          <CancelAction
            disabled={busy}
            onPress={() => {
              setConfirm(false)
            }}
          />
        </PickerDialog>
      )}
    </ScrollView>
  )
}
