import { LegendList } from '@legendapp/list/react-native'
import React, { useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View
} from 'react-native'
import { initialWindowMetrics } from 'react-native-safe-area-context'

import {
  ROSTER_CANDIDATE_MAX,
  type RosterCandidate,
  type TeamStationClient
} from '../../common/api'
import { Expanding } from '../components/Expanding'
import { StateCrossFade } from '../components/StateCrossFade'
import { useRosterCandidates } from '../hooks/useRosterCandidates'
import { lstrings, sprintf } from '../locales/strings'
import { FieldMotion } from './FieldMotion'
import { ScoringCandidateCard } from './ScoringCandidateCard'
import { ScoringPlayerSearchField } from './ScoringPlayerSearchField'
import { ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'

/** The home indicator's inset, which the keyboard covers. */
const KEYBOARD_INSET = initialWindowMetrics?.insets.bottom ?? 0
/** The field's height before it is measured, and the gap above it. */
const FIELD_HEIGHT = 48
const FIELD_GAP = 12

/**
 * Add Existing Player: a full-screen sheet over the game listing the players
 * a roster manager may add to this side's team, nearest first, searched by
 * the field floating at the bottom. Choosing one closes nothing by itself;
 * the caller opens Add to Roster for them. It searches for as long as it is
 * mounted, so its caller keeps the side it was opened for while it slides out.
 */
export function ExistingPlayerSheet({
  visible = true,
  covered = false,
  client,
  teamId,
  gameId,
  excluded,
  onChoose,
  onClose,
  children
}: {
  /** False while it slides out. */
  visible?: boolean
  /** Whether a sheet over this one covers it: its search field is away. */
  covered?: boolean
  client: TeamStationClient
  teamId: string
  gameId?: string
  /** User ids already on the team's roster or in the game: never listed. */
  excluded?: ReadonlySet<string>
  onChoose: (candidate: RosterCandidate) => void
  onClose: () => void
  /** A sheet opened over this one, such as Add to Roster for the choice. */
  children?: React.ReactNode
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const [query, setQuery] = useState('')
  const [fieldHeight, setFieldHeight] = useState(FIELD_HEIGHT)
  // Where the list and field start in the window, under the sheet's title:
  // Android's keyboard avoidance needs it (below).
  const avoiding = useRef<React.ComponentRef<typeof View>>(null)
  const [windowTop, setWindowTop] = useState(0)
  // The people the phone keeps are listed at once, and offline; the
  // server's join them as they come.
  const list = useRosterCandidates({
    client,
    teamId,
    gameId,
    query,
    cacheFirst: true,
    excluded
  })
  const window = useWindowDimensions()
  const line = {
    color: surface.secondaryText,
    fontFamily: theme.regularTextFont,
    fontSize: 14,
    textAlign: 'center' as const,
    paddingVertical: 24,
    paddingHorizontal: 12
  }
  const retry = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Retry"
      onPress={() => {
        list.retry()
      }}
      style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'center' }}
    >
      <Text
        style={{
          color: surface.accent,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 14
        }}
      >
        Retry
      </Text>
    </Pressable>
  )
  const problem = (message: string): React.ReactElement => (
    <View>
      <Text accessibilityRole="alert" style={line}>
        {message}
      </Text>
      {retry}
    </View>
  )

  let empty: React.ReactElement | null = null
  // What the list area shows, as one key: a change of it cross-fades.
  let shown = `rows ${list.rows.map(row => row.userId).join(' ')}`
  if (list.offline) {
    shown = 'offline'
    empty = <Text style={line}>Searching needs a connection.</Text>
  } else if (list.loading) {
    if (list.rows.length === 0) shown = 'loading'
    empty = (
      <ActivityIndicator
        testID="Candidates loading"
        color={surface.accent}
        style={{ paddingVertical: 24 }}
      />
    )
  } else if (list.error != null && list.rows.length === 0) {
    shown = `failed ${list.error}`
    empty = problem(list.error)
  } else if (list.query === '') {
    if (list.rows.length === 0) shown = 'nobody'
    empty = (
      <Text style={line}>
        No players on your teams, season or league yet. Type three letters to
        search all players.
      </Text>
    )
  } else {
    if (list.rows.length === 0) shown = `none ${list.query}`
    empty = <Text style={line}>No players match “{list.query}”.</Text>
  }

  const footerId = list.updating
    ? 'updating'
    : (list.error ?? (list.capped ? 'capped' : ''))
  const footer =
    list.rows.length === 0 ? null : list.updating ? (
      <ActivityIndicator
        testID="Candidates loading more"
        color={surface.accent}
        style={{ paddingVertical: 16 }}
      />
    ) : list.error != null ? (
      problem(list.error)
    ) : list.capped ? (
      <Text style={line}>
        {sprintf(lstrings.candidates_capped, ROSTER_CANDIDATE_MAX)}
      </Text>
    ) : null

  return (
    <ScoringSheet
      visible={visible}
      over={children}
      title="Add Existing Player"
      fullScreen
      // Wider than the app's content column, a sheet of that column's width.
      maxWidth={theme.rem(theme.maxContentWidthRem)}
      scroll={false}
      textCancel
      onClose={onClose}
      // The sheet's own bottom inset and padding are under the keyboard
      // while it is up: the field rides just above it.
      keyboardVerticalOffset={-(KEYBOARD_INSET + 16 - FIELD_GAP)}
    >
      {/* The sheet pads itself for the keyboard on iOS. Android does not
          shrink the window for it, so the list and field shrink here
          (`height`), as `TessChat` does. KeyboardAvoidingView compares its
          frame, which is relative to its parent, with the keyboard's top in
          the window: this one starts below the sheet's title, not at the
          window's top, so its distance from there is its offset, or it
          shrinks that much too little and the field stays under the
          keyboard. KeyboardAvoidingView reads the offset only on a keyboard
          event or a change in its own height, so if this view moves in the
          window while the keyboard is up (a rotation), the new top applies
          from the next keyboard event. */}
      <View
        ref={avoiding}
        style={{ flex: 1 }}
        onLayout={
          Platform.OS === 'android'
            ? () => {
                avoiding.current?.measureInWindow((_x, y) => {
                  setWindowTop(y)
                })
              }
            : undefined
        }
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'android' ? 'height' : undefined}
          keyboardVerticalOffset={windowTop}
          style={{ flex: 1 }}
        >
          <StateCrossFade testID="Candidate list" id={shown} fill sequential>
            <LegendList
              data={list.offline ? [] : list.rows}
              keyExtractor={candidate => candidate.userId}
              renderItem={({ item }) => (
                <ScoringCandidateCard
                  candidate={item}
                  onPress={() => {
                    onChoose(item)
                  }}
                />
              )}
              recycleItems
              estimatedItemSize={72}
              // On the web this is a DOM list, which has no keyboard to keep.
              {...(Platform.OS === 'web'
                ? {}
                : { keyboardShouldPersistTaps: 'handled' as const })}
              // Rows draw before the list has measured itself.
              estimatedListSize={{ height: window.height, width: window.width }}
              ListEmptyComponent={empty}
              ListFooterComponent={
                <Expanding open={footer != null} resize inert>
                  <StateCrossFade id={footerId}>{footer}</StateCrossFade>
                </Expanding>
              }
              contentContainerStyle={{ paddingBottom: fieldHeight + FIELD_GAP }}
              style={{ flex: 1 }}
            />
          </StateCrossFade>
          {/* The sheet over this one is translucent: the field would show
            through it. */}
          <FieldMotion
            open={!covered}
            appear={false}
            style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}
          >
            <View
              onLayout={event => {
                setFieldHeight(event.nativeEvent.layout.height)
              }}
            >
              <ScoringPlayerSearchField
                value={query}
                onChangeText={setQuery}
                disabled={list.offline}
              />
            </View>
          </FieldMotion>
        </KeyboardAvoidingView>
      </View>
    </ScoringSheet>
  )
}
