import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import { clipArgs, generatedMediaActions, stillArgs } from './generatedMedia'
import { PagesStandIn } from './pages'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

describe('the stack’s generated media', function () {
  const scratch = mkdtempSync(join(tmpdir(), 'generated-media-test-'))
  after(function () {
    rmSync(scratch, { recursive: true, force: true })
  })

  const made = (): {
    ran: string[][]
    served: Array<[string, string, string]>
    actions: ReturnType<typeof generatedMediaActions>
  } => {
    const ran: string[][] = []
    const served: Array<[string, string, string]> = []
    const pages = new PagesStandIn()
    const serveFile = pages.serveFile.bind(pages)
    pages.serveFile = (path, file, type) => {
      served.push([path, file, type])
      serveFile(path, file, type)
    }
    const actions = generatedMediaActions({
      scratch,
      pages,
      ffmpeg: () => '/srv/ffmpeg',
      run: async (file, args) => {
        ran.push([file, ...args])
        writeFileSync(args[args.length - 1], 'made')
        return { stdout: '' }
      }
    })
    return { ran, served, actions }
  }

  it('makes a still of a lavfi source at its size and serves it', async function () {
    const { ran, served, actions } = made()
    const answer = await actions.still({
      width: 128,
      height: 128,
      source: 'color=c=orange',
      path: '/sponsor-media-1/row-logo.png'
    })
    expect(answer).deep.equals({
      path: '/sponsor-media-1/row-logo.png',
      bytes: 4
    })
    expect(ran[0][0]).equals('/srv/ffmpeg')
    expect(ran[0]).include('color=c=orange:size=128x128')
    expect(served[0][0]).equals('/sponsor-media-1/row-logo.png')
    expect(served[0][2]).equals('image/png')
    expect(readFileSync(served[0][1], 'utf8')).equals('made')
  })

  it('makes an H.264 clip of the pattern, with a tone unless told not to', async function () {
    const { ran, served, actions } = made()
    await actions.clip({
      width: 1920,
      height: 1080,
      fps: 61,
      seconds: 4,
      path: '/a/sample-61fps.mp4'
    })
    const text = ran[0].join(' ')
    expect(text).match(/testsrc2=size=1920x1080:rate=61:duration=4/)
    expect(text).match(/sine=frequency=440/)
    expect(text).match(/-c:v libx264 -preset ultrafast -threads 2/)
    expect(text).match(/-g 122 /)
    expect(text).match(/-maxrate 6M -bufsize 12M/)
    expect(served[0][2]).equals('video/mp4')
    await actions.clip({
      width: 640,
      height: 360,
      fps: 1,
      seconds: 121,
      path: '/a/b.mp4',
      sound: false
    })
    expect(ran[1].join(' ')).match(/-an -movflags \+faststart/)
    expect(ran[1].join(' ')).not.match(/sine/)
  })

  it('writes a file of exactly so many bytes', async function () {
    const { served, actions } = made()
    const answer = await actions.blob({
      bytes: 130_000,
      path: '/a/sample-130mb.mp4'
    })
    expect(answer).deep.equals({ path: '/a/sample-130mb.mp4', bytes: 130_000 })
    expect(statSync(served[0][1]).size).equals(130_000)
  })

  it('refuses what it would not make', async function () {
    const { actions } = made()
    const refused = async (
      action: 'still' | 'clip' | 'blob',
      body: Record<string, unknown>
    ): Promise<string> =>
      await actions[action](body).then(() => 'made', messageOf)
    const still = { width: 10, height: 10, source: 'testsrc2', path: '/a.png' }
    expect(
      await refused('still', { ...still, source: 'movie=/etc/passwd' })
    ).match(/source is a lavfi source/)
    expect(await refused('still', { ...still, width: 0 })).match(
      /width is a whole number, 1 to 4096/
    )
    expect(await refused('still', { ...still, path: 'a.png' })).match(
      /path is a path/
    )
    const clip = {
      width: 640,
      height: 360,
      fps: 30,
      seconds: 2,
      path: '/c.mp4'
    }
    expect(await refused('clip', { ...clip, width: 641 })).match(/even/)
    expect(await refused('clip', { ...clip, seconds: 601 })).match(
      /seconds is a whole number, 1 to 600/
    )
    expect(await refused('clip', { ...clip, sound: 'no' })).match(
      /sound is true or false/
    )
    expect(await refused('blob', { bytes: -1, path: '/b' })).match(
      /bytes is a whole number/
    )
  })

  it('builds FFmpeg’s arguments', function () {
    expect(stillArgs('testsrc2', 1920, 224, 'out.png')).deep.equals([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1920x224',
      '-frames:v',
      '1',
      '-update',
      '1',
      'out.png'
    ])
    expect(
      clipArgs({
        width: 2,
        height: 2,
        fps: 1,
        seconds: 1,
        sound: true,
        out: 'o.mp4'
      }).at(-1)
    ).equals('o.mp4')
  })
})
