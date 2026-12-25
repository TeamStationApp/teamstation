import React, { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'

import { Button } from '../components/Button'
import { PartialPlaceholderCreation } from './placeholderPlayers'
import { PlayerCountPicker } from './PlayerCountPicker'
import { ScoringError, ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

export function PlaceholderPlayersSheet({
  visible = true,
  onClose,
  onAdd
}: {
  /** False while it slides out: an answer that comes then does nothing here. */
  visible?: boolean
  onClose: () => void
  onAdd: (count: number) => void | Promise<void>
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const [count, setCount] = useState(1)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const open = useRef(visible)
  useEffect(() => {
    open.current = visible
    return () => {
      open.current = false
    }
  }, [visible])
  const add = async (): Promise<void> => {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setProblem(undefined)
    let added = false
    try {
      await onAdd(count)
      added = true
      if (open.current) onClose()
    } catch (error) {
      if (!open.current) return
      if (error instanceof PartialPlaceholderCreation) {
        setCount(error.remaining)
        setProblem(error.message)
      } else setProblem('Unable to create the players. Please try again.')
    } finally {
      if (!added) saving.current = false
      setBusy(false)
    }
  }
  return (
    <ScoringSheet
      visible={visible}
      title="Select number of players to create."
      placement="center"
      textCancel
      onClose={() => {
        if (!saving.current) onClose()
      }}
    >
      <PlayerCountPicker value={count} onChange={setCount} />
      <ScoringError message={problem} />
      <View style={{ alignSelf: 'center', minWidth: 100, marginVertical: 12 }}>
        <Button
          color={theme.scoringMenuActiveBackground}
          textColor={theme.scoringMenuActiveText}
          compact
          accessibilityLabel="Create"
          label="Create"
          disabled={busy}
          onPress={() => {
            add().catch(() => undefined)
          }}
        />
      </View>
    </ScoringSheet>
  )
}
