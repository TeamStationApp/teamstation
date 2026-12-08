import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { toolPath } from './tools'
import { frameTimes, ocrBox, screenshotText } from './video'

const HANDED = {
  TS_E2E_FFMPEG: '/runner/ffmpeg',
  TS_E2E_FFPROBE: '/runner/ffprobe',
  TS_E2E_TESSERACT: '/runner/tesseract'
}

describe('the tools the runner hands over', function () {
  it('answers TS_E2E_FFMPEG, TS_E2E_FFPROBE and TS_E2E_TESSERACT, else the bare name', function () {
    expect(toolPath('ffmpeg', HANDED)).equals('/runner/ffmpeg')
    expect(toolPath('ffprobe', HANDED)).equals('/runner/ffprobe')
    expect(toolPath('tesseract', HANDED)).equals('/runner/tesseract')
    expect(toolPath('ffmpeg', {})).equals('ffmpeg')
    expect(toolPath('ffmpeg', { TS_E2E_FFMPEG: '' })).equals('ffmpeg')
    // TS_FFMPEG keeps its own meaning, the pinned FFmpeg: it is not read here.
    expect(
      toolPath('ffmpeg', {
        TS_FFMPEG: '/pinned/ffmpeg',
        TS_FFPROBE: '/pinned/ffprobe',
        TS_TESSERACT: '/pinned/tesseract'
      })
    ).equals('ffmpeg')
    expect(toolPath('tesseract', { TS_TESSERACT: '/pinned/t' })).equals(
      'tesseract'
    )
  })

  it('is what video.ts runs', function () {
    const before = { ...process.env }
    Object.assign(process.env, HANDED)
    const ran: string[] = []
    try {
      frameTimes('/x.mp4', file => {
        ran.push(file)
        return { status: 0, stdout: '0.1\n', stderr: '' }
      })
      ocrBox('/x.png', { x: 0, y: 0, w: 1, h: 1 }, '/s.png', 'digits', file => {
        ran.push(file)
        return { status: 0, stdout: '42', stderr: '' }
      })
      screenshotText(['/a.png'], file => {
        ran.push(file)
        return { status: 0, stdout: '', stderr: '' }
      })
    } finally {
      for (const name of Object.keys(HANDED)) {
        if (before[name] == null) Reflect.deleteProperty(process.env, name)
        else process.env[name] = before[name]
      }
    }
    expect(ran).deep.equals([
      '/runner/ffprobe',
      '/runner/ffmpeg',
      '/runner/tesseract',
      'swift'
    ])
  })

  it('is the only module under e2e/core that reads the new names', function () {
    const readers = readdirSync(__dirname)
      .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter(file =>
        /TS_E2E_(FFMPEG|FFPROBE|TESSERACT)/.test(
          readFileSync(join(__dirname, file), 'utf8')
        )
      )
    expect(readers).deep.equals(['tools.ts'])
  })
})
