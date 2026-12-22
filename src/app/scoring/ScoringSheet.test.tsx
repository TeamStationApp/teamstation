import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useContext } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform, StyleSheet, Text, View } from 'react-native'
import { SafeAreaInsetsContext } from 'react-native-safe-area-context'

import { endModalAnimations } from '../../test/heldSheets'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { ThemeProvider } from '../theme/ThemeContext'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import {
  ScoringNoticeBand,
  ScoringSheet,
  ScoringSheetPresence
} from './ScoringSheet'

interface Fiber {
  memoizedProps: Record<string, unknown> | null
  return: Fiber | null
}
/**
 * The style the sheet was given, as written: the web's bottom padding is a
 * `calc()` with `env()`, which the test page's CSS does not compute.
 */
const givenStyle = (element: Element): Record<string, unknown> => {
  const key = Object.keys(element).find(one => one.startsWith('__reactFiber'))!
  let fiber = (element as unknown as Record<string, Fiber | null>)[key]
  let style: unknown
  for (; fiber != null; fiber = fiber.return) {
    const props = fiber.memoizedProps
    if (props?.testID === 'Scoring sheet' && props.style != null)
      style = props.style
  }
  return StyleSheet.flatten(style as never) as Record<string, unknown>
}
/** The band and the bottom inset the probe was given. */
const probed = (): { band: number; inset: number } => {
  const [band, inset] = (
    document.querySelector('[data-testid="band-probe"]')?.textContent ?? ''
  )
    .split(' ')
    .map(Number)
  return { band, inset }
}
/** Draws the band and the bottom inset the content is given. */
function BandProbe(): React.ReactElement {
  const band = useContext(ScoringNoticeBand)
  const insets = useContext(SafeAreaInsetsContext)
  return <Text testID="band-probe">{`${band} ${insets?.bottom ?? 0}`}</Text>
}

describe('the scoring sheet’s notice slot', function () {
  let host: HTMLDivElement
  let root: Root
  beforeEach(function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  const draw = async (notice: boolean): Promise<Element> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ScoringSheet
            title="Set Team Rosters"
            headerless
            fullScreen
            scroll={false}
            onClose={() => undefined}
            notice={
              notice ? (
                <View
                  testID="notice-slot"
                  style={{ position: 'absolute', inset: 0 }}
                  pointerEvents="box-none"
                >
                  <Text>Roster conflict</Text>
                </View>
              ) : undefined
            }
          >
            <Text>Roster editor</Text>
            <Text accessibilityRole="button">Save Rosters</Text>
          </ScoringSheet>
        </ThemeProvider>
      )
    })
    return document.querySelector('[aria-modal="true"]')!
  }

  it('draws the notice last in the modal, over the sheet’s bottom, and pads the sheet clear of the strip instead of shrinking it', async function () {
    const modal = await draw(true)
    const slot = modal.querySelector('[data-testid="notice-slot"]')!
    expect(slot).not.equals(null)
    expect(slot.parentElement?.lastElementChild).equals(slot)
    expect(window.getComputedStyle(slot).position).equals('absolute')
    const sheet = modal.querySelector<HTMLElement>(
      '[data-testid="Scoring sheet"]'
    )!
    expect(sheet.contains(slot)).equals(false)
    // Nothing is reserved below the sheet: its box runs to the safe area's
    // bottom edge, and the headerless sheet's own 0 grows by the band.
    expect(['', '0px']).includes(window.getComputedStyle(sheet).marginBottom)
    expect(window.getComputedStyle(sheet).paddingBottom).equals(
      `${NOTICE_TEXT_AREA}px`
    )
  })

  it('tells the content the band it sits above', async function () {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ScoringSheet
            title="Set Team Rosters"
            headerless
            fullScreen
            scroll={false}
            onClose={() => undefined}
            notice={<View />}
          >
            <BandProbe />
          </ScoringSheet>
        </ThemeProvider>
      )
    })
    expect(probed().band).equals(NOTICE_TEXT_AREA)
  })

  it('keeps the sheet and its content still while a notice arrives in its slot and leaves', async function () {
    const drawSlot = async (showing: boolean): Promise<string[]> => {
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ScoringSheet
              title="Set Team Rosters"
              headerless
              fullScreen
              scroll={false}
              onClose={() => undefined}
              notice={
                <View
                  testID="notice-slot"
                  style={{ position: 'absolute', inset: 0 }}
                  pointerEvents="box-none"
                >
                  {showing && <Text>You are offline</Text>}
                </View>
              }
            >
              <Text>Roster editor</Text>
            </ScoringSheet>
          </ThemeProvider>
        )
      })
      const modal = document.querySelector('[aria-modal="true"]')!
      expect(modal.textContent?.includes('You are offline')).equals(showing)
      return ['Scoring sheet', 'Scoring sheet content'].flatMap(id => {
        const box = modal.querySelector(`[data-testid="${id}"]`)!
        return [box.getAttribute('style') ?? '', box.className]
      })
    }
    const before = await drawSlot(false)
    expect(await drawSlot(true)).deep.equals(before)
    expect(await drawSlot(false)).deep.equals(before)
  })

  it('draws nothing extra without a notice, and the sheet keeps the whole height', async function () {
    const withNotice = await draw(true)
    const count = withNotice.querySelectorAll('*').length
    const modal = await draw(false)
    expect(modal.querySelector('[data-testid="notice-slot"]')).equals(null)
    // Only the slot and its text are gone.
    expect(modal.querySelectorAll('*').length).equals(count - 2)
    const sheet = modal.querySelector<HTMLElement>(
      '[data-testid="Scoring sheet"]'
    )!
    expect(['', '0px']).includes(window.getComputedStyle(sheet).marginBottom)
  })

  describe('without a notice', function () {
    const platform = Platform.OS
    afterEach(function () {
      Platform.OS = platform
    })
    const sheetWith = async (
      shape: { headerless: boolean; fullScreen: boolean },
      notice?: React.ReactNode
    ): Promise<{
      style: Record<string, unknown>
      band: number
      inset: number
    }> => {
      // A fresh mount for each read: a host node's fiber can be the
      // alternate, whose props are the last render's.
      await act(async () => {
        root.unmount()
      })
      root = createRoot(host)
      await act(async () => {
        root.render(
          <ThemeProvider>
            <ScoringSheet
              title="Substitution"
              headerless={shape.headerless}
              fullScreen={shape.fullScreen}
              scroll={false}
              onClose={() => undefined}
              notice={notice}
            >
              <BandProbe />
            </ScoringSheet>
          </ThemeProvider>
        )
      })
      const sheet = document.querySelector('[data-testid="Scoring sheet"]')!
      return { style: givenStyle(sheet), ...probed() }
    }
    const shapes = [
      { headerless: false, fullScreen: false },
      { headerless: true, fullScreen: false },
      { headerless: false, fullScreen: true },
      { headerless: true, fullScreen: true }
    ]

    it('keeps today’s styles on the web, and tells its content there is no band', async function () {
      for (const shape of shapes) {
        const { style, band } = await sheetWith(shape)
        const own = shape.headerless ? 0 : 16
        expect(style.marginBottom, JSON.stringify(shape)).equals(undefined)
        expect(style.paddingBottom, JSON.stringify(shape)).equals(
          shape.fullScreen
            ? own
            : `calc(${own}px + env(safe-area-inset-bottom, 0px))`
        )
        expect(band, JSON.stringify(shape)).equals(0)
      }
      // A bottom-docked sheet that hosts the band pads by it inside the
      // calc.
      const docked = await sheetWith(
        { headerless: false, fullScreen: false },
        <View />
      )
      expect(docked.style.paddingBottom).equals(
        `calc(${16 + NOTICE_TEXT_AREA}px + env(safe-area-inset-bottom, 0px))`
      )
      expect(docked.style.marginBottom).equals(undefined)
    })

    it('keeps today’s native sum, and adds the band to it only when it hosts one', async function () {
      Platform.OS = 'ios'
      for (const shape of shapes) {
        const { style, inset } = await sheetWith(shape)
        const own = shape.headerless ? 0 : 16
        expect(style.marginBottom, JSON.stringify(shape)).equals(undefined)
        expect(style.paddingBottom, JSON.stringify(shape)).equals(
          own + (shape.fullScreen ? 0 : inset)
        )
        const hosting = await sheetWith(shape, <View />)
        expect(hosting.style.paddingBottom, JSON.stringify(shape)).equals(
          own + NOTICE_TEXT_AREA + (shape.fullScreen ? 0 : hosting.inset)
        )
      }
    })
  })

  it('has no band outside any sheet', async function () {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <BandProbe />
        </ThemeProvider>
      )
    })
    expect(probed().band).equals(0)
  })
})

describe('a scoring sheet put away by no longer drawing it', function () {
  let host: HTMLDivElement
  let root: Root
  beforeEach(function () {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(async function () {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  // Under a shell whose modals take their time to go, as the app's do: a
  // sheet goes once its modal says it has gone (`ended`), not at once.
  const presence = createModalPresence(1000)
  const draw = async (open: boolean, words: string): Promise<void> => {
    await act(async () => {
      root.render(
        <ThemeProvider>
          <ModalPresenceProvider presence={presence}>
            <ScoringSheetPresence open={open}>
              {() => (
                <ScoringSheet title="All rules" onClose={() => undefined}>
                  <Text>{words}</Text>
                </ScoringSheet>
              )}
            </ScoringSheetPresence>
          </ModalPresenceProvider>
        </ThemeProvider>
      )
    })
  }
  /** The modal's slide out ends, as a browser says and jsdom does not. */
  const ended = async (): Promise<void> => {
    await act(async () => {
      endModalAnimations()
    })
  }
  const words = (): string => document.body.textContent ?? ''

  it('stays drawn as it was last open while it goes, then is taken away', async function () {
    await draw(true, 'Run limit 5')
    expect(words()).contains('Run limit 5')
    // Closed: the sheet stays as it last stood while its modal leaves.
    await draw(false, 'Run limit 7')
    expect(words()).contains('Run limit 5')
    expect(words()).not.contains('Run limit 7')
    await ended()
    expect(words()).not.contains('Run limit 5')
  })

  it('comes back when it is opened again as it goes', async function () {
    await draw(true, 'Run limit 5')
    await draw(false, 'Run limit 5')
    await draw(true, 'Run limit 6')
    expect(words()).not.contains('Run limit 6')
    await ended()
    expect(words()).contains('Run limit 6')
  })

  it('draws nothing while it was never open', async function () {
    await draw(false, 'Run limit 5')
    expect(words()).not.contains('Run limit 5')
  })
})
