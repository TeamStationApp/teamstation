import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import type { StoredGameRules } from '../../common/gameRules/stored'
import type { GameRules } from '../../common/gameRules/types'
import type { ServedGameRules } from '../../common/servedGameRules'
import {
  Button,
  Card,
  ListCard,
  ListRow,
  Screen,
  SectionHeader
} from '../components'
import { CancelAction } from '../components/CancelAction'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { settingRowStyles } from '../components/settings/settingRowStyles'
import { SettingRuleMeta } from '../components/settings/SettingRuleMeta'
import { SettingSegmentRow } from '../components/settings/SettingSegmentRow'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { SettingToggleRow } from '../components/settings/SettingToggleRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  GAME_RULE_ROWS,
  GAME_RULE_SECTIONS,
  type GameRuleRow,
  type GameRuleSection,
  SECTION_TITLES
} from './gameRuleRows'
import {
  type DraftContext,
  draftPresetId,
  type DraftRow,
  draftRows,
  draftSummary,
  type GameRulesLevel,
  sameStored,
  sourceBadge,
  storedForSave,
  withoutOverride,
  withoutOverrides,
  withOverride,
  withPreset
} from './gameRulesDraft'

/** What the screen shows a level from: its own rules, what they resolve to, and whether the reader may change them. */
export interface GameRulesSeed {
  gameRules?: StoredGameRules | null
  resolvedGameRules?: ServedGameRules
  canManage: boolean
}

type Family = 'inherit' | 'baseball' | 'usaSoftball' | 'ipride'
type Gender = 'mens' | 'womens'

const SLOWPITCH_CLASSES = ['AA', 'A', 'B', 'C', 'D', 'E'] as const
const IPRIDE_CLASSES = [
  { id: 'A', label: 'A' },
  { id: 'B', label: 'B' },
  { id: 'C', label: 'C' },
  { id: 'D', label: 'D' },
  { id: 'E', label: 'E' },
  { id: 'legendsC', label: 'Legends C' },
  { id: 'legendsD', label: 'Legends D' }
] as const

/** The family, discipline and class a preset id names. */
function partsOf(presetId: PresetId): {
  gender: Gender
  cls: string
} {
  const parts = presetId.split('.')
  return presetId.startsWith('usaSoftball.')
    ? { gender: parts[2] as Gender, cls: parts[3] }
    : { gender: 'mens', cls: parts[1] ?? 'A' }
}

const seedOf = (detail: {
  gameRules?: StoredGameRules | null
  resolvedGameRules?: ServedGameRules
  canManage: boolean
}): GameRulesSeed => ({
  gameRules: detail.gameRules ?? null,
  resolvedGameRules: detail.resolvedGameRules,
  canManage: detail.canManage
})

/**
 * A league's, season's, division's or team's Game Rules. An administrator
 * picks the rule set, its discipline and class, and sets single switches,
 * each showing where its value comes from; Save stores exactly the level's
 * own `{preset?, overrides?}` and shows what the server resolves them to.
 * Everyone else reads the summary and every switch. Opened from settings,
 * it starts from what they hold (`initial`) and reads nothing; opened by
 * its address it reads the level once.
 */
export function GameRulesScreen({
  client,
  level,
  id,
  initial,
  onSaved,
  onCancel
}: {
  client: TeamStationClient
  level: GameRulesLevel
  id: string
  initial?: GameRulesSeed
  onSaved: (saved: GameRulesSeed) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const row = settingRowStyles(theme)
  const handoff = useTitleHandoff(lstrings.game_rules_title)
  const [loaded, setLoaded] = useState<GameRulesSeed | null>(initial ?? null)
  const [draft, setDraft] = useState<StoredGameRules>(initial?.gameRules ?? {})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [hidden, setHidden] = useState<ReadonlySet<GameRuleSection>>(
    () => new Set()
  )
  const seeded = useRef(initial != null)
  useEffect(() => {
    if (seeded.current) return
    let live = true
    const read =
      level === 'season' ? client.season(id) : client.group({ kind: level, id })
    read.then(
      detail => {
        if (!live) return
        const seed = seedOf(detail)
        setLoaded(seed)
        setDraft(seed.gameRules ?? {})
      },
      (caught: unknown) => {
        if (live)
          setError(
            caught instanceof Error
              ? caught.message
              : lstrings.game_rules_cannot_load
          )
      }
    )
    return () => {
      live = false
    }
  }, [client, level, id])

  const saved = loaded?.resolvedGameRules
  const own = loaded?.gameRules ?? null
  const manage = loaded?.canManage === true && saved != null
  const context: DraftContext | null =
    saved == null ? null : { saved, own, level }
  const edit = (change: (draft: StoredGameRules) => StoredGameRules): void => {
    setNotice('')
    setDraft(change)
  }
  const changed = manage && !sameStored(storedForSave(draft), own)

  const save = async (): Promise<void> => {
    if (!manage || saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const gameRules = storedForSave(draft)
      let next: GameRulesSeed
      if (level === 'season') {
        next = seedOf(await client.updateSeason(id, { gameRules }))
      } else {
        await client.updateGroup({ kind: level, id }, { gameRules })
        next = seedOf(await client.group({ kind: level, id }))
      }
      setLoaded(next)
      setDraft(next.gameRules ?? {})
      setNotice(lstrings.game_rules_saved)
      onSaved(next)
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : lstrings.game_rules_cannot_save
      )
    } finally {
      setSaving(false)
    }
  }

  const rows =
    context == null
      ? null
      : manage
        ? draftRows(context, draft)
        : (Object.fromEntries(
            GAME_RULE_ROWS.map(({ key }) => [
              key,
              {
                value: context.saved.rules[key],
                source: context.saved.source[key],
                pending: false
              }
            ])
          ) as Record<keyof GameRules, DraftRow>)
  const presetId: PresetId | null =
    context == null
      ? null
      : manage
        ? draftPresetId(context, draft)
        : context.saved.presetId

  const summaryCard = (): React.ReactElement | null => {
    if (rows == null || presetId == null || context == null) return null
    const { summary, pending } = manage
      ? draftSummary(rows as never)
      : { summary: context.saved.summary, pending: false }
    const preset = PRESETS[presetId]
    return (
      <Card>
        <View style={styles.summary}>
          <Text style={row.title}>{preset.label}</Text>
          <Text style={row.subtitle}>{summary}</Text>
          {preset.family !== 'baseball' && (
            <Text style={styles.hint}>
              {sprintf(lstrings.game_rules_version, preset.version)}
            </Text>
          )}
          {pending && (
            <Text style={styles.hint}>{lstrings.game_rules_pending_note}</Text>
          )}
        </View>
      </Card>
    )
  }

  const family: Family =
    draft.preset == null
      ? level === 'league'
        ? 'baseball'
        : 'inherit'
      : PRESETS[draft.preset].family
  const pickFamily = (next: Family): void => {
    edit(current => {
      if (next === 'inherit') return withPreset(current, null)
      if (next === 'baseball')
        return withPreset(current, level === 'league' ? null : 'baseball')
      const start =
        saved != null && PRESETS[saved.presetId].family === next
          ? saved.presetId
          : next === 'usaSoftball'
            ? 'usaSoftball.slowpitch.mens.AA'
            : 'ipride.A'
      return withPreset(current, start)
    })
  }
  const pickerCard = (): React.ReactElement => {
    const families: Array<{ id: Family; label: string }> = [
      ...(level === 'league'
        ? []
        : [{ id: 'inherit' as const, label: lstrings.game_rules_inherit }]),
      { id: 'baseball', label: lstrings.game_rules_family_baseball },
      { id: 'usaSoftball', label: lstrings.game_rules_family_usa_softball },
      { id: 'ipride', label: lstrings.game_rules_family_ipride }
    ]
    const preset = draft.preset
    const parts = preset == null ? null : partsOf(preset)
    return (
      <ListCard>
        <SettingChoiceRow
          label={lstrings.game_rules_rule_set}
          options={families}
          selected={family}
          onSelect={pickFamily}
        />
        {family === 'usaSoftball' && parts != null && (
          <>
            <SettingSegmentRow
              label={lstrings.game_rules_discipline}
              options={[
                { id: 'mens', label: lstrings.game_rules_mens },
                { id: 'womens', label: lstrings.game_rules_womens }
              ]}
              selected={parts.gender}
              onSelect={gender => {
                edit(current =>
                  withPreset(
                    current,
                    `usaSoftball.slowpitch.${gender}.${parts.cls}` as PresetId
                  )
                )
              }}
            />
            <SettingChoiceRow
              label={lstrings.game_rules_class}
              options={SLOWPITCH_CLASSES.map(cls => ({ id: cls, label: cls }))}
              selected={parts.cls}
              onSelect={cls => {
                edit(current =>
                  withPreset(
                    current,
                    `usaSoftball.slowpitch.${parts.gender}.${cls}` as PresetId
                  )
                )
              }}
            />
          </>
        )}
        {family === 'ipride' && parts != null && (
          <SettingChoiceRow
            label={
              level === 'division'
                ? lstrings.game_rules_ipride_division
                : lstrings.game_rules_default_ipride_division
            }
            options={IPRIDE_CLASSES.map(({ id, label }) => ({ id, label }))}
            selected={parts.cls}
            onSelect={cls => {
              edit(current => withPreset(current, `ipride.${cls}` as PresetId))
            }}
          />
        )}
      </ListCard>
    )
  }

  const control = (
    definition: GameRuleRow,
    shown: DraftRow
  ): React.ReactElement => {
    const { key, label } = definition
    const value = definition.toControl(shown.value)
    const set = (next: string | number | boolean): void => {
      const rule =
        typeof next === 'boolean' ? next : definition.fromControl(next)
      edit(current =>
        context == null
          ? current
          : withOverride(context, current, key, rule as GameRules[typeof key])
      )
    }
    if (!manage || definition.control === 'readOnly')
      return (
        <ListRow
          title={label}
          titleNumberOfLines={0}
          subtitle={definition.format(shown.value)}
          subtitleNumberOfLines={0}
        />
      )
    switch (definition.control) {
      case 'toggle':
        return (
          <SettingToggleRow
            label={label}
            value={shown.value === true}
            onChange={set}
          />
        )
      case 'stepper':
        return (
          <SettingStepperRow
            label={label}
            steps={definition.steps!(value)}
            value={value}
            format={definition.formatControl}
            onChange={set}
          />
        )
      case 'segment':
        return (
          <SettingSegmentRow
            label={label}
            options={definition.options!(value)}
            selected={value}
            onSelect={set}
          />
        )
      default:
        return (
          <SettingChoiceRow
            label={label}
            options={definition.options!(value)}
            selected={value}
            onSelect={set}
          />
        )
    }
  }

  const sections = (): React.ReactElement[] =>
    GAME_RULE_SECTIONS.map(section => {
      const title = SECTION_TITLES[section]
      const closed = hidden.has(section)
      return (
        <View key={section} style={styles.section}>
          <SectionHeader
            title={title}
            titleLines={2}
            actions={[
              {
                label: closed
                  ? lstrings.game_rules_show
                  : lstrings.game_rules_hide,
                accessibilityLabel: sprintf(
                  closed
                    ? lstrings.game_rules_show_named
                    : lstrings.game_rules_hide_named,
                  title
                ),
                onPress: () => {
                  setHidden(current => {
                    const next = new Set(current)
                    if (next.has(section)) next.delete(section)
                    else next.add(section)
                    return next
                  })
                }
              }
            ]}
          />
          {!closed && rows != null && presetId != null && (
            <ListCard>
              {GAME_RULE_ROWS.filter(
                definition => definition.section === section
              ).map(definition => {
                const shown = rows[definition.key]
                const overridden =
                  manage &&
                  draft.overrides != null &&
                  Object.hasOwn(draft.overrides, definition.key)
                return (
                  <View
                    key={definition.key}
                    testID={`game-rule-${definition.key}`}
                  >
                    {control(definition, shown)}
                    <SettingRuleMeta
                      badge={sourceBadge(shown, level, presetId)}
                      explanation={definition.explanation}
                      reference={PRESETS[presetId].refs[definition.key]}
                      readOnlyHint={
                        manage && definition.control === 'readOnly'
                          ? lstrings.game_rules_read_only_hint
                          : undefined
                      }
                      resetLabel={definition.label}
                      onReset={
                        overridden
                          ? () => {
                              edit(current =>
                                withoutOverride(current, definition.key)
                              )
                            }
                          : undefined
                      }
                    />
                  </View>
                )
              })}
            </ListCard>
          )}
        </View>
      )
    })

  const overrides =
    manage && draft.overrides != null && Object.keys(draft.overrides).length > 0

  return (
    <Screen onScroll={handoff.handleScroll}>
      <View style={styles.page}>
        <View ref={handoff.ref} collapsable={false} style={styles.heading}>
          <Text style={styles.title} accessibilityRole="header">
            {lstrings.game_rules_title}
          </Text>
          <Text style={styles.subtitle}>{lstrings.game_rules_subtitle}</Text>
        </View>
        {loaded == null ? (
          error === '' && (
            <Text style={styles.hint}>{lstrings.game_rules_loading}</Text>
          )
        ) : saved == null ? (
          <Text style={styles.hint}>{lstrings.game_rules_not_available}</Text>
        ) : (
          <>
            {manage && (
              <View style={styles.section}>
                {pickerCard()}
                {family === 'ipride' && level !== 'division' && (
                  <Text style={styles.hint}>
                    {lstrings.game_rules_each_division}
                  </Text>
                )}
              </View>
            )}
            {summaryCard()}
            {overrides && (
              <Button
                label={lstrings.game_rules_reset_all}
                kind="text"
                textColor={theme.linkTextColor}
                style={styles.start}
                onPress={() => {
                  edit(withoutOverrides)
                }}
              />
            )}
            {sections()}
          </>
        )}
        {error !== '' && (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        )}
        {manage && (
          <>
            <Button
              label={lstrings.game_rules_save}
              busy={saving}
              disabled={!changed}
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
            {notice !== '' && (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                {notice}
              </Text>
            )}
          </>
        )}
        {manage && changed ? (
          <CancelAction onPress={onCancel} />
        ) : (
          <Button
            label={lstrings.game_rules_done}
            kind="secondary"
            onPress={onCancel}
          />
        )}
      </View>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  heading: { gap: theme.rem(0.25) },
  section: { gap: theme.rem(0.75) },
  summary: { gap: theme.rem(0.25) },
  start: { alignSelf: 'flex-start' as const },
  title: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5)
  },
  subtitle: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  },
  hint: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875)
  },
  error: {
    color: theme.dangerColor,
    fontFamily: theme.regularTextFont
  }
}))
