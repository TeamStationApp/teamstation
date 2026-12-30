import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { scoringSurface } from '../../../src/app/theme/scoringSurface'
import {
  apart,
  contrast,
  drawnOver,
  hexOf,
  type Rgb,
  rgbOf,
  type SwitchBox,
  switchColours
} from './switchPixels'

const ROOT = join(__dirname, '../../..')
const RES = join(ROOT, 'android/app/src/main/res')
const read = (...path: string[]): string => readFileSync(join(...path), 'utf8')

const WHITE: Rgb = [255, 255, 255]
const KNOB: Rgb = [236, 236, 236]
const BOX: SwitchBox = { x: 30, y: 10, width: 70, height: 40 }

/**
 * A switch of `BOX` on a screen 120 units wide, at `scale` pixels a unit: a
 * track 48 units long, 11 in from the left, and a knob 29 long at one end.
 */
function shot(card: Rgb, track: Rgb, on: boolean, scale = 2): Uint8Array {
  const image = new PNG({ width: 120 * scale, height: 60 * scale })
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const across = x / scale - BOX.x
      const start = on ? 30 : 6
      const inside = Math.abs(y / scale - 30) < 8
      const colour =
        inside && across >= start && across < start + 29
          ? KNOB
          : inside && across >= 11 && across < 53
            ? track
            : card
      const at = (y * image.width + x) * 4
      colour.forEach((channel, i) => {
        image.data[at + i] = channel
      })
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}

describe('an Android switch’s colours in a screenshot', function () {
  it('sees a grey track beside the knob, off and on, at one pixel a unit and at three', function () {
    const track: Rgb = [178, 178, 178]
    for (const scale of [1, 3])
      for (const on of [false, true]) {
        const seen = switchColours(shot(WHITE, track, on, scale), 120, BOX, on)
        expect(seen.card).deep.equals(WHITE)
        expect(seen.knob).deep.equals(KNOB)
        expect(seen.track).deep.equals(track)
        expect(contrast(seen.track, seen.card)).above(2)
        expect(seen.knobAt).closeTo(on ? 0.63 : 0.29, 0.02)
      }
  })

  it('does not see a white track on a white card', function () {
    for (const track of [WHITE, [254, 254, 254] as Rgb]) {
      const seen = switchColours(shot(WHITE, track, false), 120, BOX, false)
      expect(seen.knob).deep.equals(KNOB)
      expect(contrast(seen.track, seen.card)).below(1.05)
    }
  })

  it('refuses a box with no knob, one off the picture, and a knob at the other end', function () {
    expect(() =>
      switchColours(shot(WHITE, WHITE, false), 120, { ...BOX, y: -8 }, false)
    ).throws('No knob')
    expect(() =>
      switchColours(shot(WHITE, WHITE, false), 120, { ...BOX, x: 60 }, false)
    ).throws('off the picture')
    expect(() =>
      switchColours(
        shot(WHITE, WHITE, false),
        120,
        { ...BOX, x: 35, width: 32 },
        false
      )
    ).throws('wrong end')
  })

  it('works out colours and their contrast', function () {
    expect(rgbOf('#1C1c1E')).deep.equals([28, 28, 30])
    expect(hexOf([28, 28, 3])).equals('#1C1C03')
    expect(() => rgbOf('red')).throws('#RRGGBB')
    expect(drawnOver('#80000000', WHITE)).deep.equals([127, 127, 127])
    expect(() => drawnOver('#000000', WHITE)).throws('#AARRGGBB')
    expect(contrast(WHITE, [0, 0, 0])).closeTo(21, 0.01)
    expect(contrast([0, 0, 0], WHITE)).closeTo(21, 0.01)
    expect(apart([1, 2, 3], [4, 2, 1])).equals(3)
  })
})

/** The items of a colour list, each its attributes. */
const itemsOf = (xml: string): Array<Record<string, string>> =>
  [...xml.matchAll(/<item\b([^>]*)\/>/g)].map(([, attributes]) =>
    Object.fromEntries(
      [...attributes.matchAll(/android:(\w+)="([^"]*)"/g)].map(
        ([, name, value]) => [name, value]
      )
    )
  )

describe('the Android switch’s own colours', function () {
  const track = itemsOf(read(RES, 'color/switch_track.xml'))
  const thumb = itemsOf(read(RES, 'color/switch_thumb.xml'))
  const styles = read(RES, 'values/styles.xml')
  /** The parent of the style `name`, and its items in order. */
  const styleOf = (
    name: string
  ): { parent: string; items: Array<[string, string]> } => {
    const found = new RegExp(
      `<style name="${name}" parent="([^"]+)">([\\s\\S]*?)</style>`
    ).exec(styles)
    if (found == null) throw new Error(`No style ${name} with a parent`)
    return {
      parent: found[1],
      items: [
        ...found[2].matchAll(/<item name="([^"]+)">([^<]*)<\/item>/g)
      ].map(([, item, value]) => [item, value])
    }
  }

  it('draws an off track that shows on a white card, on the camera’s and on the scoring roster’s', function () {
    const camera = /\bcard: '(#[\dA-F]{6})'/i.exec(
      read(ROOT, 'src/app/stream/settings/settingsTheme.ts')
    )?.[1]
    if (camera == null) throw new Error('No card colour in settingsTheme.ts')
    const off = track[track.length - 1].color
    for (const hex of ['#FFFFFF', camera, scoringSurface.idle]) {
      const card = rgbOf(hex)
      expect(contrast(drawnOver(off, card), card), hex).at.least(1.5)
    }
  })

  it('keeps the light theme’s look on a white card, within a level or two', function () {
    // AppCompat's light theme: black at 30%, and at 10% while disabled.
    const near = (ours: string, theirs: string): void => {
      expect(apart(drawnOver(ours, WHITE), drawnOver(theirs, WHITE))).at.most(2)
    }
    near(track[2].color, '#4D000000')
    near(track[0].color, '#1A000000')
  })

  it('follows the phone’s mode only while a switch is on', function () {
    expect(track).deep.equals([
      { state_enabled: 'false', color: '#33808080' },
      {
        state_checked: 'true',
        alpha: '0.3',
        color: '?attr/colorControlActivated'
      },
      { color: '#99808080' }
    ])
    expect(thumb).deep.equals([
      { state_enabled: 'false', color: '#BDBDBD' },
      { state_checked: 'true', color: '?attr/colorControlActivated' },
      { color: '#F1F1F1' }
    ])
  })

  it('changes nothing else in the app’s theme', function () {
    expect(styleOf('AppTheme')).deep.equals({
      parent: 'Theme.AppCompat.DayNight.NoActionBar',
      items: [
        ['android:editTextBackground', '@drawable/rn_edit_text_material'],
        ['switchStyle', '@style/AppSwitch']
      ]
    })
    expect(styleOf('AppSwitch')).deep.equals({
      parent: 'Widget.AppCompat.CompoundButton.Switch',
      items: [
        ['trackTint', '@color/switch_track'],
        ['thumbTint', '@color/switch_thumb'],
        ['thumbTintMode', 'multiply']
      ]
    })
    // Either would let Android's own dark theme invert the app, or stop it.
    expect(styles).not.match(/isLightTheme|forceDarkAllowed/)
  })
})
