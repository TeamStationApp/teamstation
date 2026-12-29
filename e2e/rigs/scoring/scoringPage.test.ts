import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { Emulation } from '../../core/browserCdp'
import { BlockedError } from '../../core/result'
import { THREE_STATE } from '../fieldScene.cjs'
import { type FakeMason, fakeMason } from './fakeMason'
import * as batter from './port/batter-and-runners'
import * as controlsA from './port/controls-and-layout-a'
import * as controlsB from './port/controls-and-layout-b'
import * as corrections from './port/corrections-and-more'
import * as fieldPlays from './port/field-plays'
import * as homeRunsA from './port/home-runs-a'
import * as offline from './port/offline'
import * as rosters from './port/rosters-and-defense'
import * as runnerOuts from './port/runner-outs'
import * as homeRunsB from './port/scoring-port-home-runs-b'
import * as small from './port/scoring-port-small'
import {
  fieldDriver,
  findScene,
  openScoringBrowser,
  readerPage,
  requestList,
  uncaughtErrors
} from './scoringPage'
import { openWebScorer, waitSaved, webScorer } from './webScorer'

async function failure(work: () => unknown): Promise<any> {
  try {
    await work()
  } catch (error) {
    return error
  }
  throw new Error('it did not fail')
}

const FIELD =
  '<div aria-label="Baseball field" data-moving="" data-presentation="none"><div><canvas data-field-ready="true"></canvas></div></div>'

/**
 * A field that draws as three.js does: a mesh of its scene pushed on the
 * renderer's list, each time its canvas's box changes, or on every tick.
 */
function drawField(web: FakeMason, when: 'asked' | 'always' | 'never'): void {
  web.window.eval(`(() => {
    const canvas = document.querySelector('canvas')
    const scene = { isScene: true, parent: null, name: 'the scene' }
    const state = { scene, gl: { domElement: canvas } }
    scene.__r3f = { root: { getState: () => state } }
    const mesh = { parent: { parent: scene } }
    window.draw = () => { [].push(null); [].push({ object: mesh }) }
    window.plainPush = Array.prototype.push
    if ('${when}' === 'always') setInterval(window.draw, 5)
    if ('${when}' === 'asked')
      new MutationObserver(window.draw).observe(canvas.parentElement, { attributes: true })
  })()`)
}

const SCENE_NAME = `(() => { ${THREE_STATE}; return three == null ? null : three.scene.name })()`

describe('the scoring page over Mason', function () {
  this.timeout(20000)

  it('evaluates functions and expressions, with arguments', async function () {
    const page = readerPage(fakeMason('<p>Ball</p>').session.web)
    expect(await page.evaluate((a: number, b: number) => a + b, 2, 3)).equals(5)
    expect(
      await page.evaluate("document.querySelector('p').textContent")
    ).equals('Ball')
    expect(
      await page.evaluate('new Promise(done => done([1, 2]))')
    ).deep.equals([1, 2])
  })

  it('waits for a selector as puppeteer does', async function () {
    const web = fakeMason('<p id="a">Ball</p><p id="b">Strike</p>')
    const page = readerPage(web.session.web)
    web.window.document.querySelector('#b').getBoundingClientRect = () => ({
      x: 1,
      y: 2,
      width: 30,
      height: 40
    })
    const found = await page.waitForSelector('#b', { visible: true })
    expect(await found!.evaluate(node => node.textContent)).equals('Strike')
    expect(await found!.boundingBox()).deep.equals({
      x: 1,
      y: 2,
      width: 30,
      height: 40
    })
    await found!.dispose()
    // On the page, though it has no box: present, hidden, and not visible.
    const flat = await page.waitForSelector('#a')
    expect(await flat!.boundingBox()).equals(null)
    await page.waitForSelector('#a', { hidden: true })
    expect(await page.waitForSelector('#gone', { hidden: true })).equals(null)
    page.setDefaultTimeout(1)
    for (const work of [
      async () => await page.waitForSelector('#a', { visible: true }),
      async () => await page.waitForSelector('#b', { hidden: true }),
      async () => await page.waitForSelector('#gone')
    ])
      expect(String(await failure(work))).includes('Waiting for selector "#')
    web.window.document.querySelector('#b').style.visibility = 'hidden'
    await page.waitForSelector('#b', { hidden: true, timeout: 500 })
  })

  it('waits for a function or an expression, and hands its value over', async function () {
    const page = readerPage(fakeMason().session.web)
    const seven = await page.waitForFunction(
      (n: number) => n + 1,
      { polling: 10 },
      6
    )
    expect(await seven.jsonValue()).equals(7)
    const text = await page.waitForFunction("'Ball'")
    expect(await text.jsonValue()).equals('Ball')
    await failure(
      async () => await page.waitForFunction('false', { timeout: 1 })
    )
  })

  it('reads one element or all, and hands an element back to the page', async function () {
    const web = fakeMason('<p id="a">Ball</p><p>Strike</p>')
    const page = readerPage(web.session.web)
    expect(await page.$('#gone')).equals(null)
    const first = await page.$('p')
    expect(
      await page.evaluate(
        (node: Element | null, id: string) =>
          document.getElementById(id) === node,
        first,
        'a'
      )
    ).equals(true)
    expect(await page.$eval('p', (n, end) => n.textContent + end, '!')).equals(
      'Ball!'
    )
    expect(
      await page.$$eval('p', nodes => nodes.map(n => n.textContent))
    ).deep.equals(['Ball', 'Strike'])
    expect(
      String(await failure(async () => await page.$eval('#gone', n => n.id)))
    ).includes('failed to find element matching selector #gone')
  })

  it('reloads through Mason', async function () {
    const web = fakeMason()
    let reloaded = 0
    const page = readerPage({
      ...web.session.web,
      reload: async () => {
        reloaded++
      }
    })
    await page.reload()
    expect(reloaded).equals(1)
  })

  it('is Blocked, naming the gap, on what Mason cannot do', async function () {
    // Awaited, as a page an async function answers is.
    const page: any = await Promise.resolve(readerPage(fakeMason().session.web))
    for (const [member, why] of [
      ['on', 'mason#77'],
      ['waitForResponse', 'mason#77'],
      ['evaluateOnNewDocument', 'mason#80'],
      [
        'createCDPSession',
        "runner:needs-mason-browser: the row uses the puppeteer page's createCDPSession"
      ],
      ['setOfflineMode', 'runner:needs-mason-browser']
    ]) {
      const error = await failure(() => page[member])
      expect(error).instanceOf(BlockedError)
      expect(error.message).includes(why)
    }
  })

  it('reads the puppeteer page only for a row that asks for what needs it', async function () {
    const probes: unknown[] = []
    const puppeteer = {
      evaluateOnNewDocument: async (script: unknown) => probes.push(script)
    }
    const web = fakeMason()
    const asked: Emulation[] = []
    const ctx = {
      browser: async (_size: unknown, emulation: Emulation = {}) => {
        asked.push(emulation)
        return asked.length === 1
          ? web.session
          : ({ page: puppeteer } as unknown as typeof web.session)
      }
    }
    const size = { width: 1, height: 1 }
    const plain = await openScoringBrowser(ctx, size, {
      observeNetwork: undefined
    })
    expect(await plain.page.evaluate('1')).equals(1)
    expect(probes).length(0)
    const watched = await openScoringBrowser(ctx, size, {
      observeNetwork: true
    })
    expect(watched.page).equals(puppeteer)
    expect(String(probes[0])).includes('qaRoots')
    expect(asked).deep.equals([{}, { observeNetwork: true }])
    // Mason emulates touch and reduced motion, so such a row reads through Mason like any other.
    for (const emulation of [{ touch: size }, { reducedMotion: true }]) {
      const emulated = await openScoringBrowser(
        { browser: async () => web.session },
        size,
        emulation
      )
      expect(await emulated.page.evaluate('1')).equals(1)
    }
    expect(probes).length(1)
  })

  it('never answers an empty request log nobody kept', async function () {
    expect(requestList({ observeNetwork: true }, 'x')).deep.equals([])
    const list = requestList<string>({}, '`unexpected`')
    for (const read of [
      () => list.length,
      () => list.join(', '),
      () => {
        expect(list).deep.equals([])
      }
    ]) {
      const error = await failure(read)
      expect(error).instanceOf(BlockedError)
      expect(error.message).includes('mason#77').and.includes('`unexpected`')
    }
    const scorer = webScorer(fakeMason().session, 'https://s.example.test')
    for (const read of [
      async () => await scorer.writes(),
      async () => await scorer.openWrites(),
      async () => {
        await waitSaved(scorer)
      }
    ])
      expect(await failure(read)).instanceOf(BlockedError)
  })
})

describe("the field's scene, found after the page has loaded", function () {
  this.timeout(20000)

  const opened: FakeMason[] = []
  /** A page with a field, closed after the test: a field that always draws would run its timer on through every later test of the process. */
  const fieldPage = (): FakeMason => {
    const web = fakeMason(FIELD)
    opened.push(web)
    return web
  }
  afterEach(() => {
    for (const web of opened.splice(0)) web.dom.window.close()
  })

  it('is found in the next frame the field draws, and the list put back', async function () {
    const web = fieldPage()
    drawField(web, 'always')
    const page = readerPage(web.session.web)
    expect(await page.evaluate(SCENE_NAME)).equals('the scene')
    expect(web.window.eval('Array.prototype.push === window.plainPush')).equals(
      true
    )
    // Found once: a field that draws no more is still read.
    web.window.draw = undefined
    expect(await fieldDriver(web.m).evaluate(SCENE_NAME)).equals('the scene')
    expect(await fieldDriver(web.m).evaluate('1 + 1')).equals(2)
  })

  it('asks a field at rest for a frame, and leaves its box as it was', async function () {
    const web = fieldPage()
    drawField(web, 'asked')
    expect(await fieldDriver(web.m).evaluate(SCENE_NAME)).equals('the scene')
    expect(
      web.window.document.querySelector('canvas').parentElement.style.height
    ).equals('')
  })

  it('looks again when the field is drawn on another canvas, or is gone', async function () {
    const web = fieldPage()
    drawField(web, 'always')
    const page = readerPage(web.session.web)
    expect(await page.evaluate(SCENE_NAME)).equals('the scene')
    web.window.document.body.innerHTML = FIELD
    drawField(web, 'always')
    expect(
      await page.evaluate(
        `(() => { ${THREE_STATE}; return three.gl.domElement === document.querySelector('canvas') })()`
      )
    ).equals(true)
    web.window.document.body.innerHTML = ''
    expect(await page.evaluate(SCENE_NAME)).equals(null)
  })

  it('fails on a drawn field it cannot read, and has no scene before one is drawn', async function () {
    const web = fieldPage()
    drawField(web, 'never')
    const find = `(${findScene.toString()})(150)`
    expect(
      String(await failure(async () => await web.window.eval(find)))
    ).includes('drew no frame')
    expect(web.window.eval('Array.prototype.push === window.plainPush')).equals(
      true
    )
    web.window.document
      .querySelector('canvas')
      .removeAttribute('data-field-ready')
    await web.window.eval(find)
    expect(web.window.qaRoots).length(0)
  })

  it('leaves the roots a probe set before the page alone', async function () {
    const web = fieldPage()
    web.window.qaRoots = ['kept by the hook']
    await web.window.eval(`(${findScene.toString()})(1)`)
    expect(web.window.qaRoots).deep.equals(['kept by the hook'])
  })
})

/** What every opener needs of its page: a drawn field, its menu and Ball. */
const SCREEN = `${FIELD}<button aria-label="Open scoring menu">Menu</button><button aria-label="Ball">Ball</button>`

/** A scenario on a mesh browser: one with no puppeteer page. */
function meshCtx(): { ctx: any; web: FakeMason; asked: unknown[] } {
  const web = fakeMason(SCREEN)
  const asked: unknown[] = []
  const world = {
    ids: {
      game: 'G',
      awayUser1: 'U1',
      awayTeam: 'A',
      homeTeam: 'H',
      away1: '501'
    },
    accounts: { scorer: { email: 'scorer@example.test', password: 'x' } }
  }
  const ctx = {
    stack: {
      origin: 'https://stack.example.test',
      control: {
        sql: async () => ({ rows: [], rowCount: 0 }),
        rateLimits: async () => ({})
      }
    },
    fixture: async () => world,
    signIn: async () => undefined,
    browser: async (_size: unknown, emulation: unknown) => {
      asked.push(emulation)
      return web.session
    }
  }
  return { ctx, web, asked }
}

const SIZE = { width: 1200, height: 900 }

/** Each rig's opener, asked for nothing, and the list only the request log fills. */
const OPENERS: Record<string, (ctx: any) => Promise<() => unknown>> = {
  'batter-and-runners': async ctx => {
    const s = await batter.openFieldGame(ctx)
    return () => s.unexpected.length
  },
  'controls-and-layout-a': async ctx => {
    const s = await controlsA.openField(ctx, { size: SIZE })
    await s.ready()
    return () => s.unexpected.length
  },
  'controls-and-layout-b': async ctx => {
    const s = await controlsB.openScoringScreen(ctx)
    expect(await controlsB.present(s, '[aria-label="Ball"]')).equals(true)
    return () => s.unexpected.length
  },
  'corrections-and-more': async ctx => {
    const s = await corrections.openGame(ctx)
    return () => s.unexpected.length
  },
  'field-plays': async ctx => {
    const s = await fieldPlays.openFieldPlays(ctx)
    expect(await s.labels('button')).deep.equals(['Open scoring menu', 'Ball'])
    return () => s.stray.length
  },
  'home-runs-a': async ctx => {
    const s = await homeRunsA.openScoring(ctx)
    expect(await homeRunsA.count(s, 'button')).equals(2)
    await failure(() => s.saves.length)
    return () => s.unexpected.length
  },
  offline: async ctx => {
    const s = await offline.openScoring(ctx, { path: game => `/games/${game}` })
    expect(await s.has('canvas')).equals(true)
    return () => s.unexpected.length
  },
  'rosters-and-defense': async ctx => {
    const s = await rosters.openRosters(ctx, SIZE)
    return () => s.unexpected.length
  },
  'runner-outs': async ctx => {
    const s = await runnerOuts.openFieldScorer(ctx, { size: SIZE })
    await runnerOuts.waitReady(s.page)
    return () => s.unexpected.length
  },
  'scoring-port-home-runs-b': async ctx => {
    const s = await homeRunsB.openFieldGame(ctx)
    return () => s.unexpected.length
  },
  'scoring-port-small': async ctx => {
    const signIn = small.signer.signIn
    small.signer.signIn = async () => 'token'
    try {
      const s = await small.openField(ctx)
      await small.gone(s, '#gone')
      return () => s.unexpected.length
    } finally {
      small.signer.signIn = signIn
    }
  },
  webScorer: async ctx => {
    const s = await openWebScorer(ctx, 'scorer')
    return async () => await s.writes()
  }
}

describe('every scoring rig on a mesh browser', function () {
  this.timeout(20000)

  for (const [name, open] of Object.entries(OPENERS))
    it(`${name} opens asking for nothing, and has no request log to read`, async function () {
      const { ctx, web, asked } = meshCtx()
      const read = await open(ctx)
      expect(asked).deep.equals([{}])
      expect(web.steps.some(([step]) => step.startsWith('open'))).equals(true)
      expect(await failure(read)).instanceOf(BlockedError)
    })
})

describe('the errors a page left uncaught, from Mason’s console log', function () {
  const answering = (data: unknown): unknown => ({
    getConsoleLogs: async () => ({ data })
  })

  it('answers the exceptions alone, whether the log comes parsed or as text', async function () {
    const log = [
      { level: 'error', message: 'a failed request' },
      { level: 'exception', message: 'Error: thrown at the start' },
      { level: 'log', message: 'ready' },
      { level: 'exception', message: 'Error: a rejection nobody handled' }
    ]
    const thrown = [
      'Error: thrown at the start',
      'Error: a rejection nobody handled'
    ]
    expect(await uncaughtErrors(answering(log))).deep.equals(thrown)
    expect(await uncaughtErrors(answering(JSON.stringify(log)))).deep.equals(
      thrown
    )
    expect(await uncaughtErrors(answering([]))).deep.equals([])
  })

  it('fails on no log, and on a full one whose oldest entries may be gone', async function () {
    expect(
      String(await failure(async () => await uncaughtErrors(answering(null))))
    ).contains('Mason answered no console log')
    const full = Array.from({ length: 10000 }, () => ({ level: 'log' }))
    expect(
      String(await failure(async () => await uncaughtErrors(answering(full))))
    ).contains('The console log is full (10000 entries)')
    expect(await uncaughtErrors(answering(full.slice(1)))).deep.equals([])
  })
})
