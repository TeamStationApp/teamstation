import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { certify, rows, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn } from '../../../rigs/umpires/session'
import {
  attribute,
  element,
  saveSettled,
  tap,
  until
} from '../../../rigs/umpires/web'

/**
 * Manage Umpires' certification cells: a 30-point circle, no inner ring,
 * centred over its caption in a 48-point target, a table that fits wide and
 * scrolls narrow, affiliations that fit; a tap near the target's corner,
 * outside the circle, still toggles it, and saves.
 */

export default defineHarness({
  id: 'umpires/management/certification-target',
  title:
    'Manage Umpires’ certification circles keep a 48-point target at every width',
  kind: 'e2e',
  covers: [
    'src/app/umpires/LeagueUmpiresScreen.tsx',
    'src/server/umpires/savePeople.ts'
  ],
  stack: 'isolated',
  fixtures: ['umpire-league'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'table-and-target': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids, accounts } = world
      const sql = stackSql(ctx)
      await certify(sql, accounts.uma.userId, ids.majors, ids.field)
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        path: `/groups/league/${ids.league}/umpires`
      })
      await element(web, '[data-testid="umpire-management-table"]')
      for (const width of [1440, 390]) {
        await web.resize({ width, height: 900 })
        await until(
          web,
          (expected: number) => {
            const table = document.querySelector(
              '[data-testid="umpire-management-table"]'
            )!
            const row = table.querySelector(
              '[data-testid="umpire-certification-circle"]'
            )
            return (
              row !== null &&
              (expected < 500 || table.scrollWidth <= table.clientWidth + 1)
            )
          },
          width
        )
        const geometry = await web.page.evaluate(() => {
          const table = document.querySelector(
            '[data-testid="umpire-management-table"]'
          )!
          const circle = table.querySelector(
            '[data-testid="umpire-certification-circle"]'
          )!
          const target = circle.parentElement!
          const caption = target.nextElementSibling!
          const c = circle.getBoundingClientRect()
          const t = target.getBoundingClientRect()
          const l = caption.getBoundingClientRect()
          const viewport = table.querySelector('[data-testid$="-viewport"]')!
          const text = viewport.querySelector(
            '[data-testid^="umpire-affiliation-"]:not([data-testid$="-motion"])'
          )!
          return {
            circle: c.width,
            target: t.width,
            targetHeight: t.height,
            center: Math.abs(t.x + t.width / 2 - l.x - l.width / 2),
            innerCircle: String(circle.textContent).includes('○'),
            width: table.clientWidth,
            scroll: table.scrollWidth,
            affiliationFits:
              text.getBoundingClientRect().width <=
              viewport.getBoundingClientRect().width
          }
        })
        expect(geometry.circle).equals(30)
        expect(geometry.target).equals(48)
        expect(geometry.targetHeight).equals(48)
        expect(geometry.center).lessThan(1)
        expect(geometry.innerCircle).equals(false)
        if (width === 1440) {
          expect(geometry.scroll).at.most(geometry.width + 1)
          expect(geometry.affiliationFits).equals(true)
        } else expect(geometry.scroll).greaterThan(geometry.width)
      }
      await web.resize({ width: 1440, height: 900 })
      // The league's administrator reads its umpire in full.
      const control = '[aria-label="Uma Lee, majors, Plate"]'
      const before = await attribute(web, control, 'aria-pressed')
      const point = await web.page.$eval(control, n => {
        const r = n.getBoundingClientRect()
        return { x: Math.round(r.x + 2), y: Math.round(r.y + 2) }
      })
      await web.m.tapOnPoint(point)
      await until(
        web,
        (css: string, old: string | null) =>
          document.querySelector(css)!.getAttribute('aria-pressed') !== old,
        control,
        before
      )
      await tap(web, 'Save')
      await saveSettled(web)
      await ctx.checkpoint(
        'toggled-and-saved',
        {
          expect: [{ text: '.*Uma Lee.*' }],
          readBack: async () => {
            const held = await rows(
              sql,
              'select enabled from umpire_certifications where user_id = $1 and level_id = $2 and type_id = $3',
              [accounts.uma.userId, ids.majors, ids.plate]
            )
            const enabled = held.length > 0 && held[0].enabled === true
            expect(enabled).equals(before !== 'true')
          }
        },
        web.m
      )
    }
  }
})
