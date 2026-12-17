import React, { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, ScrollView, Text, View } from 'react-native'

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
import { Button, ListCard, ListRow, TextField } from '../components'
import { Modal } from '../components/Modal'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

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

/**
 * Chooses a registry field: a venue, then one of its fields, and, for a
 * game, the size it is set up in. A venue with one field to offer is one
 * choice: tapping it chooses that field. A long, searchable picker, so it is
 * a scene of its own that slides up.
 */
export function FieldPickerScene(
  props: {
    client: TeamStationClient
    onClose: () => void
  } & FieldPickerMode
): React.ReactElement {
  const { client, onClose } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const [query, setQuery] = useState('')
  const [venues, setVenues] = useState<VenueSummary[]>()
  const [venue, setVenue] = useState<VenueDetail>()
  const [field, setField] = useState<VenueField>()
  const [error, setError] = useState('')
  const begin = useLatestRequest()
  // A venue's detail that answers after another venue was tapped, after the
  // search changed, or after the picker closed, chooses nothing.
  const beginVenue = useLatestRequest()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    clearTimeout(timer.current)
    timer.current = setTimeout(
      () => {
        const current = begin()
        setError('')
        client
          .venues({ query })
          .then(found => {
            // Only venues in the registry have fields.
            if (current()) setVenues(found.filter(item => item.id != null))
          })
          .catch(() => {
            if (current()) setError('Venues could not load. Try again.')
          })
      },
      query === '' ? 0 : 300
    )
    return () => {
      clearTimeout(timer.current)
    }
  }, [client, query, begin])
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
    if (detail.id == null || props.onChoose == null) return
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
        if (!current()) return
        const fields = offered(detail)
        if (fields.length === 1) pick(detail, fields[0])
        else setVenue(detail)
      },
      () => {
        if (current()) setError('The venue could not load. Try again.')
      }
    )
  }
  const fields = venue == null ? undefined : offered(venue)
  const title =
    field != null ? 'Choose size' : venue != null ? venue.name : 'Choose field'
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.scene,
          { paddingTop: insets.top, paddingBottom: insets.bottom }
        ]}
        testID="field-picker"
      >
        <View style={styles.header}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          <Button
            label="Cancel"
            accessibilityLabel="Cancel field picker"
            kind="text"
            textColor={theme.dangerColor}
            style={styles.cancel}
            onPress={onClose}
          />
        </View>
        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {error !== '' && (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          )}
          {venue == null ? (
            <>
              <TextField
                label="Search venues"
                value={query}
                onChangeText={next => {
                  beginVenue()
                  setQuery(next)
                }}
                placeholder="A venue in the registry"
                leadingIcon="search"
                autoCapitalize="words"
              />
              {venues == null ? (
                <ActivityIndicator accessibilityLabel="Loading venues" />
              ) : venues.length === 0 ? (
                <Text style={styles.hint}>
                  No venues in the registry match. A league claims a venue in
                  its Auto-Scheduler’s Field Manager.
                </Text>
              ) : (
                <ListCard>
                  {venues.map(item => (
                    <ListRow
                      key={item.id}
                      title={item.name}
                      subtitle={item.address}
                      emblemIcon="stadium"
                      onPress={() => {
                        openVenue(item.id!)
                      }}
                    />
                  ))}
                </ListCard>
              )}
            </>
          ) : field == null ? (
            venue.fields.length === 0 ? (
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
            )
          ) : (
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
          )}
          {venue != null && (
            <Button
              label="Back"
              kind="text"
              onPress={() => {
                setField(undefined)
                // A venue with one field to offer showed no list to step
                // back to, so its size step goes back to the venues.
                if (field == null || (fields?.length ?? 0) < 2)
                  setVenue(undefined)
              }}
            />
          )}
        </ScrollView>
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
  title: {
    flex: 1,
    fontSize: theme.rem(1.25),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  body: { flex: 1 },
  content: {
    width: '100%' as const,
    maxWidth: theme.rem(36),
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
