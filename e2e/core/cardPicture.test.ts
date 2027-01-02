import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  CARD_LIMIT_MS,
  cardArgs,
  cardScript,
  readCardPictures,
  splitPngs
} from './cardPicture'

const URL = 'rtsp://viewer:hunter2@card.example.test:8554/tv/main?token=abc'
/** Every part of the address that must not leave the module. */
const PARTS = [URL, 'card.example.test', 'viewer', 'hunter2', '8554', 'abc']

function picture(shade: number): Buffer {
  const png = new PNG({ width: 8, height: 4 })
  png.data.fill(shade)
  return PNG.sync.write(png)
}

interface FakeCard {
  spawnTool: typeof spawn
  starts: Array<{ file: string; args: string[] }>
  script: () => string
  kills: string[]
}

/** FFmpeg's stand-in: `act` plays it once the script has come in whole. */
function card(
  act: (child: {
    out: (bytes: Buffer) => void
    say: (text: string) => void
    close: (code: number | null) => void
    fail: (message: string) => void
    breakInput: () => void
  }) => void
): FakeCard {
  const starts: FakeCard['starts'] = []
  const kills: string[] = []
  let script = ''
  const spawnTool = ((file: string, args: string[]) => {
    starts.push({ file, args })
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr,
      kill: (signal: string) => {
        kills.push(signal)
        return true
      }
    })
    stdin.on('data', (chunk: Buffer) => {
      script += chunk.toString('utf8')
    })
    stdin.on('end', () => {
      act({
        out: bytes => stdout.write(bytes),
        say: text => stderr.write(text),
        // After what was written has been read.
        close: code => setImmediate(() => child.emit('close', code)),
        fail: message => child.emit('error', new Error(message)),
        breakInput: () => stdin.emit('error', new Error('write EPIPE'))
      })
    })
    return child
  }) as unknown as typeof spawn
  return { spawnTool, starts, script: () => script, kills }
}

async function refusal(work: Promise<unknown>): Promise<string> {
  const said = await work.then(
    () => 'no refusal',
    (error: unknown) => (error as Error).message
  )
  for (const part of PARTS) expect(said).not.contains(part)
  return said
}

describe("the capture card's pictures", function () {
  it('takes both pictures from one process, wherever the chunks break', async function () {
    const two = Buffer.concat([picture(10), picture(200)])
    for (const size of [1, 7, picture(10).length - 3, two.length]) {
      const fake = card(child => {
        for (let at = 0; at < two.length; at += size)
          child.out(two.subarray(at, at + size))
        child.close(0)
      })
      const [first, second] = await readCardPictures(URL, {
        spawnTool: fake.spawnTool,
        ffmpeg: '/tools/ffmpeg'
      })
      expect(Buffer.from(first).equals(picture(10)), `${size}`).equals(true)
      expect(Buffer.from(second).equals(picture(200))).equals(true)
      expect(fake.starts).length(1)
      expect(fake.starts[0]).deep.equals({
        file: '/tools/ffmpeg',
        args: cardArgs()
      })
      expect(fake.kills).deep.equals([])
    }
  })

  it('gives FFmpeg the address on its standard input and in no argument', async function () {
    const fake = card(child => {
      child.out(Buffer.concat([picture(1), picture(2)]))
      child.close(0)
    })
    await readCardPictures(URL, { spawnTool: fake.spawnTool })
    expect(fake.script()).equals(cardScript(URL))
    expect(fake.script().split('\n')).deep.equals([
      'ffconcat version 1.0',
      `file '${URL}'`,
      'option rtsp_transport tcp',
      'option timeout 10000000',
      'option probesize 1000000',
      'option analyzeduration 1000000',
      ''
    ])
    const { file, args } = fake.starts[0]
    // Outside the runner no FFmpeg is handed: the bare name.
    expect(file).equals(process.env.TS_E2E_FFMPEG ?? 'ffmpeg')
    for (const part of PARTS) expect(args.join(' ')).not.contains(part)
  })

  it('starts nothing for an address that is not one, and does not repeat it', async function () {
    for (const bad of [
      '',
      'https://card.example.test/tv',
      'rtsp://',
      `${URL}\noption x y`,
      `${URL}'`,
      `${URL} x`,
      `${URL}\\`,
      `${URL}"`,
      `${URL}\u0000`,
      ` ${URL}`
    ]) {
      const fake = card(() => undefined)
      expect(
        await refusal(readCardPictures(bad, { spawnTool: fake.spawnTool }))
      ).equals('its address is not an rtsp:// or rtsps:// address')
      expect(fake.starts).deep.equals([])
    }
  })

  it('names the cause of a refusal, never what FFmpeg said of the address', async function () {
    for (const [said, cause] of [
      [
        `Connection to tcp://card.example.test:8554?timeout=0 failed: Connection refused`,
        'the connection was refused'
      ],
      [`${URL}: Operation timed out`, 'the connection timed out'],
      [`${URL}: No route to host`, 'the host could not be reached'],
      [
        'Failed to resolve hostname card.example.test: nodename nor servname provided, or not known',
        'its name did not resolve'
      ],
      [
        `method DESCRIBE failed: 401 Unauthorized\n${URL}: Server returned 401 Unauthorized (authorization failed)`,
        'access was refused'
      ],
      [
        `method DESCRIBE failed: 404 Not Found\n${URL}`,
        'there is no such stream'
      ],
      [
        `${URL}: Invalid data found when processing input`,
        'the data was not video'
      ],
      [`something else of ${URL}`, 'FFmpeg ended with exit 1']
    ]) {
      const fake = card(child => {
        child.say(said)
        child.close(1)
      })
      expect(
        await refusal(readCardPictures(URL, { spawnTool: fake.spawnTool }))
      ).equals(cause)
    }
    // Ended by a signal, with nothing said.
    const gone = card(child => {
      child.close(null)
    })
    expect(
      await refusal(readCardPictures(URL, { spawnTool: gone.spawnTool }))
    ).equals('FFmpeg ended with exit null')
  })

  it('has no picture to give from an empty answer, one picture, half a one or no PNG', async function () {
    for (const [bytes, count] of [
      [Buffer.alloc(0), 0],
      [picture(1), 1],
      [Buffer.concat([picture(1), picture(2).subarray(0, 40)]), 1],
      [Buffer.from(`not a picture of ${URL}`), 0]
    ] as const) {
      const fake = card(child => {
        child.out(bytes)
        child.close(0)
      })
      expect(
        await refusal(readCardPictures(URL, { spawnTool: fake.spawnTool }))
      ).equals(`it gave ${count} of the 2 pictures`)
    }
    expect(splitPngs(Buffer.alloc(0))).deep.equals([])
  })

  it('says FFmpeg could not start, and survives one that ends before it has read the script', async function () {
    const none = card(child => {
      child.fail(`spawn ENOENT for ${URL}`)
    })
    expect(
      await refusal(readCardPictures(URL, { spawnTool: none.spawnTool }))
    ).equals('FFmpeg could not start')
    const early = card(child => {
      child.breakInput()
      child.say('Connection refused')
      child.close(1)
    })
    expect(
      await refusal(readCardPictures(URL, { spawnTool: early.spawnTool }))
    ).equals('the connection was refused')
  })

  it('kills FFmpeg at the time limit', async function () {
    expect(CARD_LIMIT_MS).equals(10_000)
    const silent = card(child => {
      child.say(URL)
      child.out(picture(1))
    })
    expect(
      await refusal(
        readCardPictures(URL, { spawnTool: silent.spawnTool, limitMs: 30 })
      )
    ).equals('it gave no two pictures within 0.03 s')
    expect(silent.kills).deep.equals(['SIGKILL'])
  })
})
