import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Emulation } from '../core/browserCdp'
import type { HarnessContext } from '../core/spec'
import { motionWeb, MOVES } from './app/motionPage.test'
import {
  filmed,
  motion,
  motionClean,
  openedThenLeft,
  type Session,
  session,
  sessionOf
} from './motionSession'
import type { MeshSession } from './umpires/web.test'

/** A session filming into a directory of its own, its recording kept or lost. */
function filming(lost: boolean): { s: Session; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'filmed-'))
  const s = {
    ctx: { artifact: (file: string) => join(dir, file) },
    web: {
      m: {
        startRecording: async () => undefined,
        stopRecording: async () => {
          if (lost) throw new Error('the browser went')
          return { data: 'recordings/film.mp4' }
        },
        artifact: async () => Buffer.from('movie')
      }
    },
    reports: []
  } as unknown as Session
  return { s, dir }
}

/** What filming `act` throws, or undefined. */
async function thrown(
  s: Session,
  act: () => Promise<void>
): Promise<string | undefined> {
  return await filmed(s, 'film.mp4', act).then(
    () => undefined,
    (error: unknown) => String(error)
  )
}

describe('motion sessions: a film', function () {
  const fails = async (): Promise<void> => {
    throw new Error('the card stayed')
  }

  it('keeps the film of a change, whether it passed or failed', async function () {
    for (const act of [async () => {}, fails]) {
      const { s, dir } = filming(false)
      expect(await thrown(s, act)).equals(
        act === fails ? 'Error: the card stayed' : undefined
      )
      expect(s.filming).equals(false)
      expect(readFileSync(join(dir, 'film.mp4'), 'utf8')).equals('movie')
      expect(existsSync(join(dir, 'film.mp4.log'))).equals(false)
    }
  })

  it('fails without its film, but never hides why the change failed', async function () {
    const passed = filming(true)
    expect(await thrown(passed.s, async () => {})).equals(
      'Error: the browser went'
    )
    const failed = filming(true)
    expect(await thrown(failed.s, fails)).equals('Error: the card stayed')
    expect(readFileSync(join(failed.dir, 'film.mp4.log'), 'utf8')).equals(
      'No recording: Error: the browser went\n'
    )
  })
})

/** A session of `web`, its artifacts in a directory of their own. */
function sessionIn(web: MeshSession): Session {
  const dir = mkdtempSync(join(tmpdir(), 'motion-session-'))
  const ctx = {
    artifact: (file: string) => join(dir, file)
  } as unknown as HarnessContext
  return sessionOf(ctx, web)
}

describe('motion sessions: a Mason browser', function () {
  this.timeout(20000)
  const act = async (): Promise<void> => undefined

  it('passes on the touches and the script asked for, and nothing else', async function () {
    const asked: Array<Emulation | undefined> = []
    const steps: string[] = []
    const web = motionWeb([])
    web.m.openLink = async ({ link }: { link: string }) => {
      steps.push(link)
    }
    const ctx = {
      stack: { origin: 'https://stack.example.test' },
      browser: async (_size: unknown, emulation?: Emulation) => {
        asked.push(emulation)
        return web
      },
      signIn: async (role: string) => {
        steps.push(role)
      }
    } as unknown as HarnessContext
    const size = { width: 390, height: 844 }
    const s = await session(ctx, 'admin', size)
    await session(ctx, 'admin', size, true, 'window.x = 1')
    expect(asked).deep.equals([{}, { touch: size, beforeLoad: 'window.x = 1' }])
    expect(steps.slice(0, 2)).deep.equals([
      'https://stack.example.test',
      'admin'
    ])
    expect(s).deep.equals({ ctx, web, reports: [] })
  })

  it('is clean only when each change was seen and none was flagged', async function () {
    const judge = async (move: number[]): Promise<string | undefined> => {
      const s = sessionIn(motionWeb([move]))
      await motion(s, 'the card', act)
      expect(s.reports.map(({ label }) => label)).deep.equals(['the card'])
      expect(existsSync(s.reports[0].strip!)).equals(true)
      try {
        motionClean(s)
      } catch (error) {
        return String(error)
      }
      return undefined
    }
    const [eased, snapped, still] = await Promise.all(
      [MOVES.eased, MOVES.snapped, MOVES.still].map(judge)
    )
    expect(eased).equals(undefined)
    expect(snapped).includes('motion flags')
    expect(still).includes('motion checks that saw no change')
  })

  it('leaves the cell its check opened, and fails when that one closed', async function () {
    const leaving = async (
      focused: string
    ): Promise<{ left: boolean; error?: string }> => {
      const web = motionWeb([MOVES.eased, MOVES.eased], {
        html: '<input id="cell"><button id="other"></button>',
        inNode: true
      })
      const s = sessionIn(web)
      let left = false
      const error = await openedThenLeft(
        s,
        'note',
        async () => {
          web.dom.window.document.getElementById(focused)!.focus()
        },
        async () => {
          left = true
        }
      ).then(
        () => undefined,
        (caught: unknown) => String(caught)
      )
      expect(s.reports.map(({ label }) => label)).deep.equals(
        left ? ['note, cell opened', 'note'] : ['note, cell opened']
      )
      return { left, error }
    }
    const open = await leaving('cell')
    const closed = await leaving('other')
    expect(open).deep.equals({ left: true, error: undefined })
    expect(closed.left).equals(false)
    expect(closed.error).includes('note: the cell still open')
  })
})
