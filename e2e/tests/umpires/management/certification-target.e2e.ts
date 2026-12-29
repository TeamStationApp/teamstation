import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { tapPoint } from '../../../rigs/tapPoint'
import { certify, rows, stackSql } from '../../../rigs/umpires/seed'
import { NARROW, signedIn } from '../../../rigs/umpires/session'
import {
  attribute,
  element,
  evaluate,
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
      // A `mason` before 2.15.0 checks a `point` tap against the window the
      // session opened at, so the window opens at the widest size this
      // scenario resizes to and the page starts NARROW inside it.
      const web = await signedIn(ctx, world, 'ada', NARROW, {
        path: `/groups/league/${ids.league}/umpires`,
        widest: { width: 1440, height: 900 }
      })
      await element(web, '[data-testid="umpire-management-table"]')
      for (const width of [1440, 390]) {
        await web.resize({ width, height: 900 })
        // The name column's width is the page's state, set from the table's
        // onLayout (`umpireNameWidth`), which lands after the resize: until
        // then a wide table still draws the narrow 240-point column, fits
        // without scrolling, and squeezes Uma's affiliation. So wide, wait
        // for the header row to span the table, the column recomputed.
        const settled =
          width < 500
            ? 'a certification circle drawn'
            : 'a certification circle drawn and the header row spanning the table without scrolling'
        await until(
          web,
          (wide: boolean) => {
            const table = document.querySelector(
              '[data-testid="umpire-management-table"]'
            )!
            const circle = table.querySelector(
              '[data-testid="umpire-certification-circle"]'
            )
            if (circle === null) return false
            if (!wide) return true
            // No `?.` in the page: the test transform's helper is not there.
            const heading = table.querySelector(
              '[data-testid^="umpire-level-heading-"]'
            )
            const header = heading === null ? null : heading.parentElement
            if (header === null) return false
            const row = header.getBoundingClientRect().width
            return (
              table.scrollWidth <= table.clientWidth + 1 &&
              Math.abs(row - table.getBoundingClientRect().width) <= 1
            )
          },
          width >= 500
        ).catch((error: unknown) => {
          throw new Error(`At ${width} px, never ${settled}: ${String(error)}`)
        })
        const geometry = await evaluate(web, () => {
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
            affiliation: text.getBoundingClientRect().width,
            column: viewport.getBoundingClientRect().width
          }
        })
        const at = `at ${width} px ${JSON.stringify(geometry)}`
        expect(geometry.circle, `circle 30 wide ${at}`).equals(30)
        expect(geometry.target, `target 48 wide ${at}`).equals(48)
        expect(geometry.targetHeight, `target 48 tall ${at}`).equals(48)
        expect(
          geometry.center,
          `target centred over its caption ${at}`
        ).lessThan(1)
        expect(geometry.innerCircle, `no inner ring ${at}`).equals(false)
        if (width === 1440) {
          expect(geometry.scroll, `table fits without scrolling ${at}`).at.most(
            geometry.width + 1
          )
          expect(
            geometry.affiliation,
            `the first affiliation line fits its column ${at}`
          ).at.most(geometry.column)
        } else
          expect(geometry.scroll, `table scrolls narrow ${at}`).greaterThan(
            geometry.width
          )
      }
      await web.resize({ width: 1440, height: 900 })
      // The league's administrator reads its umpire in full.
      const control = '[aria-label="Uma Lee, majors, Plate"]'
      const before = await attribute(web, control, 'aria-pressed')
      const point = await evaluate(
        web,
        (css: string) => {
          const r = document.querySelector(css)!.getBoundingClientRect()
          return { x: Math.round(r.x + 2), y: Math.round(r.y + 2) }
        },
        control
      )
      await web.m.tapOnPoint(tapPoint(point))
      await until(
        web,
        (css: string, old: string | null) =>
          document.querySelector(css)!.getAttribute('aria-pressed') !== old,
        control,
        before
      ).catch((error: unknown) => {
        throw new Error(
          `The corner tap never toggled ${control} from aria-pressed ${String(before)}: ${String(error)}`
        )
      })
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
            expect(
              enabled,
              `Uma's majors Plate certification saved as ${String(before !== 'true')}, rows ${JSON.stringify(held)}`
            ).equals(before !== 'true')
          }
        },
        web.m
      )
    }
  }
})
