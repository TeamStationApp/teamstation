import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { masonPage } from '../../core/masonPage'
import type { HarnessContext, WebSession } from '../../core/spec'
import { HELD_REQUESTS } from '../heldRequests'
import {
  changeBoard,
  eased,
  heldBoard,
  holdSweep,
  type MotionRun,
  pickByApi,
  sweepRuns
} from './draftMotion'

const BOARD = '/leagues/lea_1/drafts/drf_1'

describe('what the draft motion checks do to the page', function () {
  let dir: string
  let run: MotionRun
  let win: any
  /** The board as the server has it: a pick moves its version on. */
  let board: { version: number; nextTeamId: string; advice: string }
  let sent: string[]

  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'draft-motion-'))
    board = { version: 1, nextTeamId: 'team_1', advice: 'Ratings can change.' }
    sent = []
    const dom = new JSDOM(
      `<!doctype html><html><head></head><body>
        <div data-testid="draft-your-turn"><i data-testid="draft-your-turn-sweep"></i></div>
      </body></html>`,
      {
        url: 'https://stack.example.test/',
        runScripts: 'outside-only',
        pretendToBeVisual: true
      }
    )
    win = dom.window
    Object.assign(win, { Response, Request, URL })
    win.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const url = input instanceof Request ? input.url : String(input)
      sent.push(`${method} ${url}`)
      if (method === 'POST') board.version += 1
      return new Response(JSON.stringify(board), { status: 200 })
    }
    win.eval(HELD_REQUESTS)
    const m = {
      evalBrowserScript: async ({ script }: { script: string }) => ({
        data: await win.eval(`(async () => { ${script} })()`)
      })
    }
    const web = { m, web: masonPage(m) } as unknown as WebSession
    const ctx = { runDir: dir } as unknown as HarnessContext
    run = { ctx, web, log: [], file: join(dir, 'motion.log'), sweep: null }
  })

  afterEach(function () {
    win.close()
    rmSync(dir, { recursive: true })
  })

  const display = (): string =>
    win.getComputedStyle(
      win.document.querySelector('[data-testid="draft-your-turn-sweep"]')
    ).display

  it('hides the sweep while a check runs, and shows it to see it move', async function () {
    await holdSweep(run)
    expect(run.sweep).equals(true)
    expect(display()).equals('none')
    const sweep = win.document.querySelector(
      '[data-testid="draft-your-turn-sweep"]'
    )
    sweep.getBoundingClientRect = () => ({ width: 10, height: 10 })
    sweep.parentElement.getBoundingClientRect = () => ({
      width: 10,
      height: 10
    })
    const shown: string[] = []
    let x = 0
    const timer = setInterval(() => {
      shown.push(display())
      sweep.style.transform = `translateX(${(x += 1)}px)`
    }, 50)
    try {
      await sweepRuns(run)
    } finally {
      clearInterval(timer)
    }
    expect(shown).contains('inline')
    expect(display()).equals('none')
    expect(win.document.querySelectorAll('style')).to.have.length(1)
  })

  it('keeps back the poll that brings a pick, never the scenario’s own read', async function () {
    const held = await heldBoard(run.web, BOARD)
    await held.catch()
    // Reads the board from the page, then picks.
    await pickByApi(run.web, BOARD, 'usr_1', 'pick-1')
    let told = false
    const poll = win
      .fetch(`/api/v1${BOARD}?since=1`)
      .then(async (answer: Response) => {
        told = true
        return await answer.json()
      })
    await held.caught()
    expect(told).equals(false)
    await held.release()
    expect((await poll).version).equals(2)
    await held.stop()
  })

  it('changes the whole board, whatever the poll asks for', async function () {
    const answers = await changeBoard(run.web, BOARD)
    await answers.set({ advice: '' })
    const poll = await win.fetch(`/api/v1${BOARD}?since=1`)
    expect((await poll.json()).advice).equals('')
    expect(sent).deep.equals([`GET https://stack.example.test/api/v1${BOARD}`])
    await answers.stop()
  })

  it('judges a change in the Mason browser, and logs what it saw', async function () {
    const words = win.document.createElement('p')
    words.textContent = 'Age draft'
    words.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 20
    })
    let failed: Error | undefined
    try {
      await eased(run, 'words that come at once', async () => {
        win.document.body.append(words)
      })
    } catch (error) {
      failed = error as Error
    }
    expect(failed?.message).contains('words that come at once')
    expect(readFileSync(run.file, 'utf8')).contains(
      'words that come at once: changed'
    )
  })
})
