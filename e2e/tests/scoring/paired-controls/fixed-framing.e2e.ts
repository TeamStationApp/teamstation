import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { measuredBoard } from '../../../rigs/fieldPointer'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  FIELD_READY,
  withField
} from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * The pitch controls sit in fixed pairs at any width: each 56 px tall in
 * its own colour and type, with a shadow and no picture, the same width but
 * for Undo, Swing in Play and Bunt in Play 8 px apart, all on screen. The
 * field frames the scoreboard 8 px under the menu button and keeps the
 * catcher's card above Undo; the scoring menu's items read 13 px bold.
 */

const LABELS = [
  'More',
  'Nothing to undo',
  'Ball',
  'Called Strike',
  'Swing and Miss',
  'Foul Ball',
  'Swing in Play',
  'Bunt in Play'
]

const BACKGROUNDS: Record<string, string> = {
  More: 'rgb(28, 39, 33)',
  'Nothing to undo': 'rgb(26, 38, 32)',
  Ball: 'rgb(15, 92, 59)',
  'Called Strike': 'rgb(146, 64, 14)',
  'Swing and Miss': 'rgb(130, 30, 20)',
  'Foul Ball': 'rgb(127, 100, 69)',
  'Swing in Play': 'rgb(111, 66, 25)',
  'Bunt in Play': 'rgb(111, 66, 25)'
}

/** Each control's box, colours and type, read from the page. */
const CONTROLS = `(${scriptLiteral(LABELS)}).map(label => {
  const n = document.querySelector('[aria-label="' + label + '"]')
  const r = n.getBoundingClientRect()
  const st = getComputedStyle(n)
  const text = n.querySelector('[data-testid="scoring-control-label"]') || n
  return {
    label, x: r.x, y: r.y, bottom: r.bottom, right: r.right, h: r.height,
    bg: st.backgroundColor, font: getComputedStyle(text).fontSize,
    weight: getComputedStyle(text).fontWeight, shadow: st.boxShadow,
    images: n.querySelectorAll('img').length
  }
})`

interface Control {
  label: string
  x: number
  y: number
  bottom: number
  right: number
  h: number
  bg: string
  font: string
  weight: string
  shadow: string
  images: number
}

async function framing(ctx: HarnessContext, width: number): Promise<void> {
  const height = width === 844 ? 390 : 844
  await withField(ctx, { size: { width, height }, bats: 'right' }, async f => {
    await f.shown(FIELD_READY)
    const controls = await f.read<Control[]>(CONTROLS)
    const board = await measuredBoard(f.field)
    // The field frames itself after the page shows: the catcher's card
    // is measured once it has stopped moving.
    const card = await f.still('[data-position="C"]')
    const menu = await f.rect('[aria-label="Open scoring menu"]')
    // The catcher's card sits above the Undo button. The walk-up song
    // (left) and the dictation mic (right) stand beside it on purpose.
    const undo = await f.rect('[aria-label="Nothing to undo"]')
    await ctx.checkpoint(
      'paired-controls',
      {
        readBack: async () => {
          expect(board.top).closeTo(menu.bottom + 8, 1)
          expect(card.bottom).at.most(undo.y)
          const swing = controls.find(c => c.label === 'Swing in Play')!
          const bunt = controls.find(c => c.label === 'Bunt in Play')!
          expect(swing.bottom - bunt.y).closeTo(120, 0.1)
          expect(swing.y - bunt.bottom).closeTo(8, 0.1)
          for (const c of controls) {
            expect(c.h, c.label).closeTo(56, 0.1)
            expect(c.bg, c.label).equals(BACKGROUNDS[c.label] ?? controls[0].bg)
            expect(c.shadow, c.label).not.equals('none')
            expect(c.images, c.label).equals(0)
            expect(c.font, c.label).equals(
              [
                'Ball',
                'Nothing to undo',
                'Bunt in Play',
                'Swing in Play'
              ].includes(c.label)
                ? '12px'
                : '11px'
            )
            expect(c.weight, c.label).equals('900')
            if (c.label !== 'Nothing to undo')
              expect(c.right - c.x, c.label).closeTo(swing.right - swing.x, 0.2)
            expect(c.right, c.label).at.most(width)
            expect(c.bottom, c.label).at.most(height)
          }
        }
      },
      f.session.m
    )
    await f.click('Open scoring menu')
    await f.shown('[aria-label="Set Team Rosters"] [dir="auto"]')
    await ctx.checkpoint(
      'scoring-menu',
      {
        readBack: async () => {
          expect(
            await f.read(
              `(() => { const t = document.querySelector('[aria-label="Set Team Rosters"] [dir="auto"]'); return { font: getComputedStyle(t).fontSize, weight: getComputedStyle(t).fontWeight } })()`
            )
          ).deep.equals({ font: '13px', weight: '700' })
        }
      },
      f.session.m
    )
    await f.shot(`paired-controls-${width}`)
  })
}

export default defineHarness({
  id: 'scoring/paired-controls/fixed-framing',
  title:
    'The paired pitch controls and the field framing hold at 320, 390 and 844 px',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    '320px': async ctx => {
      await framing(ctx, 320)
    },
    '390px': async ctx => {
      await framing(ctx, 390)
    },
    '844px': async ctx => {
      await framing(ctx, 844)
    }
  }
})
