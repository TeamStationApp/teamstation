import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  ScrollView,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameFieldSummary } from '../../common/gameApprovals'
import {
  type FieldSize,
  fieldSizeLabel,
  namedByVenue,
  sizesLabel,
  type VenueDetail,
  type VenueField,
  type VenueSummary
} from '../../common/venues'
import { Button, ListCard, ListRow } from '../components'
import { Fading, FadingReveal, FadingText } from '../components/FadingText'
import { useKeyboardControllerHeld } from '../components/keyboardControllerOwner'
import { useRowsOnScreen } from '../components/ListRow'
import { Modal } from '../components/Modal'
import {
  Reveal,
  Settling,
  SettlingView,
  useLeaving
} from '../components/Reveal'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { useMotionPreference } from '../components/useMotionPreference'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { dismissKeyboard } from './SearchDock'
import {
  SEARCH_FIELD_GAP,
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

/** How long typing pauses before the search is asked. */
const SEARCH_PAUSE_MS = 500
/** The widest the scene's column is drawn, in rem. */
const COLUMN_REM = 36

/**
 * What the picker returns. In game mode, the field a game is on, with the
 * size it is set up in, asked for when the field takes more than one. In
 * field mode, the venue's field itself, as soon as it is tapped, with no
 * size step.
 */
export type FieldPickerMode =
  | {
      forGames: true
      onChoose: (field: GameFieldSummary) => void
      onChooseField?: never
    }
  | {
      forGames?: boolean
      onChooseField: (field: VenueField, venue: VenueDetail) => void
      onChoose?: never
    }

const NO_VENUES: VenueSummary[] = []
const venueKey = (venue: VenueSummary): string => venue.id!

/**
 * One venue of the list. Memoized: a key typed in the search draws none of
 * the rows on show again.
 */
const VenueResult = React.memo(function VenueResult({
  venue,
  shown,
  appear,
  unseen,
  onOpen,
  onGone
}: {
  venue: VenueSummary
  shown: boolean
  appear: boolean
  /** Too far down to be seen as it goes, which it then does at once. */
  unseen: boolean
  onOpen: (id: string) => void
  onGone: (key: string) => void
}): React.ReactElement {
  const id = venueKey(venue)
  return (
    <Reveal
      testID={`field-picker-venue-${id}`}
      shown={shown}
      appear={appear}
      leavesAtOnce={unseen}
      onGone={() => {
        onGone(id)
      }}
    >
      <ListRow
        title={venue.name}
        subtitle={venue.address}
        emblemIcon="stadium"
        onPress={() => {
          onOpen(id)
        }}
      />
    </Reveal>
  )
})

/**
 * Chooses a registry field: a venue, then one of its fields, and, for a
 * game, the size it is set up in. A venue with one field to offer is one
 * choice: tapping it chooses that field. A long, searchable picker, so it is
 * a scene of its own that slides up. The search is Search's own field: under
 * the title in a browser, docked at the bottom on a phone or tablet, and with
 * the venues alone. Its steps, and what the venues' list shows, give way to
 * each other in place. Hidden, it chooses nothing while it
 * slides back down.
 */
export function FieldPickerScene(
  props: {
    client: TeamStationClient
    /**
     * Whether it is up; on by default. Off, it leaves the way it came, and
     * says when it has gone (`useKeptModal`).
     */
    visible?: boolean
    onDismiss?: () => void
    onClose: () => void
  } & FieldPickerMode
): React.ReactElement {
  const { client, visible = true, onDismiss, onClose } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const window = useWindowDimensions()
  const reduced = useMotionPreference(true)
  // On Android the keyboard controller must be on before the modal shows,
  // or the dock cannot ride the keyboard there.
  const held = useKeyboardControllerHeld()
  const [query, setQuery] = useState('')
  const asked = useDebouncedValue(query.trim(), SEARCH_PAUSE_MS)
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const [venues, setVenues] = useState<VenueSummary[]>()
  const [venue, setVenue] = useState<VenueDetail>()
  const [field, setField] = useState<VenueField>()
  const [error, setError] = useState('')
  const begin = useLatestRequest()
  // A venue's detail that answers after another venue was tapped, after the
  // search changed, or after the picker closed, chooses nothing.
  const beginVenue = useLatestRequest()
  const open = useRef(visible)
  open.current = visible
  useEffect(() => {
    if (!visible) return
    const current = begin()
    setError('')
    client
      .venues({ query: asked })
      .then(found => {
        // Only venues in the registry have fields.
        if (current() && open.current)
          setVenues(found.filter(item => item.id != null))
      })
      .catch(() => {
        if (current() && open.current)
          setError('Venues could not load. Try again.')
      })
  }, [client, visible, asked, begin])
  // A game, or a list of fields for games, takes only fields with a size.
  const offered = (detail: VenueDetail): VenueField[] =>
    props.forGames === true
      ? detail.fields.filter(item => item.sizes.length > 0)
      : detail.fields
  const choose = (
    detail: VenueDetail,
    chosen: VenueField,
    size: FieldSize
  ): void => {
    if (!open.current || detail.id == null || props.onChoose == null) return
    props.onChoose({
      venueId: detail.id,
      venueName: detail.name,
      byVenue: namedByVenue(chosen, detail.fields),
      fieldId: chosen.id,
      fieldName: chosen.name,
      size,
      address: detail.address
    })
  }
  // A field is the choice itself, or, for a game, with its one size; with
  // several, the size is asked for next.
  const pick = (detail: VenueDetail, item: VenueField): void => {
    if (!open.current) return
    if (props.onChooseField != null) props.onChooseField(item, detail)
    else if (item.sizes.length === 1) choose(detail, item, item.sizes[0])
    else {
      setVenue(detail)
      setField(item)
    }
  }
  const openVenue = (id: string): void => {
    const current = beginVenue()
    client.venue(id).then(
      detail => {
        if (!current() || !open.current) return
        const fields = offered(detail)
        if (fields.length === 1) pick(detail, fields[0])
        else setVenue(detail)
      },
      () => {
        if (current() && open.current)
          setError('The venue could not load. Try again.')
      }
    )
  }
  const openNow = useRef(openVenue)
  openNow.current = openVenue
  const openRow = useCallback((id: string): void => {
    openNow.current(id)
  }, [])
  const fields = venue == null ? undefined : offered(venue)
  const title =
    field != null ? 'Choose size' : venue != null ? venue.name : 'Choose field'
  const rows = useLeaving(venues ?? NO_VENUES, venueKey, useRowsOnScreen())
  const handleGone = rows.gone
  const listed = (venues?.length ?? 0) > 0
  const arrangement = useMemo(
    () => JSON.stringify([venues, error, venue?.id, field?.id]),
    [venues, error, venue, field]
  )
  // Back goes with its step, so nothing below a swap jumps.
  const back = (
    <Button
      label="Back"
      kind="text"
      onPress={() => {
        setField(undefined)
        // A venue with one field to offer showed no list to step back to, so
        // its size step goes back to the venues.
        if (field == null || (fields?.length ?? 0) < 2) setVenue(undefined)
      }}
    />
  )
  const top = searchFieldOnTop()
  const search = (
    <SearchField
      testID="field-picker-search"
      placeholder="Search venues"
      value={query}
      onChangeText={next => {
        beginVenue()
        setQuery(next)
      }}
      autoCapitalize="words"
    />
  )
  // The dock is as wide as the app's content, the scene's column narrower:
  // the field lines up with the rows.
  const dockSide =
    theme.rem(1) +
    Math.max(
      0,
      (Math.min(window.width, theme.rem(theme.maxContentWidthRem)) -
        theme.rem(COLUMN_REM)) /
        2
    )
  const step = venue == null ? 'venues' : field == null ? 'fields' : 'sizes'
  const list = (
    <>
      {top && <View style={styles.topField}>{search}</View>}
      <ScrollView
        style={styles.body}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        {...(top
          ? {}
          : {
              onScrollBeginDrag: dismissKeyboard,
              automaticallyAdjustKeyboardInsets: true
            })}
      >
        <FadingReveal
          testID="field-picker-error"
          id={error}
          shown={error !== ''}
          gapBefore={theme.rem(0.75)}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        </FadingReveal>
        <Reveal still testID="field-picker-loading" shown={venues == null}>
          <ActivityIndicator accessibilityLabel="Loading venues" />
        </Reveal>
        <Reveal
          still
          testID="field-picker-empty"
          shown={venues != null && !listed}
        >
          <Text style={styles.hint}>
            No venues in the registry match. A league claims a venue in its
            Auto-Scheduler’s Field Manager.
          </Text>
        </Reveal>
        <Reveal still testID="field-picker-list" shown={listed}>
          <SettlingView>
            <ListCard>
              {rows.entries.map(({ key, item, shown, joined, unseen }) => (
                <VenueResult
                  key={key}
                  venue={item}
                  shown={shown}
                  appear={joined}
                  unseen={unseen}
                  onOpen={openRow}
                  onGone={handleGone}
                />
              ))}
            </ListCard>
          </SettlingView>
        </Reveal>
        {!top && (
          <SearchFieldClearance dockHeight={dockHeight} under={insets.bottom} />
        )}
      </ScrollView>
      {!top && (
        <SearchFieldDock
          active={visible}
          bottom={insets.bottom + SEARCH_FIELD_GAP}
          side={{ left: dockSide, right: dockSide }}
          field={search}
          onHeight={setDockHeight}
        />
      )}
    </>
  )
  const choices = (
    <ScrollView
      style={styles.body}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <SettlingView style={styles.step}>
        {venue == null ? null : field != null ? (
          <ListCard>
            {field.sizes.map(size => (
              <ListRow
                key={size}
                title={fieldSizeLabel(size)}
                accessibilityLabel={`Use ${fieldSizeLabel(size)}`}
                onPress={() => {
                  choose(venue, field, size)
                }}
              />
            ))}
          </ListCard>
        ) : venue.fields.length === 0 ? (
          <Text style={styles.hint}>This venue has no fields yet.</Text>
        ) : fields == null || fields.length === 0 ? (
          <Text style={styles.hint}>This venue has no game fields.</Text>
        ) : (
          <ListCard>
            {fields.map(item => (
              <ListRow
                key={item.id}
                title={item.name}
                subtitle={sizesLabel(item.sizes)}
                onPress={() => {
                  pick(venue, item)
                }}
              />
            ))}
          </ListCard>
        )}
        {back}
      </SettlingView>
      {!top && <View style={{ height: insets.bottom }} />}
    </ScrollView>
  )
  if (!held) return <></>
  return (
    <Modal
      visible={visible}
      animationType={reduced ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onDismiss={onDismiss}
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.scene,
          {
            paddingTop: insets.top,
            // The list runs under the dock to the screen's foot.
            paddingBottom: top ? insets.bottom : 0
          }
        ]}
        testID="field-picker"
      >
        <View style={styles.header}>
          <View style={styles.titleBox}>
            <FadingText resizes style={styles.title} accessibilityRole="header">
              {title}
            </FadingText>
          </View>
          <Button
            label="Cancel"
            accessibilityLabel="Cancel field picker"
            kind="text"
            textColor={theme.dangerColor}
            style={styles.cancel}
            onPress={onClose}
          />
        </View>
        <Settling arrangement={arrangement}>
          <Fading testID={`field-picker-${step}`} id={step} style={styles.body}>
            {step === 'venues' ? list : choices}
          </Fading>
        </Settling>
      </View>
    </Modal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  header: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    paddingHorizontal: theme.rem(1),
    paddingVertical: theme.rem(0.5),
    borderBottomWidth: 1,
    borderBottomColor: theme.defaultBorderColor
  },
  titleBox: { flex: 1 },
  title: {
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  body: { flex: 1 },
  step: { gap: theme.rem(0.75) },
  topField: {
    width: '100%' as const,
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center' as const,
    paddingHorizontal: theme.rem(1),
    paddingTop: theme.rem(1)
  },
  content: {
    width: '100%' as const,
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center' as const,
    padding: theme.rem(1),
    gap: theme.rem(0.75)
  },
  cancel: {
    paddingRight: 0,
    paddingLeft: theme.rem(1),
    minWidth: theme.rem(3),
    alignItems: 'flex-end' as const
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
