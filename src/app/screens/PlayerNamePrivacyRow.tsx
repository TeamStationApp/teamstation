import React, { useRef, useState } from 'react'
import { Text, View } from 'react-native'

import {
  DEFAULT_PLAYER_NAME_PRIVACY,
  DEFAULT_PRIVACY_LABEL,
  PLAYER_NAME_PRIVACY_LABELS,
  PLAYER_NAME_PRIVACY_STOPS,
  type PlayerNamePrivacy
} from '../../common/playerNamePrivacy'
import type { GroupDetail } from '../../common/publicGroups'
import { Button } from '../components/Button'
import { CancelAction } from '../components/CancelAction'
import { Expanding } from '../components/Expanding'
import { ListRow } from '../components/ListRow'
import { PickerDialog } from '../components/PickerDialog'
import { Wheel } from '../components/Wheel'
import { HeldSheet } from '../scoring/useHeldSheet'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const TITLE = 'Player Name Privacy'
/** Wide enough for `First initial, last initial`. */
const WHEEL_WIDTH = 240

/** What an unset level inherits, in words: the second line under Default. */
function inheritedLine(detail: GroupDetail): string {
  const label = PLAYER_NAME_PRIVACY_LABELS[detail.playerNamePrivacyFormat]
  const from = detail.playerNamePrivacyInheritedFrom
  return from.length === 0
    ? PLAYER_NAME_PRIVACY_LABELS[DEFAULT_PLAYER_NAME_PRIVACY]
    : `${label}, inherited from ${from.map(({ name }) => name).join(' and ')}`
}

/** The row's words: the stored value, and what Default currently means. */
export function privacyRowText(detail: GroupDetail): {
  subtitle: string
  detail?: string
} {
  const stored = detail.playerNamePrivacy
  return stored == null
    ? { subtitle: DEFAULT_PRIVACY_LABEL, detail: inheritedLine(detail) }
    : { subtitle: PLAYER_NAME_PRIVACY_LABELS[stored] }
}

const labelOf = (stop: number): string => {
  const value = PLAYER_NAME_PRIVACY_STOPS[stop]
  return value == null
    ? DEFAULT_PRIVACY_LABEL
    : PLAYER_NAME_PRIVACY_LABELS[value]
}

/**
 * The wheel and its two buttons, one for each opening: a wheel still settling
 * as its dialog fades out moves its own stop, never that of the next.
 */
function PrivacyDialog(props: {
  stored: PlayerNamePrivacy | null
  onUse: (value: PlayerNamePrivacy | null) => void
  onClose: () => void
}): React.ReactElement {
  const { stored, onUse, onClose } = props
  const styles = getStyles(useTheme())
  const [stop, setStop] = useState(() =>
    PLAYER_NAME_PRIVACY_STOPS.indexOf(stored)
  )
  // Answered once: it can still be pressed as it fades out.
  const answered = useRef(false)
  const answer = (act: () => void): void => {
    if (answered.current) return
    answered.current = true
    act()
  }
  const close = (): void => {
    answer(onClose)
  }
  return (
    <PickerDialog onClose={close}>
      <View style={styles.picker}>
        <Text accessibilityRole="header" style={styles.title}>
          {TITLE}
        </Text>
        <Wheel
          label="Show players as"
          options={PLAYER_NAME_PRIVACY_STOPS.map((_, index) => index)}
          value={stop}
          onChange={setStop}
          format={labelOf}
          testID="player-name-privacy"
          width={WHEEL_WIDTH}
        />
        <Button
          label="Use"
          onPress={() => {
            answer(() => {
              onUse(PLAYER_NAME_PRIVACY_STOPS[stop] ?? null)
            })
          }}
        />
        <CancelAction onPress={close} />
      </View>
    </PickerDialog>
  )
}

/**
 * How the public reads a level's player names. The stored value, or Default
 * and what that currently comes to, with a wheel to change it: only on the
 * form an administrator sees.
 */
export function PlayerNamePrivacyRow(props: {
  detail: GroupDetail
  disabled?: boolean
  onChoose: (value: PlayerNamePrivacy | null) => void
}): React.ReactElement {
  const { detail, disabled = false, onChoose } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const [open, setOpen] = useState(false)
  const text = privacyRowText(detail)
  return (
    <>
      <ListRow
        title={TITLE}
        subtitle={text.subtitle}
        // Two tied divisions can run long: this line wraps rather than cuts.
        // It eases in and out, so the page below moves with it. `gap` is the
        // row's own, between its lines.
        detailContent={
          <Expanding open={text.detail != null} gap={theme.rem(0.125)}>
            <Text style={styles.detail}>{text.detail}</Text>
          </Expanding>
        }
        accessibilityLabel={[TITLE, text.subtitle, text.detail]
          .filter(line => line != null)
          .join(', ')}
        // Disabled, it keeps its chevron: a row that loses it moves its words.
        disabled={disabled}
        onPress={() => {
          setOpen(true)
        }}
      />
      <HeldSheet>
        {open && (
          <PrivacyDialog
            stored={detail.playerNamePrivacy}
            onUse={value => {
              setOpen(false)
              onChoose(value)
            }}
            onClose={() => {
              setOpen(false)
            }}
          />
        )}
      </HeldSheet>
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  detail: { color: theme.secondaryTextColor, fontSize: theme.rem(0.875) },
  picker: { gap: theme.rem(0.75), alignItems: 'stretch' as const },
  title: {
    color: theme.primaryTextColor,
    fontSize: theme.rem(1.125),
    fontFamily: theme.semiBoldTextFont
  }
}))
