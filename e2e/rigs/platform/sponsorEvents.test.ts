import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import type { RunTool } from '../../core/video'
import { ROW, rowPictured, rowTapsStored } from './sponsorEvents'

describe('the sponsored row’s stored taps', function () {
  const setup = (rows: Array<Record<string, unknown>>): any => ({
    control: { sql: async () => ({ rows, rowCount: rows.length }) }
  })

  it('are waited for by their number, and missed by it', async function () {
    await rowTapsStored(setup([{ event_id: 'a' }]), 'row-1', 1, 10)
    let missed: unknown
    await rowTapsStored(setup([{ event_id: 'a' }]), 'row-1', 2, 10).catch(
      (error: unknown) => (missed = error)
    )
    expect(String(missed)).includes('row taps stored')
  })
})

describe('the sponsored row in a screenshot', function () {
  let dir: string
  beforeEach(function () {
    dir = mkdtempSync(join(tmpdir(), 'sponsor-events-'))
  })
  afterEach(function () {
    rmSync(dir, { recursive: true })
  })

  const ctx = { artifact: (name: string): string => join(dir, name) }
  const picture = Buffer.from('a picture')
  const reads =
    (stdout: string): RunTool =>
    () => ({ status: 0, stdout, stderr: '' })

  it('keeps the picture the row’s title is read off', function () {
    rowPictured(ctx, picture, 'row.png', reads(`Sponsored\n${ROW.title}\n`))
    expect(readFileSync(join(dir, 'row.png'), 'utf8')).equals('a picture')
  })

  it('says when the row is not in it, and when it cannot be read', function () {
    expect(() => {
      rowPictured(ctx, picture, 'row.png', reads('vs Dodgers'))
    }).to.throw(`no ${ROW.title} in row.png`)
    expect(() => {
      rowPictured(ctx, picture, 'row.png', () => ({
        status: 1,
        stdout: '',
        stderr: 'no file'
      }))
    }).to.throw('tesseract could not read the screen: no file')
  })
})
