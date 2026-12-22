import React, { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import type { IncludedAdult, TeamStationClient } from '../../common/api'
import { Button, TextField } from '../components'
import { CrossFade } from '../components/CrossFade'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { useRowMotion } from '../components/presenceMotion'
import { Reveal } from '../components/Reveal'
import { useFadedChange } from '../components/useFadedChange'
import { useMarked } from '../components/useMarked'
import { useMotionPreference } from '../components/useMotionPreference'
import { useOpened } from '../components/useOpened'
import { lstrings, sprintf } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { getChatStyles } from './chatStyles'

/** How long typing pauses before a search goes out. */
export const ADULT_SEARCH_PAUSE_MS = 250

export interface IncludeAdultSheetProps {
  client: Pick<TeamStationClient, 'includedAdults'>
  /** The covered players the server named in `adultRequired`. */
  playerIds: string[]
  busy?: boolean
  /** Start the conversation again with these adults in it as well. */
  onSubmit: (userIds: string[]) => void
  onClose: () => void
  pauseMs?: number
  /**
   * Whether it is up; on by default. A host that keeps it drawn while hidden
   * lets it fade out as it came.
   */
  visible?: boolean
}

/**
 * SafeSport's MAAPP, where a league is bound by it: a conversation between
 * an adult and a player under 18 must hold another qualifying adult. The
 * sheet explains it, suggests the player's guardians, family and coaches,
 * replaces them with every match as a name is typed, and starts the
 * conversation again with whoever is picked. It never adds anyone itself.
 * What comes and goes on it eases its height; with Reduce Motion on, it takes
 * its new height while it is faded out.
 */
export function IncludeAdultSheet(
  props: IncludeAdultSheetProps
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
      <AdultChoices key={opened.key} {...opened.props} />
    </Modal>
  )
}

function AdultChoices(
  props: Omit<IncludeAdultSheetProps, 'visible'>
): React.ReactElement {
  const { client, playerIds, onSubmit, onClose } = props
  const pauseMs = props.pauseMs ?? ADULT_SEARCH_PAUSE_MS
  const theme = useTheme()
  const shared = getChatStyles(theme)
  const [query, setQuery] = useState('')
  const [adults, setAdults] = useState<IncludedAdult[] | undefined>(undefined)
  const [picked, setPicked] = useState<IncludedAdult[]>([])
  const [failed, setFailed] = useState(false)

  const asked = query.trim()
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () => {
        client
          .includedAdults(playerIds, asked)
          .then(found => {
            if (live) {
              setAdults(found)
              setFailed(false)
            }
          })
          .catch(() => {
            if (live) setFailed(true)
          })
      },
      asked === '' ? 0 : pauseMs
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [asked, client, pauseMs, playerIds])

  const toggle = (adult: IncludedAdult): void => {
    setPicked(current =>
      has(current, adult)
        ? current.filter(entry => entry.userId !== adult.userId)
        : [...current, adult]
    )
  }

  // What the list's place holds: everybody found, or why nobody is.
  const answer = failed
    ? 'failed'
    : adults == null
      ? 'loading'
      : `found ${idsOf(adults)}`
  const sheet = useFadedChange(
    { failed, adults, picked, answer },
    JSON.stringify([answer, idsOf(picked)])
  )
  const drawn = sheet.value
  // Changed while it is faded out, what it holds stands at once.
  const reduced = useMotionPreference(true)
  const anyPicked = drawn.picked.length > 0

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
        keyboardShouldPersistTaps="handled"
      >
        <Text style={shared.title}>{lstrings.chat_include_title}</Text>
        <Text style={shared.muted}>{lstrings.chat_include_detail}</Text>
        <TextField
          label={lstrings.chat_include_search}
          value={query}
          onChangeText={setQuery}
        />
        <Reveal
          key={reduced ? String(anyPicked) : 'moving'}
          resizes
          shown={anyPicked}
          gapBefore={theme.rem(theme.spaceSmRem)}
        >
          <PickedAdults adults={drawn.picked} onPress={toggle} />
        </Reveal>
        <CrossFade id={asked === '' ? 'suggestions' : 'results'}>
          <Text style={shared.sectionLabel}>
            {asked === ''
              ? lstrings.chat_include_suggestions
              : lstrings.chat_include_results}
          </Text>
        </CrossFade>
        <Reveal resizes>
          <CrossFade id={reduced ? 'reduced' : drawn.answer}>
            {drawn.failed ? (
              <Text style={shared.error}>{lstrings.chat_new_failed}</Text>
            ) : drawn.adults == null ? (
              <Text style={shared.muted}>{lstrings.common_loading}</Text>
            ) : drawn.adults.length === 0 ? (
              <Text style={shared.muted}>{lstrings.chat_include_none}</Text>
            ) : (
              <View accessibilityLabel={lstrings.chat_include_results}>
                {drawn.adults.map(adult => {
                  const on = has(drawn.picked, adult)
                  return (
                    <Pressable
                      key={adult.userId}
                      accessibilityRole="button"
                      accessibilityLabel={sprintf(
                        on
                          ? lstrings.chat_include_unpick
                          : lstrings.chat_include_pick,
                        adult.shortName
                      )}
                      accessibilityState={{ selected: on }}
                      onPress={() => {
                        toggle(adult)
                      }}
                      style={shared.row}
                    >
                      <View style={shared.rowText}>
                        <Text style={shared.name}>{adult.shortName}</Text>
                        <Text style={shared.small}>{adult.label}</Text>
                      </View>
                      <PickedStar on={on} />
                    </Pressable>
                  )
                })}
              </View>
            )}
          </CrossFade>
        </Reveal>
        <View style={shared.actions}>
          <Button
            label={lstrings.chat_include_submit}
            kind="primary"
            busy={props.busy}
            disabled={picked.length === 0 || props.busy === true}
            onPress={() => {
              onSubmit(picked.map(adult => adult.userId))
            }}
          />
          <Button label={lstrings.chat_cancel} kind="text" onPress={onClose} />
        </View>
      </Animated.ScrollView>
    </View>
  )
}

/** Those picked, each a button that takes its adult out again. */
function PickedAdults(props: {
  adults: IncludedAdult[]
  onPress: (adult: IncludedAdult) => void
}): React.ReactElement {
  const { adults, onPress } = props
  const shared = getChatStyles(useTheme())
  const motion = useRowMotion(idsOf(adults))
  return (
    <View style={shared.actions}>
      {adults.map(adult => (
        <Animated.View key={adult.userId} {...motion}>
          <Button
            label={adult.shortName}
            accessibilityLabel={sprintf(
              lstrings.chat_include_unpick,
              adult.shortName
            )}
            kind="secondary"
            compact
            onPress={() => {
              onPress(adult)
            }}
          />
        </Animated.View>
      ))}
    </View>
  )
}

/** The size of a picked row's star. */
const STAR_REM = 1.25

/**
 * The star at the end of a picked adult's row, which fades in and out. Its
 * place is always there, so the words beside it never wrap anew.
 */
function PickedStar(props: { on: boolean }): React.ReactElement {
  const theme = useTheme()
  const { progress, marked } = useMarked(props.on)
  const fading = useAnimatedStyle(() => ({ opacity: progress.value }))
  return (
    <View style={{ width: theme.rem(STAR_REM) }}>
      {marked && (
        <Animated.View style={fading}>
          <Icon name="star" size={STAR_REM} color={theme.activeColor} />
        </Animated.View>
      )}
    </View>
  )
}

const has = (adults: IncludedAdult[], adult: IncludedAdult): boolean =>
  adults.some(entry => entry.userId === adult.userId)

const idsOf = (adults: IncludedAdult[]): string =>
  adults.map(adult => adult.userId).join(' ')
