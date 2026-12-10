import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  checkTools,
  DIGITS_FIXTURE,
  ffprobeSource,
  onPath,
  runTool,
  startsHere,
  TESSERACT_SHIM,
  toolPaths
} from './tools.mjs'
import {
  ENGLISH,
  main,
  parseTesseractArgs,
  readImage
} from './tools/tesseract.mjs'

describe('the tools (U22)', () => {
  let dir
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-tools-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("answers the package binaries and the shim, by path, from the runner's own node_modules", () => {
    // ffprobe-static's binary, as this machine's probe found it to start.
    const paths = toolPaths({ probe: () => true })
    assert.match(
      paths.ffmpeg,
      new RegExp(`node_modules\\${sep}ffmpeg-static\\${sep}ffmpeg$`)
    )
    assert.match(
      paths.ffprobe,
      new RegExp(`node_modules\\${sep}ffprobe-static\\${sep}bin\\${sep}`)
    )
    assert.equal(ffprobeSource(paths.ffprobe), 'ffprobe-static')
    assert.equal(paths.tesseract, TESSERACT_SHIM)
    for (const path of Object.values(paths))
      assert.notEqual(statSync(path).mode & 0o111, 0, `${path} is executable`)
    // A package that names no binary for this platform is a HarnessFault naming it.
    assert.throws(
      () =>
        toolPaths({
          require: name => (name === 'ffmpeg-static' ? null : { path: '/p' })
        }),
      /^HarnessFault: ffmpeg-static names no ffmpeg for this platform: run npm run e2e\.install$/
    )
    assert.equal(
      fileURLToPath(
        new URL('./node_modules/ffmpeg-static/ffmpeg', import.meta.url)
      ),
      paths.ffmpeg
    )
  })

  it('blocks naming npm run e2e.install when the ffmpeg binary was never fetched, and asks nothing more of ffmpeg', () => {
    const ran = []
    const run = (file, args) => {
      ran.push(file)
      return file.endsWith('ffprobe')
        ? { status: 0, stdout: 'ffprobe version 7\n', stderr: '' }
        : { status: 0, stdout: '42\n', stderr: '' }
    }
    const paths = {
      ffmpeg: '/r/node_modules/ffmpeg-static/ffmpeg',
      ffprobe: '/r/ffprobe',
      tesseract: '/r/tesseract.mjs'
    }
    assert.throws(
      () => checkTools({ paths, platform: 'darwin', run, exists: () => false }),
      error =>
        error.message ===
          'tool check failed: ffmpeg has no binary: /r/node_modules/ffmpeg-static/ffmpeg is missing: run npm run e2e.install' &&
        error.lines[0] ===
          'failed  ffmpeg binary (/r/node_modules/ffmpeg-static/ffmpeg is missing: run npm run e2e.install)'
    )
    assert.deepEqual(ran, ['/r/ffprobe', '/r/tesseract.mjs'])
  })

  it("takes PATH's ffprobe, by its absolute path, when ffprobe-static's does not start here, and is red with neither", () => {
    const bin = join(dir, 'bin')
    const other = join(dir, 'other')
    const ffprobe = join(bin, 'ffprobe')
    mkdirSync(bin)
    mkdirSync(other)
    // In `other`, an ffprobe that is no executable: passed over.
    writeFileSync(join(other, 'ffprobe'), 'not executable')
    writeFileSync(ffprobe, '#!/bin/sh\necho ffprobe version 9\n')
    chmodSync(ffprobe, 0o755)
    const env = { PATH: ['relative/bin', other, bin].join(':') }
    assert.equal(onPath('ffprobe', env), ffprobe)
    assert.equal(onPath('ffprobe', { PATH: other }), undefined)
    assert.equal(onPath('ffprobe', {}), undefined)
    const pinned = toolPaths({ probe: () => true }).ffprobe
    // The pinned one does not start (an x86_64 build on a Mac without Rosetta): PATH's, which does.
    const asked = []
    const fromPath = toolPaths({
      env,
      probe: file => {
        asked.push(file)
        return file === ffprobe
      }
    })
    assert.equal(fromPath.ffprobe, ffprobe)
    assert.equal(ffprobeSource(fromPath.ffprobe), 'PATH')
    assert.deepEqual(asked, [pinned, ffprobe])
    // Neither: red, naming both.
    assert.throws(
      () => toolPaths({ env, probe: () => false }),
      error =>
        error.name === 'HarnessFault' &&
        error.message.startsWith(
          `no ffprobe starts on this machine: ffprobe-static's ${pinned} does not (`
        ) &&
        error.message.endsWith(
          `and PATH's ${ffprobe} does not either; put an ffprobe on PATH (brew install ffmpeg)`
        )
    )
    assert.throws(
      () =>
        toolPaths({
          env: {},
          probe: () => false,
          require: name => (name === 'ffmpeg-static' ? '/f' : {})
        }),
      /^HarnessFault: no ffprobe starts on this machine: ffprobe-static names none for this platform, and PATH holds no ffprobe;/
    )
    // The probe runs -version once per path.
    const runs = []
    const run = file => {
      runs.push(file)
      return { status: file === ffprobe ? 0 : null, stdout: '', stderr: '' }
    }
    assert.equal(startsHere(ffprobe, { run }), true)
    assert.equal(startsHere(ffprobe, { run }), true)
    assert.equal(startsHere(join(other, 'ffprobe'), { run }), false)
    assert.deepEqual(runs, [ffprobe, join(other, 'ffprobe')])
  })

  // The tools run on the Mac that drives a run; the Linux ffmpeg-static build has no drawtext.
  it(
    'passes whole on the tools this machine resolves: ffmpeg drawtext (and h264_videotoolbox on macOS), an ffprobe that answers -version, and the tesseract shim reading 42',
    {
      skip:
        process.platform === 'darwin'
          ? false
          : 'macOS only: the pinned Linux ffmpeg has no drawtext'
    },
    () => {
      const lines = checkTools()
      assert.equal(
        lines.length,
        process.platform === 'darwin' ? 4 : 3,
        lines.join('\n')
      )
      assert.ok(
        lines.some(line => /^ok\s+ffmpeg drawtext/.test(line)),
        lines.join('\n')
      )
      if (process.platform === 'darwin')
        assert.ok(
          lines.some(line => /^ok\s+ffmpeg h264_videotoolbox/.test(line)),
          lines.join('\n')
        )
      assert.ok(
        lines.some(line =>
          /^ok\s+ffprobe -version \(.*, from (ffprobe-static|PATH): ffprobe version/.test(
            line
          )
        ),
        lines.join('\n')
      )
      assert.ok(
        lines.some(line =>
          /^ok\s+tesseract a reading of 42 .* read "42"/.test(line)
        ),
        lines.join('\n')
      )
    }
  )

  it('fails naming the capability on a fake ffmpeg without drawtext or VideoToolbox, a tool that cannot start, and a misread', () => {
    const fake = join(dir, 'ffmpeg')
    writeFileSync(
      fake,
      '#!/bin/sh\necho " ... scale             V->V       Scale the input video size."\n'
    )
    chmodSync(fake, 0o755)
    const paths = { ...toolPaths(), ffmpeg: fake }
    assert.throws(
      () =>
        checkTools({
          paths,
          platform: 'darwin',
          run: (file, args) =>
            file === paths.ffprobe
              ? { status: 0, stdout: 'ffprobe version 6\n', stderr: '' }
              : file === paths.tesseract
                ? { status: 0, stdout: '42\n', stderr: '' }
                : runTool(file, args)
        }),
      error => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /ffmpeg has no drawtext/)
        assert.match(error.message, /ffmpeg has no h264_videotoolbox/)
        assert.doesNotMatch(error.message, /ffprobe|tesseract/)
        assert.ok(
          error.lines.some(line => /^failed\s+ffmpeg drawtext/.test(line))
        )
        return true
      }
    )
    // Off macOS, VideoToolbox is not asked for.
    const asked = []
    const answers = {
      '-filters': ' T.C drawtext   V->V  Draw text.\n',
      '-version': 'ffprobe version 6\n'
    }
    const run = (file, args) => {
      asked.push(args.at(-1))
      return file === paths.tesseract
        ? { status: 0, stdout: '42', stderr: '' }
        : { status: 0, stdout: answers[args.at(-1)] ?? '', stderr: '' }
    }
    assert.equal(checkTools({ paths, platform: 'linux', run }).length, 3)
    assert.ok(!asked.includes('-encoders'))
    // A tool that cannot start, and a shim that reads something else.
    assert.throws(
      () =>
        checkTools({
          paths: { ...paths, ffprobe: join(dir, 'missing') },
          platform: 'linux',
          run: (file, args) =>
            file === paths.tesseract
              ? { status: 0, stdout: '4Z', stderr: '' }
              : file.endsWith('missing')
                ? runTool(file, args)
                : run(file, args)
        }),
      error => {
        assert.match(
          error.message,
          /ffprobe has no -version: .*missing: spawnSync .*ENOENT/
        )
        assert.match(
          error.message,
          /tesseract has no a reading of 42: .* read "4Z"/
        )
        return true
      }
    )
    assert.throws(
      () =>
        checkTools({
          paths,
          platform: 'linux',
          run: (file, args) =>
            file === paths.tesseract
              ? { status: 1, stdout: '', stderr: 'tesseract could not read it' }
              : file === paths.ffmpeg
                ? { status: 1, stdout: '', stderr: 'boom\n' }
                : run(file, args)
        }),
      /ffmpeg has no drawtext: boom; tesseract has no a reading of 42: tesseract could not read it/
    )
    assert.throws(
      () =>
        checkTools({
          paths,
          platform: 'darwin',
          run: (file, args) =>
            args.at(-1) === '-encoders'
              ? { status: 1, stdout: '', stderr: 'no encoders' }
              : file === paths.ffprobe
                ? { status: 2, stdout: '', stderr: '' }
                : run(file, args)
        }),
      /h264_videotoolbox: no encoders; ffprobe has no -version: .*exit 2/
    )
  })
})

describe('the tesseract shim (U23)', () => {
  it("reads tesseract's command line: <image> stdout, --psm, the whitelist, and nothing else", () => {
    assert.deepEqual(
      parseTesseractArgs([
        'a.png',
        'stdout',
        '--psm',
        '7',
        '-c',
        'tessedit_char_whitelist=0123456789'
      ]),
      { image: 'a.png', psm: '7', whitelist: '0123456789' }
    )
    assert.deepEqual(parseTesseractArgs(['a.png', 'stdout']), {
      image: 'a.png'
    })
    assert.throws(
      () => parseTesseractArgs(['a.png']),
      /^Error: usage: tesseract <image> stdout/
    )
    assert.throws(
      () => parseTesseractArgs(['a.png', 'out']),
      /writes only to stdout, not out/
    )
    assert.throws(
      () => parseTesseractArgs(['a.png', 'stdout', '--psm', 'x']),
      /takes --psm <n> and -c tessedit_char_whitelist=<chars>, not --psm x/
    )
    assert.throws(
      () => parseTesseractArgs(['a.png', 'stdout', '-l']),
      /not -l$/
    )
  })

  it("reads 42 from the fixture as a process, with --psm 7 and the digit whitelist, offline: the data is the package's", () => {
    // The English data is on disk in the runner's node_modules, never a CDN.
    assert.match(
      ENGLISH.langPath,
      new RegExp(`node_modules\\${sep}@tesseract\\.js-data\\${sep}eng\\${sep}`)
    )
    const home = mkdtempSync(join(tmpdir(), 'e2e-shim-'))
    try {
      // Every network connection the process (and its workers) would open throws.
      const offline = join(home, 'offline.mjs')
      writeFileSync(
        offline,
        "import net from 'node:net'\nnet.Socket.prototype.connect = function () { throw new Error('no network for the tesseract shim') }\nglobalThis.fetch = async () => { throw new Error('no network for the tesseract shim') }\n"
      )
      const ran = spawnSync(
        process.execPath,
        [
          '--import',
          offline,
          TESSERACT_SHIM,
          DIGITS_FIXTURE,
          'stdout',
          '--psm',
          '7',
          '-c',
          'tessedit_char_whitelist=0123456789'
        ],
        { encoding: 'utf8', env: { ...process.env, HOME: home } }
      )
      assert.equal(ran.status, 0, ran.stderr)
      assert.equal(ran.stdout.trim(), '42')
      // Its cache is the runner's state directory.
      assert.ok(
        statSync(
          join(home, '.config', 'teamstation-e2e', 'tesseract')
        ).isDirectory()
      )
      // The executable itself, as video.ts runs it.
      const direct = spawnSync(
        TESSERACT_SHIM,
        [DIGITS_FIXTURE, 'stdout', '--psm', '7'],
        { encoding: 'utf8', env: { ...process.env, HOME: home } }
      )
      assert.equal(direct.stdout.trim(), '42', direct.stderr)
      // An unreadable image: a non-zero exit, with a message.
      const bad = spawnSync(TESSERACT_SHIM, [offline, 'stdout'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: home }
      })
      assert.equal(bad.status, 1)
      assert.match(bad.stderr, /^tesseract could not read .*offline\.mjs: /m)
      const usage = spawnSync(TESSERACT_SHIM, [DIGITS_FIXTURE, 'out.txt'], {
        encoding: 'utf8'
      })
      assert.equal(usage.status, 2)
      assert.match(usage.stderr, /writes only to stdout/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('sets the page mode and the whitelist on the worker, and ends it whatever happened', async () => {
    const calls = []
    const createWorker = async (lang, oem, options) => {
      calls.push([
        'create',
        lang,
        oem,
        options.langPath === ENGLISH.langPath,
        options.cachePath
      ])
      return {
        setParameters: async parameters => calls.push(['set', parameters]),
        recognize: async image =>
          image === 'broken.png'
            ? Promise.reject(new Error('unreadable'))
            : { data: { text: '7\n' } },
        terminate: async () => calls.push(['terminate'])
      }
    }
    const home = mkdtempSync(join(tmpdir(), 'e2e-shim-'))
    try {
      const image = join(home, 'x.png')
      writeFileSync(image, '')
      assert.equal(
        await readImage(
          { image, psm: '7', whitelist: '0123456789' },
          { cachePath: join(home, 'cache'), createWorker }
        ),
        '7\n'
      )
      assert.deepEqual(calls, [
        ['create', 'eng', 1, true, join(home, 'cache')],
        [
          'set',
          { tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789' }
        ],
        ['terminate']
      ])
      calls.length = 0
      await readImage(
        { image },
        { cachePath: join(home, 'cache'), createWorker }
      )
      assert.deepEqual(
        calls.map(call => call[0]),
        ['create', 'terminate']
      )
      await assert.rejects(
        readImage(
          { image: join(home, 'none.png') },
          { cachePath: join(home, 'cache'), createWorker }
        ),
        /no image at/
      )
      // main: the text to stdout; a usage error 2; a failed read 1, with the message.
      const out = []
      const err = []
      const io = {
        env: { HOME: home },
        write: text => out.push(text),
        fail: text => err.push(text)
      }
      assert.equal(
        await main([image, 'stdout'], { ...io, read: async () => '42\n' }),
        0
      )
      assert.deepEqual(out, ['42\n'])
      assert.equal(await main([image], io), 2)
      assert.equal(
        await main([image, 'stdout'], {
          ...io,
          // A rejection that is not an Error.
          read: async () => Promise.reject(String('plain'))
        }),
        1
      )
      assert.match(err.at(-1), /could not read .*x\.png: plain/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
