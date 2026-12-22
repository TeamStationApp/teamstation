import React, { createContext, useContext } from 'react'
import { View } from 'react-native'

import { Reveal } from '../components/Reveal'
import { Swapped, useSwappedOut } from '../components/Swapped'
import { useTheme } from '../theme/ThemeContext'
import { ScoringButton, ScoringError, ScoringSheet } from './ScoringSheet'
import { useHeldSheet } from './useHeldSheet'

/** One decision: its question and the options that answer it. */
export interface DecisionContent {
  /** Names the question: the next one's options take the place of the last's. */
  key: string
  title: string
  onClose: () => void
  /** The options, each a `DecisionOption`, a rem apart. */
  children: React.ReactNode
}

/** On while the options are on their way out, and choose nothing. */
const Leaving = createContext(false)

/**
 * The sheet a decision is made in: its options as spaced gray pills, in a
 * sheet as tall as they need, up to 80% of the screen, past which they
 * scroll. With no `content` it slides back down, drawn as it last was.
 */
export function ScoringDecisionSheet({
  content,
  problem
}: {
  content: DecisionContent | null
  /** Why the last choice was refused, above the options. */
  problem?: string
}): React.ReactElement | null {
  const theme = useTheme()
  const { content: drawn, visible, onDismiss } = useHeldSheet(content)
  if (drawn == null) return null
  return (
    <ScoringSheet
      visible={visible}
      title={drawn.title}
      titleKey={drawn.key}
      maxHeight="80%"
      onClose={() => {
        if (visible) drawn.onClose()
      }}
      onDismiss={onDismiss}
    >
      <Leaving.Provider value={!visible}>
        <View
          pointerEvents={visible ? 'auto' : 'none'}
          style={{ gap: theme.rem(1) }}
        >
          <Reveal shown={problem != null} gapAfter={theme.rem(1)}>
            <ScoringError message={problem} />
          </Reveal>
          <Swapped swapKey={drawn.key} style={{ gap: theme.rem(1) }}>
            {drawn.children}
          </Swapped>
        </View>
      </Leaving.Provider>
    </ScoringSheet>
  )
}

/** An option on its way out, with its sheet or its question, does nothing. */
export function LeavingOptions(props: {
  leaving: boolean
  children: React.ReactNode
}): React.ReactElement {
  return (
    <Leaving.Provider value={props.leaving}>{props.children}</Leaving.Provider>
  )
}

/** One of a decision's options: `ScoringButton`'s gray pill. */
export function DecisionOption({
  label,
  text,
  detail,
  hint,
  disabled,
  chevron,
  onPress
}: {
  /** What a screen reader says, and what the pill does unless `text` is given. */
  label: string
  text?: string
  /** A second line, such as "Catch 1". */
  detail?: string
  hint?: string
  disabled?: boolean
  /** It leads on to another choice. */
  chevron?: boolean
  onPress: () => void
}): React.ReactElement {
  // With its sheet, or as the next question takes this one's place.
  const sheetLeaving = useContext(Leaving)
  const swappedOut = useSwappedOut()
  return (
    <ScoringButton
      option
      label={label}
      text={text}
      secondaryLabel={detail}
      hint={hint}
      disabled={disabled}
      chevron={chevron}
      onPress={() => {
        if (!sheetLeaving && !swappedOut) onPress()
      }}
    />
  )
}
