import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { steadily } from '../../test/steadyClock'
import { ScoringPlayerSearchField } from '../scoring/ScoringPlayerSearchField'
import { ThemeProvider } from '../theme/ThemeContext'

let root: Root | undefined
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
})

const clear = (): HTMLElement | null =>
  document.querySelector('[aria-label="Clear search"]')
const room = (): HTMLElement => clear()!.parentElement!

describe('the clear button of a search field', () => {
  for (const [name, Field] of [
    ['the scoring sheet’s', ScoringPlayerSearchField]
  ] as const)
    it(
      `opens room as it fades in, and closes it as it fades out, in ${name}`,
      steadily(async () => {
        const host = document.createElement('div')
        document.body.append(host)
        root = createRoot(host)
        let typed = ''
        const draw = async (value: string): Promise<void> => {
          typed = value
          await act(async () => {
            root!.render(
              <ThemeProvider>
                <Field
                  placeholder="Search players"
                  value={value}
                  onChangeText={text => {
                    typed = text
                  }}
                />
              </ThemeProvider>
            )
          })
        }
        const settle = async (): Promise<void> => {
          await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 400))
          })
        }
        await draw('')
        expect(clear()).equals(null)
        await draw('ab')
        expect(Number.parseFloat(room().style.width)).lessThan(44)
        expect(Number(room().style.opacity)).lessThan(1)
        await settle()
        expect(room().style.width).equals('44px')
        expect(Number(room().style.opacity)).equals(1)
        await act(async () => {
          clear()!.click()
        })
        expect(typed).equals('')
        await draw('')
        // Still drawn as it goes, but out of use.
        expect(room().getAttribute('aria-hidden')).equals('true')
        expect(getComputedStyle(room()).pointerEvents).equals('none')
        await settle()
        expect(clear()).equals(null)
      })
    )
})
