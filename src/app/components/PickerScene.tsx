import React from 'react'
import { Platform, ScrollView, Text, View } from 'react-native'

import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { Button } from './Button'
import { FadingText } from './FadingText'
import { Modal } from './Modal'
import { useMotionPreference } from './useMotionPreference'

export interface PickerSceneProps {
  /**
   * Whether it is up; on by default. A host that keeps it drawn while hidden
   * lets it leave along the path it came by.
   */
  visible?: boolean
  title: string
  /** What Cancel says to a screen reader. */
  cancelLabel?: string
  testID?: string
  /** Cancel, and Back on Android: nothing changes. */
  onClose: () => void
  /** Once it has finished coming up. */
  onShow?: () => void
  /** Once it has gone, where the platform says so (`useKeptModal`). */
  onDismiss?: () => void
  /** The title changes with the picker's step, and fades to the next. */
  fadesTitle?: boolean
  /**
   * The children scroll by themselves and run to the screen's foot, under
   * what floats there (`SearchFieldDock`): they clear the home indicator.
   */
  fills?: boolean
  children: React.ReactNode
}

/**
 * The frame of a long or searchable picker (`docs/ui-rules.md`): a scene of
 * its own that slides up over the screen, its title and a red Cancel staying
 * at the top while what it offers scrolls. With Reduce Motion on it fades.
 */
export function PickerScene(props: PickerSceneProps): React.ReactElement {
  const { visible = true, title, cancelLabel, testID, onClose, onShow } = props
  const { fadesTitle = false, fills = false, onDismiss } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const reduced = useMotionPreference(true)
  return (
    <Modal
      visible={visible}
      animationType={reduced ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onRequestClose={onClose}
      onShow={onShow}
      onDismiss={onDismiss}
    >
      <View
        style={[
          styles.scene,
          {
            paddingTop: insets.top,
            // A browser has no such foot to run under.
            paddingBottom: fills && Platform.OS !== 'web' ? 0 : insets.bottom
          }
        ]}
        testID={testID}
      >
        <View style={styles.header}>
          {fadesTitle ? (
            <View style={styles.titleBox}>
              <FadingText
                resizes
                style={styles.titleText}
                accessibilityRole="header"
              >
                {title}
              </FadingText>
            </View>
          ) : (
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
          )}
          <Button
            label="Cancel"
            accessibilityLabel={cancelLabel}
            kind="text"
            textColor={theme.dangerColor}
            style={styles.cancel}
            onPress={onClose}
          />
        </View>
        {fills ? (
          props.children
        ) : (
          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
          >
            {props.children}
          </ScrollView>
        )}
      </View>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.5),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  title: {
    flex: 1,
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  titleBox: { flex: 1 },
  titleText: {
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  cancel: {
    paddingRight: 0,
    paddingLeft: theme.rem(1),
    minWidth: theme.rem(3),
    // At the edge, level with the title.
    justifyContent: 'flex-end'
  },
  body: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    padding: theme.rem(1),
    gap: theme.rem(0.75)
  }
}))
