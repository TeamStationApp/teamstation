import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  type LayoutChangeEvent,
  Platform,
  Pressable,
  type StyleProp,
  Text,
  TextInput,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import {
  defaultModelSettings,
  MODEL_SETTINGS,
  type ModelSetting,
  modelSettingLabel,
  modelSettingOf,
  type ModelSettingsAnswer,
  modelSettingText
} from '../../common/modelSettings'
import {
  asDistributionUrl,
  type BoardPlacement,
  defaultDistributionSettings,
  defaultJevSettings,
  defaultLiveIngestSettings,
  defaultNodeSettings,
  defaultSponsorSettings,
  type DistributionSettings,
  LOGO_PLACEMENTS,
  type LogoPlacement,
  type NodeSettings,
  REEL_LAYOUTS,
  type ReelLayout,
  type ReelPlacement,
  sampleUploadedOn,
  type SponsorSettings
} from '../../common/nodeSettings'
import { sampleSizeProblem } from '../../common/sponsors/limits'
import { Button, Card, ListCard, SectionHeader, TextField } from '../components'
import type { ButtonProps } from '../components/Button'
import { CancelAction } from '../components/CancelAction'
import { CalendarPicker } from '../components/EventScheduleFields'
import { InPlaceFade } from '../components/InPlaceFade'
import { PickerDialog } from '../components/PickerDialog'
import { useMovedFade, useMovedTransition } from '../components/presenceMotion'
import { Reveal, type RevealProps } from '../components/Reveal'
import { columnSpace } from '../components/Screen'
import { useFocusHandedOn } from '../components/useFocusHandedOn'
import { useMotionPreference } from '../components/useMotionPreference'
import { Wheel } from '../components/Wheel'
import { lstrings, sprintf } from '../locales/strings'
import { SponsorSampleUpload } from '../sponsors/SponsorSampleUpload'
import type { PickedSample } from '../sponsors/sponsorSampleUploadProps'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const range = (from: number, to: number, step = 1): number[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) =>
    Math.round(from + i * step)
  )

/** A board's top or left, in whole percent of the video. */
const POSITIONS = range(0, 30)
/** A board's height, in percent of the video, in steps of five. */
const HEIGHTS = range(5, 100, 5)
/** How long a radar speed stays on the board, in seconds. */
const HOLDS = range(1, 20)
/** How long a replay holds each pitch, in whole seconds. */
const PITCH_DELAYS = range(1, 20)
/** A highlight's timing, in seconds. */
const SECONDS = range(0, 60)
/** On a play type's wheel, before 0: the default rewind length. */
const DEFAULT = -1
const PLAY_TYPE_SECONDS = [DEFAULT, ...SECONDS]

/** The play types the card offers a rewind length of their own. */
const PLAY_TYPES = [
  { type: 'strikeout', label: 'Strikeout' },
  { type: 'walk', label: 'Walk' }
] as const

/**
 * The option nearest `value`, a stored value the wheel has no stop for; the
 * higher of two as near, so 0.5% shows as 1%.
 */
function nearest(options: readonly number[], value: number): number {
  return options.reduce((best, option) =>
    Math.abs(option - value) <= Math.abs(best - value) ? option : best
  )
}

/**
 * A reel's largest width or height, as a fraction of the screen: the
 * heights' stops and the default's exact third, so a stored 1/3 shows, and
 * saves, as itself.
 */
export const REEL_SIZES = [...HEIGHTS.map(height => height / 100), 1 / 3].sort(
  (a, b) => a - b
)

const percent = (option: number): string => `${option}%`
const reelSize = (option: number): string =>
  option === 1 / 3 ? '33⅓%' : `${Math.round(option * 100)}%`

/** The logo groups, as the card names them. */
const LOGO_NAMES: Record<(typeof LOGO_PLACEMENTS)[number], string> = {
  single: 'Logo — single camera',
  grid: 'Logo — four-angle grid',
  tv: 'Logo — Apple TV',
  portrait: 'Logo — portrait'
}

/** The reel groups, as the card names them. */
const REEL_NAMES: Record<ReelLayout, string> = {
  portrait12: 'Reel — portrait, 1 or 2 cameras',
  portrait3: 'Reel — portrait, 3 cameras',
  portrait4: 'Reel — portrait, 4 cameras',
  landscape1: 'Reel — landscape, 1 camera',
  landscape2: 'Reel — landscape, 2 cameras',
  landscape3: 'Reel — landscape, 3 cameras',
  landscape4: 'Reel — landscape, 4 cameras'
}

/** `2026-11-25` as "Nov 25, 2026", read as the UTC day it names. */
function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

/** The sponsor settings as the wheels show them: each at its nearest stop. */
function shownSponsors(sponsors: SponsorSettings): SponsorSettings {
  const logo = (placement: LogoPlacement): LogoPlacement => ({
    side: nearest(POSITIONS, placement.side * 100) / 100,
    top: nearest(POSITIONS, placement.top * 100) / 100,
    maxWidth: nearest(HEIGHTS, placement.maxWidth * 100) / 100,
    maxHeight: nearest(HEIGHTS, placement.maxHeight * 100) / 100
  })
  const reel = (placement: ReelPlacement): ReelPlacement => ({
    maxWidth: nearest(REEL_SIZES, placement.maxWidth),
    maxHeight: nearest(REEL_SIZES, placement.maxHeight)
  })
  return {
    logo: Object.fromEntries(
      LOGO_PLACEMENTS.map(name => [name, logo(sponsors.logo[name])])
    ) as SponsorSettings['logo'],
    reel: Object.fromEntries(
      REEL_LAYOUTS.map(layout => [layout, reel(sponsors.reel[layout])])
    ) as SponsorSettings['reel'],
    sampleKey: sponsors.sampleKey
  }
}
const seconds = (option: number): string =>
  option === DEFAULT ? 'Default' : `${option} s`

/** A placement as the wheels show it: each value at its nearest stop. */
function shownPlacement(placement: BoardPlacement): BoardPlacement {
  return {
    x: nearest(POSITIONS, placement.x * 100) / 100,
    y: nearest(POSITIONS, placement.y * 100) / 100,
    height: nearest(HEIGHTS, placement.height * 100) / 100
  }
}

/**
 * The settings as the card shows them, which is what Save stores: every
 * value at its nearest stop on its wheel, so a stored 0.5% shows, and saves,
 * as 1%.
 */
export function shownSettings(settings: NodeSettings): NodeSettings {
  const { scoreboard: s, highlights: h } = settings
  return {
    radar: { ...settings.radar },
    replay: { pitchSec: nearest(PITCH_DELAYS, settings.replay.pitchSec) },
    scoreboard: {
      ...s,
      single: shownPlacement(s.single),
      landscape: shownPlacement(s.landscape),
      tvLandscape: shownPlacement(
        s.tvLandscape ?? defaultNodeSettings.scoreboard.tvLandscape!
      ),
      portraitHeight: nearest(HEIGHTS, s.portraitHeight * 100) / 100,
      speedHoldSec: nearest(HOLDS, s.speedHoldSec)
    },
    distribution: { ...defaultDistributionSettings, ...settings.distribution },
    jev: settings.jev ?? defaultJevSettings,
    sponsors: shownSponsors(settings.sponsors ?? defaultSponsorSettings),
    live: settings.live ?? defaultLiveIngestSettings,
    highlights: {
      ...h,
      lagSec: nearest(SECONDS, h.lagSec),
      leadSec: nearest(SECONDS, h.leadSec),
      tailSec: nearest(SECONDS, h.tailSec),
      // Only the play types the card has a row for; any other a node holds
      // is not shown here, and Save keeps it exactly as stored.
      leadSecByEventType: Object.fromEntries(
        Object.entries(h.leadSecByEventType).map(([type, sec]) => [
          type,
          PLAY_TYPES.some(shown => shown.type === type)
            ? nearest(SECONDS, sec)
            : sec
        ])
      )
    }
  }
}

/** The addresses as the rows show them: what the height of those takes. */
const linksOf = ({ distribution }: NodeSettings): string =>
  Object.values(distribution ?? defaultDistributionSettings).join('\n')

type Picker =
  | {
      kind: 'wheel'
      title: string
      label: string
      options: number[]
      format: (option: number) => string
      value: number
      choose: (option: number) => NodeSettings
    }
  | { kind: 'date'; value: string }
  | {
      kind: 'url'
      key: keyof DistributionSettings
      title: string
      value: string
      choose: (value: string) => NodeSettings
    }

/**
 * The node's settings on the node administration screen: the scoreboard's
 * (where it sits over each kind of player, from which UTC date games show it,
 * how long a radar speed stays up), the sponsors', the highlights' timings
 * and the rest. Every value is a row with its value at the right in the
 * tappable colour; a tap opens a wheel, or a calendar for the date. One Save
 * at the end stores them all, and Reset to defaults puts the node's defaults
 * back, to be saved. The Jev key, the sample video and the AI models are each
 * stored apart from it.
 *
 * It waits for both reads; either failing shows why, and Retry reads both
 * again.
 */
export function NodeSettingsCard({
  client,
  onSettled,
  onMoves
}: {
  client: TeamStationClient
  /**
   * Told once the first read has come back, with the settings or with its
   * failure, so a screen can hold what sits below the card until then rather
   * than have the card's rows push it down when they arrive.
   */
  onSettled?: () => void
  /**
   * What the card says or shows changes its height, in the same update: what
   * is below moves. `swaps` while the settings are not here yet: what stands
   * in their place, and then the card, comes at once rather than easing.
   */
  onMoves?: (swaps: boolean) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [loaded, setLoaded] = useState(false)
  const [loadProblem, setLoadProblem] = useState<string>()
  // Drawn only once they are the node's own.
  const [settings, setSettings] = useState(defaultNodeSettings)
  // The last one given: a read is not begun anew for another.
  const latestMoves = useRef(onMoves)
  latestMoves.current = onMoves
  const moves = useCallback((swaps = false): void => {
    latestMoves.current?.(swaps)
  }, [])
  const models = useModelsForm(client, moves)
  const { adopt } = models
  const loadSaid = useRef<string>(undefined)
  const load = useCallback(async (): Promise<void> => {
    try {
      const [stored, storedModels] = await Promise.all([
        client.nodeSettings(),
        client.modelSettings()
      ])
      setSettings(shownSettings(stored))
      adopt(storedModels)
      setLoaded(true)
      setLoadProblem(undefined)
      moves()
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : 'The node settings could not load. Retry.'
      if (loadSaid.current === reason) return
      loadSaid.current = reason
      setLoadProblem(reason)
      moves(true)
    }
  }, [client, adopt, moves])
  useEffect(() => {
    load().catch(() => undefined)
  }, [load])
  const settled = loaded || loadProblem != null
  useEffect(() => {
    if (settled) onSettled?.()
  }, [settled, onSettled])
  // The picker last opened, still drawn while it fades out. Each opening is
  // its own, so it starts from the value stored then.
  const [picker, setPicker] = useState<{
    of: Picker
    opening: number
    visible: boolean
  }>()
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [jevBusy, setJevBusy] = useState(false)
  const [jevProblem, setJevProblem] = useState<string>()
  const jevSaid = useRef<string>(undefined)
  const sayJev = (next: string | undefined): void => {
    if (jevSaid.current === next) return
    jevSaid.current = next
    setJevProblem(next)
    moves()
  }
  /** Save's answer, one at a time: why it was refused, or that it saved. */
  const answered = useRef<{ refusal?: string; saved: boolean }>({
    saved: false
  })
  const answer = (next: { refusal?: string; saved: boolean }): void => {
    const last = answered.current
    if (last.refusal === next.refusal && last.saved === next.saved) return
    answered.current = next
    setProblem(next.refusal)
    setSaved(next.saved)
    moves()
  }
  const [sampleBusy, setSampleBusy] = useState(false)
  const [sampleProblem, setSampleProblem] = useState<string>()
  const sampleSaid = useRef<string>(undefined)
  const saySample = (next: string | undefined): void => {
    if (sampleSaid.current === next) return
    sampleSaid.current = next
    setSampleProblem(next)
    moves()
  }
  // Reset to defaults was pressed: the next Save puts the default clip back.
  const [sampleReset, setSampleReset] = useState(false)

  const openPicker = (of: Picker): void => {
    setPicker(last => ({
      of,
      opening: (last?.opening ?? 0) + 1,
      visible: true
    }))
  }
  const closePicker = (): void => {
    setPicker(last => (last == null ? last : { ...last, visible: false }))
  }
  /** An address can take more lines, or fewer, than the one it replaces. */
  const show = (next: NodeSettings): void => {
    setSettings(next)
    if (linksOf(next) !== linksOf(settings)) moves()
  }
  const change = (next: NodeSettings): void => {
    show(next)
    answer({ saved: false })
  }
  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    answer({ saved: answered.current.saved })
    try {
      // The sample is the upload's: a save sends none, so a card read before
      // somebody else's upload keeps it, but for Reset's default clip.
      const { sampleKey: _shown, ...overlay } = settings.sponsors
      // The ingest host is not on the card: a save sends none and keeps it.
      const { live: _ingest, ...shown } = settings
      const stored = await client.setNodeSettings({
        ...shown,
        sponsors: sampleReset ? { ...overlay, sampleKey: null } : overlay
      })
      show(shownSettings(stored))
      setSampleReset(false)
      answer({ saved: true })
    } catch (error) {
      answer({
        refusal:
          error instanceof Error
            ? error.message
            : 'The node settings could not be saved. Retry.',
        saved: false
      })
    } finally {
      setBusy(false)
    }
  }

  const jevConfigured = settings.jev.configured
  const jevStep = jevConfigured ? 'set' : 'none'
  const jevHint = useResized(jevStep, moves)

  /**
   * Set, replace or remove the Jev key, apart from Save: the key is never
   * read back, so the card keeps only whether one is set.
   */
  const changeJevKey = async (
    apiKey: string | null,
    onChanged: () => void
  ): Promise<void> => {
    if (jevBusy) return
    setJevBusy(true)
    sayJev(undefined)
    try {
      if (apiKey == null) await client.clearJevKey()
      else await client.setJevKey(apiKey)
      onChanged()
      // The phones tell of it once they know that it changed the height.
      if (Platform.OS === 'web' && jevConfigured !== (apiKey != null)) moves()
      setSettings(current => ({
        ...current,
        jev: { configured: apiKey != null }
      }))
    } catch (error) {
      sayJev(
        error instanceof Error
          ? error.message
          : 'The Jev key could not be changed. Retry.'
      )
    } finally {
      setJevBusy(false)
    }
  }
  /**
   * Upload a sample video, apart from Save: once the server has checked and
   * stored it, it is the node's, and the card shows its day.
   */
  const uploadSample = async (picked: PickedSample): Promise<void> => {
    if (sampleBusy) return
    // The server refuses one past the cap without reading it; this says so
    // before sending it.
    const tooLarge = sampleSizeProblem(picked.size)
    if (tooLarge != null) {
      saySample(tooLarge)
      return
    }
    setSampleBusy(true)
    saySample(undefined)
    try {
      const stored = await client.uploadSponsorSample(
        picked.contentType,
        await picked.bytes()
      )
      setSampleReset(false)
      setSettings(current => ({
        ...current,
        sponsors: { ...current.sponsors, sampleKey: stored.sampleKey }
      }))
    } catch (error) {
      saySample(
        error instanceof Error
          ? error.message
          : 'The sample video could not be uploaded. Retry.'
      )
    } finally {
      setSampleBusy(false)
    }
  }

  const { scoreboard, highlights, radar } = settings
  // The account screen's settings row: the whole row is the target, its
  // value at the right in the colour that says it can be tapped. A new value
  // cross-fades in, and one of more or fewer lines eases the row's height.
  const row = (
    label: string,
    value: string,
    open: () => void,
    /** What a screen reader calls the value: the label and its section. */
    name = label,
    labelStyle: StyleProp<TextStyle> = styles.settingLabel
  ): React.ReactElement => (
    <Pressable
      key={name}
      accessibilityRole="button"
      accessibilityLabel={`${name}: ${value}`}
      // A save in flight would put back what it sent over a newer choice.
      disabled={busy}
      accessibilityState={{ disabled: busy }}
      onPress={open}
      style={({ pressed }) => [styles.paddedRow, pressed && styles.pressed]}
    >
      <Reveal resizes style={styles.settingRow}>
        <Text style={labelStyle}>{label}</Text>
        <InPlaceFade
          id={value}
          style={[styles.valueRoom, DATE.test(value) && styles.dateRoom]}
        >
          <Text style={styles.settingValue}>{value}</Text>
        </InPlaceFade>
      </Reveal>
    </Pressable>
  )
  const wheelRow = (
    label: string,
    title: string,
    options: number[],
    format: (option: number) => string,
    value: number,
    choose: (option: number) => NodeSettings
  ): React.ReactElement =>
    row(
      label,
      format(value),
      () => {
        openPicker({
          kind: 'wheel',
          title,
          label,
          options,
          format,
          value,
          choose
        })
      },
      title
    )
  const links = settings.distribution ?? defaultDistributionSettings
  /** An address can take several lines, so it moves the rows below it. */
  const urlRow = (
    label: string,
    key: keyof DistributionSettings,
    above = ''
  ): React.ReactElement => (
    <Below key={key} after={above}>
      {row(
        label,
        links[key] === '' ? 'Not set' : links[key],
        () => {
          openPicker({
            kind: 'url',
            key,
            title: label,
            value: links[key],
            choose: value => ({
              ...settings,
              distribution: { ...links, [key]: value }
            })
          })
        },
        label,
        styles.addressLabel
      )}
    </Below>
  )
  const placementRows = (
    name: string,
    key: 'single' | 'landscape' | 'tvLandscape'
  ): React.ReactElement => {
    const placement =
      scoreboard[key] ?? defaultNodeSettings.scoreboard.tvLandscape!
    const set = (part: Partial<BoardPlacement>): NodeSettings => ({
      ...settings,
      scoreboard: { ...scoreboard, [key]: { ...placement, ...part } }
    })
    return (
      <View key={key} style={styles.group}>
        <Text style={styles.groupTitle}>{name}</Text>
        <ListCard>
          {wheelRow(
            'Top',
            `${name}: top`,
            POSITIONS,
            percent,
            Math.round(placement.y * 100),
            option => set({ y: option / 100 })
          )}
          {wheelRow(
            'Left',
            `${name}: left`,
            POSITIONS,
            percent,
            Math.round(placement.x * 100),
            option => set({ x: option / 100 })
          )}
          {wheelRow(
            'Height',
            `${name}: height`,
            HEIGHTS,
            percent,
            Math.round(placement.height * 100),
            option => set({ height: option / 100 })
          )}
        </ListCard>
      </View>
    )
  }
  const sponsors = settings.sponsors
  const logoRows = (
    name: (typeof LOGO_PLACEMENTS)[number]
  ): React.ReactElement => {
    const title = LOGO_NAMES[name]
    const placement = sponsors.logo[name]
    const set = (part: Partial<LogoPlacement>): NodeSettings => ({
      ...settings,
      sponsors: {
        ...sponsors,
        logo: { ...sponsors.logo, [name]: { ...placement, ...part } }
      }
    })
    return (
      <View key={name} style={styles.group}>
        <Text style={styles.groupTitle}>{title}</Text>
        <ListCard>
          {wheelRow(
            'Side margin',
            `${title}: side margin`,
            POSITIONS,
            percent,
            Math.round(placement.side * 100),
            option => set({ side: option / 100 })
          )}
          {wheelRow(
            'Top margin',
            `${title}: top margin`,
            POSITIONS,
            percent,
            Math.round(placement.top * 100),
            option => set({ top: option / 100 })
          )}
          {wheelRow(
            'Largest width',
            `${title}: largest width`,
            HEIGHTS,
            percent,
            Math.round(placement.maxWidth * 100),
            option => set({ maxWidth: option / 100 })
          )}
          {wheelRow(
            'Largest height',
            `${title}: largest height`,
            HEIGHTS,
            percent,
            Math.round(placement.maxHeight * 100),
            option => set({ maxHeight: option / 100 })
          )}
        </ListCard>
      </View>
    )
  }
  const reelRows = (layout: ReelLayout): React.ReactElement => {
    const title = REEL_NAMES[layout]
    const placement = sponsors.reel[layout]
    const set = (part: Partial<ReelPlacement>): NodeSettings => ({
      ...settings,
      sponsors: {
        ...sponsors,
        reel: { ...sponsors.reel, [layout]: { ...placement, ...part } }
      }
    })
    return (
      <View key={layout} style={styles.group}>
        <Text style={styles.groupTitle}>{title}</Text>
        <ListCard>
          {wheelRow(
            'Largest width',
            `${title}: largest width`,
            REEL_SIZES,
            reelSize,
            placement.maxWidth,
            option => set({ maxWidth: option })
          )}
          {wheelRow(
            'Largest height',
            `${title}: largest height`,
            REEL_SIZES,
            reelSize,
            placement.maxHeight,
            option => set({ maxHeight: option })
          )}
        </ListCard>
      </View>
    )
  }
  const uploadedOn = sampleUploadedOn(sponsors.sampleKey)
  const sample =
    uploadedOn == null ? 'Default clip' : `Uploaded ${dayLabel(uploadedOn)}`
  // What changes the height of what is above each part, for Reduce Motion.
  const aboveJev = `${sampleProblem ?? ''}\n${linksOf(settings)}`
  const aboveModels = `${aboveJev}\n${jevHint.resized}\n${jevProblem ?? ''}`
  const aboveSave = `${aboveModels}\n${models.messages}`
  const setHighlights = (
    part: Partial<NodeSettings['highlights']>
  ): NodeSettings => ({ ...settings, highlights: { ...highlights, ...part } })
  const playTypeRows = PLAY_TYPES.map(({ type, label }) =>
    wheelRow(
      label,
      `Rewind length: ${label.toLowerCase()}`,
      PLAY_TYPE_SECONDS,
      seconds,
      highlights.leadSecByEventType[type] ?? DEFAULT,
      option => {
        // Every other play type stored is kept as it is.
        const rest = Object.fromEntries(
          Object.entries(highlights.leadSecByEventType).filter(
            ([other]) => other !== type
          )
        )
        return setHighlights({
          leadSecByEventType:
            option === DEFAULT ? rest : { ...rest, [type]: option }
        })
      }
    )
  )

  // Loading, a failure and the card: one stands where the last one did, so
  // each only fades.
  return (
    <>
      <Reveal still shown={!settled} style={styles.section}>
        <SectionHeader title="Scoreboard settings" />
        <Text style={styles.hint}>Loading the node's settings…</Text>
      </Reveal>
      <Reveal still shown={loadProblem != null}>
        <Card style={styles.card}>
          <Text style={styles.name}>Scoreboard settings</Text>
          <EasedText message={loadProblem} alert style={styles.error} />
          <View style={styles.buttons}>
            <Button
              label="Retry"
              kind="secondary"
              eases
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          </View>
        </Card>
      </Reveal>
      <Reveal still shown={loaded} style={styles.column}>
        <View style={styles.section}>
          <SectionHeader title="Scoreboard settings" />
          <Text style={styles.hint}>
            Where the scoreboard sits over video: top, left and height are
            percentages of the video, from its top-left corner. The height is
            the full board&apos;s; its width follows the team names. It shows
            for games starting on or after the date, in UTC.
          </Text>
          <ListCard>
            {row('Show for games from', scoreboard.overlayStartDate, () => {
              openPicker({ kind: 'date', value: scoreboard.overlayStartDate })
            })}
          </ListCard>
          {placementRows('Single camera', 'single')}
          {placementRows('Four-angle landscape', 'landscape')}
          {placementRows('Four-angle TV', 'tvLandscape')}
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Four-angle portrait</Text>
            <ListCard>
              {wheelRow(
                'Height',
                'Four-angle portrait: height',
                HEIGHTS,
                percent,
                Math.round(scoreboard.portraitHeight * 100),
                option => ({
                  ...settings,
                  scoreboard: { ...scoreboard, portraitHeight: option / 100 }
                })
              )}
            </ListCard>
          </View>
          <ListCard>
            {wheelRow(
              'Pitch speed display (seconds)',
              'Pitch speed display',
              HOLDS,
              String,
              scoreboard.speedHoldSec,
              option => ({
                ...settings,
                scoreboard: { ...scoreboard, speedHoldSec: option }
              })
            )}
          </ListCard>
        </View>
        <View style={styles.section}>
          <SectionHeader title="Sponsor settings" />
          <Text style={styles.hint}>
            Where league sponsors&apos; logos and reels sit. A logo&apos;s
            margins and largest size are percentages of the video it is on, from
            its top and from the side it is on. A reel&apos;s largest size is a
            percentage of the screen, in each layout.
          </Text>
          {LOGO_PLACEMENTS.map(logoRows)}
          {REEL_LAYOUTS.map(reelRows)}
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Sample video</Text>
            <Text style={styles.hint}>
              What a league&apos;s sponsor previews play when it has no footage
              of its own: a 1920 × 1080 H.264 or HEVC MP4, at most 2 minutes, 60
              frames a second and 120 MB.
            </Text>
            <ListCard>
              <View style={[styles.settingRow, styles.paddedRow]}>
                <Text style={styles.settingLabel}>Sample video</Text>
                <InPlaceFade id={sample} style={styles.valueRoom}>
                  <Text style={styles.sampleValue}>{sample}</Text>
                </InPlaceFade>
              </View>
            </ListCard>
            <SponsorSampleUpload
              busy={sampleBusy}
              disabled={busy}
              onPick={picked => {
                uploadSample(picked).catch(() => undefined)
              }}
            />
            <EasedText
              message={sampleProblem}
              alert
              gap={theme.rem(0.375)}
              style={styles.error}
            />
          </View>
        </View>
        <Below after={sampleProblem ?? ''} style={styles.section}>
          <SectionHeader title="Radar matching" />
          <Text style={styles.hint}>
            Match recorded speeds to the scorekeeper’s pitch entry.
          </Text>
          <ListCard>
            {wheelRow(
              'Pitch window (before and after)',
              'Radar pitch window',
              range(1, 60),
              seconds,
              radar.pitchWindowSec,
              option => ({
                ...settings,
                radar: { ...radar, pitchWindowSec: option }
              })
            )}
            {wheelRow(
              'In-play lookback',
              'Radar in-play window',
              range(1, 60),
              seconds,
              radar.inPlayWindowSec,
              option => ({
                ...settings,
                radar: { ...radar, inPlayWindowSec: option }
              })
            )}
          </ListCard>
        </Below>
        <Below after={sampleProblem ?? ''} style={styles.section}>
          <SectionHeader title="Replay" />
          <Text style={styles.hint}>
            How long the 3D replay holds each pitch before the next.
          </Text>
          <ListCard>
            {wheelRow(
              'Pitch delay (seconds)',
              'Replay pitch delay',
              PITCH_DELAYS,
              String,
              settings.replay.pitchSec,
              option => ({ ...settings, replay: { pitchSec: option } })
            )}
          </ListCard>
        </Below>
        <Below after={sampleProblem ?? ''} style={styles.section}>
          <SectionHeader title="Highlights" />
          <Text style={styles.hint}>
            Where each highlight starts and stops in the video, in seconds.
          </Text>
          <ListCard>
            {wheelRow(
              "Scorekeeper's tap lag",
              "Scorekeeper's tap lag",
              SECONDS,
              seconds,
              highlights.lagSec,
              option => setHighlights({ lagSec: option })
            )}
          </ListCard>
          <View style={styles.group}>
            <Text style={styles.groupTitle}>Rewind length</Text>
            <ListCard>
              {wheelRow(
                'Default',
                'Rewind length: default',
                SECONDS,
                seconds,
                highlights.leadSec,
                option => setHighlights({ leadSec: option })
              )}
              {playTypeRows}
            </ListCard>
          </View>
          <ListCard>
            {wheelRow(
              'Play past the event',
              'Play past the event',
              SECONDS,
              seconds,
              highlights.tailSec,
              option => setHighlights({ tailSec: option })
            )}
          </ListCard>
        </Below>
        <Below after={sampleProblem ?? ''} style={styles.section}>
          <SectionHeader title="App links" />
          <Text style={styles.hint}>
            About shows the beta build and TestFlight links. The iOS App Store
            link offers the published app in Safari on iPhone and iPad. Leave a
            link blank to hide it.
          </Text>
          <ListCard>
            {urlRow('Android/iOS Beta Builds', 'betaBuildsUrl')}
            {urlRow('iOS TestFlight', 'appStoreUrl', links.betaBuildsUrl)}
            {urlRow(
              'iOS App Store link',
              'iosAppStoreUrl',
              `${links.betaBuildsUrl}\n${links.appStoreUrl}`
            )}
          </ListCard>
        </Below>
        <Below after={aboveJev} style={styles.section}>
          <SectionHeader title="Jev ranking" />
          <View ref={jevHint.view} onLayout={jevHint.handleLayout}>
            <Reveal resizes>
              <InPlaceFade id={jevStep}>
                <Text style={styles.hint}>
                  {jevConfigured
                    ? 'A key is set. Search re-ranks its results with Jev a moment after typing stops.'
                    : 'No key is set. Search ranks its results by how well the names match.'}
                </Text>
              </InPlaceFade>
            </Reveal>
          </View>
          <JevKeyFields
            after={jevHint.resized}
            configured={jevConfigured}
            busy={jevBusy}
            problem={jevProblem}
            onEdit={() => {
              sayJev(undefined)
            }}
            onChange={changeJevKey}
          />
        </Below>
        <Below after={aboveModels} style={styles.section}>
          <ModelSettingsFields form={models} />
        </Below>
        <Below after={aboveSave} style={styles.column}>
          <Reveal shown={problem != null} gapAfter={columnSpace(theme)}>
            <Text accessibilityRole="alert" style={styles.error}>
              {problem}
            </Text>
          </Reveal>
          <Reveal shown={saved} gapAfter={columnSpace(theme)}>
            <Text style={styles.hint}>Saved.</Text>
          </Reveal>
          <Below after={JSON.stringify([problem, saved])} style={styles.column}>
            <Button
              label="Save"
              busy={busy}
              eases
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
            <Button
              label="Reset to defaults"
              kind="text"
              textColor={theme.linkTextColor}
              disabled={busy}
              eases
              onPress={() => {
                // The Jev key is not a setting Reset puts back. The sample video
                // goes back to the default clip once saved.
                change(
                  shownSettings({ ...defaultNodeSettings, jev: settings.jev })
                )
                setSampleReset(true)
              }}
            />
          </Below>
        </Below>
      </Reveal>
      {picker != null && (
        <PickerDialog
          key={picker.opening}
          visible={picker.visible}
          maxWidthRem={24}
          onClose={closePicker}
        >
          <OpenPicker
            picker={picker.of}
            onChoose={next => {
              change(next)
              closePicker()
            }}
            onDate={date => {
              change({
                ...settings,
                scoreboard: { ...scoreboard, overlayStartDate: date }
              })
              closePicker()
            }}
            onCancel={closePicker}
          />
        </PickerDialog>
      )}
    </>
  )
}

/**
 * The Jev key's field and its buttons. What is typed is kept here, so a key
 * press draws these alone and none of the card's rows.
 */
function JevKeyFields({
  after,
  configured,
  busy,
  problem,
  onEdit,
  onChange
}: {
  /** What is above it that changes height (`Below`). */
  after: string
  configured: boolean
  busy: boolean
  problem: string | undefined
  onEdit: () => void
  /** Sets the key, or removes it with null; `onChanged` once that is done. */
  onChange: (apiKey: string | null, onChanged: () => void) => Promise<void>
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [typed, setTyped] = useState('')
  const apiKey = typed.trim()
  const change = (next: string | null): void => {
    onChange(next, () => {
      setTyped('')
    }).catch(() => undefined)
  }
  // The buttons take each other's place with it.
  const step = configured ? 'set' : 'none'
  const buttons = useFocusHandedOn(step)
  return (
    <>
      <Below after={after}>
        <TextField
          label="Jev API key"
          secure
          value={typed}
          placeholder={configured ? 'A new key' : 'Paste the key'}
          disabled={busy}
          onChangeText={next => {
            setTyped(next)
            onEdit()
          }}
        />
      </Below>
      <EasedText
        message={problem}
        alert
        gap={theme.rem(theme.spaceSmRem)}
        after={after}
        style={styles.error}
      />
      <Below after={JSON.stringify([after, problem])}>
        <View ref={buttons}>
          <InPlaceFade id={step}>
            <View style={styles.buttons}>
              <SteadyButton
                label={configured ? 'Replace' : 'Set'}
                kind="secondary"
                busy={busy}
                disabled={apiKey === ''}
                eases
                onPress={() => {
                  change(apiKey)
                }}
              />
              {configured && (
                <Button
                  label="Remove"
                  kind="secondary"
                  disabled={busy}
                  eases
                  onPress={() => {
                    change(null)
                  }}
                />
              )}
            </View>
          </InPlaceFade>
        </View>
      </Below>
    </>
  )
}

/**
 * A button that keeps its width as its spinner takes its label's place, so
 * that the one beside it stands still.
 */
function SteadyButton(props: ButtonProps): React.ReactElement {
  const [width, setWidth] = useState<number>()
  return (
    <View
      onLayout={event => {
        if (props.busy !== true) setWidth(event.nativeEvent.layout.width)
      }}
    >
      <Button
        {...props}
        style={props.busy === true ? { minWidth: width } : undefined}
      />
    </View>
  )
}

/** What was typed since the last save, by setting. */
type TypedModels = Partial<Record<ModelSetting['key'], string>>

/** What a save of the models says. */
interface ModelsSaid {
  problem?: string
  /** Which slugs were stored though Anthropic could not be asked. */
  unchecked?: string
  saved: boolean
}

const SAID_NOTHING: ModelsSaid = { saved: false }

const messagesOf = ({ problem, unchecked, saved }: ModelsSaid): string =>
  `${problem ?? ''}\n${unchecked ?? ''}\n${saved}`

interface ModelsForm extends ModelsSaid {
  /** Takes the settings as the server answered them. */
  adopt: (answer: ModelSettingsAnswer) => void
  stored: ModelSettingsAnswer
  /** Stores what `typed` changes; `onStored` as the answer is taken. */
  save: (typed: TypedModels, onStored: () => void) => Promise<void>
  /** Takes back what the last save said. */
  quiet: () => void
  busy: boolean
  /** All it says, which is what its height depends on. */
  messages: string
}

/** What a setting's field holds. */
function modelText(
  { settings }: ModelSettingsAnswer,
  typed: TypedModels,
  key: ModelSetting['key']
): string {
  return typed[key] ?? modelSettingText(settings[key])
}

/** The settings whose field holds something not yet stored. */
function changedModels(
  stored: ModelSettingsAnswer,
  typed: TypedModels
): ModelSetting[] {
  return MODEL_SETTINGS.filter(
    ({ key }) =>
      modelText(stored, typed, key).trim() !==
      modelSettingText(stored.settings[key])
  )
}

/**
 * The AI models as stored, and their own save: it sends only what changed,
 * and an emptied field goes back to its default. What is being typed is the
 * fields' own (`ModelSettingsFields`).
 */
function useModelsForm(
  client: TeamStationClient,
  onMoves: () => void
): ModelsForm {
  const [stored, setStored] = useState<ModelSettingsAnswer>({
    settings: { tessSlug: null, tessContextTokens: null, recapSlug: null },
    defaults: defaultModelSettings,
    unchecked: []
  })
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<ModelsSaid>(SAID_NOTHING)
  const messages = messagesOf(said)
  const lastSaid = useRef(messages)
  const say = (next: ModelsSaid): void => {
    if (lastSaid.current === messagesOf(next)) return
    lastSaid.current = messagesOf(next)
    setSaid(next)
    onMoves()
  }
  const quiet = (): void => {
    say(SAID_NOTHING)
  }
  const save = async (
    typed: TypedModels,
    onStored: () => void
  ): Promise<void> => {
    if (busy) return
    setBusy(true)
    quiet()
    try {
      const answer = await client.setModelSettings(
        Object.fromEntries(
          changedModels(stored, typed).map(setting => [
            setting.key,
            modelSettingOf(setting, modelText(stored, typed, setting.key))
          ])
        )
      )
      setStored(answer)
      onStored()
      say({
        unchecked:
          answer.unchecked.length > 0
            ? sprintf(
                lstrings.node_models_unchecked,
                answer.unchecked.map(modelSettingLabel).join(', ')
              )
            : undefined,
        saved: true
      })
    } catch (error) {
      say({
        problem:
          error instanceof Error ? error.message : lstrings.node_models_failed,
        saved: false
      })
    } finally {
      setBusy(false)
    }
  }
  return { adopt: setStored, stored, save, quiet, busy, messages, ...said }
}

/**
 * The AI models: which Anthropic models Tess and the recaps use, and Tess's
 * context size. A field's placeholder is its default. What is typed is kept
 * here, so a key press draws these fields alone and none of the card's rows.
 */
function ModelSettingsFields({
  form
}: {
  form: ModelsForm
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { stored, busy, problem, unchecked, saved } = form
  const [typed, setTyped] = useState<TypedModels>({})
  const gap = theme.rem(theme.spaceSmRem)
  return (
    <>
      <SectionHeader title={lstrings.node_models_title} />
      <Text style={styles.hint}>{lstrings.node_models_hint}</Text>
      {MODEL_SETTINGS.map(({ key, label, kind }) => (
        <TextField
          key={key}
          label={label}
          value={modelText(stored, typed, key)}
          placeholder={modelSettingText(stored.defaults[key])}
          keyboardType={kind === 'tokens' ? 'number-pad' : 'default'}
          disabled={busy}
          onChangeText={next => {
            setTyped(current => ({ ...current, [key]: next }))
            form.quiet()
          }}
        />
      ))}
      <EasedText message={problem} alert gap={gap} style={styles.error} />
      <EasedText
        message={unchecked}
        alert
        gap={gap}
        after={problem}
        style={styles.hint}
      />
      <EasedText
        message={saved ? lstrings.node_models_saved : undefined}
        gap={gap}
        after={`${problem ?? ''}\n${unchecked ?? ''}`}
        style={styles.hint}
      />
      <Below after={form.messages} style={styles.buttons}>
        <Button
          label={lstrings.node_models_save}
          kind="secondary"
          busy={busy}
          disabled={changedModels(stored, typed).length === 0}
          eases
          onPress={() => {
            form
              .save(typed, () => {
                setTyped({})
              })
              .catch(() => undefined)
          }}
        />
      </Below>
    </>
  )
}

/**
 * A text that comes, goes and changes its words in place, moving what is
 * below it: none while `message` is undefined.
 */
export function EasedText({
  message,
  alert = false,
  gap,
  after = '',
  style
}: {
  message: string | undefined
  /** Read out as it comes: a problem, or a note. */
  alert?: boolean
  /** Its parent's gap, which comes and goes with it. */
  gap?: number
  /** What is above it that comes, goes or changes height (`Below`). */
  after?: string
  style: StyleProp<TextStyle>
}): React.ReactElement {
  return (
    <MovedReveal shown={message != null} resizes gapBefore={gap} after={after}>
      <InPlaceFade id={message ?? ''}>
        <Text accessibilityRole={alert ? 'alert' : undefined} style={style}>
          {message}
        </Text>
      </InPlaceFade>
    </MovedReveal>
  )
}

/**
 * What stands below something that comes, goes or changes height, which
 * `after` names: moved along by it, or, with Reduce Motion on, faded across
 * to its new place. It is faded across in either case while what is above
 * `swaps` in place, which moves it at once.
 */
export function Below({
  after,
  swaps,
  style,
  children
}: {
  after: string
  swaps?: boolean
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}): React.ReactElement {
  const moved = useMovedTransition(after, undefined, swaps)
  const faded = useMovedFade(after, swaps)
  return Platform.OS === 'web' ? (
    <Animated.View layout={moved} style={style}>
      {children}
    </Animated.View>
  ) : (
    <Animated.View style={[style, faded]}>{children}</Animated.View>
  )
}

/**
 * For words that change in place as `step` does: `resized` names each change
 * of their height, for what is `Below` them. The same words more or fewer
 * lines long at another text size or width, only their height tells whether
 * anything moves. On the phones it is read in the commit that changes them,
 * before that is drawn, and `onResized` is told of it then. A browser moves
 * only what has moved, and has to be asked in the render: there `resized` is
 * the step itself.
 */
function useResized(
  step: string,
  onResized: () => void
): {
  view: React.RefObject<React.ComponentRef<typeof View> | null>
  handleLayout: (event: LayoutChangeEvent) => void
  resized: string
} {
  const view = useRef<React.ComponentRef<typeof View>>(null)
  const height = useRef<number>(undefined)
  const last = useRef(step)
  const [changes, setChanges] = useState(0)
  useLayoutEffect(() => {
    if (Platform.OS === 'web' || last.current === step) return
    last.current = step
    const was = height.current
    const now = (
      view.current as unknown as HTMLElement | null
    )?.getBoundingClientRect().height
    if (was == null || now == null || Math.abs(now - was) < 1) return
    height.current = now
    setChanges(count => count + 1)
    onResized()
  }, [step, onResized])
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    height.current = event.nativeEvent.layout.height
  }, [])
  return {
    view,
    handleLayout,
    resized: Platform.OS === 'web' ? step : String(changes)
  }
}

/** A `Reveal` that stands below what `after` names, as `Below` does. */
export function MovedReveal({
  after,
  style,
  children,
  ...reveal
}: Omit<RevealProps, 'layout'> & { after: string }): React.ReactElement {
  const moved = useMovedTransition(after)
  const faded = useMovedFade(after)
  return Platform.OS === 'web' ? (
    <Reveal {...reveal} layout={moved} style={style}>
      {children}
    </Reveal>
  ) : (
    <Reveal {...reveal}>
      <Animated.View style={[style, faded]}>{children}</Animated.View>
    </Reveal>
  )
}

/** A value that is a date, as the settings hold it. */
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** The picker a row opened, by its kind. */
function OpenPicker({
  picker,
  onChoose,
  onDate,
  onCancel
}: {
  picker: Picker
  onChoose: (next: NodeSettings) => void
  onDate: (date: string) => void
  onCancel: () => void
}): React.ReactElement {
  switch (picker.kind) {
    case 'url':
      return (
        <UrlPicker
          picker={picker}
          onChoose={value => {
            onChoose(picker.choose(value))
          }}
          onCancel={onCancel}
        />
      )
    case 'date':
      return (
        <CalendarPicker
          value={picker.value}
          onChoose={onDate}
          onCancel={onCancel}
        />
      )
    case 'wheel':
      return (
        <WheelPicker
          picker={picker}
          onChoose={option => {
            onChoose(picker.choose(option))
          }}
          onCancel={onCancel}
        />
      )
  }
}

/** One about-screen URL, held until Use. Blank clears the button. */
function UrlPicker({
  picker,
  onChoose,
  onCancel
}: {
  picker: Extract<Picker, { kind: 'url' }>
  onChoose: (value: string) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [value, setValue] = useState(picker.value)
  const [problem, setProblem] = useState<string>()
  // With Reduce Motion on the dialog, which stands in the middle, keeps the
  // room its problem took: letting it go would move all of it at once, and
  // cut off the buttons as they fade out where they stood.
  const reduced = useMotionPreference(true)
  const height = useRef<number | undefined>(undefined)
  const [room, setRoom] = useState<number>()
  return (
    <View
      style={[styles.picker, room != null && { minHeight: room }]}
      onLayout={event => {
        height.current = event.nativeEvent.layout.height
      }}
    >
      <Below after={problem ?? ''} style={styles.picker}>
        <Text accessibilityRole="header" style={styles.name}>
          {picker.title}
        </Text>
        <TextInput
          accessibilityLabel={picker.title}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder="https://"
          placeholderTextColor={theme.secondaryTextColor}
          value={value}
          onChangeText={next => {
            setValue(next)
            if (problem != null && reduced) setRoom(height.current)
            setProblem(undefined)
          }}
          style={styles.urlInput}
        />
      </Below>
      <EasedText
        message={problem}
        alert
        gap={theme.rem(0.75)}
        style={styles.error}
      />
      <Below after={problem ?? ''} style={styles.picker}>
        <Button
          label="Use"
          eases
          onPress={() => {
            try {
              onChoose(asDistributionUrl(picker.key, value))
            } catch (error) {
              setProblem(
                error instanceof Error ? error.message : 'Enter an HTTPS URL'
              )
            }
          }}
        />
        <CancelAction onPress={onCancel} />
      </Below>
    </View>
  )
}

/** One setting's wheel, its value held until Use. */
function WheelPicker({
  picker,
  onChoose,
  onCancel
}: {
  picker: Extract<Picker, { kind: 'wheel' }>
  onChoose: (option: number) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const [value, setValue] = useState(picker.value)
  return (
    <View style={styles.picker}>
      <Text accessibilityRole="header" style={styles.name}>
        {picker.title}
      </Text>
      <Wheel
        label={picker.label}
        options={picker.options}
        value={value}
        onChange={setValue}
        format={picker.format}
        testID="node-setting-wheel"
        width={112}
      />
      <Button
        label="Use"
        eases
        onPress={() => {
          onChoose(value)
        }}
      />
      <CancelAction onPress={onCancel} />
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: { gap: theme.rem(0.5) },
  name: {
    color: theme.primaryTextColor,
    fontSize: theme.rem(1.125),
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.3)
  },
  /** As the screen's own column, which the card's parts stand in. */
  column: { gap: columnSpace(theme) },
  section: { gap: theme.rem(theme.spaceSmRem) },
  group: { gap: theme.rem(0.375), marginTop: theme.rem(0.25) },
  groupTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.9375),
    fontWeight: '600' as const,
    color: theme.secondaryTextColor
  },
  // As `AccountScreen`'s settings rows, but for a value of several lines,
  // which starts on the label's line.
  settingRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    gap: theme.rem(theme.spaceMdRem)
  },
  paddedRow: { padding: theme.rem(theme.cardContentInsetRem) },
  pressed: { opacity: 0.6 },
  settingLabel: {
    flexShrink: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600' as const,
    color: theme.primaryTextColor
  },
  // Its own width whatever the address beside it.
  addressLabel: {
    flexShrink: 0,
    maxWidth: '60%' as const,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600' as const,
    color: theme.primaryTextColor
  },
  // All the label leaves, so a value fades out at the right edge it stood at
  // whatever the width of the one that takes its place.
  valueRoom: { flex: 1, minWidth: theme.rem(4) },
  // A date's width, so it never breaks at its hyphens: the label wraps first.
  dateRoom: { minWidth: theme.rem(6) },
  sampleValue: {
    textAlign: 'right' as const,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    color: theme.secondaryTextColor
  },
  settingValue: {
    textAlign: 'right' as const,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600' as const,
    color: theme.linkTextColor
  },
  urlInput: {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    minHeight: 48,
    paddingHorizontal: theme.rem(0.75),
    borderRadius: theme.rem(theme.radiusRem),
    backgroundColor: theme.cardBackgroundColor
  },
  error: { color: theme.dangerColor, fontSize: theme.rem(0.875) },
  buttons: { flexDirection: 'row' as const, gap: theme.rem(0.5) },
  picker: { gap: theme.rem(0.75), alignItems: 'stretch' as const }
}))
