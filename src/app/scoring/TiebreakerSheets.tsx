import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { ButtonIcon } from '../components/ButtonIcon'
import type { BaseProjection } from '../field/fieldTypes'
import { defensiveRosterLabel, defensiveRosterName } from './currentSetup'
import { ScoringDecisionSheet } from './EndGameConfirmation'
import {
  FIELD_SCALE,
  FieldMotion,
  FieldMotions,
  type FieldView
} from './FieldMotion'
import { RosterSelector } from './RosterSelector'
import { ScoringPlayerCard } from './ScoringPlayerCard'
import { ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { ScoringSessionState } from './scoringTypes'
import { recentRunnerIds } from './tiebreaker'

export function TiebreakerSetupSheet({
  visible = true,
  outs,
  onPlace,
  onOuts,
  onClose,
  problem
}: {
  /** False when it is closed: it slides out, and then draws nothing. */
  visible?: boolean
  outs: number
  onPlace: () => void
  onOuts: (outs: number) => void
  onClose: () => void
  problem?: string
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const text = {
    color: theme.scoringSurface.text,
    fontFamily: theme.semiBoldTextFont,
    fontSize: 16
  }
  const row = {
    minHeight: 64,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.scoringSurface.divider,
    paddingVertical: 10
  }
  const content = (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Place runner on base"
        onPress={onPlace}
        style={row}
      >
        <Text style={{ ...text, flex: 1 }}>Place runner on base</Text>
        <ButtonIcon name="chevron_right">
          <Text style={{ ...text, color: theme.scoringSurface.chevronActive }}>
            ›
          </Text>
        </ButtonIcon>
      </Pressable>
      <View style={row}>
        <View style={{ width: 192 }}>
          <RosterSelector
            labels={['0', '1', '2']}
            labelPrefix="Set Outs"
            value={outs}
            onChange={onOuts}
          />
        </View>
        <Text style={text}>Set Outs</Text>
      </View>
      <ScoringError message={problem} />
    </>
  )
  return (
    <ScoringDecisionSheet
      decision={
        visible
          ? {
              id: 'tiebreaker',
              title: 'Place a Runner (Tiebreaker)',
              content,
              onClose
            }
          : null
      }
    />
  )
}

export function RunnerRosterSheet({
  session,
  base,
  onChoose,
  onClose,
  problem
}: {
  session: ScoringSessionState
  /** The base a runner is chosen for; `null` slides the sheet out. */
  base: number | null
  onChoose: (id: number) => void
  onClose: () => void
  problem?: string
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const candidates = recentRunnerIds(session)
  const content = (
    <View style={{ gap: 12 }}>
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
      <ScoringError message={problem} gap={12} />
      {candidates.length === 0 && (
        <Text style={{ color: theme.scoringSurface.text }}>
          No eligible players in the batting order.
        </Text>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {candidates.map(id => {
          const player = session.gameData.players[id]
          const jersey = player.jersey.trim()
          return (
            <ScoringPlayerCard
              key={id}
              width="48%"
              label={`Select runner ${defensiveRosterLabel(player)}`}
              name={`${defensiveRosterName(player)}${jersey === '' ? '' : ` #${jersey}`}`}
              onPress={() => {
                onChoose(id)
              }}
            />
          )
        })}
      </View>
    </View>
  )
  return (
    <ScoringDecisionSheet
      decision={
        base == null
          ? null
          : {
              id: `runner ${base}`,
              title: `Select Runner for ${base}B`,
              content,
              onClose
            }
      }
    />
  )
}

/** Native views and web views use the same camera-projected base coordinates. */
export function TiebreakerBases({
  open = true,
  projection,
  occupied,
  onChoose,
  onCancel
}: {
  /** Whether a base is being chosen: its targets come and go with it. */
  open?: boolean
  projection?: BaseProjection
  occupied: ReadonlyArray<number | null>
  onChoose: (base: number) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const target = theme.scoringSurface.baseTarget
  const targets = open
    ? [1, 2, 3].flatMap((base): FieldView[] => {
        const point = projection?.bases[base]
        if (projection == null || point == null) return []
        const disabled = occupied[base - 1] != null
        return [
          {
            key: `base ${base}`,
            from: FIELD_SCALE,
            style: {
              position: 'absolute',
              left: Math.max(0, Math.min(projection.width - 56, point.x - 28)),
              top: Math.max(0, Math.min(projection.height - 48, point.y - 24)),
              width: 56,
              height: 48
            },
            children: (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Place runner on ${base}B`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => {
                  onChoose(base)
                }}
                style={{
                  flex: 1,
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
          }
        ]
      })
    : []
  return (
    // The field's controls are drawn after it, and on a phone Cancel lies over
    // their second row, so it draws above them; elsewhere touches pass through.
    <View
      pointerEvents="box-none"
      style={{ position: 'absolute', inset: 0, zIndex: 1 }}
    >
      <FieldMotions views={targets} />
      <FieldMotion
        open={open}
        from={FIELD_SCALE}
        style={{ position: 'absolute', bottom: 180, alignSelf: 'center' }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel runner placement"
          onPress={onCancel}
          style={{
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
      </FieldMotion>
    </View>
  )
}
