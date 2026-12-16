import { expect } from 'chai'
import { readFileSync } from 'fs'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { fadingIn } from '../../test/drawnFade'
import { scoringSession } from '../../test/scoringSession'
import { BaseballScreen } from '../field/BaseballScreen'
import { lstrings } from '../locales/strings'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { pitchLabels } from './ruleLabels'
import { ControlFace } from './ScoringControlAppearance'

let root: Root | undefined
afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.replaceChildren()
})

async function render(element: React.ReactElement): Promise<void> {
  const node = document.createElement('div')
  document.body.appendChild(node)
  root = createRoot(node)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

const label = (): string | null | undefined =>
  document.querySelector('[data-testid="scoring-control-label"]')?.textContent

/**
 * Space Grotesk Bold's advance widths, read from the font file: the `head`
 * table's units per em, `hhea`'s count of long metrics, the format-4 `cmap`
 * subtable for each character's glyph and `hmtx` for that glyph's advance.
 */
function advanceWidths(path: string): (text: string, size: number) => number {
  const font = readFileSync(path)
  const tables = new Map<string, number>()
  for (let index = 0; index < font.readUInt16BE(4); index++) {
    const at = 12 + index * 16
    tables.set(font.toString('latin1', at, at + 4), font.readUInt32BE(at + 8))
  }
  const table = (tag: string): number => {
    const at = tables.get(tag)
    if (at == null) throw new Error(`No ${tag} table`)
    return at
  }
  const unitsPerEm = font.readUInt16BE(table('head') + 18)
  const longMetrics = font.readUInt16BE(table('hhea') + 34)
  const cmap = table('cmap')
  let segments = -1
  for (let index = 0; index < font.readUInt16BE(cmap + 2); index++) {
    const at = cmap + font.readUInt32BE(cmap + 4 + index * 8 + 4)
    if (font.readUInt16BE(at) === 4) segments = at
  }
  if (segments < 0) throw new Error('No format-4 cmap')
  const count = font.readUInt16BE(segments + 6) / 2
  const ends = segments + 14
  const starts = ends + count * 2 + 2
  const deltas = starts + count * 2
  const offsets = deltas + count * 2
  const glyphOf = (code: number): number => {
    for (let index = 0; index < count; index++) {
      if (font.readUInt16BE(ends + index * 2) < code) continue
      const start = font.readUInt16BE(starts + index * 2)
      if (start > code) return 0
      const delta = font.readInt16BE(deltas + index * 2)
      const offset = font.readUInt16BE(offsets + index * 2)
      if (offset === 0) return (code + delta) & 0xffff
      const glyph = font.readUInt16BE(
        offsets + index * 2 + offset + (code - start) * 2
      )
      return glyph === 0 ? 0 : (glyph + delta) & 0xffff
    }
    return 0
  }
  const hmtx = table('hmtx')
  const advance = (glyph: number): number =>
    font.readUInt16BE(hmtx + Math.min(glyph, longMetrics - 1) * 4)
  return (text, size) =>
    Array.from(text).reduce(
      (sum, char) => sum + advance(glyphOf(char.codePointAt(0)!)),
      0
    ) *
    (size / unitsPerEm)
}

describe('the pitch buttons’ faces', function () {
  it('draws the face a rule gives in place of its kind’s words', async function () {
    await render(
      <ControlFace kind="foul" face={lstrings.scoring_control_courtesy_foul} />
    )
    expect(label()).equals('FREE\nFOUL')
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ControlFace kind="foul" face={lstrings.scoring_control_foul_out} />
        </ThemeProvider>
      )
    })
    expect(label()).equals('FOUL —\nOUT')
    await act(async () => {
      root?.render(
        <ThemeProvider>
          <ControlFace kind="foul" />
        </ThemeProvider>
      )
    })
    expect(label()).equals('FOUL\nBALL')
  })

  it('cross-fades the Foul face as the count changes it, FOUL BALL to FREE FOUL to FOUL — OUT, and stands at once when first drawn', async function () {
    const labelNode = (): Element | null =>
      document.querySelector('[data-testid="scoring-control-label"]')
    const face = async (words?: string): Promise<void> => {
      await act(async () => {
        root?.render(
          <ThemeProvider>
            <ControlFace kind="foul" face={words} />
          </ThemeProvider>
        )
      })
      // Reanimated starts a fade in the frame after the commit.
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      })
    }
    await render(<ControlFace kind="foul" />)
    await face()
    expect(fadingIn(labelNode())).equals(false)
    for (const words of [
      lstrings.scoring_control_courtesy_foul,
      lstrings.scoring_control_foul_out
    ]) {
      const before = labelNode()
      await face(words)
      // Drawn anew, fading in where the old face fades out.
      expect(labelNode()).not.equals(before)
      expect(label()).equals(words)
      expect(fadingIn(labelNode()), words).equals(true)
    }
  })

  it('names the Foul button "Free Foul" with a courtesy foul left and "Foul — Out" once it is used', async function () {
    const session = scoringSession(gameFixture)
    session.gameData.rules = rulesForGame({
      homeRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules },
      awayRules: { presetId: 'ipride.C', rules: PRESETS['ipride.C'].rules }
    })
    session.liveData.linescore.strikes =
      session.gameData.rules.rules.strikesForOut - 1
    session.liveData.linescore.courtesyFoulsUsed = 0
    const foul = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[aria-label="Free Foul"]') ??
      document.querySelector<HTMLElement>('[aria-label="Foul — Out"]')
    const screen = (): React.ReactElement => (
      <BaseballScreen
        boxState={session}
        field={{
          players: [],
          selected: '',
          onSelect: () => undefined,
          view: 'home',
          zoom: 1
        }}
        onMenu={() => undefined}
        onUndo={() => undefined}
        onPitch={() => undefined}
        canPitch
        summary="Game"
        moreControl={<button aria-label="More" />}
      />
    )
    expect(pitchLabels(session).foul.label).equals('Free Foul')
    await render(screen())
    expect(foul()?.getAttribute('aria-label')).equals('Free Foul')
    expect(foul()?.textContent).includes('FREE\nFOUL')
    session.liveData.linescore.courtesyFoulsUsed = 1
    await act(async () => {
      root?.render(<ThemeProvider>{screen()}</ThemeProvider>)
    })
    expect(foul()?.getAttribute('aria-label')).equals('Foul — Out')
    expect(foul()?.textContent).includes('FOUL —\nOUT')
  })

  it('every pitch face line fits a 320-pt screen’s pitch button', function () {
    const width = advanceWidths('src/app/assets/fonts/SpaceGrotesk-Bold.ttf')
    // Four flex: 1 buttons in the deck's flex: 4 column of a 320-pt frame,
    // 6 pt apart, less a 1-pt border each side.
    const inside = (320 - 16 - 24) / 5 - 2
    expect(inside).equals(54)
    const faces = {
      scoring_control_ball: { size: 12, spacing: 0.6 },
      scoring_control_called_strike: { size: 11, spacing: 0 },
      scoring_control_swing_miss: { size: 11, spacing: 0 },
      scoring_control_foul: { size: 11, spacing: 0 },
      scoring_control_courtesy_foul: { size: 11, spacing: 0 },
      scoring_control_foul_out: { size: 11, spacing: 0 }
    } as const
    const measured: Record<string, number> = {}
    for (const [key, { size, spacing }] of Object.entries(faces)) {
      for (const line of lstrings[key as keyof typeof faces].split('\n')) {
        measured[line] = width(line, size) + spacing * line.length
        expect(measured[line], `${key}: ${line}`).at.most(inside)
      }
    }
    expect(measured.FREE).closeTo(25.0, 0.1)
    expect(measured['FOUL —']).closeTo(39.2, 0.1)
    // The rule's name would not fit: why the face says FREE FOUL.
    expect(width('COURTESY', 11)).closeTo(55.0, 0.1)
    expect(width('COURTESY', 11)).greaterThan(inside)
  })
})
