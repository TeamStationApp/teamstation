import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Node } from './app/keyboardDock'
import { labelOf } from './coach/coachApp'
import {
  buttonPoint,
  pictureShowing,
  recordingShowing,
  savingPictures,
  signOutAfterLaunch
} from './scoringMobile'

/** The iPad's deck after a peer's Ball, as its accessibility tree lists it. */
function deck(ballEnabled = true): Node {
  const tree: Node = {
    type: 'Other',
    id: 'scoring-deck',
    bounds: { x: 8, y: 586, width: 458, height: 121 },
    children: [
      {
        type: 'Button',
        id: 'Undo Ball',
        text: 'Undo Ball',
        bounds: { x: 102, y: 586, width: 271, height: 57 },
        children: [
          {
            type: 'StaticText',
            id: 'scoring-control-label',
            text: 'Ball',
            bounds: { x: 154, y: 599, width: 30, height: 16 }
          }
        ]
      },
      {
        type: 'Button',
        id: 'Ball',
        text: 'Ball',
        bounds: { x: 8, y: 650, width: 87, height: 57 },
        ...(ballEnabled ? {} : { enabled: false }),
        children: [
          {
            type: 'StaticText',
            id: 'scoring-control-label',
            text: 'BALL',
            bounds: { x: 9, y: 674, width: 85, height: 13 }
          }
        ]
      }
    ]
  }
  return tree
}

describe('tapping a pitch on the mobile scoring rig', function () {
  it("taps the Ball button, never Undo's row repeating the peer's Ball", function () {
    const tree = deck()
    // A text match finds Undo's own words first.
    const flat = (node: Node): Node[] => [
      node,
      ...(node.children ?? []).flatMap(flat)
    ]
    expect(
      flat(tree)
        .filter(node => labelOf(node) === 'Ball')
        .map(node => node.type)
    ).deep.equals(['StaticText', 'Button'])
    expect(buttonPoint(tree, 'Ball')).equals('52,679')
  })

  it('waits while the Ball button is disabled', function () {
    expect(buttonPoint(deck(false), 'Ball')).equals(undefined)
  })
})

describe('signing out a relaunched app on the mobile scoring rig', function () {
  const noMenu = new Error(
    'assertVisible: text="Notifications": Element not visible: text=\'Notifications\''
  )
  const device = null as unknown as Parameters<typeof signOutAfterLaunch>[0]

  it('signs out again when the first tap on the account opened no menu', async function () {
    let calls = 0
    await signOutAfterLaunch(
      device,
      async () => {
        calls++
        if (calls === 1) throw noMenu
      },
      0
    )
    expect(calls).equals(2)
  })

  it('gives up after the second try, and never retries another failure', async function () {
    let calls = 0
    const failing = async (): Promise<void> => {
      calls++
      throw noMenu
    }
    await signOutAfterLaunch(device, failing, 0).then(
      () => expect.fail('signed out'),
      (error: unknown) => expect(error).equals(noMenu)
    )
    expect(calls).equals(2)
    calls = 0
    const other = new Error('no Sign out on the account page')
    await signOutAfterLaunch(
      device,
      async () => {
        calls++
        throw other
      },
      0
    ).then(
      () => expect.fail('signed out'),
      (error: unknown) => expect(error).equals(other)
    )
    expect(calls).equals(1)
  })
})

describe('picturing the short-lived Saving notice', function () {
  it('keeps taking pictures until stopped, the latest few kept', async function () {
    let n = 0
    const pictures = savingPictures(
      {
        screenshot: async () => {
          await new Promise(resolve => setTimeout(resolve, 1))
          n++
          if (n === 2) throw new Error('relaunching')
          return Buffer.from(String(n))
        }
      },
      3
    )
    await new Promise(resolve => setTimeout(resolve, 400))
    const taken = await pictures.stop()
    expect(taken.length).equals(3)
    expect(taken.map(String)).not.includes('2')
    expect(Number(String(taken[2]))).equals(n)
  })

  it('keeps the first picture that shows the notice, and no others', function () {
    const dir = mkdtempSync(join(tmpdir(), 'saving-'))
    const file = join(dir, 'side-saving.png')
    const said: Record<string, string[]> = {
      offline: ['Offline. Edits will send when you’re back online.'],
      saving: ['Saving…']
    }
    pictureShowing(
      ['offline', 'saving', 'saving'].map(text => Buffer.from(text)),
      file,
      /^Saving(?:…|\.{1,3})?$/i,
      'saving',
      paths =>
        paths.map(path => ({
          file: path,
          lines: said[readFileSync(path, 'utf8')]
        }))
    )
    expect(readFileSync(file, 'utf8')).equals('saving')
    expect(readdirSync(dir)).deep.equals(['side-saving.png'])
  })

  it('keeps the first recorded frame that shows the notice', function () {
    const dir = mkdtempSync(join(tmpdir(), 'saving-'))
    const file = join(dir, 'side-saving.png')
    const said = [
      'Offline. Edits will send when you’re back online.',
      'Saving…',
      'Saving…'
    ]
    recordingShowing(
      join(dir, 'side-saving.mp4'),
      file,
      join(dir, 'scratch'),
      /^Saving(?:…|\.{1,3})?$/i,
      'saving',
      (_video, frames) =>
        said.map((line, n) => {
          const path = join(frames, `${n}.png`)
          writeFileSync(path, String(n))
          return { file: path, atSec: n / 4, lines: [line] }
        })
    )
    expect(readFileSync(file, 'utf8')).equals('1')
    expect(readdirSync(join(dir, 'scratch'))).deep.equals([])
  })

  it('fails naming the frames read when none shows the notice', function () {
    const dir = mkdtempSync(join(tmpdir(), 'saving-'))
    expect(() => {
      recordingShowing(
        join(dir, 'side-saving.mp4'),
        join(dir, 'side-saving.png'),
        join(dir, 'scratch'),
        /^Saving$/,
        'side-saving visible notice',
        () => [{ file: join(dir, 'none.png'), atSec: 0, lines: ['Offline'] }]
      )
    }).to.throw('side-saving visible notice (1 frames of side-saving.mp4)')
    expect(readdirSync(dir)).deep.equals(['scratch'])
  })

  it('fails with the last picture kept when none shows the notice', function () {
    const dir = mkdtempSync(join(tmpdir(), 'saving-'))
    const file = join(dir, 'side-saving.png')
    expect(() => {
      pictureShowing(
        [Buffer.from('a'), Buffer.from('b')],
        file,
        /^Saving$/,
        'side-saving visible notice',
        paths => paths.map(path => ({ file: path, lines: ['Offline'] }))
      )
    }).to.throw('side-saving visible notice (2 pictures)')
    expect(readFileSync(file, 'utf8')).equals('b')
    expect(existsSync(join(dir, 'side-saving-0.png'))).equals(false)
  })
})
