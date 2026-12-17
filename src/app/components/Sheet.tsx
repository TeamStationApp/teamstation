import React, { useEffect } from 'react'
import { Pressable, type StyleProp, View, type ViewStyle } from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue
} from 'react-native-reanimated'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Modal } from './Modal'
import { usePresence, useStateMotion } from './stateMotion'

export interface SheetProps {
  /**
   * Whether it is up. A caller that keeps it drawn and turns this off lets
   * it slide back down; one that stops drawing it takes it away at once.
   */
  visible?: boolean
  /** Closes it: the backdrop, and Back on Android. */
  onClose: () => void
  /** What the backdrop says it does to a screen reader. */
  closeLabel: string
  /** The backdrop's role for a screen reader, when it should have one. */
  closeRole?: 'button'
  /**
   * Whether the backdrop and Back close it now: off while an answer is under
   * way, so nothing closes it beneath the answer.
   */
  closable?: boolean
  /** Claims the screen while up: every other modal waits for it (`Modal`). */
  claims?: boolean
  /**
   * The least room under its content, kept clear of the phone's home
   * indicator too; 1.5rem by default.
   */
  bottom?: number
  /** The sheet's own look: its colour, border, padding and gaps. */
  style?: StyleProp<ViewStyle>
  testID?: string
  children: React.ReactNode
}

/**
 * A sheet that slides up from the bottom over a dimmed screen, which the
 * backdrop closes: the frame `ChoiceSheet`, `WarningSheet` and the ask about
 * notifications are drawn in. The backdrop fades while the sheet slides
 * (`ui-state-animation`), on the UI thread.
 */
export function Sheet(props: SheetProps): React.ReactElement {
  const {
    visible = true,
    onClose,
    closeLabel,
    closeRole,
    closable = true,
    claims,
    bottom,
    style,
    testID,
    children
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const close = closable ? onClose : undefined
  const motion = useStateMotion()
  const present = usePresence(visible)
  const dim = useSharedValue(0)
  useEffect(() => {
    dim.value = motion.timing(visible ? 1 : 0)
  }, [visible, dim, motion])
  const dimmed = useAnimatedStyle(() => ({ opacity: dim.value }))
  return (
    <Modal
      transparent
      animationType="none"
      visible={present}
      claims={claims}
      onRequestClose={() => {
        close?.()
      }}
    >
      <View style={styles.scrim}>
        <Animated.View style={[styles.behind, dimmed]}>
          <Pressable
            accessibilityLabel={closeLabel}
            accessibilityRole={closeRole}
            style={styles.fill}
            onPress={close}
          />
        </Animated.View>
        {visible && (
          <Animated.View
            entering={motion.slideUp}
            exiting={motion.slideDown}
            style={[
              styles.sheet,
              style,
              {
                paddingBottom: Math.max(insets.bottom, bottom ?? theme.rem(1.5))
              }
            ]}
            testID={testID}
            accessibilityViewIsModal
          >
            {children}
          </Animated.View>
        )}
      </View>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scrim: { flex: 1, justifyContent: 'flex-end' },
  behind: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.overlayBackgroundColor
  },
  fill: { flex: 1 },
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem)
  }
}))
