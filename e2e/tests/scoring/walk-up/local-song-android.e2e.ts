import { join } from 'node:path'

import { expect } from 'chai'

import { masonGap } from '../../../core/masonGap'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeIntoField } from '../../../core/typeInto'
import { scrollIntoClearView } from '../../../rigs/app/clearView'
import { pointAtStack } from '../../../rigs/app/pointAtStack'
import { WALK_UP_SEARCH } from '../../../rigs/appFieldIds'
import {
  clearSignInLimits,
  flatten,
  type Node,
  type Rect
} from '../../../rigs/coach/coachApp'

const APP = 'teamstation-android'

/**
 * The song the phone's music holds, 0:30 long. Its title is the mp3's own
 * ID3 tag, which the phone's media library reads: the file predates the
 * product's name, so the title is matched by its words after the initials.
 */
const FIXTURE = join(
  __dirname,
  '../../../../src/test/fixtures/walkup-fixture.mp3'
)
const FIXTURE_TITLE = /^\w+ Walkup Fixture/

/** Music and audio, as maestro-d names it: not granted, and never asked yet. */
const NO_MUSIC = { medialibrary: 'unset', storage: 'unset' }

/**
 * Why the preview's playback is not checked: the app reports each walk-up
 * player state to the phone's own log, and maestro-d has no command that
 * reads a device's log.
 */
const NO_DEVICE_LOG = masonGap(
  'device-log',
  "the preview's fade and its 0:05–0:20 playback are read from the app's WalkUpMusic lines in the phone's log, and maestro-d reads no device log"
)

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

const textOf = (node: Node): string => node.text ?? ''

/** The floating tab bar's tabs, which overlap the foot of a scrolled list. */
const TAB_BAR_LABELS = new Set(['Home', 'Videos', 'Schedule', 'Search', 'Chat'])

/**
 * The system picker's drawer roots that are not the phone's storage: its
 * kinds of file, and the apps that offer files (the Galaxy S23 lists
 * OneDrive beside its own storage).
 */
const NOT_STORAGE = new Set([
  'Recent',
  'Images',
  'Videos',
  'Audio',
  'Documents',
  'Downloads',
  'Large files',
  'This week',
  'Bug reports',
  'Drive',
  'OneDrive',
  'Photos'
])

/** A readout's `m:ss` or `m:ss.t` in milliseconds. */
const msOf = (readout: string): number => {
  const [minutes, seconds] = readout.split(':')
  return Math.round((Number(minutes) * 60 + Number(seconds)) * 1000)
}

/** The walk-up screens on the Android app, tapped where each node is drawn. */
function walkUpPhone(m: any): {
  texts: () => Promise<string[]>
  tap: (match: (node: Node) => boolean, settle?: number) => Promise<void>
  button: (label: string) => Promise<void>
  exact: (label: string) => Promise<void>
  expectText: (text: string | RegExp, timeout?: number) => Promise<void>
  readout: (id: string) => Promise<string | undefined>
  slideClipTo: (startMs: number) => Promise<void>
  openPlayer: (name: string) => Promise<void>
} {
  const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
  const texts = async (): Promise<string[]> =>
    (await nodes()).map(textOf).filter(text => text !== '')
  const tap = async (
    match: (node: Node) => boolean,
    settle = 1200
  ): Promise<void> => {
    // The next screen can take a moment to draw: look for up to 10 s.
    let found: Node | undefined
    for (let tries = 0; tries < 20 && found == null; tries++) {
      found = (await nodes()).find(match)
      if (found == null) await sleep(500)
    }
    if (found?.bounds == null)
      throw new Error(`Nothing to tap: ${String(match)}`)
    const b = found.bounds
    await m.tapOn({
      point: `${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)}`
    })
    await sleep(settle)
  }
  const button = async (label: string): Promise<void> => {
    await tap(node => node.type === 'Button' && textOf(node) === label)
  }
  const expectText = async (
    text: string | RegExp,
    timeout = 10000
  ): Promise<void> => {
    const until = Date.now() + timeout
    while (Date.now() < until) {
      const shown = await texts()
      if (
        typeof text === 'string'
          ? shown.includes(text)
          : shown.some(line => text.test(line))
      )
        return
      await sleep(500)
    }
    throw new Error(`Expected "${String(text)}" on screen`)
  }
  /**
   * Slides the fifteen-second window with the jog wheel until its start
   * reads `startMs`. The wheel moves the window a quarter as far as the
   * same drag on the timeline, so each stroke is sized from the song's
   * length and the timeline's width, and the readout corrects the next.
   */
  const slideClipTo = async (startMs: number): Promise<void> => {
    for (let tries = 0; tries < 6; tries++) {
      const all = await nodes()
      const start = all.find(node => node.id === 'walkup-start')
      // The song's length sits under its title, above the readouts; the
      // status bar's clock is the same shape, so the last one above wins.
      const length = all
        .filter(
          node =>
            /^\d+:\d\d$/.test(textOf(node)) &&
            start?.bounds != null &&
            node.bounds != null &&
            node.bounds.y < start.bounds.y
        )
        .at(-1)
      const timeline = all.find(node => node.id === 'walkup-timeline')?.bounds
      const jog = all.find(node => node.id === 'walkup-jog')?.bounds
      if (start == null || length == null || timeline == null || jog == null)
        throw new Error('The clip editor shows no readout, timeline or jog')
      const off = startMs - msOf(textOf(start))
      if (off === 0) return
      const dx = (off * timeline.width) / (msOf(textOf(length)) * 0.25)
      const from = jog.x + jog.width / 2 - dx / 2
      const y = Math.round(jog.y + jog.height / 2)
      await m.swipe({
        startX: Math.round(from),
        startY: y,
        endX: Math.round(from + dx),
        endY: y,
        duration: 1000
      })
      await sleep(600)
    }
    throw new Error(`The jog wheel did not bring the clip to ${startMs} ms`)
  }
  /** Brings the node `text` names clear of the bars, then taps its middle. */
  const tapClear = async (text: string, settle: number): Promise<void> => {
    const b = await scrollIntoClearView(m, { text })
    await m.tapOn({
      point: `${Math.round(b.x + b.width / 2)},${Math.round(b.y + b.height / 2)}`
    })
    await sleep(settle)
  }
  const openPlayer = async (name: string): Promise<void> => {
    const until = Date.now() + 8000
    while (Date.now() < until && !(await texts()).includes('Tigers')) {
      if ((await texts()).includes('More teams')) {
        await button('More teams')
        break
      }
      await sleep(400)
    }
    await tap(node => node.type === 'Button' && textOf(node) === 'Tigers')
    // A tap while the team page is still drawing lands but leaves Videos
    // chosen (Pixel 10, Android 17): tap Team until the tree marks it chosen.
    const teamTab = (node: Node): boolean =>
      node.type === 'View' && textOf(node) === 'Team'
    // Still unchosen after three taps, it fails here, not at the row scroll.
    const teamChosen = async (): Promise<boolean> =>
      (await nodes()).some(
        node =>
          teamTab(node) &&
          (node as Node & { selected?: boolean }).selected === true
      )
    let chosen = false
    for (let tries = 0; tries < 3 && !chosen; tries++) {
      await tap(teamTab)
      chosen = await teamChosen()
    }
    if (!chosen)
      throw new Error("The team's Team tab never showed as chosen after 3 taps")
    // Centred: scrolled only until shown, the row can stop under the
    // floating tab bar, whose Schedule tab then takes the tap (Galaxy S23).
    await m.scrollUntilVisible({
      element: { text: `${name}.*` },
      direction: 'DOWN',
      centerElement: true
    })
    // Centring cannot lift the list's last rows: the row can still end under
    // the bar, its centre on the Schedule tab (Galaxy S23, Android 16). Press
    // the part of the row drawn above the bar, after swiping the list up if
    // too little of it is; still under the bar after two swipes, it fails
    // here naming the row, never tapping the bar.
    const isRow = (node: Node): boolean =>
      node.type === 'Button' && textOf(node).startsWith(name)
    for (let tries = 0; ; tries++) {
      const all = await nodes()
      const row = all.find(isRow)?.bounds
      if (row == null) throw new Error(`Nothing to tap: the ${name} row`)
      const bottom = Math.max(
        ...all.map(node => (node.bounds?.y ?? 0) + (node.bounds?.height ?? 0))
      )
      const barTop = Math.min(
        bottom,
        ...all
          .filter(
            node =>
              node.bounds != null &&
              node.bounds.y > bottom * 0.75 &&
              TAB_BAR_LABELS.has(textOf(node))
          )
          .map(node => (node.bounds?.y ?? bottom) - 16)
      )
      const shown = Math.min(row.y + row.height, barTop) - row.y
      if (shown >= 24) {
        await m.tapOn({
          point: `${Math.round(row.x + row.width / 2)},${Math.round(row.y + shown / 2)}`
        })
        await sleep(1200)
        break
      }
      if (tries === 2)
        throw new Error(
          `The ${name} row stayed under the tab bar after 2 swipes: ${Math.round(shown)} px of it above the bar`
        )
      const x = Math.round(row.x + row.width / 2)
      await m.swipe({
        startX: x,
        startY: Math.round(barTop - 40),
        endX: x,
        endY: Math.round(barTop - 440),
        duration: 800
      })
      await sleep(600)
    }
    await expectText('Walk-up')
    await tapClear('Walk-up', 2500)
  }
  return {
    texts,
    tap,
    button,
    exact: async label => {
      await tap(node => textOf(node) === label)
    },
    expectText,
    readout: async id =>
      (await nodes()).find(node => node.id === `walkup-${id}`)?.text,
    slideClipTo,
    openPlayer
  }
}

/**
 * The app signed in as the Tigers' songkeeper with the fixture song in the
 * phone's music and the music permission not yet asked.
 */
async function openWithFixture(ctx: HarnessContext): Promise<any> {
  await ctx.fixture('walk-up')
  const appId = ctx.app(APP)
  const m = ctx.attached('device')
  await m.addMedia({ files: [FIXTURE] })
  await m.launchApp({ appId, clearState: true })
  // A clear forgets the server: the link points the app back at the stack.
  await pointAtStack(m, ctx.stack.origin, appId)
  await clearSignInLimits(ctx)
  await ctx.signIn('songkeeper', m)
  // maestro-d's launch grants every permission unless told otherwise.
  await m.setPermissions({ appId, permissions: NO_MUSIC })
  await m.launchApp({ appId, stopApp: true, permissions: NO_MUSIC })
  await sleep(6000)
  return m
}

/**
 * Walk-up songs from the Android phone's own music (E21, E22): Tom A, with
 * no song, asks for music access; refused, it says so and sends the
 * songkeeper to Settings, where Music and audio is allowed. The phone's
 * music is searched, the fixture's fifteen-second window is jogged to
 * 0:05–0:20, played and saved, then replaced through the system file
 * picker at 0:10–0:25. Blake B's Apple Music song is not on this phone, and
 * its Preview is disabled.
 */
export default defineHarness({
  id: 'scoring/walk-up/local-song-android',
  title:
    'Android sets a walk-up song from the phone after asking for music access, and disables an Apple Music song',
  kind: 'e2e',
  covers: ['src/app/walkup/**'],
  stack: 'isolated',
  fixtures: ['walk-up'],
  exclusive: false,
  surfaces: {
    'android-app': {
      // The music permission, the phone's media store and the system file
      // picker are a real phone's; the legacy script ran on phones only.
      devices: [
        { role: 'device', needs: ['android-phone'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-song-after-permission': async ctx => {
      const m = await openWithFixture(ctx)
      const phone = walkUpPhone(m)
      try {
        // E21: Tom A → Set, refused, then allowed from Settings.
        await phone.openPlayer('Tom A')
        if ((await phone.texts()).includes('Remove')) {
          await phone.button('Remove')
          await phone.button('Tap again to remove')
        }
        await phone.expectText('No walk-up song yet')
        await m.takeScreenshot({ path: ctx.artifact('e21-no-song.png') })
        await phone.button('Set')
        // Android names the app by its label: "TeamStation Develop" on a
        // develop build.
        await phone.expectText(
          /^Allow TeamStation( \w+)? to access music and audio on this device\?$/
        )
        await m.takeScreenshot({ path: ctx.artifact('e21-permission.png') })
        await phone.button('Don’t allow')
        await phone.expectText('TeamStation can’t see your music')
        await m.takeScreenshot({ path: ctx.artifact('e21-denied.png') })
        // Open Settings must land on TeamStation's own App info page: that
        // is what the app owes the songkeeper. Its rows are not walked:
        // Settings turns with the phone, the app does not, so on a Pixel 8
        // lying on its side App info opens in landscape whatever
        // setOrientation said, and maestro-d sizes its swipes from the cached
        // portrait screen (B-S31), so no scroll reaches Permissions. Music
        // and audio is allowed as Settings would (pm grant, through
        // maestro-d), and Back returns to the app, which asks again once it
        // is active (WalkUpSongScreen.tsx's AppState listener).
        await phone.button('Open Settings')
        await phone.expectText('App info', 15000)
        await phone.expectText(/^TeamStation( \w+)?$/)
        await m.takeScreenshot({ path: ctx.artifact('e21-settings.png') })
        await m.setPermissions({
          appId: ctx.app(APP),
          permissions: { 'android.permission.READ_MEDIA_AUDIO': 'allow' }
        })
        await sleep(1000)
        await m.back()
        await phone.expectText('Music on this phone', 15000)
        await m.takeScreenshot({ path: ctx.artifact('e21-allowed.png') })

        // Search, jog the window to 0:05–0:20, Play, Save.
        // Search by its testID; Android reads it by the placeholder it shows.
        await typeIntoField(
          m,
          { id: WALK_UP_SEARCH.id, name: 'Music on this phone' },
          'walkup fixture'
        )
        await m.hideKeyboard()
        await phone.expectText('On this phone')
        await m.takeScreenshot({ path: ctx.artifact('e21-results.png') })
        await phone.tap(
          node => node.type === 'Button' && FIXTURE_TITLE.test(textOf(node))
        )
        await phone.slideClipTo(5000)
        expect(await phone.readout('start')).equals('0:05.0')
        expect(await phone.readout('end')).equals('0:20.0')
        await phone.button('Play')
        await sleep(2500)
        await m.takeScreenshot({ path: ctx.artifact('e21-previewing.png') })
        await sleep(15000)
        await phone.button('Save')
        await phone.expectText('Plays 0:05–0:20')
        await m.takeScreenshot({ path: ctx.artifact('e21-saved.png') })

        // Then Choose a file…, through the system picker.
        await phone.button('Change')
        await phone.button('Pick another song')
        await phone.button('Choose a file…')
        await sleep(2500)
        // The phone's own storage, which the picker always lists: by the
        // free space under its name where it shows one, else (Android 16's
        // picker shows none) the drawer's topmost root that is not a kind of
        // file, named for the phone ("Pixel 10", or the name its owner gave
        // it). The drawer lists the kinds of file, then the storage, then the
        // apps that offer files (Bug reports, OneDrive, Drive), so the first
        // root past the kinds is the storage even with an app the list
        // below does not name. Its Audio root comes and goes; the drawer's
        // roots list holds the roots, the recent files behind it are not
        // read.
        const storage = async (): Promise<Rect | undefined> => {
          const nodes = flatten(await m.hierarchy())
          const free = nodes.find(node =>
            /\d.*\s(GB|MB|TB) free$/.test(textOf(node))
          )?.bounds
          if (free != null) return { ...free, y: free.y - free.height }
          const list = nodes.find(
            node => node.id?.endsWith(':id/roots_list') === true
          )
          const roots = (list == null ? [] : flatten(list))
            .filter(
              node =>
                node.id === 'android:id/title' &&
                node.bounds != null &&
                !NOT_STORAGE.has(textOf(node))
            )
            .sort((a, b) => a.bounds!.y - b.bounds!.y)
          return roots[0]?.bounds
        }
        for (let i = 0; i < 3 && (await storage()) == null; i++) {
          await phone.tap(node => textOf(node) === 'Show roots')
        }
        // The drawer slides in and its roots load as it does: two reads in a
        // row that find the same one.
        let root: Rect | undefined
        for (let i = 0, last = await storage(); i < 8 && root == null; i++) {
          await sleep(500)
          const now = await storage()
          if (now != null && now.x === last?.x && now.y === last.y) root = now
          last = now
        }
        if (root == null) {
          const list = flatten(await m.hierarchy()).find(
            node => node.id?.endsWith(':id/roots_list') === true
          )
          const titles = (list == null ? [] : flatten(list))
            .filter(node => node.id === 'android:id/title')
            .map(textOf)
          throw new Error(
            `The picker lists no phone's storage: its roots read ${JSON.stringify(titles)}`
          )
        }
        await m.tapOn({
          point: `${Math.round(root.x + root.width / 2)},${Math.round(root.y + root.height / 2)}`
        })
        await sleep(1200)
        await phone.exact('Music')
        // maestro-d's addMedia puts audio in Music/MaestroRunner.
        await phone.exact('MaestroRunner')
        await phone.tap(node => textOf(node) === 'walkup-fixture.mp3', 3000)
        await phone.expectText(FIXTURE_TITLE)
        await phone.slideClipTo(10000)
        await phone.button('Save')
        await phone.expectText('Plays 0:10–0:25')
        await m.takeScreenshot({ path: ctx.artifact('e21-file-saved.png') })
      } catch (error) {
        await m
          .takeScreenshot({ path: ctx.artifact('failure.png') })
          .catch(() => undefined)
        throw error
      }
      // Everything on screen passed; the preview's own playback is unread.
      throw new BlockedError(NO_DEVICE_LOG)
    },
    'apple-music-song-not-on-phone': async ctx => {
      const m = await openWithFixture(ctx)
      const phone = walkUpPhone(m)
      // E22: B's Apple Music song is not on this phone.
      await phone.openPlayer('Blake B')
      await phone.expectText('Not on this phone')
      await phone.button('Preview: Not on this phone')
      await m.takeScreenshot({ path: ctx.artifact('e22-not-here.png') })
      // That the disabled Preview played nothing is read from the phone's log.
      throw new BlockedError(NO_DEVICE_LOG)
    }
  }
})
