import React, { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { DraftPlacementPreview } from '../../common/leagueDraftClient'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { useModalMayOpen } from '../components/modalPresence'
import { DialogStack, PickerDialog } from '../components/PickerDialog'
import {
  EXIT_MS,
  MOVE_MS,
  REDUCED_MS,
  usePresence,
  useStateMotion
} from '../components/stateMotion'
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
  // The page's gap, which each block that comes takes up as it opens.
  const gap = theme.rem(0.65)
  // The error, the loading line and the review swap on one clock.
  const swapMs = useStateMotion().reducedMotion ? REDUCED_MS : MOVE_MS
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
  const failed = (e: unknown): void => {
    setConfirm(false)
    setBusy(false)
    setError(
      e instanceof Error
        ? e.message
        : 'Could not confirm. Refresh the review before trying again.'
    )
  }
  // Confirmed, the page is left only once its dialog has gone: iOS leaves a
  // modal unmounted while still up on the screen, invisible, over every
  // touch.
  const [confirmed, setConfirmed] = useState(false)
  const confirmDrawn = usePresence(confirm)
  const dialogGone = useModalMayOpen() && !confirmDrawn
  const leave = useRef({ onDone, failed })
  leave.current = { onDone, failed }
  // Asked back before it has faded out, this same page is kept: it reads
  // again, for what the confirmation changed.
  const kept = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(kept.current)
    },
    []
  )
  useEffect(() => {
    if (!confirmed || !dialogGone) return
    setConfirmed(false)
    leave.current
      .onDone()
      .then(() => {
        setBusy(false)
        kept.current = setTimeout(() => {
          setReload(v => v + 1)
        }, EXIT_MS * 2)
      })
      .catch((e: unknown) => {
        leave.current.failed(e)
      })
  }, [confirmed, dialogGone])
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
      setConfirm(false)
      setConfirmed(true)
    } catch (e) {
      failed(e)
    }
  }
  const action = publish ? 'Publish placements' : 'Send family announcements'
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ gap }}
    >
      <UmpireHeading>
        {publish ? 'Review roster placements' : 'Review family announcements'}
      </UmpireHeading>
      <Text style={s.hint}>
        {board.name} · {board.divisionName}
      </Text>
      <Expanding
        testID="draft-publication-error"
        open={error !== ''}
        ms={swapMs}
        gentle
        gap={gap}
      >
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
      </Expanding>
      <Expanding
        testID="draft-publication-loading"
        open={review == null && error === ''}
        ms={swapMs}
        gentle
        gap={gap}
      >
        <Text style={s.hint}>Loading review…</Text>
      </Expanding>
      <Expanding
        testID="draft-publication-review"
        open={review != null}
        ms={swapMs}
        gentle
        gap={gap}
      >
        {review != null && (
          <View style={{ gap }}>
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
          </View>
        )}
      </Expanding>
      <Button label="Back" kind="text" disabled={busy} onPress={onCancel} />
      {/* Always mounted, closing by `visible` (`confirmed`, above). */}
      <PickerDialog
        visible={confirm}
        onClose={() => {
          if (!busy) setConfirm(false)
        }}
      >
        <DialogStack>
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
        </DialogStack>
      </PickerDialog>
    </ScrollView>
  )
}
