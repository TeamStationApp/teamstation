import { expect } from 'chai'

import {
  DEFAULT_PRIVACY_LABEL,
  PLAYER_NAME_PRIVACY_LABELS,
  PLAYER_NAME_PRIVACY_STOPS
} from '../../../../src/common/playerNamePrivacy'
import { eventually } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import type { GoldenOptions, PixelBox } from '../../../core/visual'
import { exists } from '../../../core/webReads'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  pickerWheels,
  turnWheel,
  wheelAt,
  type WheelNode,
  wheelValue
} from '../../../rigs/iosWheel'
import { overlayScrollbars } from '../../../rigs/motionSession'
import { phoneScreen } from '../../../rigs/platform/existingPlayerNative'
import { pinToPixel } from '../../../rigs/platform/pinnedPage'
import { seedGolden } from '../../../rigs/platform/seedMasks'

/**
 * The pop-up wheel on every surface (issue 245), over a `team-with-roster`
 * world whose coach administers the team:
 *
 * - `ios-app`: the player-name privacy pop-up is one native `PickerWheel`
 *   and the time pop-up three (hour, minute, period); the value each stops
 *   on is used.
 * - `web-safari-ios`: the time pop-up is Safari's own time wheel, its
 *   minute rounded down to five; the single-column privacy pop-up keeps the
 *   scrolling column, which Safari cannot present as a wheel.
 * - `android-app` and `web-chromium`: both keep the scrolling column.
 */

const privacyLabels = PLAYER_NAME_PRIVACY_STOPS.map(value =>
  value == null ? DEFAULT_PRIVACY_LABEL : PLAYER_NAME_PRIVACY_LABELS[value]
)
const twoDigits = (n: number): string => String(n).padStart(2, '0')
const HOURS = Array.from({ length: 12 }, (_, i) => twoDigits(i + 1))
const MINUTES = Array.from({ length: 12 }, (_, i) => twoDigits(i * 5))
const PERIODS = ['AM', 'PM']
const SAFARI_HOURS = Array.from({ length: 12 }, (_, i) => `${i + 1} o’clock`)
// Safari reads its minutes two digits wide: `00 minutes`, `01 minute` …
const SAFARI_MINUTES = Array.from(
  { length: 60 },
  (_, i) => `${twoDigits(i)} ${i === 1 ? 'minute' : 'minutes'}`
)

type Node = WheelNode & { id?: string }
const flat = (node: Node): Node[] => [
  node,
  ...((node.children ?? []) as Node[]).flatMap(flat)
]

/** The surface's device, signed in as the team's coach, and how to open a page. */
interface Picker {
  m: any
  web: WebSession | undefined
  teamId: string
  /** Masks for the team's name and tile, which differ from seed to seed. */
  golden: () => Promise<GoldenOptions>
  /**
   * On the app, scrolls the page until no name carrying the world's nonce
   * is in view, keeping `keep` on screen, so the page dimmed under a
   * picker shows nothing that differs from seed to seed.
   */
  clearOfSeed: (keep: Record<string, unknown>) => Promise<void>
  /**
   * On the app, drags the page slowly (no fling) so the node `label` reads
   * sits a quarter of the way down the screen, clear under the header,
   * with what is above it scrolled under the header.
   */
  dragToQuarter: (label: RegExp) => Promise<void>
  open: (path: string, text: string) => Promise<void>
  nodes: () => Promise<Node>
  ids: (prefix: string) => Promise<string[]>
  tap: (text: string) => Promise<void>
  tapId: (id: string) => Promise<void>
  show: (text: string, timeout?: number) => Promise<void>
}

/**
 * `timeZone` is the zone a browser runs the page in: the create-game page
 * draws it under Time zone, so a golden holds it.
 */
async function signedIn(
  ctx: HarnessContext,
  timeZone?: string
): Promise<Picker> {
  const world = await ctx.fixture('team-with-roster')
  const origin = ctx.stack.origin
  let m: any
  let web: WebSession | undefined
  let open: (path: string) => Promise<void>
  if (ctx.surface === 'web-chromium') {
    web = await ctx.browser(
      { width: 1280, height: 900 },
      timeZone == null ? undefined : { timeZone }
    )
    m = web.m
    open = async path => {
      await m.openLink({ link: `${origin}/${path}` })
    }
  } else if (ctx.surface === 'web-safari-ios') {
    open = async path => {
      m = await ctx.mobileBrowser('phone', `${origin}/${path}`)
    }
  } else {
    const appId = ctx.app(
      ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
    )
    m = await ctx.attach('phone', { appId })
    open = async path => {
      await openInApp(m, appId, appLink(path))
    }
  }
  if (ctx.surface !== 'ios-app' && ctx.surface !== 'android-app') await open('')
  await ctx.signIn('coach')
  const nodes = async (): Promise<Node> => (await m.hierarchy()) as Node
  const app = ctx.surface === 'ios-app' || ctx.surface === 'android-app'
  return {
    get m() {
      return m
    },
    web,
    teamId: world.ids.team,
    // The team is `Sox <nonce>`: its tile reads S and the nonce's first.
    // A new game's date is the day of the run.
    golden: async () => {
      const masks = await seedGolden(
        m,
        {
          nonce: world.nonce,
          texts: [`S${world.nonce.slice(0, 1).toUpperCase()}`],
          patterns: [/[0-9]{4}-[0-9]{2}-[0-9]{2}/]
        },
        web
      )
      if (!app) return masks
      // While a picker is up an app's hierarchy holds only the picker's
      // window, so nothing under it can be masked by a selector (maestro-d
      // masks only elements). The scenario has kept the seed's names out of
      // view (`clearOfSeed`, `dragToQuarter`); what still differs is the coach's avatar in the
      // header, tinted from his id, and on Android the status bar's clock: an
      // iPhone's status bar is not compared.
      return {
        ...masks,
        excludeIosStatusBar: true,
        maxDifferingPercent: 0.5,
        reason:
          ctx.surface === 'ios-app'
            ? "the dimmed page under the picker keeps the coach's avatar, tinted from his id, which no selector reaches while the picker is up"
            : "the dimmed page under the picker keeps the coach's avatar, tinted from his id, and the phone's clock, which no selector reaches while the picker is up"
      }
    },
    dragToQuarter: async label => {
      if (!app) return
      const root = await nodes()
      const row = flat(root).find(node => label.test(node.text ?? ''))?.bounds
      // The screen: the tallest node's bounds.
      const screen = flat(root)
        .map(node => node.bounds)
        .reduce(
          (tallest, bounds) =>
            bounds != null && bounds.height > (tallest?.height ?? 0)
              ? bounds
              : tallest,
          undefined
        )
      if (row == null || screen == null)
        throw new Error(`No ${String(label)} on screen to drag up`)
      const x = Math.round(row.x + row.width / 2)
      await m.swipe({
        startX: x,
        startY: Math.round(row.y + row.height / 2),
        endX: x,
        endY: Math.round(screen.y + screen.height / 4 + row.height / 2),
        duration: 1500
      })
      await m.waitForAnimationToEnd({ timeout: 2000 })
      // On a phone whose page is shorter, a quarter can leave the team's
      // name field, which carries the nonce, below the header (the cloud
      // iPhone, 2026-12-03): drag on by what still shows of it.
      for (let more = 0; more < 3; more++) {
        const shown = flat(await nodes())
        const header = shown.find(node => node.text === 'Team Settings')?.bounds
        if (header == null) break
        const top = header.y + header.height
        const below = shown
          .filter(node => (node.text ?? '').includes(world.nonce))
          .map(node => node.bounds)
          .filter(
            bounds =>
              bounds != null &&
              bounds.y + bounds.height > top &&
              bounds.y < screen.y + screen.height
          )
          .map(bounds => bounds!.y + bounds!.height - top)
        if (below.length === 0) break
        const from = Math.round(screen.y + screen.height / 2)
        await m.swipe({
          startX: x,
          startY: from,
          endX: x,
          endY: Math.round(from - Math.max(...below) - row.height / 2),
          duration: 1500
        })
        await m.waitForAnimationToEnd({ timeout: 2000 })
      }
    },
    clearOfSeed: async keep => {
      if (!app) return
      for (let swipe = 0; swipe < 4; swipe++) {
        const shown = flat(await nodes()).some(node =>
          (node.text ?? '').includes(world.nonce)
        )
        if (!shown) break
        await m.swipe({ start: '50%,60%', end: '50%,45%' })
        await m.waitForAnimationToEnd({ timeout: 2000 })
      }
      await m.scrollUntilVisible({
        element: keep,
        direction: 'UP',
        timeout: 10000
      })
    },
    nodes,
    open: async (path, text) => {
      await open(path)
      await m.scrollUntilVisible({ element: { text }, timeout: 30000 })
    },
    ids: async prefix =>
      flat(await nodes())
        .map(node => node.id ?? '')
        .filter(id => id.startsWith(prefix)),
    tap: async text => {
      await m.tapOn({ text, timeout: 20000 })
    },
    tapId: async id => {
      await m.tapOn(
        web != null
          ? { css: `[data-testid="${id}"]`, timeout: 20000 }
          : { id, timeout: 20000 }
      )
    },
    show: async (text, timeout = 30000) => {
      await m.assertVisible({ text, timeout })
    }
  }
}

/**
 * Takes a picture, its masks measured inside `act` too. A browser's is taken
 * with its scrollbars over the page: one host's Chromium gives them a column
 * of their own, and another's does not.
 */
async function onItsLayout(
  { web }: Picker,
  act: () => Promise<void>
): Promise<void> {
  if (web == null) await act()
  else await overlayScrollbars(web, act)
}

/** The box of the signed-in person's avatar in the page's header. */
function avatarBox(root: Node): PixelBox {
  const button = flat(root).find(node =>
    (node.text ?? '').startsWith('Account, ')
  )
  const box =
    button == null
      ? undefined
      : flat(button).find(node => node.id === 'emblem')?.bounds
  if (box == null) throw new Error('No avatar in the header')
  return box
}

/** How far past "Use" the nearest box around it that cuts what it holds is. */
async function roomOfUse({
  web
}: WebSession): Promise<{ left: number; right: number; below: number }> {
  return await web.evaluate(() => {
    const buttons = [
      ...document.querySelectorAll<HTMLElement>('[role="button"]')
    ].filter(node => String(node.textContent).trim() === 'Use')
    const button = buttons[buttons.length - 1]
    let box = button.parentElement
    while (box !== null && getComputedStyle(box).overflowX === 'visible')
      box = box.parentElement
    if (box === null) throw new Error('nothing around Use cuts what it holds')
    const inner = button.getBoundingClientRect()
    const outer = box.getBoundingClientRect()
    return {
      left: inner.left - outer.left,
      right: outer.right - inner.right,
      below: outer.bottom - inner.bottom
    }
  })
}

/** The privacy the team stores, as the server has it. */
async function storedPrivacy(
  ctx: HarnessContext,
  teamId: string
): Promise<unknown> {
  const control = ctx.stack.control
  if (control == null) return undefined
  const { rows } = await control.sql(
    'select player_name_privacy from teams where id = $1',
    [teamId]
  )
  return rows[0]?.player_name_privacy
}

export default defineHarness({
  id: 'platform/pickers/wheel',
  title:
    'The privacy and time pop-ups use the native wheel where the surface has one and the scrolling column elsewhere, and keep the value chosen',
  kind: 'e2e',
  covers: [
    'src/app/components/PickerDialog.tsx',
    'src/app/components/Wheel.tsx',
    'src/app/components/IosWheel.tsx',
    'src/app/components/ScrollWheel.tsx',
    'src/app/components/wheelProps.ts',
    'src/app/components/EventScheduleFields.tsx',
    'src/app/screens/PlayerNamePrivacyRow.tsx',
    'src/common/playerNamePrivacy.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    },
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    'privacy-picker': async ctx => {
      const p = await signedIn(ctx)
      if (ctx.surface === 'ios-app' || ctx.surface === 'android-app') {
        // An app's hierarchy holds only the picker while it is up, so the
        // page dimmed under it is kept free of what differs from seed to
        // seed instead of masked: the roster's rows (their addresses carry
        // the nonce, their tiles' tints the players' ids) are taken off the
        // team, which this scenario's own world alone holds, and the team's
        // name and tile are dragged up under the header.
        const control = ctx.stack.control
        if (control == null)
          throw new BlockedError('needs a stack whose database can be set up')
        await control.sql(
          'delete from memberships where team_id = $1 and is_player',
          [p.teamId]
        )
      }
      await p.open(`groups/team/${p.teamId}/settings`, 'Player Name Privacy')
      await p.dragToQuarter(/^Player Name Privacy/)
      // The drag ends some pixels off from run to run, and the page dimmed
      // under the picker is in the picture: the same place every run, with
      // all of the team's name under the header. With no players the page ends
      // with the row's text 238 down an iPhone, so it can go no further up.
      if (ctx.surface === 'ios-app')
        await pinToPixel(p.m, 'Player Name Privacy.*', {
          header: ['Back'],
          drawnAt: 245
        })
      else if (ctx.surface === 'android-app')
        await pinToPixel(p.m, 'Player Name Privacy.*', {
          header: ['Back'],
          // Where the pinned pictures have it, in pixels: 676 on the taller
          // screens, where the page ends before the row gets up to 578.
          drawnAt:
            (phoneScreen(await p.nodes())?.height ?? 0) >= 2400 ? 676 : 578
        })
      // Under the dialog no mask reaches the coach's avatar, tinted from his
      // id: its place is read while the page is still in the tree.
      const avatar =
        ctx.surface === 'android-app' ? avatarBox(await p.nodes()) : undefined
      await p.tap('Player Name Privacy.*')
      await p.show('Show players as')
      const chosen = privacyLabels[2]
      if (ctx.surface === 'ios-app') {
        const wheels = pickerWheels(await p.nodes())
        await ctx.checkpoint('privacy-open', {
          expect: [{ text: 'Show players as' }],
          readBack: async () => {
            expect(wheels.length, 'one native wheel').equals(1)
            expect(wheelValue(wheels[0], privacyLabels)).equals(
              DEFAULT_PRIVACY_LABEL
            )
            expect(await p.ids('player-name-privacy-')).deep.equals([])
          },
          golden: await p.golden()
        })
        await turnWheel(
          p.m,
          async () => await wheelAt(p.m),
          chosen,
          privacyLabels
        )
        await p.tap('Use')
        await p.show(chosen)
        await p.tap('Player Name Privacy.*')
        await p.show('Show players as')
        expect(wheelValue(await wheelAt(p.m), privacyLabels)).equals(chosen)
        await p.tap('Cancel')
      } else {
        expect(pickerWheels(await p.nodes()), 'no native wheel').deep.equals([])
        if (ctx.surface === 'web-safari-ios') {
          // Safari publishes neither test ids nor the column's rows: the
          // column is one adjustable element named for its value, and a tap
          // one row below the band chooses the next row.
          for (const stop of [1, 2]) {
            const column = flat(await p.nodes()).find(
              node =>
                node.text === `Show players as: ${privacyLabels[stop - 1]}`
            )?.bounds
            if (column == null) throw new Error('Missing the scrolling column')
            await p.m.tapOn({
              point: `${Math.round(column.x + column.width / 2)},${Math.round(column.y + column.height / 2 + 44)}`
            })
            await p.show(`Show players as: ${privacyLabels[stop]}`)
          }
        } else {
          // Only the rows beside the band are in view: one row at a time.
          await p.tapId('player-name-privacy-1')
          await p.tapId('player-name-privacy-2')
        }
        await onItsLayout(p, async () => {
          await ctx.checkpoint('privacy-open', {
            expect: [{ text: 'Show players as.*' }, { text: 'Use' }],
            readBack: async () => {
              if (p.web == null) return
              // The button's shadow reaches 11 px past it.
              for (const [side, room] of Object.entries(await roomOfUse(p.web)))
                expect(room, `the room ${side} of Use`).at.least(16)
            },
            golden: {
              ...(await p.golden()),
              ...(avatar == null
                ? {}
                : {
                    excludeAndroidStatusBar: true,
                    exclude: [avatar],
                    reason:
                      'the phone moves its own navigation buttons a few pixels from time to time, to spare its screen'
                  })
            }
          })
        })
        await p.tap('Use')
      }
      await ctx.checkpoint('privacy-used', {
        expect: [
          { text: `.*${chosen}.*` },
          { text: 'Show players as', absent: true }
        ],
        readBack: async () => {
          await eventually(async () => {
            expect(await storedPrivacy(ctx, p.teamId)).equals(
              PLAYER_NAME_PRIVACY_STOPS[2]
            )
          }, 15000)
        }
      })
    },

    'time-picker': async ctx => {
      // The goldens' zone: a mesh browser's host may run in another.
      const p = await signedIn(ctx, 'UTC')
      await p.open(`groups/team/${p.teamId}/create-game`, 'TIME')
      await p.clearOfSeed({ id: 'event-schedule-time' })
      if (ctx.surface === 'web-safari-ios') await p.tap('^Start time: .*$')
      else await p.tapId('event-schedule-time')
      await p.show('Choose time')
      if (ctx.surface === 'ios-app') {
        const wheels = pickerWheels(await p.nodes())
        expect(wheels.length, 'three native wheels').equals(3)
        for (const [index, target, options] of [
          [0, '07', HOURS],
          [1, '35', MINUTES],
          [2, 'PM', PERIODS]
        ] as const)
          await turnWheel(
            p.m,
            async () => await wheelAt(p.m, index),
            target,
            options
          )
        await ctx.checkpoint('time-chosen', {
          expect: [{ text: 'Choose time' }, { text: 'Use time' }],
          golden: await p.golden()
        })
        await p.tap('Use time')
        await ctx.checkpoint('time-used', { expect: [{ text: '.*7:35 PM.*' }] })
        return
      }
      if (ctx.surface === 'web-safari-ios') {
        const hourRows = flat(await p.nodes()).filter(node =>
          /^Hour \d\d$/.test(node.text ?? '')
        )
        expect(hourRows, 'no scrolling hour column').deep.equals([])
        await p.tap('^Time$')
        await p.m.waitForAnimationToEnd()
        const wheels = pickerWheels(await p.nodes())
        expect(wheels.length, 'Safari’s time wheel').equals(3)
        for (const [index, target, options] of [
          [0, '7 o’clock', SAFARI_HOURS],
          [1, '33 minutes', SAFARI_MINUTES],
          [2, 'PM', PERIODS]
        ] as const)
          await turnWheel(
            p.m,
            async () => await wheelAt(p.m, index),
            target,
            options
          )
        // The rounding in the page must not move Safari's open wheel.
        expect(wheelValue(await wheelAt(p.m, 1), SAFARI_MINUTES)).equals(
          '33 minutes'
        )
        await ctx.checkpoint('time-chosen', {
          expect: [{ text: 'Choose time' }],
          golden: await p.golden()
        })
        // Safari's done button is the check mark below its wheel.
        const done = wheels[1].bounds!
        const named: boolean = await p.m
          .assertVisible({ text: 'Done', timeout: 3000 })
          .then(
            () => true,
            () => false
          )
        if (named) await p.tap('Done')
        if (pickerWheels(await p.nodes()).length > 0)
          await p.m.tapOn({
            point: `${Math.round(done.x + done.width * 2.4)},${Math.round(done.y + done.height + 30)}`
          })
        await p.show('7:30 PM')
        await p.tap('Use time')
        await ctx.checkpoint('time-used', { expect: [{ text: '.*7:30 PM.*' }] })
        return
      }
      expect(pickerWheels(await p.nodes()), 'no native wheel').deep.equals([])
      if (p.web != null)
        expect(
          !(await exists(p.web, 'input[type="time"]')),
          'no time field'
        ).equals(true)
      // From 6:00 PM, one row at a time: only the rows beside the band are
      // in view.
      await p.tapId('event-time-hour-7')
      for (let minute = 5; minute <= 35; minute += 5)
        await p.tapId(`event-time-minute-${minute}`)
      await p.tapId('event-time-period-1')
      await onItsLayout(p, async () => {
        await ctx.checkpoint('time-chosen', {
          expect: [{ text: 'Choose time' }, { text: 'Use time' }],
          golden: await p.golden()
        })
      })
      await p.tap('Use time')
      await ctx.checkpoint('time-used', { expect: [{ text: '.*7:35 PM.*' }] })
    }
  }
})
