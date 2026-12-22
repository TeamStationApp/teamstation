import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { FadeLayers } from '../components/FadeLayers'
import type { BaseProjection } from '../field/fieldTypes'
import { useTheme } from '../theme/ThemeContext'
import { defensiveRosterLabel, defensiveRosterName } from './currentSetup'
import { RosterSelector } from './RosterSelector'
import {
  type DecisionContent,
  DecisionOption,
  ScoringDecisionSheet
} from './ScoringDecisionSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { ScoringSessionState } from './scoringTypes'
import { recentRunnerIds } from './tiebreaker'

/**
 * The tiebreaker's one sheet: its setup, and, once a base is chosen on the
 * field, the runner to put there, after whom the setup takes his place in
 * the open sheet. In any other `mode` it leaves.
 */
export function TiebreakerSheet({
  mode,
  session,
  outs,
  onPlace,
  onOuts,
  onClose,
  onChoose,
  onBack,
  problem
}: {
  /** The setup, the bases on the field, or the base a runner is chosen for. */
  mode: 'settings' | 'bases' | number | undefined
  session: ScoringSessionState
  outs: number
  onPlace: () => void
  onOuts: (outs: number) => void
  onClose: () => void
  onChoose: (id: number) => void
  /** Leaves the runners for the bases. */
  onBack: () => void
  problem?: string
}): React.ReactElement {
  let content: DecisionContent | null = null
  if (mode === 'settings')
    content = {
      key: 'setup',
      title: 'Place a Runner (Tiebreaker)',
      onClose,
      children: (
        <>
          <DecisionOption
            label="Place runner on base"
            chevron
            onPress={onPlace}
          />
          <SetOuts outs={outs} onOuts={onOuts} />
        </>
      )
    }
  else if (typeof mode === 'number')
    content = {
      key: `runner:${mode}`,
      title: `Select Runner for ${mode}B`,
      onClose: onBack,
      children: <RunnerChoices session={session} onChoose={onChoose} />
    }
  return <ScoringDecisionSheet content={content} problem={problem} />
}

/** How many are out as the half begins: a setting, with its value on show. */
function SetOuts({
  outs,
  onOuts
}: {
  outs: number
  onOuts: (outs: number) => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  return (
    <View
      style={{
        minHeight: 64,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.rem(1)
      }}
    >
      <View style={{ width: 192 }}>
        <RosterSelector
          labels={['0', '1', '2']}
          labelPrefix="Set Outs"
          value={outs}
          onChange={onOuts}
        />
      </View>
      <Text
        style={{
          color: theme.scoringSurface.text,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 16
        }}
      >
        Set Outs
      </Text>
    </View>
  )
}

/** The batting order's recent batters, two to a row. */
function RunnerChoices({
  session,
  onChoose
}: {
  session: ScoringSessionState
  onChoose: (id: number) => void
}): React.ReactElement {
  const theme = useTheme()
  const gap = theme.rem(1)
  const candidates = recentRunnerIds(session)
  const rows = candidates.flatMap((id, index) =>
    index % 2 === 0 ? [[id, candidates[index + 1]] as const] : []
  )
  return (
    <>
      <Text
        accessibilityRole="header"
        style={{
          color: theme.scoringSurface.text,
          fontFamily: theme.boldTextFont,
          fontSize: 16
        }}
      >
        Recently Batted Players
      </Text>
      {candidates.length === 0 && (
        <Text
          style={{
            color: theme.scoringSurface.text,
            fontFamily: theme.regularTextFont
          }}
        >
          No eligible players in the batting order.
        </Text>
      )}
      {rows.map(row => (
        <View key={row[0]} style={{ flexDirection: 'row', gap }}>
          {row.map((id, column) => (
            <View key={column} style={{ flex: 1, minWidth: 0 }}>
              {id != null && (
                <RunnerOption session={session} id={id} onChoose={onChoose} />
              )}
            </View>
          ))}
        </View>
      ))}
    </>
  )
}

function RunnerOption({
  session,
  id,
  onChoose
}: {
  session: ScoringSessionState
  id: number
  onChoose: (id: number) => void
}): React.ReactElement {
  const player = session.gameData.players[id]
  const jersey = player.jersey.trim()
  return (
    <DecisionOption
      label={`Select runner ${defensiveRosterLabel(player)}`}
      text={`${defensiveRosterName(player)}${jersey === '' ? '' : ` #${jersey}`}`}
      onPress={() => {
        onChoose(id)
      }}
    />
  )
}

/**
 * The bases to choose on the field, fading in and out as they are `shown`.
 * Native views and web views use the same camera-projected base coordinates.
 */
export function TiebreakerBases({
  shown,
  projection,
  occupied,
  onChoose,
  onCancel
}: {
  shown: boolean
  projection?: BaseProjection
  occupied: ReadonlyArray<number | null>
  onChoose: (base: number) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const target = theme.scoringSurface.baseTarget
  return (
    // The field's controls are drawn after it, and on a phone Cancel lies over
    // their second row, so it draws above them; elsewhere touches pass through.
    <FadeLayers
      layerKey={shown ? 'bases' : null}
      style={{ position: 'absolute', inset: 0, zIndex: 1 }}
    >
      {[1, 2, 3].map(base => {
        const point = projection?.bases[base]
        if (point == null) return null
        const disabled = occupied[base - 1] != null
        return (
          <Pressable
            key={base}
            accessibilityRole="button"
            accessibilityLabel={`Place runner on ${base}B`}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={() => {
              onChoose(base)
            }}
            style={{
              position: 'absolute',
              left: Math.max(0, Math.min(projection!.width - 56, point.x - 28)),
              top: Math.max(0, Math.min(projection!.height - 48, point.y - 24)),
              width: 56,
              height: 48,
              borderWidth: 2,
              borderStyle: 'dashed',
              borderColor: target.border,
              backgroundColor: target.background,
              borderRadius: 6,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: disabled ? 0.4 : 1
            }}
          >
            <Text
              style={{
                color: target.text,
                fontFamily: theme.boldTextFont,
                fontSize: 18
              }}
            >
              {base}B
            </Text>
          </Pressable>
        )
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel runner placement"
        onPress={onCancel}
        style={{
          position: 'absolute',
          bottom: 180,
          alignSelf: 'center',
          minHeight: 44,
          paddingHorizontal: 24,
          justifyContent: 'center',
          // Over the dimmed controls it still reads as its own button.
          backgroundColor: theme.scoringSurface.background,
          borderColor: theme.scoringSurface.border,
          borderWidth: 1,
          borderRadius: 22
        }}
      >
        <Text
          style={{
            color: theme.scoringSurface.danger,
            fontFamily: theme.semiBoldTextFont,
            fontSize: 16
          }}
        >
          Cancel
        </Text>
      </Pressable>
    </FadeLayers>
  )
}
