import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { THREE_STATE } from '../../../rigs/fieldScene.cjs'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  type FieldScorer,
  openFieldScorer,
  STEP_MS,
  visible
} from '../../../rigs/scoring/port/runner-outs'

/**
 * The field keeps each team's colours and its dugout across the halves: the
 * Owls (blue, 294c78) bat in the top and the Hawks (red, b74242) field, the
 * other way round in the bottom; six heads sit in the dugouts, and each
 * dugout shows its team's logo only when the logo is a picture the Space
 * holds. Nothing but saves is written.
 */

const OWLS = '294c78'
const HAWKS = 'b74242'

interface Identities {
  offense: string
  defense: string
  heads: number
  logos: string[]
}

/**
 * The jersey colours of the batting side's leadoff and the fielding side's
 * first player, the dugout heads and the dugout logos, from the scene.
 */
async function identities(
  s: FieldScorer,
  batting: 'away' | 'home'
): Promise<Identities> {
  const away = s.world.ids.away1
  const home = s.world.ids.home1
  const [offense, defense] = batting === 'away' ? [away, home] : [home, away]
  return (await s.page.evaluate(`(() => {
    ${THREE_STATE}
    if (three == null) throw new Error('No field scene: install the scene probe')
    const scene = three.scene
    const color = name => {
      const player = scene.getObjectByName(name)
      if (player == null) throw new Error('No ' + name + ' in the scene')
      return player.getObjectByName('jersey-torso').material.color.getHexString()
    }
    let heads = 0
    scene.traverse(n => { if (n.name === 'dugout-head') heads++ })
    return {
      offense: color(${scriptLiteral(`player-offense-${offense}`)}),
      defense: color(${scriptLiteral(`player-defense-${defense}`)}),
      heads,
      logos: ['away', 'home'].filter(side => scene.getObjectByName('dugout-logo-' + side) != null)
    }
  })()`)) as Identities
}

async function acrossHalves(
  ctx: HarnessContext,
  logos: 'valid' | 'broken' | undefined
): Promise<void> {
  const s = await openFieldScorer(ctx, {
    size: { width: 390, height: 844 },
    bats: 'right',
    logos,
    observeNetwork: true
  })
  await visible(s.page, 'canvas[data-field-ready="true"]')
  if (logos === 'valid')
    await s.page.waitForFunction(
      `(() => { ${THREE_STATE}; return three != null && three.scene.getObjectByName('dugout-logo-home') != null })()`,
      { timeout: STEP_MS }
    )
  for (const half of ['top', 'bottom'] as const) {
    await ctx.checkpoint(
      `dugouts-${logos ?? 'absent'}-${half}`,
      {
        readBack: async () => {
          const shown = await identities(s, half === 'top' ? 'away' : 'home')
          expect(shown.offense).equals(half === 'top' ? OWLS : HAWKS)
          expect(shown.defense).equals(half === 'top' ? HAWKS : OWLS)
          expect(shown.heads).equals(6)
          expect(shown.logos).has.length(logos === 'valid' ? 2 : 0)
        }
      },
      s.m
    )
    if (half === 'top') {
      await s.scorer.click('Open scoring menu')
      await s.scorer.click('End Half Inning')
      await s.scorer.click('Confirm End Half Inning')
      await s.page.waitForFunction(
        () => document.body.textContent!.includes('Bottom'),
        { timeout: STEP_MS }
      )
    }
  }
  await ctx.checkpoint(
    'no-unexpected-writes',
    {
      readBack: async () => {
        const stray = await s.unexpected()
        expect(stray, stray.join(', ')).deep.equals([])
      }
    },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/team-identity/dugouts-across-halves',
  title:
    'Team colours and dugout identities hold across the halves, with valid, broken or absent logos',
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'valid-logos': async ctx => {
      await acrossHalves(ctx, 'valid')
    },
    'broken-logos': async ctx => {
      await acrossHalves(ctx, 'broken')
    },
    'absent-logos': async ctx => {
      await acrossHalves(ctx, undefined)
    }
  }
})
