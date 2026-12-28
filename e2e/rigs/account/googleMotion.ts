import { userIdOfValue } from '../../../src/common/userId'
import { pageFor, REQUEST_HOLD_GAP } from '../../core/masonGap'
import type { WebSession } from '../../core/spec'
import { eased, type MotionRun } from '../league/draftMotion'
import { until } from '../umpires/web'

/**
 * Every state change of the sign-in form and of Google's return screen, each
 * made inside `checkMotion`. The server's answers are held and scripted in
 * the browser, so each change starts when its check does, and nothing here
 * needs a person, a code or Google.
 */

/** What eases open and pushes what is below it, by where it stands. */
const FORM = ['password', 'code', 'error', 'sent', 'google'].map(
  part => `[data-testid="sign-in-${part}"]`
)
const RETURN = ['[data-testid="google-sign-in"]']

const REQUEST = 'e2e-request'

/** The calls the screens make, held until each is answered. */
const HELD = ['/health', '/auth/email-code', '/auth/google/*']

const HEALTH = {
  status: 'ok',
  version: 'e2e',
  database: 'ok',
  migrations: 0,
  googleSignIn: { web: true, ios: false, android: false }
}

interface Answers {
  /** Answers the held calls whose path ends in `path`, waiting for the first. */
  answer: (path: string, status: number, body: unknown) => Promise<void>
  /** Waits until a call whose path ends in `path` is held. */
  held: (path: string) => Promise<void>
  stop: () => Promise<void>
}

async function holdAnswers(web: WebSession): Promise<Answers> {
  const cdp = await pageFor(web, REQUEST_HOLD_GAP).createCDPSession()
  const waiting: Array<{ requestId: string; path: string }> = []
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    waiting.push({ requestId, path: new URL(request.url).pathname })
  })
  await cdp.send('Fetch.enable', {
    patterns: HELD.map(path => ({
      urlPattern: `*/api/v1${path}`,
      requestStage: 'Request' as const
    }))
  })
  const held = async (path: string): Promise<void> => {
    for (let wait = 0; !waiting.some(at => at.path.endsWith(path)); wait++) {
      if (wait > 200) throw new Error(`the page never asked for ${path}`)
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  return {
    held,
    answer: async (path, status, body) => {
      await held(path)
      const ready = waiting.filter(at => at.path.endsWith(path))
      for (const at of ready) waiting.splice(waiting.indexOf(at), 1)
      for (const { requestId } of ready)
        await cdp.send('Fetch.fulfillRequest', {
          requestId,
          responseCode: status,
          responseHeaders: [
            { name: 'content-type', value: 'application/json' }
          ],
          body: Buffer.from(JSON.stringify(body)).toString('base64')
        })
    },
    stop: async () => {
      await cdp.send('Fetch.disable').catch(() => undefined)
    }
  }
}

/** Clicks the button named `label`, waiting until it can be. */
async function press(web: WebSession, label: string): Promise<void> {
  const find = (wanted: string): boolean =>
    Array.from(document.querySelectorAll('[role="button"]')).some(
      node =>
        (node.getAttribute('aria-label') === wanted ||
          node.textContent === wanted) &&
        node.getAttribute('aria-disabled') !== 'true'
    )
  await until(web, find, label)
  await web.web.evaluate((wanted: string) => {
    const node = Array.from(
      document.querySelectorAll<HTMLElement>('[role="button"]')
    ).find(
      at =>
        (at.getAttribute('aria-label') === wanted ||
          at.textContent === wanted) &&
        at.getAttribute('aria-disabled') !== 'true'
    )
    if (node !== undefined) node.click()
  }, label)
}

async function shows(web: WebSession, words: string): Promise<void> {
  await until(
    web,
    (wanted: string) => String(document.body.textContent).includes(wanted),
    words
  )
}

const failure = (message: string): unknown => ({
  code: 'unavailable',
  message
})

/** The changes of the sign-in form, in the order a person meets them. */
async function formMotion(
  run: MotionRun,
  origin: string,
  answers: Answers
): Promise<void> {
  const { web } = run
  const options = { pushedBy: FORM }
  const page = pageFor(web, REQUEST_HOLD_GAP)
  await page.goto(`${origin}/sign-in`)
  await answers.held('/health')
  await shows(web, 'Use a password instead')
  await eased(
    run,
    'Google arrives on the drawn form',
    async () => {
      await answers.answer('/health', 200, HEALTH)
      await shows(web, 'Continue with Google')
    },
    options
  )
  await eased(
    run,
    'the password field opens',
    async () => {
      await press(web, 'Use a password instead')
    },
    options
  )
  await eased(
    run,
    'the password field closes',
    async () => {
      await press(web, 'Use a sign-in code')
    },
    options
  )
  await page.type('input[type="email"]', 'ichiro.suzuki@example.test')
  await eased(
    run,
    'the code button goes busy',
    async () => {
      await press(web, 'Send me a sign-in code')
      await answers.held('/email-code')
    },
    options
  )
  await eased(
    run,
    'the code button comes back with an error',
    async () => {
      await answers.answer('/email-code', 503, failure('Please try again soon'))
      await shows(web, 'Please try again soon')
    },
    options
  )
  await eased(
    run,
    'the error goes and Google goes busy',
    async () => {
      await press(web, 'Continue with Google')
      await answers.held('/google/start')
    },
    options
  )
  await eased(
    run,
    'Google comes back with an error',
    async () => {
      await answers.answer('/google/start', 503, failure('Google is away'))
      await shows(web, 'Google is away')
    },
    options
  )
  await press(web, 'Send me a sign-in code')
  await answers.held('/email-code')
  await eased(
    run,
    'the code field opens',
    async () => {
      await answers.answer('/email-code', 200, {
        requestId: REQUEST,
        clientSecret: 'e2e-secret'
      })
      await shows(web, 'A six-digit code is on its way')
    },
    options
  )
}

/** The changes of the screen Google sends somebody back to. */
async function returnMotion(
  run: MotionRun,
  origin: string,
  answers: Answers
): Promise<void> {
  const { web } = run
  const options = { pushedBy: RETURN }
  const page = pageFor(web, REQUEST_HOLD_GAP)
  await web.web.evaluate((request: string) => {
    window.sessionStorage.setItem(
      'tsGoogleSignIn',
      JSON.stringify({ requestId: request, clientSecret: 'e2e-secret' })
    )
  }, REQUEST)
  await page.goto(`${origin}/google-sign-in?request=${REQUEST}&code=e2e-code`)
  await answers.held('/google/finish')
  await shows(web, 'Signing you in')
  await eased(
    run,
    'working becomes a failure',
    async () => {
      await answers.answer('/google/finish', 503, failure('Please try again'))
      await shows(web, 'Please try again')
    },
    options
  )
  await eased(
    run,
    'the failure becomes working',
    async () => {
      await press(web, 'Try again')
      await answers.held('/google/finish')
    },
    options
  )
  await eased(
    run,
    'working becomes the question',
    async () => {
      await answers.answer('/google/finish', 200, {
        status: 'confirm',
        account: {
          userId: userIdOfValue(51n),
          displayName: 'Ichiro Suzuki',
          email: 'ichiro.suzuki@example.test'
        }
      })
      await shows(web, 'Link and sign in')
    },
    options
  )
  await eased(
    run,
    'the link button goes busy',
    async () => {
      await press(web, 'Link and sign in')
      await answers.held('/google/link')
    },
    options
  )
  await eased(
    run,
    'the question becomes a refusal',
    async () => {
      await answers.answer('/google/link', 401, {
        code: 'unauthorized',
        message: 'That sign-in has expired'
      })
      await shows(web, 'That sign-in has expired')
    },
    options
  )
}

/** Checks both screens in `run`'s browser, which has signed nobody in. */
export async function googleMotion(
  run: MotionRun,
  origin: string
): Promise<void> {
  const answers = await holdAnswers(run.web)
  try {
    await formMotion(run, origin, answers)
    await returnMotion(run, origin, answers)
  } finally {
    await answers.stop()
  }
}
