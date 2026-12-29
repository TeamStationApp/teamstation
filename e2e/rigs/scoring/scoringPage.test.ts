import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import type { Emulation } from '../../core/browserCdp'
import { BlockedError, HarnessError } from '../../core/result'
import { THREE_STATE } from '../fieldScene.cjs'
import { type FakeMason, fakeMason } from './fakeMason'
import { fakeNetwork } from './fakeNetwork'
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
  strayRequests,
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

  it('scrolls an element into view at once', async function () {
    const web = fakeMason('<p id="a">Ball</p><p id="b">Strike</p>')
    web.window.eval(`(() => {
      window.scrolled = []
      Element.prototype.scrollIntoView = function (how) {
        window.scrolled.push([this.id, how.behavior])
      }
    })()`)
    const page = readerPage(web.session.web)
    const strike = await page.$('#b')
    await strike!.scrollIntoView()
    expect(await page.evaluate('window.scrolled')).deep.equals([
      ['b', 'instant']
    ])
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

  it("points a row that listens to the page's requests at the network log", async function () {
    const page: any = readerPage(fakeMason().session.web)
    for (const member of ['on', 'off', 'waitForRequest', 'waitForResponse']) {
      const error = await failure(() => page[member])
      expect(error).instanceOf(HarnessError)
      expect(error.message).includes(member).and.includes('web.network')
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
    const scripted = await openScoringBrowser(ctx, size, {
      beforeLoad: 'window.x = 1'
    })
    expect(scripted.page).equals(puppeteer)
    expect(String(probes[0])).includes('qaRoots')
    expect(asked).deep.equals([{}, { beforeLoad: 'window.x = 1' }])
    // Mason emulates touch and reduced motion and keeps the network log, so such a row reads through Mason like any other.
    for (const emulation of [
      { touch: size },
      { reducedMotion: true },
      { observeNetwork: true },
      { observeNetwork: 'bodies' as const }
    ]) {
      const emulated = await openScoringBrowser(
        { browser: async () => web.session },
        size,
        emulation
      )
      expect(await emulated.page.evaluate('1')).equals(1)
    }
    expect(probes).length(1)
  })

  const isWrite = (method: string): boolean => method !== 'GET'
  const ORIGIN = 'https://s.example.test'

  it('answers the writes sent since it began, one sent just before the read among them', async function () {
    const log = fakeNetwork()
    const stray = strayRequests(log, { observeNetwork: true }, 'x', isWrite)
    log.send('POST', `${ORIGIN}/api/v1/auth/password`)
    await stray.begin()
    // It saw nothing of the page yet, so it cannot say that nothing was sent.
    const unseen = await failure(stray)
    expect(unseen).instanceOf(HarnessError)
    expect(unseen.message).includes('saw no request to /api/')
    log.send('GET', `${ORIGIN}/api/v1/games/g`)
    expect(await stray()).deep.equals([])
    log.send('POST', `${ORIGIN}/assets/x`)
    // Nothing has answered it, and nothing need.
    log.send('PATCH', `${ORIGIN}/api/v1/games/g?invite=secret`)
    expect(await stray()).deep.equals(['PATCH /api/v1/games/g'])
    log.send('DELETE', `${ORIGIN}/api/v1/games/g`).fail()
    expect(await stray()).deep.equals([
      'PATCH /api/v1/games/g',
      'DELETE /api/v1/games/g'
    ])
  })

  it('never answers an empty list for a log nobody asked for, or a rig that never began', async function () {
    const log = fakeNetwork()
    const unasked = strayRequests(log, {}, '`unexpected`', isWrite)
    await unasked.begin()
    const unbegun = strayRequests(
      log,
      { observeNetwork: 'bodies' },
      '`unexpected`',
      isWrite
    )
    for (const [read, why] of [
      [unasked, 'did not ask for observeNetwork'],
      [unbegun, 'never said from where on']
    ] as const) {
      const error = await failure(read)
      expect(error).instanceOf(HarnessError)
      // The row's own mistake, and no gap of Mason's to be Blocked on.
      expect(error.message).includes('`unexpected`').and.includes(why)
      expect(error.message).not.includes('mason')
    }
    expect(log.reads).deep.equals([])
    const scorer = webScorer(fakeMason().session, 'https://s.example.test')
    for (const read of [
      async () => await scorer.writes(),
      async () => await scorer.openWrites(),
      async () => {
        await waitSaved(scorer)
      }
    ])
      expect(await failure(read)).instanceOf(HarnessError)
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

/** Each rig's opener, asked for nothing, and the read that only the network log answers. */
const OPENERS: Record<string, (ctx: any) => Promise<() => unknown>> = {
  'batter-and-runners': async ctx => {
    const s = await batter.openFieldGame(ctx)
    return async () => await s.unexpected()
  },
  'controls-and-layout-a': async ctx => {
    const s = await controlsA.openField(ctx, { size: SIZE })
    await s.ready()
    return async () => await s.unexpected()
  },
  'controls-and-layout-b': async ctx => {
    const s = await controlsB.openScoringScreen(ctx)
    expect(await controlsB.present(s, '[aria-label="Ball"]')).equals(true)
    return async () => await s.unexpected()
  },
  'corrections-and-more': async ctx => {
    const s = await corrections.openGame(ctx)
    return async () => await s.unexpected()
  },
  'field-plays': async ctx => {
    const s = await fieldPlays.openFieldPlays(ctx)
    expect(await s.labels('button')).deep.equals(['Open scoring menu', 'Ball'])
    return async () => await s.stray()
  },
  'home-runs-a': async ctx => {
    const s = await homeRunsA.openScoring(ctx)
    expect(await homeRunsA.count(s, 'button')).equals(2)
    return async () => await s.unexpected()
  },
  offline: async ctx => {
    const s = await offline.openScoring(ctx, { path: game => `/games/${game}` })
    expect(await s.has('canvas')).equals(true)
    return async () => await s.unexpected()
  },
  'rosters-and-defense': async ctx => {
    const s = await rosters.openRosters(ctx, SIZE)
    return async () => await s.unexpected()
  },
  'runner-outs': async ctx => {
    const s = await runnerOuts.openFieldScorer(ctx, { size: SIZE })
    await runnerOuts.waitReady(s.page)
    return async () => await s.unexpected()
  },
  'scoring-port-home-runs-b': async ctx => {
    const s = await homeRunsB.openFieldGame(ctx)
    return async () => await s.unexpected()
  },
  'scoring-port-small': async ctx => {
    const signIn = small.signer.signIn
    small.signer.signIn = async () => 'token'
    try {
      const s = await small.openField(ctx)
      await small.gone(s, '#gone')
      return async () => await s.unexpected()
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
    it(`${name} opens asking for nothing, and refuses to say what was sent`, async function () {
      const { ctx, web, asked } = meshCtx()
      const read = await open(ctx)
      expect(asked).deep.equals([{}])
      expect(web.steps.some(([step]) => step.startsWith('open'))).equals(true)
      expect(await failure(read)).instanceOf(HarnessError)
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
