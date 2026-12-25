import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { expectEases, layOutAll, pass, revealOf } from '../../test/easedIn'
import {
  endModalAnimations,
  preferMotion,
  restoreMotion
} from '../../test/heldSheets'
import { steadily } from '../../test/steadyClock'
import { ModalPresenceProvider } from '../components/modalPresence'
import { changeTheme, ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { tsDark } from '../theme/tsDark'
import type { PlayerDraft } from './playerDraft'
import { PlayerEntrySheet } from './PlayerEntrySheet'
import { rosterSegmentAt } from './RosterSelector'
import { HeldSheet } from './useHeldSheet'

let root: Root | undefined
const node = (label: string): HTMLElement =>
  document.querySelector(`[aria-label="${label}"]`)!
async function tap(label: string): Promise<void> {
  await act(async () => {
    node(label).click()
  })
}
async function input(label: string, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(node(label), value)
    node(label).dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function drawHeld(child: React.ReactElement | null): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <ModalPresenceProvider>{child}</ModalPresenceProvider>
      </ThemeProvider>
    )
  })
}

describe('player entry sheet', function () {
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
      changeTheme(tsBallpark)
    })
    root = undefined
  })

  it('defaults unknown throws to right, saves once, and keeps a refused edit', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    let calls = 0
    let closes = 0
    let refuse = true
    let saved: PlayerDraft | undefined
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerEntrySheet
            initialDraft={{
              firstName: 'Jose',
              lastName: 'Ramirez',
              jersey: '11',
              bats: 'switch',
              throws: null,
              positions: ['DH']
            }}
            onAdd={draft => {
              calls++
              if (refuse) throw new Error('refused')
              saved = draft
            }}
            onClose={() => {
              closes++
            }}
          />
        </ThemeProvider>
      )
    })
    expect((node('First Name') as HTMLInputElement).value).equals('Jose')
    expect(node('Throws R').getAttribute('aria-selected')).equals('true')
    expect(node('Throws —')).equals(null)
    expect(
      document.querySelector('[aria-label="Save and Create Another Player"]')
    ).equals(null)
    await input('Last Name', 'Altuve')
    await tap('Save Player')
    expect(document.body.textContent).includes('Unable to save the player')
    expect((node('Last Name') as HTMLInputElement).value).equals('Altuve')
    refuse = false
    await tap('Throws L')
    await tap('Throws R')
    await tap('Save Player')
    await tap('Save Player')
    expect(calls).equals(2)
    expect(closes).equals(1)
    expect(saved).includes({
      firstName: 'Jose',
      lastName: 'Altuve',
      throws: 'right'
    })
  })

  it('cancels an unset throwing hand without saving the right-hand default', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const original: PlayerDraft = {
      firstName: 'Jose',
      lastName: 'Ramirez',
      jersey: '11',
      bats: 'right',
      throws: null,
      positions: ['DH']
    }
    let saves = 0
    let cancels = 0
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerEntrySheet
            initialDraft={original}
            onAdd={() => {
              saves++
            }}
            onClose={() => undefined}
            onCancel={() => {
              cancels++
            }}
          />
        </ThemeProvider>
      )
    })
    expect(node('Throws R').getAttribute('aria-selected')).equals('true')
    await tap('Cancel')
    expect(cancels).equals(1)
    expect(saves).equals(0)
    expect(original.throws).equals(null)
  })

  it('opens without focusing, validates, and focuses the reset form only after saving another', async function () {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const added: PlayerDraft[] = []
    let closes = 0
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerEntrySheet
            onAdd={p => {
              added.push(p)
            }}
            onClose={() => {
              closes++
            }}
          />
        </ThemeProvider>
      )
    })
    await act(async () => {
      changeTheme(tsDark)
    })
    expect(
      (node('Save and Create Another Player').firstChild as HTMLElement).style
        .color
    ).equals('rgb(52, 211, 153)')
    await act(async () => {
      changeTheme(tsBallpark)
    })
    expect(document.activeElement).not.equals(node('First Name'))
    expect(node('Jersey Number').getAttribute('inputmode')).equals('numeric')
    await tap('Create Player')
    expect(document.body.textContent).includes('Enter a player name.')
    await input('First Name', 'Alex')
    const enter = async (label: string): Promise<void> => {
      await act(async () => {
        node(label).dispatchEvent(
          new window.KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true
          })
        )
      })
    }
    await enter('First Name')
    expect(document.activeElement).equals(node('Last Name'))
    await enter('Last Name')
    expect(document.activeElement).equals(node('Jersey Number'))
    await enter('Jersey Number')
    expect(document.activeElement).not.equals(node('Jersey Number'))
    await input('Last Name', 'Local')
    await input('Jersey Number', '7x')
    await tap('Create Player')
    expect(document.body.textContent).includes('Use digits')
    await input('Jersey Number', '07')
    await tap('Throws L')
    await tap('Throws R')
    await tap('Throws L')
    for (const side of ['L', 'S', 'R', 'S']) await tap(`Bats ${side}`)
    await tap('Player position P')
    await tap('Player position DH')
    await tap('Player position P')
    expect(node('Player position DH').getAttribute('aria-pressed')).equals(
      'true'
    )
    expect(node('Player position P').getAttribute('aria-pressed')).equals(
      'false'
    )
    const scroll = node('First Name').closest<HTMLElement>(
      '[data-testid="Scoring sheet content"]'
    )!
    scroll.scrollTop = 280
    await tap('Save and Create Another Player')
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(scroll.scrollTop).equals(0)
    expect(added).deep.equals([
      {
        firstName: 'Alex',
        lastName: 'Local',
        jersey: '07',
        throws: 'left',
        bats: 'switch',
        positions: ['DH']
      }
    ])
    expect((node('First Name') as HTMLInputElement).value).equals('')
    expect(node('Throws R').getAttribute('aria-selected')).equals('true')
    expect(node('Bats R').getAttribute('aria-selected')).equals('true')
    expect(document.activeElement).equals(node('First Name'))
    await tap('Cancel')
    expect(closes).equals(1)
    expect(added).length(1)
    await input('Last Name', 'Solo')
    await tap('Create Player')
    await tap('Create Player')
    expect(added).length(2)
    expect(closes).equals(2)
  })
  it('maps compact three-way segments with bounded edges', function () {
    expect(
      [-20, 0, 49, 50, 99, 100, 200].map(x => rosterSegmentAt(x, 0, 150, 3))
    ).deep.equals([0, 0, 0, 1, 1, 2, 2])
    expect(rosterSegmentAt(1, 0, 0, 3)).equals(2)
  })

  it("greys a pool player's name and hands, and leaves their jersey editable", async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerEntrySheet
            ownIdentity
            initialDraft={{
              firstName: 'Mookie',
              lastName: 'B',
              jersey: '50',
              bats: 'right',
              throws: null,
              positions: ['RF']
            }}
            onAdd={() => undefined}
            onClose={() => undefined}
          />
        </ThemeProvider>
      )
    })
    expect((node('First Name') as HTMLInputElement).readOnly).equals(true)
    expect((node('Last Name') as HTMLInputElement).readOnly).equals(true)
    expect((node('Jersey Number') as HTMLInputElement).readOnly).equals(false)
    expect(node('Throws unknown')).not.equals(null)
    // A draft's bat side is a guess for scoring: theirs is shown as held.
    expect(node('Bats unknown')).not.equals(null)
    expect(document.querySelector('[aria-label="Throws L"]')).equals(null)
  })

  it('gives First Name, Last Name and Jersey Number their test ids, their labels unchanged', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlayerEntrySheet onAdd={() => undefined} onClose={() => undefined} />
        </ThemeProvider>
      )
    })
    for (const [id, label] of [
      ['playerEntryFirstName', 'First Name'],
      ['playerEntryLastName', 'Last Name'],
      ['playerEntryJersey', 'Jersey Number']
    ]) {
      const field = document.querySelector(`[data-testid="${id}"]`)
      expect(field, id).equals(node(label))
      expect(field!.tagName, id).equals('INPUT')
      expect(field!.getAttribute('aria-label'), id).equals(label)
    }
    await input('Jersey Number', '42')
    expect(
      document.querySelector<HTMLInputElement>(
        '[data-testid="playerEntryJersey"]'
      )!.value
    ).equals('42')
  })

  it(
    'grows in what is wrong with the form, and swaps its words',
    steadily(async () => {
      preferMotion(false)
      const putBack = layOutAll()
      const alert = (): Element | null =>
        document.querySelector('[role="alert"]')
      try {
        await drawHeld(
          <PlayerEntrySheet onAdd={() => undefined} onClose={() => undefined} />
        )
        await expectEases({
          find: alert,
          side: 'marginTop',
          gap: 16,
          show: async () => {
            await tap('Create Player')
          },
          hide: async () => {
            await input('First Name', 'Aaron')
          }
        })
        await input('Jersey Number', '7x')
        const box = revealOf(alert()!, 'marginTop', 16)
        expect(box.textContent).includes('Use digits')
        await pass(300)
        await input('First Name', '')
        // The old words fade out over the new ones, in the same place.
        expect(box.querySelectorAll('[role="alert"]')).has.length(2)
        await pass(300)
        expect(box.textContent).equals('Enter a player name.')
      } finally {
        putBack()
        restoreMotion()
      }
    })
  )

  it('dims Create Player by easing while it is sent, and closes nothing once it was taken away', async () => {
    let answer: () => void = () => undefined
    let closes = 0
    const sheet = (
      <HeldSheet>
        <PlayerEntrySheet
          onAdd={async () => {
            await new Promise<void>(resolve => {
              answer = resolve
            })
          }}
          onClose={() => {
            closes++
          }}
        />
      </HeldSheet>
    )
    await drawHeld(sheet)
    await input('First Name', 'Aaron')
    const lit = (): string => node('Create Player').parentElement!.style.opacity
    expect(lit()).equals('1')
    await tap('Create Player')
    expect(window.getComputedStyle(node('Create Player')).opacity).equals('1')
    await pass(200)
    expect(lit()).equals('0.5')
    // Cancelled meanwhile, it slides away; the answer then is not its own.
    await drawHeld(<HeldSheet>{null}</HeldSheet>)
    expect(node('First Name')).not.equals(null)
    await act(async () => {
      answer()
    })
    expect(closes).equals(0)
    await act(async () => {
      endModalAnimations()
    })
    expect(node('First Name')).equals(null)
  })

  it('says nothing of a player refused while it slides away', async () => {
    let refuse: (reason: Error) => void = () => undefined
    let closes = 0
    const draw = async (open: boolean): Promise<void> => {
      await drawHeld(
        <HeldSheet>
          {open && (
            <PlayerEntrySheet
              onAdd={async () => {
                await new Promise<void>((_resolve, reject) => {
                  refuse = reject
                })
              }}
              onClose={() => {
                closes++
              }}
            />
          )}
        </HeldSheet>
      )
    }
    const refusal = 'Unable to create the player. Please try again.'
    const fail = async (): Promise<void> => {
      await act(async () => {
        refuse(new Error('refused'))
      })
    }
    await draw(true)
    await input('First Name', 'Aaron')
    await tap('Create Player')
    await fail()
    expect(document.body.textContent, 'on show').includes(refusal)
    // Asked again, which clears the line; the sheet leaves before the answer.
    await tap('Create Player')
    await draw(false)
    await fail()
    expect(node('First Name'), 'on its way out').not.equals(null)
    expect(document.body.textContent).not.includes(refusal)
    expect(closes).equals(0)
  })

  it('makes no second player of a press that comes while it slides away', async () => {
    let calls = 0
    const batches: number[] = []
    const draw = async (open: boolean): Promise<void> => {
      await drawHeld(
        <HeldSheet>
          {open && (
            <PlayerEntrySheet
              onAdd={() => {
                calls++
              }}
              onAddPlaceholders={count => {
                batches.push(count)
              }}
              onClose={() => {
                closes++
              }}
            />
          )}
        </HeldSheet>
      )
    }
    let closes = 0
    await draw(true)
    await input('First Name', 'Aaron')
    await tap('Create Player')
    expect([calls, closes]).deep.equals([1, 1])
    await draw(false)
    expect(node('First Name'), 'on its way out').not.equals(null)
    await tap('Create Player')
    expect([calls, closes]).deep.equals([1, 1])
    await act(async () => {
      endModalAnimations()
    })
    expect(node('First Name')).equals(null)

    // Its placeholder sheet goes with it: one batch, pressed twice.
    await draw(true)
    await tap('Create Placeholder Player')
    await tap('Create')
    expect([batches, closes]).deep.equals([[1], 2])
    await draw(false)
    expect(node('Create'), 'on its way out').not.equals(null)
    await tap('Create')
    expect([batches, closes]).deep.equals([[1], 2])
  })

  it('has its placeholder sheet slide away, and one asked for again start afresh', async () => {
    await drawHeld(
      <PlayerEntrySheet
        onAdd={() => undefined}
        onAddPlaceholders={() => undefined}
        onClose={() => undefined}
      />
    )
    const wheel = (): Element | null => node('Number of placeholder players')
    await tap('Create Placeholder Player')
    await tap('Player count 3')
    expect(node('Player count 3').getAttribute('aria-selected')).equals('true')
    const cancel = async (): Promise<void> => {
      await act(async () => {
        ;[...document.querySelectorAll<HTMLElement>('[aria-label="Cancel"]')]
          .at(-1)!
          .click()
      })
    }
    await cancel()
    expect(wheel(), 'on its way out').not.equals(null)
    await tap('Create Placeholder Player')
    expect(node('Player count 3').getAttribute('aria-selected')).equals('true')
    await act(async () => {
      endModalAnimations()
    })
    await pass(0)
    expect(node('Player count 1').getAttribute('aria-selected')).equals('true')
    await cancel()
    await act(async () => {
      endModalAnimations()
    })
    expect(wheel()).equals(null)
    expect(node('First Name')).not.equals(null)
  })
})
