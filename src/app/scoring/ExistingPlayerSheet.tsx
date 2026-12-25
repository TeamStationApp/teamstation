import { LegendList } from '@legendapp/list/react-native'
import React, { useEffect, useRef, useState } from 'react'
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
import { FadeLayers } from '../components/FadeLayers'
import { useHoldVisible } from '../components/Modal'
import { Reveal } from '../components/Reveal'
import { StateCrossFade } from '../components/StateCrossFade'
import { Swapped } from '../components/Swapped'
import { useRosterCandidates } from '../hooks/useRosterCandidates'
import { lstrings, sprintf } from '../locales/strings'
import { ScoringCandidateCard } from './ScoringCandidateCard'
import { ScoringPlayerSearchField } from './ScoringPlayerSearchField'
import { ScoringSheet } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import { HeldSheet } from './useHeldSheet'

/** The home indicator's inset, which the keyboard covers. */
const KEYBOARD_INSET = initialWindowMetrics?.insets.bottom ?? 0
/** The field's height before it is measured, and the gap above it. */
const FIELD_HEIGHT = 48
const FIELD_GAP = 12

/**
 * One row of the list, which shrinks away as its player is left out of it.
 * The list gives a row's view to another player as it scrolls: one whose last
 * player went starts afresh, standing there at once.
 */
function CandidateRow(props: {
  candidate: RosterCandidate
  going: boolean
  onGone: () => void
  onPress: () => void
}): React.ReactElement {
  const { candidate, going, onGone, onPress } = props
  const last = useRef({ userId: candidate.userId, going, turn: 0 })
  if (last.current.userId !== candidate.userId && last.current.going)
    last.current.turn++
  last.current = { ...last.current, userId: candidate.userId, going }
  return (
    <Reveal key={last.current.turn} shown={!going} onGone={onGone}>
      <ScoringCandidateCard candidate={candidate} onPress={onPress} />
    </Reveal>
  )
}

/**
 * Add Existing Player: a full-screen sheet over the game listing the players
 * a roster manager may add to this side's team, nearest first, searched by
 * the field floating at the bottom. Choosing one closes nothing by itself;
 * the caller opens Add to Roster for them.
 */
export function ExistingPlayerSheet({
  client,
  teamId,
  gameId,
  excluded,
  onChoose,
  onClose,
  children
}: {
  client: TeamStationClient
  teamId: string
  gameId?: string
  /** User ids already on the team's roster or in the game: never listed. */
  excluded?: ReadonlySet<string>
  onChoose: (candidate: RosterCandidate) => void
  onClose: () => void
  /** A sheet opened over this one, such as Add to Roster for the choice. */
  children?: React.ReactElement | false | null
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const [query, setQuery] = useState('')
  const [fieldHeight, setFieldHeight] = useState(FIELD_HEIGHT)
  // Where the list and field start in the window, under the sheet's title:
  // Android's keyboard avoidance needs it (below).
  const avoiding = useRef<React.ComponentRef<typeof View>>(null)
  const [windowTop, setWindowTop] = useState(0)
  // While the sheet over it is drawn, its slide out included.
  const [covered, setCovered] = useState(false)
  // Under that sheet, and as it leaves itself, it goes on listing whom it
  // listed: a player just added leaves the list once it is on show again.
  const onShow = useHoldVisible()
  const asked = useRef(excluded)
  if (!covered && onShow) asked.current = excluded
  const leftOut = asked.current
  // Asked at the press: a row on its way out is drawn as it was before.
  const takes = useRef((_userId: string): boolean => true)
  takes.current = userId => onShow && excluded?.has(userId) !== true
  // Those already gone from the list; the rest of `leftOut` are going.
  const [without, setWithout] = useState(excluded)
  // The people the phone keeps are listed at once, and offline; the
  // server's join them as they come.
  const list = useRosterCandidates({
    client,
    teamId,
    gameId,
    query,
    cacheFirst: true,
    excluded: without
  })
  const going = new Set(
    leftOut === without
      ? []
      : list.rows
          .map(row => row.userId)
          .filter(userId => leftOut?.has(userId) === true)
  )
  const settled = going.size === 0
  const gone = (): void => {
    setWithout(leftOut)
  }
  useEffect(() => {
    if (settled) setWithout(leftOut)
  }, [settled, leftOut])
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

  // What fills the box: the people, or, with nobody to list, why. Each is
  // named, so that another fades in over it as it fades out.
  const listed = list.rows.length > 0
  // The people each search found, as one key. A search that finds the people
  // already listed changes nothing to see. The rows are for what is typed now,
  // the phone's own at once: `list.query` follows only when the typing pauses.
  const people = list.rows.map(row => row.userId).join(' ')
  const found = query.trim()
  const drawn = useRef({ query: found, people, name: `list ${found}` })
  if (listed)
    drawn.current = {
      query: found,
      people,
      name:
        found === drawn.current.query || people === drawn.current.people
          ? drawn.current.name
          : `list ${found}`
    }
  let shown = 'list'
  let empty: React.ReactElement | null = null
  if (listed) {
    // The list itself, for as long as it has rows.
  } else if (list.loading) {
    shown = 'loading'
    empty = (
      <ActivityIndicator
        testID="Candidates loading"
        color={surface.accent}
        style={{ paddingVertical: 24 }}
      />
    )
  } else if (list.error != null) {
    shown = `problem ${list.error}`
    empty = problem(list.error)
  } else if (list.query === '') {
    shown = 'nobody'
    empty = (
      <Text style={line}>
        No players on your teams, division or league yet. Type three letters to
        search all players.
      </Text>
    )
  } else {
    shown = `no match ${list.query}`
    empty = <Text style={line}>No players match “{list.query}”.</Text>
  }

  // One place at the list's end, whose contents take turns.
  let end = 'nothing'
  let ending: React.ReactElement | null = null
  if (list.updating) {
    end = 'more'
    ending = (
      <ActivityIndicator
        testID="Candidates loading more"
        color={surface.accent}
        style={{ paddingVertical: 16 }}
      />
    )
  } else if (list.error != null) {
    end = `problem ${list.error}`
    ending = problem(list.error)
  } else if (list.capped) {
    end = 'capped'
    ending = (
      <Text style={line}>
        {sprintf(lstrings.candidates_capped, ROSTER_CANDIDATE_MAX)}
      </Text>
    )
  }

  return (
    <ScoringSheet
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
          <FadeLayers layerKey={shown} style={{ flex: 1 }}>
            {empty ?? (
              // One list for every search, its rows swapped while they are
              // unseen: made again for each, it would lay out every row.
              <StateCrossFade id={drawn.current.name} fill sequential>
                <View testID="Candidate list" style={{ flex: 1 }}>
                  <LegendList
                    data={list.rows}
                    keyExtractor={candidate => candidate.userId}
                    renderItem={({ item }) => (
                      <CandidateRow
                        candidate={item}
                        going={going.has(item.userId)}
                        onGone={gone}
                        onPress={() => {
                          if (takes.current(item.userId)) onChoose(item)
                        }}
                      />
                    )}
                    // Its rows are drawn again as one of them goes.
                    extraData={settled ? undefined : leftOut}
                    recycleItems
                    estimatedItemSize={72}
                    // On the web this is a DOM list, which has no keyboard to keep.
                    {...(Platform.OS === 'web'
                      ? {}
                      : { keyboardShouldPersistTaps: 'handled' as const })}
                    // Rows draw before the list has measured itself.
                    estimatedListSize={{
                      height: window.height,
                      width: window.width
                    }}
                    ListFooterComponent={
                      <Swapped swapKey={end}>{ending}</Swapped>
                    }
                    contentContainerStyle={{
                      paddingBottom: fieldHeight + FIELD_GAP
                    }}
                    style={{ flex: 1 }}
                  />
                </View>
              </StateCrossFade>
            )}
          </FadeLayers>
          {/* The sheet over this one is translucent: the field would show
            through it. */}
          <View
            pointerEvents="box-none"
            onLayout={event => {
              const { height } = event.nativeEvent.layout
              // Away, it keeps the room the list leaves for it.
              if (height > 0) setFieldHeight(height)
            }}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              // The field leaves the page's flow to fade: its box keeps its
              // height until it is back, or the field would drop with the
              // box's top as it begins to go.
              minHeight: covered ? fieldHeight : undefined
            }}
          >
            <Reveal shown={!covered} still>
              <ScoringPlayerSearchField
                value={query}
                onChangeText={setQuery}
                disabled={list.offline}
              />
            </Reveal>
          </View>
        </KeyboardAvoidingView>
      </View>
      <HeldSheet onDrawnChange={setCovered}>{children}</HeldSheet>
    </ScoringSheet>
  )
}
