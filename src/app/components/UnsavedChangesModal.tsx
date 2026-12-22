import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import { lstrings } from '../locales/strings'
import { EasedMessage } from '../scoring/EasedMessage'
import { MODAL_ORIENTATIONS } from '../scoring/modalOrientations'
import { useHeldSheet } from '../scoring/useHeldSheet'
import { useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { CancelAction } from './CancelAction'
import { DialogCard } from './DialogCard'
import { DisabledFade } from './DisabledFade'
import { Modal } from './Modal'

type Choice = 'save' | 'discard' | 'keep'

/** The gap between the card's rows. */
const GAP = 12

/**
 * Asked before a screen with changes not saved is left: Save, Discard or Keep
 * editing, which Escape and Android's Back choose too. It stays mounted, and
 * is on show while `visible`.
 *
 * A choice hides it at once, and it takes no other. The choice's callback
 * runs once, when the question has gone, so what it closes or leaves never
 * goes under a modal still on its way out; the owner then turns `visible`
 * off. Turned off by its owner instead, it goes without answering, even with
 * a choice made.
 */
export function UnsavedChangesModal({
  visible,
  problem,
  saveDisabled = false,
  onSave,
  onDiscard,
  onKeepEditing
}: {
  visible: boolean
  /** Why it cannot be saved as it stands, above Save. */
  problem?: string
  saveDisabled?: boolean
  onSave: () => void
  onDiscard: () => void
  onKeepEditing: () => void
}): React.ReactElement | null {
  const theme = useTheme()
  const [chosen, setChosen] = useState<Choice>()
  if (!visible && chosen != null) setChosen(undefined)
  const held = useHeldSheet(
    visible && chosen == null ? { key: 'unsaved', problem, saveDisabled } : null
  )
  const { content, onDismiss } = held
  const answers = useRef({
    save: onSave,
    discard: onDiscard,
    keep: onKeepEditing
  })
  answers.current = { save: onSave, discard: onDiscard, keep: onKeepEditing }
  const gone = content == null
  useEffect(() => {
    if (chosen != null && gone) answers.current[chosen]()
  }, [chosen, gone])
  if (content == null) return null
  const choose = (choice: Choice): void => {
    // The first choice stands: a second tap lands before it is drawn going.
    if (held.visible) setChosen(first => first ?? choice)
  }
  return (
    <Modal
      transparent
      animationType="fade"
      visible={held.visible}
      supportedOrientations={MODAL_ORIENTATIONS}
      onRequestClose={() => {
        choose('keep')
      }}
      onDismiss={onDismiss}
    >
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          padding: theme.rem(1),
          backgroundColor: theme.overlayBackgroundColor,
          pointerEvents: held.visible ? 'auto' : 'none'
        }}
      >
        <DialogCard
          key={held.opening}
          visible={held.visible}
          style={{
            width: '100%',
            maxWidth: theme.rem(28),
            padding: theme.rem(1),
            borderRadius: theme.rem(theme.radiusLargeRem),
            borderWidth: 1,
            borderColor: theme.scoringSurface.border,
            backgroundColor: theme.scoringSurface.background
          }}
        >
          <View testID="Unsaved changes" style={{ gap: GAP }}>
            <Text
              accessibilityRole="header"
              style={{
                color: theme.scoringSurface.text,
                fontFamily: theme.boldTextFont,
                fontSize: 18
              }}
            >
              {lstrings.unsaved_changes_title}
            </Text>
            <EasedMessage message={content.problem} gapBefore={GAP} />
            <DisabledFade disabled={content.saveDisabled}>
              <Button
                label={lstrings.unsaved_changes_save}
                accessibilityLabel={lstrings.unsaved_changes_save}
                textColor={theme.scoringMenuActiveText}
                // Its fade is the one owner of its opacity (`DisabledFade`).
                style={{
                  opacity: 1,
                  backgroundColor: theme.scoringMenuActiveBackground
                }}
                disabled={content.saveDisabled}
                onPress={() => {
                  choose('save')
                }}
              />
            </DisabledFade>
            <Button
              kind="text"
              label={lstrings.unsaved_changes_discard}
              accessibilityLabel={lstrings.unsaved_changes_discard}
              textColor={theme.scoringSurface.danger}
              style={{ alignSelf: 'center' }}
              onPress={() => {
                choose('discard')
              }}
            />
            <CancelAction
              label={lstrings.unsaved_changes_keep_editing}
              accessibilityLabel={lstrings.unsaved_changes_keep_editing}
              onPress={() => {
                choose('keep')
              }}
            />
          </View>
        </DialogCard>
      </View>
    </Modal>
  )
}
