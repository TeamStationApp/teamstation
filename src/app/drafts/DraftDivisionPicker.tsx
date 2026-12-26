import React, { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type { DraftDivision } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { Expanding } from '../components/Expanding'
import { PersonAffiliationLine } from '../components/PersonAffiliationLine'
import { StateCrossFade } from '../components/StateCrossFade'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

/**
 * Draft setup's Add teams from division: the divisions of the draft's season,
 * each over the names of its teams, which pan where they are longer than the
 * row. Pressing one adds all of its teams that are not in the draft yet, at
 * once, and leaves. One with no teams, or with all of them in the draft, is
 * listed and cannot be pressed.
 *
 * A page of its own in its host: the head stays in view above the list.
 */
export function DraftDivisionPicker({
  leagueId,
  inDraft,
  read,
  onAdd,
  onBack
}: {
  leagueId: string
  /** The ids of the teams the draft has. */
  inDraft: ReadonlySet<string>
  /** Reads the divisions, once as the page opens and again on Retry. */
  read: () => Promise<DraftDivision[]>
  /** Adds these teams, all new to the draft. */
  onAdd: (teams: DraftDivision['teams']) => Promise<void>
  /** Leaves the page: once added, or on Cancel. */
  onBack: () => void
}): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const [divisions, setDivisions] = useState<DraftDivision[]>()
  const [tries, setTries] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reader = useRef(read)
  reader.current = read
  const fail = (caught: unknown): void => {
    setError(
      caught instanceof Error ? caught.message : 'That did not work. Try again.'
    )
  }
  useEffect(() => {
    let current = true
    reader.current().then(
      answer => {
        if (current) setDivisions(answer)
      },
      (caught: unknown) => {
        if (current) fail(caught)
      }
    )
    return () => {
      current = false
    }
  }, [tries])
  const working = useRef(false)
  const add = (teams: DraftDivision['teams']): void => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    onAdd(teams)
      .then(onBack, fail)
      .finally(() => {
        working.current = false
        setBusy(false)
      })
  }
  const state =
    divisions == null ? 'reading' : divisions.length === 0 ? 'none' : 'list'
  return (
    <View
      testID="draft-division-picker"
      style={{ flex: 1, gap: theme.rem(0.45) }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.rem(0.5)
        }}
      >
        <View style={{ flex: 1 }}>
          <UmpireHeading>Add teams from division</UmpireHeading>
        </View>
        <Button
          compact
          kind="text"
          label="Cancel"
          textColor={theme.dangerColor}
          disabled={busy}
          onPress={onBack}
        />
      </View>
      <Expanding
        testID="draft-division-error"
        gap={theme.rem(0.45)}
        open={error !== ''}
      >
        <View>
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
          {divisions == null && (
            <Button
              kind="text"
              label="Retry"
              onPress={() => {
                setError('')
                setTries(count => count + 1)
              }}
            />
          )}
        </View>
      </Expanding>
      <StateCrossFade id={state} fill>
        {divisions == null || divisions.length === 0 ? (
          <Text style={s.hint}>
            {divisions != null
              ? 'This season has no divisions yet.'
              : error === ''
                ? 'Loading divisions…'
                : ''}
          </Text>
        ) : (
          <ScrollView style={{ flex: 1 }}>
            <ListCard>
              {divisions.map(division => {
                const missing = division.teams.filter(
                  team => !inDraft.has(team.id)
                )
                const none = division.teams.length === 0
                const names = none
                  ? 'No teams'
                  : division.teams.map(team => team.name).join(' · ')
                const off = missing.length === 0
                return (
                  <ListRow
                    key={division.id}
                    testID="draft-division-row"
                    title={division.name}
                    accessibilityLabel={`${division.name}, ${names}`}
                    group={{
                      kind: 'division',
                      id: division.id,
                      leagueId,
                      name: division.name,
                      uri: division.logoUrl,
                      leagueUri: division.leaguePictureUrl
                    }}
                    detailContent={
                      <PersonAffiliationLine affiliations={names} />
                    }
                    badgeLabel={off && !none ? 'In draft' : undefined}
                    chevron={false}
                    muted={off}
                    disabled={busy || off}
                    onPress={() => {
                      add(missing)
                    }}
                  />
                )
              })}
            </ListCard>
          </ScrollView>
        )}
      </StateCrossFade>
    </View>
  )
}
