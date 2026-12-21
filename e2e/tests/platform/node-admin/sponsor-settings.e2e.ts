import { appendFileSync, readFileSync } from 'node:fs'

import { expect } from 'chai'

import type { TeamStationClient } from '../../../../src/common/api'
import {
  defaultSponsorSettings,
  type NodeSettings
} from '../../../../src/common/nodeSettings'
import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { stackApi } from '../../../rigs/media/stackSpace'
import { scriptLiteral } from '../../../rigs/pageScript'
import { stableGolden } from '../../../rigs/platform/groupPages'
import { maskNodeWide, NODE_WIDE } from '../../../rigs/platform/nodeActivity'
import {
  clientFor,
  setNodeAdmin,
  type SponsorSetup,
  sponsorSetup
} from '../../../rigs/platform/sponsorGame'
import { blob, clip } from '../../../rigs/platform/sponsorMedia'

/**
 * The node administrator places sponsor logos and reels (#220): on Node
 * Administration's Sponsor settings, the single camera's logo 10% in from
 * the right and the one-camera reel 25% of the screen wide, saved and read
 * back from the node's settings and from a game's sponsors; Reset to
 * defaults then Save puts back 5% and exactly a third. And the sponsor
 * sample video: refused when it is not 1080p, faster than 60 fps, longer
 * than two minutes or larger than 120 MB, and once a 1080p clip is
 * accepted, a league with no footage previews it. (Where a game draws the
 * placements is `platform/node-admin/sponsor-placement`.)
 *
 * The scenarios change node-wide settings, so they run alone on their stack
 * and put the defaults back.
 */

const DESKTOP = { width: 1280, height: 800 }

const SINGLE_SIDE = 'Logo — single camera: side margin'
const LANDSCAPE1_WIDTH = 'Reel — landscape, 1 camera: largest width'
const SAMPLE_INPUT = '[data-testid="sponsor-sample-input"]'

/** A label as a quoted CSS attribute value: backslashes and quotes escaped. */
const cssString = (label: string): string =>
  `"${label.replace(/[\\"]/g, '\\$&')}"`
const byLabel = (label: string): string => `[aria-label=${cssString(label)}]`
const byLabelStart = (label: string): string =>
  `[aria-label^=${cssString(label)}]`

/** Puts the node's sponsor settings back to the defaults. */
async function resetSponsors(client: TeamStationClient): Promise<void> {
  const settings = await client.nodeSettings()
  await client.setNodeSettings({
    ...settings,
    sponsors: defaultSponsorSettings
  })
}

/** Brings the element at `css` to the middle of the window. */
async function scrollTo(web: WebSession, css: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const target = document.querySelector(${scriptLiteral(css)})
      if (target != null) target.scrollIntoView({ block: 'center' })
      return 'scrolled'`
  })
}

/** Taps the element at `css` once it is in the middle of the window. */
async function tapCss(web: WebSession, css: string): Promise<void> {
  await scrollTo(web, css)
  await web.m.tapOn({ css, timeout: 15_000 })
}

/** Brings the button reading `label` to the middle of the window. */
async function scrollToButton(web: WebSession, label: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const target = [...document.querySelectorAll('[role="button"]')]
        .find(node => node.textContent === ${scriptLiteral(label)})
      if (target != null) target.scrollIntoView({ block: 'center' })
      return 'scrolled'`
  })
}

/** The button reading `label`, tapped once it is in the middle. */
async function tapButton(web: WebSession, label: string): Promise<void> {
  await scrollToButton(web, label)
  await web.m.tapOn({ text: label, timeout: 15_000 })
}

/** Opens Node Administration and waits for its sponsor settings. */
async function openNode(ctx: HarnessContext, web: WebSession): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}/node` })
  await eventually(async () => {
    const shown = await web.page.evaluate(
      (css: string) => document.querySelector(css) != null,
      byLabelStart(`${SINGLE_SIDE}: `)
    )
    expect(shown, 'the sponsor settings').equals(true)
  }, 60_000)
}

/** The value a sponsor row shows, by its name. */
async function shownValue(web: WebSession, name: string): Promise<string> {
  const label = await web.page.evaluate(
    // In the page, which has no helpers for `?.` or `??`.
    (css: string) => {
      const row = document.querySelector(css)
      return row == null ? null : row.getAttribute('aria-label')
    },
    byLabelStart(`${name}: `)
  )
  expect(label, name).not.equals(null)
  return label!.slice(name.length + 2)
}

/** Opens a row's wheel, taps `option` on it, and uses it. */
async function pick(
  web: WebSession,
  name: string,
  option: string
): Promise<void> {
  await tapCss(web, byLabelStart(`${name}: `))
  await tapCss(web, byLabel(option))
  await web.m.tapOn({ text: 'Use', timeout: 15_000 })
  await eventually(async () => {
    expect(await shownValue(web, name)).equals(option.split(' ').at(-1))
  }, 15_000)
}

/** The AL admin, a node administrator for the scenario, signed in on the web. */
async function nodeAdminOnWeb(
  ctx: HarnessContext,
  setup: SponsorSetup
): Promise<WebSession> {
  await setNodeAdmin(setup, setup.world.accounts.alAdmin.userId, true)
  await resetSponsors(setup.admin)
  const web = await ctx.browser(DESKTOP)
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn('alAdmin')
  return web
}

/**
 * E15: the node administrator moves the single camera's logo to 10% from
 * the right and narrows the one-camera reel to 25% of the screen; the node
 * and a game's sponsors read so; Reset to defaults and Save put back 5% and
 * exactly a third.
 */
async function editAndReset(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorSetup(ctx)
  try {
    const web = await nodeAdminOnWeb(ctx, setup)
    await openNode(ctx, web)
    expect(await shownValue(web, SINGLE_SIDE)).equals('5%')
    expect(await shownValue(web, LANDSCAPE1_WIDTH)).equals('33⅓%')
    // The sponsor groups, from their header down.
    await scrollTo(web, byLabelStart(`${SINGLE_SIDE}: `))
    // Where the long page stands, and so its scrollbar's thumb, follows
    // how far the run scrolled to bring the groups up.
    const unbarDefaults = await maskNodeWide(web, 'scrollbar')
    await ctx.checkpoint('defaults', {
      expect: [{ text: `${SINGLE_SIDE}: 5%` }],
      // The sidebar's initials tile is tinted from the admin's id.
      golden: await stableGolden(web, setup.world.nonce, [`#${NODE_WIDE}`])
    })
    await unbarDefaults()
    await pick(web, SINGLE_SIDE, 'Side margin 10%')
    await pick(web, LANDSCAPE1_WIDTH, 'Largest width 25%')
    await tapButton(web, 'Save')
    await ctx.checkpoint('placed', {
      expect: [{ text: 'Saved.', timeout: 30_000 }],
      readBack: async () => {
        const stored = (await setup.admin.nodeSettings()).sponsors
        expect(stored.logo.single).deep.equals({
          ...defaultSponsorSettings.logo.single,
          side: 0.1
        })
        expect(stored.reel.landscape1).deep.equals({
          maxWidth: 0.25,
          maxHeight: 1 / 3
        })
        expect(stored.logo.grid).deep.equals(defaultSponsorSettings.logo.grid)
        // A game's viewer is given the placements with its sponsors.
        const sponsors = await setup.player.gameSponsors(setup.gameId)
        expect(sponsors.overlay.logo.single.side).equals(0.1)
        expect(sponsors.overlay.reel.landscape1.maxWidth).equals(0.25)
      }
    })

    // Reset to defaults, then Save: 5% and exactly a third.
    await openNode(ctx, web)
    expect(await shownValue(web, SINGLE_SIDE)).equals('10%')
    await tapButton(web, 'Reset to defaults')
    expect(await shownValue(web, SINGLE_SIDE)).equals('5%')
    expect(await shownValue(web, LANDSCAPE1_WIDTH)).equals('33⅓%')
    await tapButton(web, 'Save')
    await ctx.checkpoint('reset', {
      expect: [{ text: 'Saved.', timeout: 30_000 }],
      readBack: async () => {
        const stored: NodeSettings = await setup.admin.nodeSettings()
        expect(stored.sponsors).deep.equals(defaultSponsorSettings)
        expect(stored.sponsors.reel.landscape1.maxWidth).equals(1 / 3)
        const sponsors = await setup.player.gameSponsors(setup.gameId)
        expect(sponsors.overlay.reel.landscape1.maxWidth).equals(1 / 3)
      }
    })
    await openNode(ctx, web)
    expect(await shownValue(web, LANDSCAPE1_WIDTH)).equals('33⅓%')
  } finally {
    await resetSponsors(setup.admin).catch(() => undefined)
    await setNodeAdmin(setup, setup.world.accounts.alAdmin.userId, false).catch(
      () => undefined
    )
  }
}

/**
 * PUTs the file at `path` to the sample route as curl would, and appends
 * the exchange to `sample-upload.log` without the token.
 */
async function putSample(
  ctx: HarnessContext,
  token: string,
  name: string,
  path: string
): Promise<{ status: number; message: string }> {
  const body = readFileSync(path)
  const response = await fetch(`${stackApi(ctx)}/node/sponsor-sample`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'video/mp4' },
    body
  })
  const text = await response.text()
  appendFileSync(
    ctx.artifact('sample-upload.log'),
    `$ curl -sS -X PUT "$STACK/api/v1/node/sponsor-sample" -H 'content-type: video/mp4' --data-binary @${name}   # ${body.length.toLocaleString('en-US')} bytes\nHTTP ${response.status} ${text}\n\n`
  )
  let message = ''
  try {
    message = (JSON.parse(text) as { message?: string }).message ?? ''
  } catch {
    message = text
  }
  return { status: response.status, message }
}

const REFUSALS = {
  p720: 'The sample video must be 1,920 × 1,080.',
  fps61: 'The sample video can be at most 60 frames a second.',
  long121: 'The sample video can be at most 2 minutes long.',
  big: 'The sample video can be at most 120 MB.'
}

/**
 * E16: the node administrator's sample video. Refused, each with its
 * sentence from the route and on the screen: 720p, 61 fps, 121 s, and 130 MB
 * at the cap. A 1080p 30 fps 60 s H.264 clip is accepted, and the National
 * League, which has no footage, previews it in its logos screen.
 */
async function sampleUpload(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorSetup(ctx)
  try {
    // The generated media first: until the stack makes them, blocked here.
    const files = {
      p720: await clip(ctx, {
        width: 1280,
        height: 720,
        fps: 30,
        seconds: 10,
        name: 'sample-720p.mp4'
      }),
      fps61: await clip(ctx, {
        width: 1920,
        height: 1080,
        fps: 61,
        seconds: 4,
        name: 'sample-61fps.mp4'
      }),
      long121: await clip(ctx, {
        width: 1920,
        height: 1080,
        fps: 1,
        seconds: 121,
        name: 'sample-121s.mp4'
      }),
      big: await blob(ctx, { bytes: 130_000_000, name: 'sample-130mb.mp4' }),
      good: await clip(ctx, {
        width: 1920,
        height: 1080,
        fps: 30,
        seconds: 60,
        name: 'sample-1080p-60s.mp4'
      })
    }
    const nlAdmin = await clientFor(ctx, setup.world.accounts.nlAdmin)
    const web = await nodeAdminOnWeb(ctx, setup)

    // Before any upload the National League previews the default clip.
    const before = await nlAdmin.sponsorSample(setup.world.ids.nationalLeague)
    expect(before.kind).equals('node')
    expect(before.url).matches(/\/sponsors\/sample\/default\.mp4$/)

    // The route's own refusals, as curl sends them.
    const token = setup.admin.token!
    for (const key of ['p720', 'fps61', 'long121', 'big'] as const) {
      const answer = await putSample(
        ctx,
        token,
        `sample-${key}.mp4`,
        files[key]
      )
      expect(answer, key).deep.equals({ status: 400, message: REFUSALS[key] })
    }
    expect((await setup.admin.nodeSettings()).sponsors.sampleKey).equals(null)

    // And on the screen.
    await openNode(ctx, web)
    await scrollToButton(web, 'Upload sample video')
    await ctx.checkpoint('default-clip', {
      expect: [{ text: 'Default clip' }, { text: 'Upload sample video' }]
    })
    for (const key of ['p720', 'fps61', 'long121', 'big'] as const) {
      await web.m.uploadFile({
        css: SAMPLE_INPUT,
        path: files[key],
        timeout: 15_000
      })
      await web.m.assertVisible({ text: REFUSALS[key], timeout: 120_000 })
    }
    await scrollToButton(web, 'Upload sample video')
    // Where the long page stands, and so its scrollbar's thumb, follows
    // how far each run scrolled to bring the button up.
    const unbarRefused = await maskNodeWide(web, 'scrollbar')
    await ctx.checkpoint('sample-refused', {
      expect: [{ text: REFUSALS.big }, { text: 'Default clip' }],
      readBack: async () => {
        expect((await setup.admin.nodeSettings()).sponsors.sampleKey).equals(
          null
        )
      },
      // The sidebar's initials tile is tinted from the admin's id.
      golden: await stableGolden(web, setup.world.nonce, [`#${NODE_WIDE}`])
    })
    await unbarRefused()

    await web.m.uploadFile({
      css: SAMPLE_INPUT,
      path: files.good,
      timeout: 15_000
    })
    const day = new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    })
    // The row is far down the card: once it reads so, bring it into view.
    await eventually(async () => {
      const shown = await web.page.evaluate((wanted: string) => {
        return String(document.body.textContent).includes(wanted)
      }, `Uploaded ${day}`)
      expect(shown, 'the uploaded day').equals(true)
    }, 180_000)
    await scrollToButton(web, 'Upload sample video')
    const unbarUploaded = await maskNodeWide(web, 'scrollbar')
    await ctx.checkpoint('uploaded', {
      expect: [{ text: `Uploaded ${day}`, timeout: 180_000 }],
      readBack: async () => {
        const key = (await setup.admin.nodeSettings()).sponsors.sampleKey
        expect(key).matches(/^sponsors\/sample\/\d{4}-\d{2}-\d{2}-smd_/)
      },
      golden: {
        mask: [
          ...((await stableGolden(web, setup.world.nonce, [`#${NODE_WIDE}`]))
            .mask ?? []),
          { text: `Uploaded ${day}` }
        ]
      }
    })
    await unbarUploaded()
    const accepted = await putSample(
      ctx,
      token,
      'sample-1080p-60s.mp4',
      files.good
    )
    expect(accepted.status, 'the route takes it too').equals(200)
    // The route's own upload is the node's sample now.
    const key = (await setup.admin.nodeSettings()).sponsors.sampleKey!

    // The National League, with no footage, previews the node's sample.
    const after = await nlAdmin.sponsorSample(setup.world.ids.nationalLeague)
    expect(after.kind).equals('node')
    expect(after.url).not.matches(/default\.mp4$/)
    expect(after.url.endsWith(`/${key}`), 'the uploaded sample').equals(true)
    await web.close()
    const nl = await ctx.browser(DESKTOP)
    await nl.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
    await ctx.signIn('nlAdmin')
    await nl.m.openLink({
      link: `${ctx.stack.origin}/groups/league/${encodeURIComponent(setup.world.ids.nationalLeague)}/settings`
    })
    await tapCss(nl, '[data-testid="sponsor-features-row"]')
    await nl.m.assertVisible({ text: 'Sponsor Features', timeout: 30_000 })
    await nl.m.tapOn({ text: 'Sponsor video logos', timeout: 15_000 })
    await ctx.checkpoint('nl-previews-sample', {
      expect: [{ id: 'sponsor-sample-video', timeout: 60_000 }],
      readBack: async () => {
        // The preview is the uploaded sample, served whole. This page's
        // browser plays no H.264, so its playing is not asked.
        let src: string | null = null
        await eventually(async () => {
          src = await nl.page.evaluate(() => {
            const video = document.querySelector<HTMLVideoElement>(
              'video[aria-label="Sample game video"]'
            )
            if (video == null) return null
            return video.currentSrc !== '' ? video.currentSrc : video.src
          })
          expect(src, 'the sample video').equals(after.url)
        }, 60_000)
        const served = await fetch(after.url, { method: 'HEAD' })
        appendFileSync(
          ctx.artifact('sample-upload.log'),
          `The National League's preview's video source: ${String(src)}\n` +
            `$ curl -sSI ${after.url}\nHTTP ${served.status} content-length: ${served.headers.get('content-length')}\n\n`
        )
        expect(served.status, 'the sample is served').equals(200)
        expect(Number(served.headers.get('content-length'))).equals(
          readFileSync(files.good).byteLength
        )
      },
      golden: {
        mask: [
          ...((await stableGolden(nl, setup.world.nonce)).mask ?? []),
          { id: 'sponsor-sample-video' }
        ]
      }
    })
  } finally {
    await resetSponsors(setup.admin).catch(() => undefined)
    await setNodeAdmin(setup, setup.world.accounts.alAdmin.userId, false).catch(
      () => undefined
    )
  }
}

export default defineHarness({
  id: 'platform/node-admin/sponsor-settings',
  title:
    'The node administrator places sponsor logos and reels per layout, resets them, and replaces the sponsor sample video',
  kind: 'e2e',
  covers: [
    'src/app/screens/NodeSettingsCard.tsx',
    'src/app/sponsors/SponsorSampleUpload.tsx',
    'src/common/nodeSettings.ts',
    'src/server/nodeSettings.ts',
    'src/server/routes/nodeSampleVideo.ts',
    'src/server/sponsors/sample.ts'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  // Node-wide settings: nothing else runs on the stack meanwhile.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 12,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'edit-and-reset': editAndReset,
    'sample-upload': sampleUpload
  }
})
