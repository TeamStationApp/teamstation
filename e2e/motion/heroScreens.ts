import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildSync } from 'esbuild'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'
import { HeroDriver, type Point } from '../rigs/people/heroDriver'
import { HERO_GROUPS } from '../rigs/people/heroGroups'
import {
  type HeroChange,
  type HeroReader,
  leftOut,
  UNDRAWN
} from '../rigs/people/heroMotion'
import { HERO_PAGES } from '../rigs/people/heroPages'
import { HERO_SETTINGS } from '../rigs/people/heroSettings'
import { HERO_WORLD, HeroServer } from './heroServer'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/heroScreens.ts`): what
 * the Team, Player, person, Division and League pages, the settings, Account
 * and User management change once they are on show, at a phone's width and a
 * desktop's. The changes are the scenarios' (`people/slugs/show#motion` and
 * `#group-motion`), in `e2e/rigs/people/heroPages.ts`, `heroSettings.ts` and
 * `heroGroups.ts`; here the app is
 * bundled as the job loads and `heroServer.ts` answers it, so it needs no
 * stack. `HERO_SCREENS` names the screens to run, by commas, for whoever is
 * writing one.
 */
const out = mkdtempSync(join(tmpdir(), 'hero-screens-'))
const stored = mkdtempSync(join(tmpdir(), 'hero-stored-'))
process.once('exit', () => {
  for (const made of [out, stored])
    rmSync(made, { recursive: true, force: true })
})
for (const [entry, into] of [
  [join(__dirname, '../../src/app/web/index.tsx'), out],
  // The one screen a server cannot bring about: it opens from the disk.
  [join(__dirname, 'slugScreens.tsx'), stored]
]) {
  const bundled = spawnSync(
    process.execPath,
    [join(__dirname, 'bundle.mjs'), entry, into],
    { stdio: 'inherit' }
  )
  if (bundled.status !== 0) throw new Error(`${entry} did not bundle`)
}
// What hashes a password, at the address `bundle.mjs` gives the page.
buildSync({
  entryPoints: [join(__dirname, '../../src/app/platform/passwordWorker.ts')],
  outfile: join(out, 'password.js'),
  bundle: true,
  format: 'iife'
})
const server = new HeroServer(out)
const listening = server.listen()

/** A page of the job's own, over the stand-in server. */
class Stage extends HeroDriver {
  /** Whether a screen's first page is yet to open. */
  private fresh = true
  constructor(private readonly tab: JobPage) {
    super(8000)
  }

  protected async evaluate<A extends unknown[], R>(
    fn: (...args: A) => R,
    ...args: A
  ): Promise<Awaited<R>> {
    return (await this.tab.evaluate(
      fn as (...args: unknown[]) => unknown,
      ...args
    )) as Awaited<R>
  }

  protected async press({ x, y }: Point): Promise<void> {
    await this.tab.mouse.click(x, y)
  }

  protected async drag(from: Point, to: Point): Promise<void> {
    await this.tab.mouse.move(from.x, from.y)
    await this.tab.mouse.down()
    await this.tab.mouse.move(to.x, to.y, { steps: 12 })
    await this.tab.mouse.up()
  }

  protected async install(
    kind: string,
    action: 'defer' | 'fail' | 'hold-then-fail'
  ): Promise<string> {
    return server.rules.install({ class: kind, action }).id
  }

  protected async holds(rule: string): Promise<number> {
    return server.rules.list().find(one => one.id === rule)?.held ?? 0
  }

  protected async clearRule(rule: string): Promise<void> {
    server.rules.clear(rule)
  }

  async open(path: string, reader: HeroReader | null): Promise<void> {
    server.begin(reader)
    const origin = await listening
    if (this.fresh) {
      // What the app kept in this browser for the screen before is not here.
      this.fresh = false
      await this.tab.goto(`${origin}/`)
      await this.tab.evaluate(() => {
        localStorage.clear()
      })
    }
    await this.tab.goto(`${origin}${path}`)
  }

  /** The stand-in takes any code. */
  async codeFor(): Promise<string> {
    return '123456'
  }

  /** The next screen begins with the groups and people as they were. */
  async restart(): Promise<void> {
    await this.clear()
    server.restart()
    this.fresh = true
  }
}

let stage: { tab: JobPage; on: Stage } | undefined
const stageOf = (tab: JobPage): Stage => {
  if (stage?.tab !== tab) stage = { tab, on: new Stage(tab) }
  return stage.on
}

/** A screen's changes at one width. */
const at = (
  changes: HeroChange[],
  width: number,
  height: number
): MotionStep[] =>
  changes.map((change, index) => ({
    label: [
      width,
      change.label,
      ...(change.known === true ? ['(#686)'] : []),
      ...(change.dips === true ? ['(dips)'] : []),
      ...(change.cuts === undefined
        ? []
        : [`(Reduce Motion: ${change.cuts} cuts)`])
    ].join(' '),
    ignore: leftOut(change, width),
    prepare: async (tab: JobPage) => {
      const on = stageOf(tab)
      if (index === 0) {
        await on.restart()
        await tab.setViewport({ width, height })
      }
      await change.before?.(on)
    },
    act: async tab => {
      await change.act(stageOf(tab))
    }
  }))

/** The Team page's Stats, opened from the games a phone stored. */
const fromStored = (width: number, height: number): MotionStep => ({
  label: `${width} Team page: Stats opens from stored games, and its figures come`,
  ignore: UNDRAWN,
  prepare: async tab => {
    await tab.setViewport({ width, height })
    await tab.goto(
      `${pathToFileURL(join(stored, 'index.html')).href}?screen=stats`
    )
    await tab.waitForSelector('[role="tab"]')
    await new Promise(resolve => setTimeout(resolve, 1000))
  },
  act: async tab => {
    await tab.evaluate(() => {
      window.figuresAnswer()
    })
  }
})

const screens = { ...HERO_PAGES, ...HERO_SETTINGS, ...HERO_GROUPS }
const asked = process.env.HERO_SCREENS?.split(',') ?? Object.keys(screens)

const job: MotionJob = {
  url: 'about:blank',
  viewport: { width: 402, height: 874 },
  steps: [
    [402, 874],
    [1440, 900]
  ].flatMap(([width, height]) => [
    ...asked.flatMap(name => at(screens[name](HERO_WORLD), width, height)),
    ...(asked.includes('team') ? [fromStored(width, height)] : [])
  ])
}

export default job
