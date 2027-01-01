import React, { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import type { IncludedAdult, TeamStationClient } from '../../common/api'
import { Button, TextField } from '../components'
import { Icon } from '../components/Icon'
import { InPlaceFade } from '../components/InPlaceFade'
import { Modal } from '../components/Modal'
import { Reveal } from '../components/Reveal'
import { SlidingRow } from '../components/SlidingRow'
import { useMarked } from '../components/useMarked'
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
 * What comes and goes on it eases its height.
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

  return (
    <View style={shared.scrim}>
      <Pressable
        style={shared.behind}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={lstrings.chat_cancel}
      />
      <ScrollView
        style={shared.sheetScroll}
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
          resizes
          shown={picked.length > 0}
          gapBefore={theme.rem(theme.spaceSmRem)}
        >
          <PickedAdults adults={picked} onPress={toggle} />
        </Reveal>
        <InPlaceFade id={asked === '' ? 'suggestions' : 'results'}>
          <Text style={shared.sectionLabel}>
            {asked === ''
              ? lstrings.chat_include_suggestions
              : lstrings.chat_include_results}
          </Text>
        </InPlaceFade>
        <Reveal resizes>
          <InPlaceFade id={answer}>
            {failed ? (
              <Text style={shared.error}>{lstrings.chat_new_failed}</Text>
            ) : adults == null ? (
              <Text style={shared.muted}>{lstrings.common_loading}</Text>
            ) : adults.length === 0 ? (
              <Text style={shared.muted}>{lstrings.chat_include_none}</Text>
            ) : (
              <View accessibilityLabel={lstrings.chat_include_results}>
                {adults.map(adult => {
                  const on = has(picked, adult)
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
          </InPlaceFade>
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
      </ScrollView>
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
  return (
    <SlidingRow
      items={adults}
      keyOf={adult => adult.userId}
      style={shared.actions}
    >
      {adult => (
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
      )}
    </SlidingRow>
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
