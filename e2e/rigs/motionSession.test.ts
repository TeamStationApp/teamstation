import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { filmed, type Session } from './motionSession'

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
    reduced: false,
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
