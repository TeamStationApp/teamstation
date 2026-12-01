import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { noteTypes, saveNote, scheduledGame } from '../../../rigs/umpires/api'
import { openPath, signedIn, WIDE } from '../../../rigs/umpires/session'
import { contains, element, fill, tap } from '../../../rigs/umpires/web'

/**
 * A league's per-game umpire note types: added from their screen, and a
 * removal that warns it clears every game's notes, cancelled, keeping them.
 */

export default defineHarness({
  id: 'umpires/notes/note-types',
  title:
    'A league administrator adds per-game umpire note types, and is warned before one is removed',
  kind: 'e2e',
  covers: [
    'src/app/umpires/UmpireLevelsScreen.tsx',
    'src/server/umpires/notes.ts',
    'src/server/routes/umpires.ts'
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
    'add-and-warn': async ctx => {
      const world = await ctx.fixture('umpire-league')
      const { ids } = world
      const web = await signedIn(ctx, world, 'ada', WIDE)
      const path = `/groups/league/${ids.league}/umpire-note-types`
      await openPath(ctx, web, path, 'Create Per-Game Umpire Notes')
      for (const name of ['Jersey Color', 'Venue Contact']) {
        await fill(web, 'Notes Type name', name)
        await tap(web, 'Add Notes Type')
        await element(web, `[aria-label="Remove ${name}"]`)
      }
      const [color] = await noteTypes(web, ids.league)
      expect(color.name).equals('Jersey Color')
      await saveNote(web, ids.game, color.id, '', 'Blue')
      await openPath(ctx, web, path, 'Jersey Color')
      await tap(web, 'Remove Jersey Color')
      await contains(web, 'clears its notes from every game')
      await tap(web, 'Cancel')
      await ctx.checkpoint(
        'kept',
        {
          expect: [{ text: '.*Jersey Color.*' }],
          readBack: async () => {
            expect(
              (await scheduledGame(web, ids.league, ids.game)).umpireNotes[
                color.id
              ]
            ).equals('Blue')
          }
        },
        web.m
      )
    }
  }
})
