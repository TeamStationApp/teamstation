import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Switch, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { type PresetId, PRESETS } from '../../common/gameRules/presets'
import { resolveGameRules } from '../../common/gameRules/resolve'
import type { StoredGameRules } from '../../common/gameRules/stored'
import type { GameRules } from '../../common/gameRules/types'
import {
  type ServedGameRules,
  servedGameRules
} from '../../common/servedGameRules'
import {
  Button,
  Card,
  ListCard,
  ListRow,
  Screen,
  SectionHeader
} from '../components'
import type { BadgeTone } from '../components/Badge'
import { CancelAction } from '../components/CancelAction'
import { RadioRows } from '../components/RadioRows'
import { useSceneShown } from '../components/sceneShown'
import { GameRuleHeight } from '../components/settings/GameRuleHeight'
import { useGameRuleMotion } from '../components/settings/gameRuleMotion'
import { GameRuleTravel } from '../components/settings/GameRuleTravel'
import { SettingChoiceRow } from '../components/settings/SettingChoiceRow'
import { settingRowStyles } from '../components/settings/settingRowStyles'
import { SettingRuleMeta } from '../components/settings/SettingRuleMeta'
import { SettingSegmentRow } from '../components/settings/SettingSegmentRow'
import { SettingStepperRow } from '../components/settings/SettingStepperRow'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  type ControlValue,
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
import { gameRulesReadOptions, noteGameRulesWrite } from './gameRulesWrites'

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

/**
 * The sections Game Rules opens closed: every one but those holding a rule
 * the level overrides (Custom) or one that changes on save (pending), so a
 * phone reaches Save in about two screens.
 */
function closedSections(
  seed: GameRulesSeed | null | undefined,
  level: GameRulesLevel
): ReadonlySet<GameRuleSection> {
  const saved = seed?.resolvedGameRules
  if (seed == null || saved == null) return new Set(GAME_RULE_SECTIONS)
  const own = seed.gameRules ?? null
  const rows = seed.canManage
    ? draftRows({ saved, own, level }, own ?? {})
    : null
  const stands = (key: keyof GameRules): boolean => {
    const row = rows?.[key] ?? { source: saved.source[key], pending: false }
    return (
      row.pending ||
      (row.source.kind === 'override' && row.source.level === level)
    )
  }
  return new Set(
    GAME_RULE_SECTIONS.filter(
      section =>
        !GAME_RULE_ROWS.some(
          definition => definition.section === section && stands(definition.key)
        )
    )
  )
}

/** The seed a level's detail (a group's, or a season's) gives Game Rules. */
export const gameRulesSeedOf = (detail: {
  gameRules?: StoredGameRules | null
  resolvedGameRules?: ServedGameRules
  canManage: boolean
}): GameRulesSeed => ({
  gameRules: detail.gameRules ?? null,
  resolvedGameRules: detail.resolvedGameRules,
  canManage: detail.canManage
})

/**
 * A read the settings have under way, handed to the Game Rules they open in
 * place of a read of its own; a failure is shown there, so it is not left
 * unhandled here.
 */
// eslint-disable-next-line @typescript-eslint/promise-function-async -- The promise is marked handled before it is handed on.
export function handedRead(
  read: Promise<Parameters<typeof gameRulesSeedOf>[0]>
): Promise<GameRulesSeed> {
  const seed = read.then(gameRulesSeedOf)
  seed.catch(() => undefined)
  return seed
}

/**
 * A league's, season's, division's or team's Game Rules. An administrator
 * picks the rule set, its discipline and class, and sets single switches,
 * each showing where its value comes from; Save stores exactly the level's
 * own `{preset?, overrides?}` and shows what the server resolves them to.
 * Everyone else reads the summary and every switch. Opened from settings,
 * it starts from what they hold (`initial`), or from the read they have
 * under way, and reads nothing of its own; opened by its address it reads
 * the level once, and hands what it read up (`onLoaded`) so a remount reads
 * nothing. Its rule sections open closed but for those holding a custom or
 * pending rule.
 *
 * Edits made while a save is under way are kept: the answer replaces the
 * draft only when nothing changed since Save was pressed. Leaving waits for
 * a save under way (`onBeforeLeave`): the chevron, a drag back, the
 * browser's Back, a tab or a link moves once it is stored, and not at all
 * when it is refused, so a save always answers this screen. Save waits for
 * a read under way, and Retry for its own, so no read answers over a save.
 * What a save reads again comes from the server, never the phone's copy.
 */
export function GameRulesScreen({
  client,
  level,
  id,
  initial,
  onLoaded,
  onSaved,
  onBeforeLeave,
  onCancel
}: {
  client: TeamStationClient
  level: GameRulesLevel
  id: string
  /** What the settings hold, or their read under way. */
  initial?: GameRulesSeed | Promise<GameRulesSeed>
  /** What a read by address (or Retry) gave, for a remount to start from. */
  onLoaded?: (loaded: GameRulesSeed) => void
  /**
   * What a save stored, for a remount to start from; `null` when the rules
   * could not be read again after a save, so a remount reads them.
   */
  onSaved: (saved: GameRulesSeed | null) => void
  /**
   * Holds the shell's moves while on show: `check` answers once a save under
   * way has (true when it was stored), and `holds` says whether one is.
   */
  onBeforeLeave?: (
    check: () => Promise<boolean>,
    holds: () => boolean
  ) => () => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const row = settingRowStyles(theme)
  const handoff = useTitleHandoff(lstrings.game_rules_title)
  const motion = useGameRuleMotion()
  const seed = initial instanceof Promise ? undefined : initial
  const [loaded, setLoaded] = useState<GameRulesSeed | null>(seed ?? null)
  const [draft, setDraft] = useState<StoredGameRules>(seed?.gameRules ?? {})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  /** Saved, but the read after it failed: Retry reads the level again. */
  const [unread, setUnread] = useState(false)
  /** A read (the first, the settings' handed on, or Retry's) is under way. */
  const [reading, setReading] = useState(seed == null)
  const [hidden, setHidden] = useState<ReadonlySet<GameRuleSection>>(() =>
    closedSections(seed, level)
  )
  const seeded = useRef(seed != null)
  /** The settings' read under way, taken in place of a read of its own. */
  const handed = useRef(initial instanceof Promise ? initial : undefined)
  /** Bumped by Retry after a failed read, to read again. */
  const [attempt, setAttempt] = useState(0)
  const loadedRef = useRef(onLoaded)
  loadedRef.current = onLoaded
  /** What a read's answer compares the draft and the sections with. */
  const latest = useRef({ loaded, own: loaded?.gameRules ?? null })
  latest.current = { loaded, own: loaded?.gameRules ?? null }
  /**
   * Cleared on unmount: a save answering once the screen has gone anyway
   * (signed out) touches nothing.
   */
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  /** The save under way: answers whether it was stored. */
  const storing = useRef<Promise<boolean> | null>(null)
  const beforeLeave = useCallback(
    async (): Promise<boolean> => (await storing.current) ?? true,
    []
  )
  const holds = useCallback((): boolean => storing.current != null, [])
  const shown = useSceneShown()
  useEffect(
    () => (shown ? onBeforeLeave?.(beforeLeave, holds) : undefined),
    [onBeforeLeave, beforeLeave, holds, shown]
  )
  useEffect(() => {
    if (attempt === 0 && seeded.current) return
    let live = true
    setReading(true)
    // Retry follows a failed read, or a save not read again, and once this
    // phone stored a Game Rules write its copy predates it: the server's.
    const options =
      attempt === 0 ? gameRulesReadOptions(client) : { fromServer: true }
    const read =
      attempt === 0 && handed.current != null
        ? handed.current
        : (level === 'season'
            ? client.season(id, options)
            : client.group({ kind: level, id }, options)
          ).then(gameRulesSeedOf)
    read.then(
      next => {
        if (!live) return
        const { loaded: before, own } = latest.current
        setReading(false)
        setLoaded(next)
        // Edits made since the rules last loaded stay in the draft.
        setDraft(held =>
          sameStored(storedForSave(held), own) ? (next.gameRules ?? {}) : held
        )
        if (before == null) setHidden(closedSections(next, level))
        else setNotice(lstrings.game_rules_saved)
        setUnread(false)
        loadedRef.current?.(next)
      },
      (caught: unknown) => {
        if (!live) return
        setReading(false)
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
  }, [client, level, id, attempt])

  const saved = loaded?.resolvedGameRules
  const own = loaded?.gameRules ?? null
  const manage = loaded?.canManage === true && saved != null
  const context: DraftContext | null = useMemo(
    () => (saved == null ? null : { saved, own, level }),
    [saved, own, level]
  )
  const edit = useCallback(
    (change: (draft: StoredGameRules) => StoredGameRules): void => {
      setNotice('')
      setDraft(change)
    },
    []
  )
  const changed = manage && !sameStored(storedForSave(draft), own)

  const save = async (): Promise<void> => {
    if (!manage || saving || reading || loaded == null) return
    let answered: (stored: boolean) => void = () => undefined
    storing.current = new Promise(resolve => {
      answered = resolve
    })
    let stored = false
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const submitted = draft
      const gameRules = storedForSave(draft)
      let next: GameRulesSeed
      /** Stored, but not read again: a remount must read. */
      let unread = false
      if (level === 'season') {
        const season = await client.updateSeason(id, { gameRules })
        stored = true
        noteGameRulesWrite(client)
        next = gameRulesSeedOf(season)
      } else {
        await client.updateGroup({ kind: level, id }, { gameRules })
        stored = true
        noteGameRulesWrite(client)
        if (!mounted.current) return
        if (level === 'league') {
          // A league resolves from its own rules alone, as the server does,
          // so its whole detail need not be read again.
          next = {
            gameRules,
            resolvedGameRules: servedGameRules(
              resolveGameRules([{ level: 'league', stored: gameRules }])
            ),
            canManage: loaded.canManage
          }
        } else {
          try {
            // From the server: offline, the phone's copy predates the save.
            next = gameRulesSeedOf(
              await client.group({ kind: level, id }, { fromServer: true })
            )
          } catch {
            next = { ...loaded, gameRules }
            unread = true
          }
        }
      }
      if (!mounted.current) return
      setLoaded(next)
      // Edits made while the save was under way stay in the draft.
      setDraft(current =>
        current === submitted ? (next.gameRules ?? {}) : current
      )
      setNotice(
        unread
          ? lstrings.game_rules_saved_not_refreshed
          : lstrings.game_rules_saved
      )
      setUnread(unread)
      onSaved(unread ? null : next)
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : lstrings.game_rules_cannot_save
      )
    } finally {
      storing.current = null
      answered(stored)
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
            <Animated.Text
              entering={motion.entering}
              exiting={motion.exiting}
              style={styles.hint}
            >
              {lstrings.game_rules_pending_note}
            </Animated.Text>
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
    const more =
      parts != null && (family === 'usaSoftball' || family === 'ipride')
    return (
      <>
        {/* The rule sets are radio rows, under their name on the rows'
            inset. */}
        <View style={styles.choice}>
          <Text style={styles.label}>{lstrings.game_rules_rule_set}</Text>
          <RadioRows
            label={lstrings.game_rules_rule_set}
            choices={families.map(({ id, label }) => ({ key: id, label }))}
            value={family}
            onChoose={next => {
              if (next !== family) pickFamily(next)
            }}
          />
        </View>
        {more && (
          // A rule set's discipline and class come in under it. GameRuleHeight
          // draws their card, whose height animates as one rule set's rows
          // replace another's.
          <Animated.View entering={motion.entering} exiting={motion.exiting}>
            <GameRuleHeight motion={motion}>
              {family === 'usaSoftball' && parts != null && (
                <Animated.View
                  key="usaSoftball"
                  entering={motion.replacing}
                  exiting={motion.exiting}
                >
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
                    options={SLOWPITCH_CLASSES.map(cls => ({
                      id: cls,
                      label: cls
                    }))}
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
                </Animated.View>
              )}
              {family === 'ipride' && parts != null && (
                <Animated.View
                  key="ipride"
                  entering={motion.replacing}
                  exiting={motion.exiting}
                >
                  <SettingChoiceRow
                    label={
                      level === 'division'
                        ? lstrings.game_rules_ipride_division
                        : lstrings.game_rules_default_ipride_division
                    }
                    options={IPRIDE_CLASSES.map(({ id, label }) => ({
                      id,
                      label
                    }))}
                    selected={parts.cls}
                    onSelect={cls => {
                      edit(current =>
                        withPreset(current, `ipride.${cls}` as PresetId)
                      )
                    }}
                  />
                </Animated.View>
              )}
            </GameRuleHeight>
          </Animated.View>
        )}
      </>
    )
  }

  const onSet = useCallback(
    <Key extends keyof GameRules>(key: Key, rule: GameRules[Key]): void => {
      edit(current =>
        context == null ? current : withOverride(context, current, key, rule)
      )
    },
    [context, edit]
  )
  const onReset = useCallback(
    (key: keyof GameRules): void => {
      edit(current => withoutOverride(current, key))
    },
    [edit]
  )

  const sections = (): React.ReactElement[] =>
    GAME_RULE_SECTIONS.map(section => {
      const title = SECTION_TITLES[section]
      const closed = hidden.has(section)
      return (
        <GameRuleTravel key={section} motion={motion} style={styles.section}>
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
            <Animated.View entering={motion.entering} exiting={motion.exiting}>
              <ListCard>
                {GAME_RULE_ROWS.filter(
                  definition => definition.section === section
                ).map(definition => {
                  const shown = rows[definition.key]
                  const badge = sourceBadge(shown, level, presetId)
                  return (
                    <GameRuleItem
                      key={definition.key}
                      definition={definition}
                      control={definition.toControl(shown.value)}
                      text={definition.format(shown.value)}
                      badgeLabel={badge.label}
                      badgeTone={badge.tone}
                      reference={PRESETS[presetId].refs[definition.key]}
                      manage={manage}
                      overridden={
                        manage &&
                        draft.overrides != null &&
                        Object.hasOwn(draft.overrides, definition.key)
                      }
                      onSet={onSet}
                      onReset={onReset}
                    />
                  )
                })}
              </ListCard>
            </Animated.View>
          )}
        </GameRuleTravel>
      )
    })

  const summary = summaryCard()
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
              // Nothing above it changes size, so it never travels; and it
              // grows and shrinks itself, which a layout transition scales,
              // so the discipline and class card animates its own height
              // instead.
              <View style={styles.section}>
                {pickerCard()}
                {family === 'ipride' && level !== 'division' && (
                  <Animated.Text
                    entering={motion.entering}
                    exiting={motion.exiting}
                    style={[styles.hint, styles.inset]}
                  >
                    {lstrings.game_rules_each_division}
                  </Animated.Text>
                )}
              </View>
            )}
            {summary != null && (
              <GameRuleTravel motion={motion}>{summary}</GameRuleTravel>
            )}
            {sections()}
            {
              // Under the sections, not over them: a rule stepped to Custom
              // shows it, and above the rule it would push the row being
              // tapped down under the finger.
              overrides && (
                <GameRuleTravel
                  motion={motion}
                  entering={motion.entering}
                  exiting={motion.exiting}
                  style={styles.start}
                >
                  <Button
                    label={lstrings.game_rules_reset_all}
                    kind="text"
                    textColor={theme.linkTextColor}
                    style={styles.flush}
                    onPress={() => {
                      edit(withoutOverrides)
                    }}
                  />
                </GameRuleTravel>
              )
            }
          </>
        )}
        {error !== '' && (
          <GameRuleTravel
            motion={motion}
            entering={motion.entering}
            exiting={motion.exiting}
          >
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          </GameRuleTravel>
        )}
        {!reading &&
          ((loaded == null && error !== '') || (unread && !saving)) && (
            // After a failed read, or a save whose read again failed.
            <GameRuleTravel
              motion={motion}
              entering={motion.entering}
              exiting={motion.exiting}
            >
              <Button
                label={lstrings.game_rules_retry}
                kind="secondary"
                onPress={() => {
                  setError('')
                  setReading(true)
                  setAttempt(count => count + 1)
                }}
              />
            </GameRuleTravel>
          )}
        {manage && (
          <>
            <GameRuleTravel motion={motion}>
              <Button
                label={lstrings.game_rules_save}
                busy={saving}
                disabled={!changed || reading}
                onPress={() => {
                  save().catch(() => undefined)
                }}
              />
            </GameRuleTravel>
            {notice !== '' && (
              <GameRuleTravel
                motion={motion}
                entering={motion.entering}
                exiting={motion.exiting}
              >
                <Text accessibilityLiveRegion="polite" style={styles.hint}>
                  {notice}
                </Text>
              </GameRuleTravel>
            )}
          </>
        )}
        <GameRuleTravel motion={motion}>
          {/* Neither offers to stop a save under way, which it cannot; the
              shell's moves wait for it. */}
          {manage && changed ? (
            <CancelAction onPress={onCancel} disabled={saving} />
          ) : (
            <Button
              label={lstrings.game_rules_done}
              kind="secondary"
              disabled={saving}
              onPress={onCancel}
            />
          )}
        </GameRuleTravel>
      </View>
    </Screen>
  )
}

/**
 * One rule: its control, or its value where it cannot change here, and what
 * it says under it. A memo given plain values (the control's, and the value
 * as words), never the rule's object, so a tap re-renders only the rules it
 * changes on every level.
 */
const GameRuleItem = React.memo(function GameRuleItem({
  definition,
  control: value,
  text,
  badgeLabel,
  badgeTone,
  reference,
  manage,
  overridden,
  onSet,
  onReset
}: {
  definition: GameRuleRow
  /** The shown value as its control holds it (`toControl`). */
  control: ControlValue
  /** The shown value as words (`format`). */
  text: string
  badgeLabel: string
  badgeTone: BadgeTone
  reference: string | undefined
  manage: boolean
  overridden: boolean
  onSet: <Key extends keyof GameRules>(key: Key, rule: GameRules[Key]) => void
  onReset: (key: keyof GameRules) => void
}): React.ReactElement {
  const { key, label } = definition
  const set = (next: string | number | boolean): void => {
    onSet(
      key,
      (typeof next === 'boolean'
        ? next
        : definition.fromControl(next)) as GameRules[typeof key]
    )
  }
  const control = (): React.ReactElement => {
    if (!manage || definition.control === 'readOnly')
      return (
        <ListRow
          title={label}
          titleNumberOfLines={0}
          subtitle={text}
          subtitleNumberOfLines={0}
        />
      )
    switch (definition.control) {
      case 'toggle':
        // The whole row is the switch.
        return (
          <ListRow
            title={label}
            titleNumberOfLines={0}
            toggle
            checked={value === 1}
            onPress={() => {
              set(value !== 1)
            }}
            end={<Switch value={value === 1} />}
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
  return (
    <View testID={`game-rule-${key}`}>
      {control()}
      <SettingRuleMeta
        resettable={manage && definition.control !== 'readOnly'}
        badge={{ label: badgeLabel, tone: badgeTone }}
        explanation={definition.explanation}
        reference={reference}
        readOnlyHint={
          manage && definition.control === 'readOnly'
            ? lstrings.game_rules_read_only_hint
            : undefined
        }
        resetLabel={label}
        onReset={
          overridden
            ? () => {
                onReset(key)
              }
            : undefined
        }
      />
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1.25) },
  heading: { gap: theme.rem(0.25) },
  section: { gap: theme.rem(0.75) },
  summary: { gap: theme.rem(0.25) },
  choice: { gap: theme.rem(0.5) },
  /** A note, or a choice's name, on the rows' inset. */
  inset: { paddingHorizontal: theme.rem(theme.cardContentInsetRem) },
  label: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  /** A text action on the gutter, as Season Settings' Delete season. */
  start: { alignSelf: 'flex-start' as const },
  flush: { paddingHorizontal: 0 },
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
