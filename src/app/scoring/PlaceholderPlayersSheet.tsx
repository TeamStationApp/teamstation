import React, { useRef, useState } from 'react'
import { View } from 'react-native'

import { Button } from '../components/Button'
import { DisabledFade } from '../components/DisabledFade'
import { useHoldVisible } from '../components/Modal'
import { EasedMessage } from './EasedMessage'
import { PartialPlaceholderCreation } from './placeholderPlayers'
import { PlayerCountPicker } from './PlayerCountPicker'
import { ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
export function PlaceholderPlayersSheet({
  onClose,
  onAdd
}: {
  onClose: () => void
  onAdd: (count: number) => void | Promise<void>
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const [count, setCount] = useState(1)
  const saving = useRef(false)
  // Taken away while an add is out, the answer closes nothing.
  const held = useRef(true)
  held.current = useHoldVisible()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const add = async (): Promise<void> => {
    if (saving.current || !held.current) return
    saving.current = true
    setBusy(true)
    setProblem(undefined)
    let added = false
    try {
      await onAdd(count)
      added = true
      if (held.current) onClose()
    } catch (error) {
      if (!held.current) return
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
      title="Select number of players to create."
      placement="center"
      textCancel
      onClose={() => {
        if (!saving.current) onClose()
      }}
    >
      <PlayerCountPicker value={count} onChange={setCount} />
      <EasedMessage message={problem} />
      <View style={{ alignSelf: 'center', minWidth: 100, marginVertical: 12 }}>
        <DisabledFade disabled={busy}>
          <Button
            color={theme.scoringMenuActiveBackground}
            textColor={theme.scoringMenuActiveText}
            compact
            style={{ opacity: 1 }}
            accessibilityLabel="Create"
            label="Create"
            disabled={busy}
            onPress={() => {
              add().catch(() => undefined)
            }}
          />
        </DisabledFade>
      </View>
    </ScoringSheet>
  )
}
