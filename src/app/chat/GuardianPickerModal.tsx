import React, { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { DmProxies, TeamStationClient } from '../../common/api'
import { PersonEmblem } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CrossFade } from '../components/CrossFade'
import { Modal } from '../components/Modal'
import { Reveal } from '../components/Reveal'
import { useFadedChange } from '../components/useFadedChange'
import { useMotionPreference } from '../components/useMotionPreference'
import { useOpened } from '../components/useOpened'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { getChatStyles } from './chatStyles'

export interface GuardianPickerModalProps {
  client: Pick<TeamStationClient, 'dmProxies'>
  /** The player who cannot sign in. */
  userId: string
  /** Their name, until the server's answer names them. */
  name: string
  /** Message this person instead. */
  onChoose: (userId: string) => void
  onClose: () => void
  /**
   * Whether it is up; on by default. A host that keeps it drawn while hidden
   * lets it fade out as it came.
   */
  visible?: boolean
}

/**
 * Whom to message for a player who cannot be messaged (no account, or under
 * 13, which the heading says): their guardians, or with
 * none the viewer can reach, their current coaches, as `GET /chat/dm-proxies`
 * lists them. Choosing one closes the sheet and messages them; Cancel closes
 * it and messages nobody. The answer eases its height; with Reduce Motion on,
 * the sheet takes its new height while it is faded out.
 */
export function GuardianPickerModal(
  props: GuardianPickerModalProps
): React.ReactElement {
  const { visible = true, onClose } = props
  const opened = useOpened(visible, props)
  return (
    <Modal
      transparent
      animationType="fade"
      visible={visible}
      onRequestClose={onClose}
    >
      <GuardianChoices key={opened.key} {...opened.props} />
    </Modal>
  )
}

function GuardianChoices(
  props: Omit<GuardianPickerModalProps, 'visible'>
): React.ReactElement {
  const { client, userId, onChoose, onClose } = props
  const theme = useTheme()
  const shared = getChatStyles(theme)
  const [read, setRead] = useState<DmProxies>()
  const [missed, setMissed] = useState(false)

  useEffect(() => {
    let live = true
    client
      .dmProxies(userId)
      .then(found => {
        if (live) setRead(found)
      })
      .catch(() => {
        if (live) setMissed(true)
      })
    return () => {
      live = false
    }
  }, [client, userId])

  const shows = missed ? 'failed' : read == null ? 'loading' : 'people'
  const sheet = useFadedChange({ proxies: read, failed: missed }, shows)
  const { proxies, failed } = sheet.value
  // Changed while it is faded out, what it holds stands at once.
  const reduced = useMotionPreference(true)

  // The server's name for the player, or the caller's until it answers (or
  // when it names them with nothing).
  const name =
    proxies == null || proxies.player.shortName === ''
      ? props.name
      : proxies.player.shortName
  // Why they need somebody else only once the server says.
  const heading =
    proxies == null
      ? name
      : sprintf(
          proxies.why === 'tooYoung'
            ? lstrings.chat_proxy_too_young
            : lstrings.chat_proxy_no_account,
          name
        )
  return (
    <View style={shared.scrim}>
      <Pressable
        style={shared.behind}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_cancel}
      />
      <Animated.ScrollView
        style={[shared.sheetScroll, sheet.style]}
        contentContainerStyle={shared.sheet}
        testID="dm-proxy-picker"
      >
        <Reveal resizes>
          <CrossFade id={reduced ? 'reduced' : heading}>
            <Text style={shared.title} accessibilityRole="header">
              {heading}
            </Text>
          </CrossFade>
        </Reveal>
        <Reveal resizes>
          <CrossFade id={reduced ? 'reduced' : sheet.key}>
            {failed ? (
              <Text accessibilityRole="alert" style={shared.error}>
                {lstrings.chat_new_failed}
              </Text>
            ) : proxies == null ? (
              <Text style={shared.muted}>{lstrings.common_loading}</Text>
            ) : (
              <View style={{ gap: theme.rem(theme.spaceSmRem) }}>
                <Text style={shared.muted}>
                  {proxies.kind === 'guardians'
                    ? lstrings.chat_proxy_choose_guardian
                    : lstrings.chat_proxy_choose_coach}
                </Text>
                <View>
                  {proxies.people.map(person => (
                    <Pressable
                      key={person.userId}
                      testID={`dm-proxy-${person.userId}`}
                      accessibilityRole="button"
                      accessibilityLabel={sprintf(
                        lstrings.chat_proxy_choose_person,
                        person.shortName
                      )}
                      onPress={() => {
                        onChoose(person.userId)
                      }}
                      style={shared.row}
                    >
                      <PersonEmblem
                        userId={person.userId}
                        name={person.shortName}
                        uri={person.avatarUrl}
                        size={2}
                      />
                      <View style={shared.rowText}>
                        <Text style={shared.name}>{person.shortName}</Text>
                        {person.affiliations !== '' && (
                          <Text style={shared.small}>
                            {person.affiliations}
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
          </CrossFade>
        </Reveal>
        <CancelAction
          label={lstrings.chat_cancel}
          onPress={onClose}
          testID="dm-proxy-cancel"
        />
      </Animated.ScrollView>
    </View>
  )
}
