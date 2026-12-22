import React, { useCallback, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { SeasonDetail } from '../../common/seasons'
import {
  Button,
  ListCard,
  Screen,
  SectionHeader,
  TextField
} from '../components'
import { DangerText } from '../components/DangerText'
import { DateRangeRow } from '../components/DateRangeRow'
import { Expanding } from '../components/Expanding'
import { InPlaceFade } from '../components/InPlaceFade'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface SeasonSettingsScreenProps {
  client: TeamStationClient
  seasonId: string
  /** After the season is deleted: its league. */
  onDeleted: (league: GroupRef) => void
}

/** The gaps, in rem, that a line which comes and goes opens with it. */
const PAGE_GAP = 1.25
const FORM_GAP = 0.75

/**
 * A season's name, its dates, and Delete season, which only an empty season
 * offers; to anyone but the league's admins, only that they cannot change
 * them. It reads when first shown and each time it is shown again.
 */
export function SeasonSettingsScreen({
  client,
  seasonId,
  onDeleted
}: SeasonSettingsScreenProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const handoff = useTitleHandoff('Season Settings')
  const [season, setSeason] = useState<SeasonDetail | undefined>()
  const [name, setName] = useState('')
  /** The name the last read gave, so a name being typed is kept. */
  const lastName = useRef<string | undefined>(undefined)
  /** Why the season could not be read: then nothing here is offered. */
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  /** Delete season asks first, as every delete does. */
  const confirm = useConfirmedAction(client, seasonId, { keepDrawn: true })
  const begin = useLatestRequest()
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    try {
      const read = await client.season(seasonId)
      if (!current()) return
      setSeason(read)
      // A name being edited is kept: only one left as it was follows the read.
      const previous = lastName.current
      setName(typed =>
        previous == null || typed === previous ? read.name : typed
      )
      lastName.current = read.name
      setLoadError('')
      setError('')
    } catch (caught) {
      if (current())
        setLoadError(
          caught instanceof Error
            ? caught.message
            : 'The season could not load.'
        )
    }
  }, [begin, client, seasonId])
  useNoticedRead(load)
  const run = async (change: () => Promise<void>): Promise<void> => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await change()
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'That was not saved. Retry.'
      )
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const empty = season?.divisions.length === 0
  const state =
    loadError !== ''
      ? 'failed'
      : season == null
        ? 'loading'
        : season.canManage
          ? 'settings'
          : 'refused'
  const alert = loadError === '' ? error : loadError
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            Season Settings
          </Text>
        </View>
        <Expanding
          testID="season-settings-error"
          open={alert !== ''}
          gap={theme.rem(PAGE_GAP)}
        >
          <Text accessibilityRole="alert" style={styles.error}>
            {alert}
          </Text>
        </Expanding>
        <InPlaceFade id={state}>
          {loadError !== '' ? (
            // Deleted elsewhere, or out of reach: nothing here to act on.
            <Button
              label="Retry season"
              kind="secondary"
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          ) : season == null ? (
            <Text style={styles.hint}>Loading…</Text>
          ) : !season.canManage ? (
            <Text style={styles.hint}>
              Only a current administrator can change these settings.
            </Text>
          ) : (
            <View style={styles.page}>
              <View style={styles.section}>
                <SectionHeader title="Season Details" />
                <ListCard>
                  <View style={styles.nameForm}>
                    <TextField
                      label="Season name"
                      value={name}
                      onChangeText={setName}
                      disabled={busy}
                    />
                    <Button
                      label="Save name"
                      style={{ alignSelf: 'flex-start' }}
                      disabled={
                        busy ||
                        name.trim() === '' ||
                        name.trim() === season.name
                      }
                      onPress={() => {
                        run(async () => {
                          const saved = await client.updateSeason(seasonId, {
                            name
                          })
                          setSeason(saved)
                          setName(saved.name)
                          lastName.current = saved.name
                          setNotice('Name saved')
                        }).catch(() => undefined)
                      }}
                    />
                    <Expanding
                      testID="season-settings-notice"
                      open={notice !== ''}
                      gap={theme.rem(FORM_GAP)}
                    >
                      <Text
                        accessibilityLiveRegion="polite"
                        style={styles.hint}
                      >
                        {notice}
                      </Text>
                    </Expanding>
                  </View>
                  <DateRangeRow
                    title="Time frame"
                    seasons
                    animated
                    startsOn={season.startsOn}
                    endsOn={season.endsOn}
                    emptyText="Not set"
                    busy={busy}
                    onChoose={range => {
                      run(async () => {
                        setSeason(await client.updateSeason(seasonId, range))
                        setNotice('Dates saved')
                      }).catch(() => undefined)
                    }}
                  />
                </ListCard>
                <Text style={styles.hint}>
                  Its divisions take these dates, unless one overrides them.
                  Editing them does not move scheduled games.
                </Text>
              </View>
              <View style={styles.section}>
                <DangerText
                  label="Delete season"
                  disabled={busy || confirm.busy || !empty}
                  onPress={() => {
                    setError('')
                    setNotice('')
                    confirm.open({
                      title: `Delete ${season.name}?`,
                      detail:
                        'Its name, its dates and the players added to it go with it. This cannot be undone.',
                      label: 'Delete',
                      run: async current => {
                        await client.deleteSeason(seasonId)
                        if (current())
                          onDeleted({ kind: 'league', id: season.league.id })
                      }
                    })
                  }}
                />
                {!empty && (
                  <Text style={styles.hint}>
                    Move or remove its divisions first
                  </Text>
                )}
              </View>
            </View>
          )}
        </InPlaceFade>
      </View>
      {confirm.sheet}
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(PAGE_GAP) },
  section: { gap: theme.rem(0.75) },
  nameForm: { gap: theme.rem(FORM_GAP), padding: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    padding: theme.rem(0.5),
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
