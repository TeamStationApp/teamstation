import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  fixturePageScript,
  scriptedFile,
  servedPath
} from './fixturePageScript'

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text))

describe('the fixture page script', function () {
  it('serves the page, the bundle, its sounds, the fonts and the JSON', function () {
    const script = fixturePageScript({
      html: '<!doctype html><div id="root"></div>',
      outdir: '/build/fixture',
      outputs: [
        { path: '/build/fixture/app.js', contents: bytes('run()') },
        { path: '/build/fixture/crowd-ABC.m4a', contents: bytes('sound') }
      ],
      fonts: [
        { name: 'Inter-Bold.ttf', contents: bytes('font') },
        { name: 'Inter.LICENSE.txt', contents: bytes('licence') }
      ],
      json: { '/cases': [{ said: 'x', actions: [] }] }
    })
    expect(Object.keys(script)).deep.equals([
      '/',
      '/app.js',
      '/crowd-ABC.m4a',
      '/fonts/Inter-Bold.ttf',
      '/fonts/Inter.LICENSE.txt',
      '/cases'
    ])
    expect(script['/']).deep.equals({
      type: 'text/html; charset=utf-8',
      body: '<!doctype html><div id="root"></div>'
    })
    expect(script['/app.js']).deep.equals({
      type: 'text/javascript; charset=utf-8',
      body: 'run()'
    })
    expect(script['/crowd-ABC.m4a']).deep.equals({
      type: 'audio/mp4',
      body: Buffer.from('sound').toString('base64'),
      encoding: 'base64'
    })
    expect(script['/fonts/Inter-Bold.ttf'].type).equals('font/ttf')
    expect(
      Buffer.from(script['/fonts/Inter-Bold.ttf'].body, 'base64').toString()
    ).equals('font')
    expect(script['/fonts/Inter.LICENSE.txt'].encoding).equals('base64')
    expect(JSON.parse(script['/cases'].body)).deep.equals([
      { said: 'x', actions: [] }
    ])
    expect(script['/cases'].type).equals('application/json; charset=utf-8')
  })

  it('needs no JSON', function () {
    const script = fixturePageScript({
      html: 'x',
      outdir: '/out/',
      outputs: [{ path: '/out/app.js.map', contents: bytes('{}') }],
      fonts: []
    })
    expect(Object.keys(script)).deep.equals(['/', '/app.js.map'])
    expect(script['/app.js.map'].type).equals('application/json; charset=utf-8')
  })

  it('places an output by its path under the build directory', function () {
    expect(servedPath('/a/b', '/a/b/c/d.js')).equals('/c/d.js')
    expect(() => servedPath('/a/b', '/a/bc/d.js')).throws(
      'is not inside the build'
    )
  })

  it('refuses a file it has no type for', function () {
    expect(() => scriptedFile('x.exe', bytes('x'))).throws('no content type')
    expect(() => scriptedFile('README', bytes('x'))).throws('no content type')
  })

  it('refuses a path scripted twice, a font path and a relative JSON path', function () {
    const base = { html: 'x', outdir: '/o', outputs: [], fonts: [] }
    expect(() =>
      fixturePageScript({
        ...base,
        outputs: [{ path: '/o/cases', contents: bytes('x') }],
        json: { '/cases': 1 }
      })
    ).throws()
    expect(() =>
      fixturePageScript({
        ...base,
        outputs: [{ path: '/o/app.js', contents: bytes('x') }],
        json: { '/app.js': 1 }
      })
    ).throws('scripted twice')
    expect(() =>
      fixturePageScript({
        ...base,
        fonts: [{ name: 'a/b.ttf', contents: bytes('x') }]
      })
    ).throws('a font is named')
    expect(() => fixturePageScript({ ...base, json: { cases: 1 } })).throws(
      'a path starts with /'
    )
  })
})
