import React from 'react'
import {
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import { Button } from '../components/Button'
import { CancelAction } from '../components/CancelAction'
import { Modal } from '../components/Modal'
import { lstrings } from '../locales/strings'
import { openExternal } from '../platform/externalBrowser'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { TERMS_URL } from './contentRights'

/** The most of the screen's height the sheet takes. */
export const RIGHTS_SHEET_HEIGHT = 0.5

export interface ContentRightsSheetProps {
  visible: boolean
  onAgree: () => void
  onCancel: () => void
  /** Once the sheet has gone from the screen (iOS), so another may open. */
  onDismiss?: () => void
  /** Opens the full terms; the system browser by default. */
  openTerms?: (url: string) => Promise<void>
}

/**
 * The bottom sheet before a person's first recording: the right they give
 * TeamStation to stream what they record or upload, and that they hold the
 * rights to it. It takes at most half the screen, and its words scroll when
 * they do not fit. Cancelling records nothing and starts nothing.
 */
export function ContentRightsSheet(
  props: ContentRightsSheetProps
): React.ReactElement {
  const {
    visible,
    onAgree,
    onCancel,
    onDismiss,
    openTerms = openExternal
  } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const { height } = useWindowDimensions()
  return (
    <Modal
      transparent
      animationType="slide"
      visible={visible}
      onRequestClose={onCancel}
      onDismiss={onDismiss}
    >
      <View style={styles.scrim}>
        <Pressable
          accessibilityLabel={lstrings.stream_prompt_cancel}
          style={styles.behind}
          onPress={onCancel}
        />
        <View
          testID="content-rights-sheet"
          style={[
            styles.sheet,
            {
              maxHeight: height * RIGHTS_SHEET_HEIGHT,
              paddingBottom: Math.max(insets.bottom, theme.rem(1.5))
            }
          ]}
        >
          <Text accessibilityRole="header" style={styles.title}>
            {lstrings.stream_rights_title}
          </Text>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            testID="content-rights-scroll"
          >
            <Text style={styles.body}>{lstrings.stream_rights_body}</Text>
            <Text
              accessibilityRole="link"
              style={styles.link}
              testID="content-rights-terms"
              onPress={() => {
                openTerms(TERMS_URL).catch(() => undefined)
              }}
            >
              {lstrings.stream_rights_terms}
            </Text>
          </ScrollView>
          <Button
            label={lstrings.stream_rights_agree}
            testID="content-rights-agree"
            onPress={onAgree}
          />
          <CancelAction
            label={lstrings.stream_prompt_cancel}
            testID="content-rights-cancel"
            onPress={onCancel}
          />
        </View>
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
  sheet: {
    width: '100%',
    maxWidth: theme.rem(36),
    alignSelf: 'center',
    backgroundColor: theme.cardBackgroundColor,
    borderTopLeftRadius: theme.rem(theme.radiusLargeRem),
    borderTopRightRadius: theme.rem(theme.radiusLargeRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    padding: theme.rem(theme.spaceLgRem),
    gap: theme.rem(theme.spaceMdRem)
  },
  title: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.125),
    fontWeight: '700',
    color: theme.primaryTextColor
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollContent: { gap: theme.rem(theme.spaceSmRem) },
  body: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.primaryTextColor
  },
  link: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.linkTextColor,
    textDecorationLine: 'underline'
  }
}))
