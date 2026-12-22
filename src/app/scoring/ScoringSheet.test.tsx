import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text, View } from 'react-native'

import { endModalAnimations } from '../../test/heldSheets'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../components/modalPresence'
import { ThemeProvider } from '../theme/ThemeContext'
import { NOTICE_TEXT_AREA } from './scoringControlStyle'
import { ScoringSheet, ScoringSheetPresence } from './ScoringSheet'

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

  it('draws the notice last in the modal, over the whole window, and ends the sheet above the strip', async function () {
    const modal = await draw(true)
    const slot = modal.querySelector('[data-testid="notice-slot"]')!
    expect(slot).not.equals(null)
    expect(slot.parentElement?.lastElementChild).equals(slot)
    expect(window.getComputedStyle(slot).position).equals('absolute')
    const sheet = modal.querySelector<HTMLElement>(
      '[data-testid="Scoring sheet"]'
    )!
    expect(sheet.contains(slot)).equals(false)
    expect(window.getComputedStyle(sheet).marginBottom).equals(
      `${NOTICE_TEXT_AREA}px`
    )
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
