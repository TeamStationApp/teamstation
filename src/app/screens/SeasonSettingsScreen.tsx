import React, { useCallback, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GroupRef } from '../../common/groupCreation'
import type { SeasonDetail } from '../../common/seasons'
import { seasonPeriodLabel } from '../../common/seasonTimeFrames'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  SectionHeader,
  TextField
} from '../components'
import { DangerText } from '../components/DangerText'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

export interface SeasonSettingsScreenProps {
  client: TeamStationClient
  seasonId: string
  /** The season's dates, on their own screen. */
  onOpenTimeFrame: (seasonId: string) => void
  /** After the season is deleted: its league. */
  onDeleted: (league: GroupRef) => void
}

/**
 * A season's name, its dates, and Delete season, which only an empty season
 * offers. It reads when first shown and each time it is shown again, so the
 * dates read as saved on their screen.
 */
export function SeasonSettingsScreen({
  client,
  seasonId,
  onOpenTimeFrame,
  onDeleted
}: SeasonSettingsScreenProps): React.ReactElement {
  const styles = getStyles(useTheme())
  const handoff = useTitleHandoff('Season Settings')
  const [season, setSeason] = useState<SeasonDetail | undefined>()
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const begin = useLatestRequest()
  const load = useCallback(async (): Promise<void> => {
    const current = begin()
    try {
      const read = await client.season(seasonId)
      if (!current()) return
      setSeason(read)
      setName(read.name)
      setError('')
    } catch (caught) {
      if (current())
        setError(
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
  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            Season Settings
          </Text>
        </View>
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {season == null ? (
          error === '' ? (
            <Text style={styles.hint}>Loading…</Text>
          ) : (
            <Button
              label="Retry season"
              kind="secondary"
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          )
        ) : (
          <>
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
                      busy || name.trim() === '' || name.trim() === season.name
                    }
                    onPress={() => {
                      run(async () => {
                        const saved = await client.updateSeason(seasonId, {
                          name
                        })
                        setSeason(saved)
                        setName(saved.name)
                        setNotice('Name saved')
                      }).catch(() => undefined)
                    }}
                  />
                  {notice !== '' && (
                    <Text accessibilityLiveRegion="polite" style={styles.hint}>
                      {notice}
                    </Text>
                  )}
                </View>
                <ListRow
                  title={seasonPeriodLabel(season.startsOn, season.endsOn)}
                  subtitle="Time frame"
                  disabled={busy}
                  onPress={() => {
                    onOpenTimeFrame(seasonId)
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
                disabled={busy || !empty}
                onPress={() => {
                  run(async () => {
                    await client.deleteSeason(seasonId)
                    onDeleted({ kind: 'league', id: season.league.id })
                  }).catch(() => undefined)
                }}
              />
              {!empty && (
                <Text style={styles.hint}>
                  Move or remove its divisions first
                </Text>
              )}
            </View>
          </>
        )}
      </View>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  section: { gap: theme.rem(0.75) },
  nameForm: { gap: theme.rem(0.75), padding: theme.rem(1) },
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
