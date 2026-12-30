import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { tsBallpark } from '../../../../src/app/theme/tsBallpark'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { STAND_IN_CITY } from '../../../rigs/app-shell/creationLogic'
import {
  type Bounds,
  screenOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  openPath,
  openPhone,
  pause,
  type Phone,
  settled,
  tap,
  tapAt,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { personApi } from '../../../rigs/app-shell/personApi'
import {
  apart,
  contrast,
  hexOf,
  type Rgb,
  rgbOf,
  type SwitchColours,
  switchColours
} from '../../../rigs/app-shell/switchPixels'
import {
  flatten,
  isButton,
  named
} from '../../../rigs/people/restoredDeviceLogic'

/**
 * An Android switch that is off, on a phone in dark mode and in light: its
 * track shows beside its knob on the app's white cards and on the scoring
 * roster's dark one. The app's cards keep their colours in both modes, so
 * what a switch draws has to as well.
 *
 * Each scenario reads the phone's appearance before it sets it, and puts it
 * back and reads it back whatever happens. The commands and what was measured
 * are in `off-switch-cause.log`. A running app keeps the theme it started
 * with, so every page is opened from a stopped app.
 */

type Mode = 'dark' | 'light'
type Say = (line: string) => void

interface SwitchNode extends ViewNode {
  checked?: boolean
}

/** What a track needs against its card to be seen: the fault's was 1.0. */
const SEEN = 1.5
/** An off knob in either mode, and how far AppCompat's shading takes it. */
const OFF_KNOB = rgbOf('#F1F1F1')
const SHADING = 8
/** How far a colour the screen itself gives may be from what is drawn. */
const DRAWN = 3
/** How far across the switch its knob goes, at least, as a share of its width. */
const TRAVEL = 0.25

/** Runs one Mason command, with its answer beside it in the log. */
async function command(
  say: Say,
  m: any,
  name: string,
  args?: Record<string, unknown>
): Promise<boolean> {
  say(`$ ${name}${args == null ? '' : ' ' + JSON.stringify(args)}`)
  try {
    const answer = args == null ? await m[name]() : await m[name](args)
    say(`  ok: ${String(answer?.message ?? '')}`)
    return true
  } catch (error) {
    const [refusal] = String((error as Error).message ?? error).split('\n')
    say(`  refused: ${refusal}`.slice(0, 300))
    return false
  }
}

async function appearance(say: Say, m: any): Promise<Mode> {
  const dark = await command(say, m, 'assertDarkMode')
  const light = await command(say, m, 'assertLightMode')
  if (dark === light) expect.fail('The phone is in neither appearance, or both')
  return dark ? 'dark' : 'light'
}

/** Runs `run` with a way to set the phone's appearance, then puts it back. */
async function keepingAppearance(
  ctx: HarnessContext,
  m: any,
  run: (set: (mode: Mode) => Promise<void>, say: Say) => Promise<void>
): Promise<void> {
  const say: Say = line => {
    appendFileSync(
      ctx.artifact('off-switch-cause.log'),
      `${new Date().toISOString().slice(11, 19)}Z ${line}\n`
    )
  }
  const set = async (mode: Mode): Promise<void> => {
    await command(say, m, 'setDarkMode', { enabled: mode === 'dark' })
    await pause(1500)
    expect(await appearance(say, m), 'the appearance set').equals(mode)
  }
  say('# the appearance as the phone was found')
  const found = await appearance(say, m)
  say(`FOUND ${found}`)
  try {
    await run(set, say)
  } finally {
    say('# put back as it was found')
    await command(say, m, 'resetDeviceEmulation', {})
    await pause(1500)
    let back = await appearance(say, m)
    if (back !== found) {
      await set(found)
      back = await appearance(say, m)
    }
    say(`READ BACK ${back} (found ${found})`)
  }
}

/** The switch a row draws: the smallest whose middle is in a node `row` finds. */
function switchOf(
  nodes: SwitchNode[],
  row: (node: ViewNode) => boolean
): SwitchNode | undefined {
  const rows = nodes.filter(node => row(node) && node.bounds != null)
  const inside = ({ x, y, width, height }: Bounds): boolean =>
    rows.some(({ bounds }) => {
      const [across, down] = [x + width / 2, y + height / 2]
      return (
        across > bounds!.x &&
        across < bounds!.x + bounds!.width &&
        down > bounds!.y &&
        down < bounds!.y + bounds!.height
      )
    })
  return nodes
    .filter(
      node =>
        /switch/i.test(node.type ?? '') &&
        (node.bounds?.width ?? 0) > 0 &&
        inside(node.bounds!)
    )
    .sort((a, b) => a.bounds!.width - b.bounds!.width)[0]
}

const says =
  (pattern: RegExp) =>
  (node: ViewNode): boolean =>
    pattern.test(node.text ?? '')

/** Reads one row's switch: brought clear of the bars, pictured and measured. */
class Row {
  constructor(
    private readonly ctx: HarnessContext,
    private readonly m: any,
    private readonly say: Say,
    private readonly name: string,
    private readonly finds: (node: ViewNode) => boolean
  ) {}

  private async reach(): Promise<{
    node: SwitchNode
    bounds: Bounds
    screen: Bounds
  }> {
    for (let turn = 0; turn < 16; turn++) {
      const nodes: SwitchNode[] = await settled(this.m)
      const screen = screenOf(nodes)
      const node = switchOf(nodes, this.finds)
      const bounds = node?.bounds
      const at =
        bounds == null
          ? undefined
          : (bounds.y + bounds.height / 2 - screen.y) / screen.height
      if (node != null && bounds != null && at! > 0.25 && at! < 0.72)
        return { node, bounds, screen }
      if (at != null && at <= 0.25)
        await this.m.swipe({
          start: '50%, 40%',
          end: '50%, 60%',
          duration: 900
        })
      else
        await this.m.swipe({
          start: '50%, 70%',
          end: '50%, 45%',
          duration: 900
        })
      await pause(700)
    }
    return expect.fail(`Never reached the ${this.name} switch`)
  }

  /** The switch's colours, once it stands `on` or off, and its picture in `shot`. */
  async read(on: boolean, shot: string): Promise<SwitchColours> {
    let reached = await this.reach()
    for (let wait = 0; wait < 10 && reached.node.checked !== on; wait++) {
      await pause(500)
      reached = await this.reach()
    }
    const { node, bounds, screen } = reached
    expect(node.checked, `${this.name} is on`).equals(on)
    const picture = Buffer.from((await this.m.screenshot()) as Uint8Array)
    writeFileSync(this.ctx.artifact(`${shot}.png`), picture)
    const seen = switchColours(picture, screen.width, bounds, on)
    this.say(
      `${shot}: card ${hexOf(seen.card)}, knob ${hexOf(seen.knob)} at ${seen.knobAt.toFixed(2)}, track ${hexOf(seen.track)}, ${contrast(seen.track, seen.card).toFixed(2)}:1 against the card; switch ${JSON.stringify(bounds)}`
    )
    return seen
  }

  async press(): Promise<void> {
    await tapAt(this.m, (await this.reach()).bounds)
    await pause(1500)
  }
}

const isColour = (
  seen: Rgb,
  wanted: Rgb,
  slack: number,
  what: string
): void => {
  expect(
    apart(seen, wanted),
    `${what} is ${hexOf(seen)}, not ${hexOf(wanted)}`
  ).at.most(slack)
}

/** An off switch reads as one: a light knob, and a track that shows. */
function showsOff(seen: SwitchColours, what: string): void {
  expect(contrast(seen.track, seen.card), `${what}'s off track`).at.least(SEEN)
  isColour(seen.knob, OFF_KNOB, SHADING, `${what}'s off knob`)
}

async function press(m: any, label: string): Promise<void> {
  await eventually(async () => {
    const button = flatten(await m.hierarchy()).find(
      node => isButton(node) && named(node, label) && node.bounds != null
    )
    expect(button, `the ${label} button`).not.equals(undefined)
    await tapAt(m, button!.bounds!)
  }, 15000)
  await pause(900)
}

const WHITE = rgbOf('#FFFFFF')
/** The team Create Team is given, and never makes. */
const TYPED_TEAM = 'Demo Larks'

/** Create Team, up to its last step, whose rows are the divisions to join. */
async function toLastStep(phone: Phone): Promise<void> {
  const { m } = phone
  await openPath(phone, 'create/team')
  await visible(m, 'Hawks', 30000)
  await typeIntoField(m, { id: 'Team name', name: 'Hawks' }, TYPED_TEAM)
  await m.hideKeyboard().catch(() => undefined)
  await press(m, 'Continue')
  await m.tapOn({ text: 'Location not set.*', timeout: 15000 })
  await typeIntoField(
    m,
    { id: 'City', name: 'Start typing a city' },
    STAND_IN_CITY.slice(0, 3).toLowerCase()
  )
  await m.tapOn({ text: `^Choose ${STAND_IN_CITY}.*`, timeout: 15000 })
  await m.hideKeyboard().catch(() => undefined)
  await tap(m, '^Save$')
  await press(m, 'Continue')
  await tap(m, '^Use initials$')
  await press(m, 'Continue')
  await visible(m, 'Add Team to Division or League', 15000)
}

async function offSwitch(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('league-pair')
  const api = await personApi(ctx.stack.origin, world.accounts.leagueAdmin)
  const stored = async (path: string): Promise<any[]> => {
    const { status, text } = await api.get(path)
    expect(status, text).equals(200)
    return JSON.parse(text)
  }
  /** What a saved form would change: the division's counts, and the teams. */
  const made = async (): Promise<unknown> => {
    const division = (await stored('/divisions')).find(
      ({ id }) => id === world.ids.divisionA
    )
    expect(division, 'the division').not.equals(undefined)
    const teams = await stored('/teams')
    return {
      games: division.games,
      divisionTeams: division.teams,
      teams: teams.map(({ id }) => String(id)).sort()
    }
  }
  const before = await made()
  const phone = await openPhone(ctx)
  const { m } = phone
  await keepingAppearance(ctx, m, async (set, say) => {
    await ctx.signIn('leagueAdmin', m)
    await visible(m, 'Your Home', 30000)
    const row = (name: string, pattern: RegExp): Row =>
      new Row(ctx, m, say, name, says(pattern))
    const safesport = row(
      'SafeSport',
      /^SafeSport Local Affiliated Organization/
    )
    const own = [
      {
        name: 'exhibition',
        row: row('Exhibition', /^Exhibition$/),
        open: async () => {
          await openPath(
            phone,
            `groups/division/${world.ids.divisionA}/create-game`
          )
        },
        on: rgbOf(tsBallpark.successColor)
      },
      {
        name: 'divisions',
        row: row('Demo Regular', /^Demo Regular /),
        open: async () => {
          await toLastStep(phone)
        },
        on: rgbOf(tsBallpark.activeColor)
      }
    ]
    for (const mode of ['dark', 'light'] as const) {
      await set(mode)

      // 1. A switch that sets no colours: its track shows, on a card that is
      // white in either mode.
      await openPath(phone, `groups/league/${world.ids.leagueA}/settings`)
      const off = await safesport.read(false, `safesport-off-${mode}`)
      isColour(off.card, WHITE, 1, 'the card')
      showsOff(off, 'SafeSport')
      if (mode === 'dark') {
        await safesport.press()
        await tap(m, '^Turn On$')
        const on = await safesport.read(true, `safesport-on-${mode}`)
        expect(on.knobAt - off.knobAt, 'the knob travels').at.least(TRAVEL)
        await safesport.press()
        const again = await safesport.read(false, `safesport-again-${mode}`)
        expect(again.knobAt, 'the knob is back').closeTo(off.knobAt, 0.02)
        showsOff(again, 'SafeSport, off again')
      }

      // 2. Two that set their own track, which stays theirs; the knob is the
      // light one in either mode.
      for (const { name, row, open, on } of own) {
        await open()
        const seen = await row.read(false, `${name}-off-${mode}`)
        const track = rgbOf(tsBallpark.defaultBorderColor)
        isColour(seen.track, track, DRAWN, `${name}'s off track`)
        isColour(seen.knob, OFF_KNOB, SHADING, `${name}'s off knob`)
        if (mode === 'light') continue
        await row.press()
        const turned = await row.read(true, `${name}-on-${mode}`)
        isColour(turned.track, on, DRAWN, `${name}'s on track`)
        await row.press()
        await row.read(false, `${name}-again-${mode}`)
      }
    }
    // Both forms are left without saving.
    await m.stopApp({ appId: phone.appId })
  })
  expect(await made(), 'nothing was made').deep.equals(before)
}

async function darkCards(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('existing-player')
  const phone = await openPhone(ctx)
  const { m } = phone
  await keepingAppearance(ctx, m, async (set, say) => {
    await ctx.signIn('coach', m)
    await pause(3000)
    const id = `Rostered ${world.ids.claytonKershaw}`
    const rostered = new Row(ctx, m, say, 'Rostered', node => node.id === id)
    for (const mode of ['dark', 'light'] as const) {
      await set(mode)
      await openPath(
        phone,
        `games/${world.ids.game}/coach/${world.ids.falcons}`
      )
      await visible(m, 'Save Rosters', 60000)
      await tap(m, '^Roster$')
      await rostered.read(true, `roster-on-${mode}`)
      await rostered.press()
      const off = await rostered.read(false, `roster-off-${mode}`)
      expect(contrast(off.card, WHITE), 'the card is dark').above(10)
      showsOff(off, 'Rostered')
      await rostered.press()
      await rostered.read(true, `roster-again-${mode}`)
    }
    await m.stopApp({ appId: phone.appId })
  })
}

export default defineHarness({
  id: 'app-shell/settings/dark-phone-android',
  title:
    'On an Android phone in dark mode and in light, a switch that is off shows its track, on white cards and on dark ones',
  kind: 'e2e',
  covers: [
    'android/app/src/main/res/values/styles.xml',
    'android/app/src/main/res/color/switch_track.xml',
    'android/app/src/main/res/color/switch_thumb.xml',
    'src/app/components/settings/SettingToggleRow.tsx',
    'src/app/scoring/EditRosterList.tsx',
    'src/app/screens/GameFormScreen.tsx',
    'src/app/screens/ParentChooser.tsx'
  ],
  stack: 'isolated',
  fixtures: ['league-pair', 'existing-player'],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['wrong-data'],
  manual: false,
  sendsNoMail: true,
  // Both set the phone's dark mode, and put it back.
  scenarioNeeds: {
    'off-switch': ['appearance'],
    'dark-cards': ['appearance']
  },
  scenarios: { 'off-switch': offSwitch, 'dark-cards': darkCards }
})
