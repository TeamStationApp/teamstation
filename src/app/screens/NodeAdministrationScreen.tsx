import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View
} from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import type { NodeAccount } from '../../common/nodeAdministration'
import {
  Button,
  ListCard,
  ListRow,
  Screen,
  SectionHeader,
  TextField
} from '../components'
import { ActionList } from '../components/ActionRow'
import { CancelAction } from '../components/CancelAction'
import { useHeaderSlot } from '../components/headerSlot'
import { InPlaceFade } from '../components/InPlaceFade'
import { useKeyboardControllerOwner } from '../components/keyboardControllerOwner'
import { useModalPresence, useModalsOpen } from '../components/modalPresence'
import { FADE_IN, FADE_OUT, SIZE_MOTION } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import {
  revealAboveKeyboard,
  scrollPageToKeyboard
} from '../components/revealAboveKeyboard'
import { useSceneShown } from '../components/sceneShown'
import {
  columnSpace,
  useColumnSide,
  useDockBottom,
  useScreenBottom
} from '../components/Screen'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { Sheet } from '../components/Sheet'
import { useHeldScroll } from '../components/useHeldScroll'
import { useMotionPreference } from '../components/useMotionPreference'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useInsets } from '../platform/safeArea'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  Below,
  EasedText,
  MovedReveal,
  NodeSettingsCard
} from './NodeSettingsCard'
import { dismissKeyboard } from './SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

export const nodeAdministrationTiming = {
  /** How long the accounts wait for the node settings above them, at most. */
  settingsWaitMs: 3000,
  /** How long typing pauses before the search is asked, as User Management's. */
  searchPauseMs: 500
}

/** The most accounts a search shows, as User Management's. */
const MATCHES_SHOWN = 10

const NONE: NodeAccount[] = []

/** The node's accounts as this screen reads and changes them. */
interface Accounts {
  admins: NodeAccount[]
  /** What is searched for; empty for no search. */
  asked: string
  search: (asked: string) => void
  /** Those `asked` found; none until its answer is here. */
  matches: NodeAccount[]
  /** Whether `asked` has been answered. */
  loaded: boolean
  /**
   * The search that has come back, with accounts, with none or as a failure;
   * empty for no search, and while one is out.
   */
  settled: string
  error: string
  retry: () => void
  /** An account is being changed. */
  busy: boolean
  /** Its button was pressed: Add, or Revoke, which asks first. */
  act: (account: NodeAccount) => void
  /** Whom the revoke sheet asks about. */
  confirmation: NodeAccount | undefined
  revoke: () => void
  close: () => void
  /** Whether the node sends account emails; null until it is known. */
  accountMessages: boolean | null
  mailBusy: boolean
  setMail: (next: boolean) => void
}

/**
 * The accounts, apart from the page they are on: only the parts that show
 * them read them from here, so a search, its answer or a change draws those
 * alone, and none of the node settings' rows between them.
 */
const AccountsContext = createContext<Accounts | undefined>(undefined)

function useAccounts(): Accounts {
  const accounts = useContext(AccountsContext)
  if (accounts == null) throw new Error('No node accounts around this')
  return accounts
}

export function NodeAdministrationScreen({
  client,
  onChanged,
  onUserManagement
}: {
  client: TeamStationClient
  onChanged: (userId: string) => void
  /** Opens User Management: logins, sessions and anybody's account. */
  onUserManagement?: () => void
}): React.ReactElement {
  return (
    <AccountsProvider client={client} onChanged={onChanged}>
      <AdministrationPage client={client} onUserManagement={onUserManagement} />
    </AccountsProvider>
  )
}

function AdministrationPage({
  client,
  onUserManagement
}: {
  client: TeamStationClient
  onUserManagement?: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  // The accounts wait for the node settings above them, so the settings'
  // rows never arrive over a search or a list somebody is already using.
  const [settingsSettled, setSettingsSettled] = useState(false)
  const settingsReady = useCallback(() => {
    setSettingsSettled(true)
  }, [])
  // The times the settings card has moved what is below it, and whether it
  // did by coming, or failing to, in one step.
  const [settingsMoves, setSettingsMoves] = useState({ count: 0, swaps: true })
  const settingsMoved = useCallback((swaps: boolean) => {
    setSettingsMoves(last => ({ count: last.count + 1, swaps }))
  }, [])
  // A read that stalls must not keep the accounts out of reach: they come
  // after a moment whatever the settings do.
  useEffect(() => {
    const timer = setTimeout(
      settingsReady,
      nodeAdministrationTiming.settingsWaitMs
    )
    return () => {
      clearTimeout(timer)
    }
  }, [settingsReady])
  return (
    <PageScreen searchable={settingsSettled}>
      <Text style={styles.title}>Node administration</Text>
      {onUserManagement != null && (
        <ListCard>
          <ListRow
            title="User Management"
            subtitle="Recent logins, sessions and every account"
            onPress={onUserManagement}
          />
        </ListCard>
      )}
      <AccountEmails />
      <NodeSettingsCard
        client={client}
        onSettled={settingsReady}
        onMoves={settingsMoved}
      />
      {settingsSettled ? (
        <Below after={String(settingsMoves.count)} swaps={settingsMoves.swaps}>
          <AccountSections />
        </Below>
      ) : (
        // A failure is said at once, while the accounts still wait.
        <AccountsProblem />
      )}
      <RevokeSheet />
    </PageScreen>
  )
}

interface PageScreenProps {
  /** The accounts are drawn, so a search has somewhere to show. */
  searchable: boolean
  children: React.ReactNode
}

/**
 * The page's scroller: what it holds is its own, and draws none of the page.
 * In the apps the search floats over its foot (`docs/ui-rules.md`); in a
 * browser it is in the page (`AccountSections`).
 */
function PageScreen({
  searchable,
  children
}: PageScreenProps): React.ReactElement {
  return searchFieldOnTop() ? (
    <HeldScreen>{children}</HeldScreen>
  ) : (
    <DockedScreen searchable={searchable}>{children}</DockedScreen>
  )
}

function HeldScreen({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  return <Screen {...useHeldScroll()}>{children}</Screen>
}

type Page = React.ComponentRef<typeof ScrollView>
type Block = React.ComponentRef<typeof View>
type Input = React.ComponentRef<typeof TextInput>

/** Brings a block's top into view, under the header (`useBring`). */
const BringContext = createContext<((block: Block | null) => void) | undefined>(
  undefined
)

/** The page with the search docked over its foot, riding the keyboard. */
function DockedScreen({
  searchable,
  children
}: PageScreenProps): React.ReactElement {
  const held = useHeldScroll()
  const page = useRef<Page>(null)
  const bottom = useDockBottom()
  const pageBottom = useScreenBottom()
  const sceneShown = useSceneShown()
  const modals = useModalsOpen()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const setting = useSettingTyped(page, modals)
  const { bring, drop, handleContentSizeChange } = useBring(page, setting.typed)
  // A dialog makes its own room for the keyboard, with the controller off.
  const active = searchable && sceneShown && modals === 0
  // Held here as well as by the dock, which goes just as a setting's keyboard
  // comes: let go of then, the controller would stop part of the way.
  useKeyboardControllerOwner(active)
  return (
    <View style={docked.fill}>
      <View
        style={docked.fill}
        onFocus={setting.handleFocus}
        onBlur={setting.handleBlur}
      >
        <Screen
          {...held}
          scrollRef={page}
          onScrollBeginDrag={() => {
            drop()
            dismissKeyboard()
          }}
          onContentSizeChange={handleContentSizeChange}
        >
          <BringContext.Provider value={bring}>
            {children}
          </BringContext.Provider>
          {/* The last row clears the floating dock, and the keyboard. */}
          {searchable && (
            <SearchFieldClearance
              dockHeight={dockHeight}
              under={bottom - pageBottom}
            />
          )}
        </Screen>
      </View>
      <AccountSearchDock
        shown={searchable && !setting.typed}
        bottom={bottom}
        active={active}
        onHeight={setDockHeight}
      />
    </View>
  )
}

const docked = StyleSheet.create({ fill: { flex: 1 } })

/**
 * Whether a setting is being typed, in the page or in a dialog over it. The
 * dock rides whatever keyboard is up, so it stands aside meanwhile rather
 * than cover that field. A field whose keyboard is put away is done with
 * until the keyboard is back. Android would leave it focused, and tell of
 * the keyboard only once it is up again, with the dock on it: there the field
 * lets go of the focus, so the next tap on it says so first.
 *
 * On iOS a field of the page that the keyboard still covers is scrolled above
 * it, as a week of hours scrolls its own. On Android the page does that itself
 * (`usePageKeyboard`).
 */
function useSettingTyped(
  page: React.RefObject<Page | null>,
  modals: number
): { typed: boolean; handleFocus: () => void; handleBlur: () => void } {
  const presence = useModalPresence()
  const [field, setField] = useState<{ input: Input; inDialog: boolean }>()
  const [putAway, setPutAway] = useState(false)
  useEffect(() => {
    if (field == null) return
    const reveal = (): void => {
      if (!field.inDialog && Platform.OS !== 'android')
        revealAboveKeyboard(field.input, scrollPageToKeyboard(page))
    }
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      setPutAway(false)
      reveal()
    })
    const hidden = Keyboard.addListener('keyboardDidHide', () => {
      setPutAway(true)
      if (Platform.OS === 'android') field.input.blur()
    })
    if (Keyboard.isVisible()) reveal()
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [field, page])
  return {
    // A dialog can go with its field focused, which then says nothing.
    typed: field != null && !putAway && (!field.inDialog || modals > 0),
    handleFocus: () => {
      const input = TextInput.State.currentlyFocusedInput()
      if (input == null) return
      setPutAway(false)
      setField({ input: input as Input, inDialog: presence.open() > 0 })
    },
    // A turn later, so the dock stays away as the focus goes to another.
    handleBlur: () => {
      setTimeout(() => {
        setField(current => (current === field ? undefined : current))
      }, 0)
    }
  }
}

/** The page has its new height once it has kept it this long. */
const HEIGHT_KEPT_MS = 60

/**
 * `bring` scrolls the page to a block that is opening: eased, or at once with
 * Reduce Motion on. It waits for the block to have its height, since a page
 * scrolls no further than its end. `drop` calls it off, and so do a setting
 * being typed and a dialog: the page never moves under either.
 */
function useBring(
  page: React.RefObject<Page | null>,
  typed: boolean
): {
  bring: (block: Block | null) => void
  drop: () => void
  handleContentSizeChange: () => void
} {
  const space = columnSpace(useTheme())
  const { headerHeight } = useHeaderSlot()
  const still = useMotionPreference(true)
  const presence = useModalPresence()
  const latest = useRef({ above: headerHeight + space, still, typed })
  latest.current = { above: headerHeight + space, still, typed }
  const handlers = useMemo(() => {
    let aim: Block | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const drop = (): void => {
      aim = null
      clearTimeout(timer)
    }
    const go = (): void => {
      const block = aim
      aim = null
      const content = page.current?.getInnerViewRef() as Block | null
      if (block == null || content == null) return
      if (latest.current.typed || presence.open() > 0) return
      block.measureLayout(
        content,
        (_x, y) => {
          const { above, still } = latest.current
          page.current?.scrollTo({
            y: Math.max(0, y - above),
            animated: !still
          })
        },
        () => undefined
      )
    }
    const wait = (ms: number): void => {
      clearTimeout(timer)
      timer = setTimeout(go, ms)
    }
    return {
      bring: (block: Block | null): void => {
        aim = block
        wait(latest.current.still ? HEIGHT_KEPT_MS : SIZE_MOTION.duration)
      },
      drop,
      handleContentSizeChange: (): void => {
        if (aim != null) wait(HEIGHT_KEPT_MS)
      }
    }
  }, [page, presence])
  useEffect(() => handlers.drop, [handlers])
  return handlers
}

/**
 * What a search shows of the accounts it found: at most `MATCHES_SHOWN`,
 * those whose name or address starts with it first, as User Management's.
 */
function shownOf(accounts: NodeAccount[], asked: string): NodeAccount[] {
  const words = asked.toLowerCase()
  const starts = ({ displayName, email }: NodeAccount): boolean =>
    [displayName, email ?? ''].some(text =>
      text.toLowerCase().startsWith(words)
    )
  return [
    ...accounts.filter(starts),
    ...accounts.filter(account => !starts(account))
  ].slice(0, MATCHES_SHOWN)
}

function AccountsProvider({
  client,
  onChanged,
  children
}: {
  client: TeamStationClient
  onChanged: (userId: string) => void
  children: React.ReactNode
}): React.ReactElement {
  const [asked, search] = useState('')
  const [admins, setAdmins] = useState<NodeAccount[]>(NONE)
  // The last search answered, which may be one before `asked`.
  const [found, setFound] = useState({
    asked: '',
    accounts: NONE,
    loaded: false
  })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmation, setConfirmation] = useState<NodeAccount>()
  const [accountMessages, setAccountMessages] = useState<boolean | null>(null)
  const [mailBusy, setMailBusy] = useState(false)
  const begin = useLatestRequest()
  const beginWrite = useLatestRequest()
  const writing = useRef(false)
  /** A completed write takes precedence over an older mail refresh. */
  const mailRevision = useRef(0)
  const load = useCallback(
    async (reportMailError = true): Promise<void> => {
      const seen = mailRevision.current
      const current = begin()
      const [nodes, matching, mail] = await Promise.allSettled([
        client.nodeAccounts('', true),
        asked === '' ? Promise.resolve([]) : client.nodeAccounts(asked),
        client.accountMail()
      ])
      if (!current()) return
      setAdmins(nodes.status === 'fulfilled' ? nodes.value : NONE)
      // One that failed says nothing of whom it matches, though the same
      // search was answered before.
      setFound(
        matching.status === 'fulfilled'
          ? { asked, accounts: shownOf(matching.value, asked), loaded: true }
          : { asked, accounts: NONE, loaded: false }
      )
      if (mail.status === 'fulfilled' && mailRevision.current === seen)
        setAccountMessages(mail.value.accountMessages)
      const reason =
        nodes.status === 'rejected'
          ? nodes.reason
          : matching.status === 'rejected'
            ? matching.reason
            : reportMailError && mail.status === 'rejected'
              ? mail.reason
              : undefined
      setError(
        reason instanceof Error
          ? reason.message
          : reason == null
            ? ''
            : 'Accounts could not load. Retry.'
      )
    },
    [client, asked, begin]
  )
  useNoticedRead(load)
  // A pause in typing may end while a change is being saved: what is read
  // after it answers the search as it then is.
  const loadNow = useRef(load)
  loadNow.current = load
  const change = async (
    account: NodeAccount,
    isNodeAdmin: boolean
  ): Promise<void> => {
    if (writing.current) return
    writing.current = true
    begin()
    const current = beginWrite()
    setBusy(true)
    setError('')
    try {
      await client.changeNodeAccount(account.userId, { isNodeAdmin })
      if (!current()) return
      setConfirmation(undefined)
      onChanged(account.userId)
      await loadNow.current(false)
    } catch (error) {
      if (current())
        setError(
          error instanceof Error
            ? error.message
            : 'The account change could not be saved. Retry.'
        )
    } finally {
      writing.current = false
      if (current()) setBusy(false)
    }
  }
  const setMail = (next: boolean): void => {
    if (mailBusy) return
    const revision = ++mailRevision.current
    setMailBusy(true)
    setError('')
    client
      .setAccountMail(next)
      .then(() => {
        if (mailRevision.current !== revision) return
        mailRevision.current = revision + 1
        setAccountMessages(next)
      })
      .catch((error: unknown) => {
        if (mailRevision.current !== revision) return
        setError(
          error instanceof Error
            ? error.message
            : 'Account emails could not be changed. Retry.'
        )
      })
      .finally(() => {
        setMailBusy(false)
      })
  }
  const answered = found.asked === asked
  const accounts: Accounts = {
    admins,
    asked,
    search,
    matches: answered ? found.accounts : NONE,
    loaded: answered && found.loaded,
    settled: answered ? asked : '',
    error,
    retry: () => {
      load().catch(() => undefined)
    },
    busy,
    act: account => {
      if (account.isNodeAdmin) setConfirmation(account)
      else change(account, true).catch(() => undefined)
    },
    confirmation,
    revoke: () => {
      if (confirmation != null)
        change(confirmation, false).catch(() => undefined)
    },
    close: () => {
      if (!busy) setConfirmation(undefined)
    },
    accountMessages,
    mailBusy,
    setMail
  }
  return (
    <AccountsContext.Provider value={accounts}>
      {children}
    </AccountsContext.Provider>
  )
}

function AccountEmails(): React.ReactElement | null {
  const { accountMessages, busy, mailBusy, setMail } = useAccounts()
  if (accountMessages == null) return null
  return (
    <ListCard>
      <ListRow
        title="Account emails"
        toggle
        checked={accountMessages}
        disabled={busy || mailBusy}
        onPress={() => {
          setMail(!accountMessages)
        }}
        end={<Switch value={accountMessages} disabled={busy || mailBusy} />}
      />
    </ListCard>
  )
}

/** What went wrong with the accounts, and Retry. */
function AccountsProblem(): React.ReactElement {
  const theme = useTheme()
  const { error, retry } = useAccounts()
  return (
    <Reveal shown={error !== ''} resizes gapBefore={columnSpace(theme)}>
      <InPlaceFade id={error}>
        <Text accessibilityRole="alert" style={getStyles(theme).error}>
          {error}
        </Text>
      </InPlaceFade>
      <Button label="Retry accounts" kind="text" onPress={retry} />
    </Reveal>
  )
}

/**
 * What a search found, and who has node access; in a browser the search
 * itself stands above them.
 */
function AccountSections(): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { admins, asked, search, matches, loaded, settled, error, busy, act } =
    useAccounts()
  // The docked search is in reach from anywhere on the page, so what it finds
  // may be out of sight.
  const bring = useContext(BringContext)
  const start = useRef<Block>(null)
  useEffect(() => {
    if (settled !== '') bring?.(start.current)
  }, [settled, bring])
  const currentAdmins = useMemo(() => {
    const shown = new Set(matches.map(account => account.userId))
    return admins.filter(account => !shown.has(account.userId))
  }, [admins, matches])
  // What the search says while it has no account to show; a search that
  // failed is said above, with Retry.
  const answered = settled !== ''
  const hint =
    matches.length > 0
      ? undefined
      : loaded
        ? 'No accounts match.'
        : answered
          ? undefined
          : 'Looking for accounts…'
  const shown = asked !== '' && (matches.length > 0 || hint != null)
  // What changes the height of what is above Node access, for Reduce Motion:
  // the hint is a line whichever it is, and nothing once the results are gone.
  const aboveAccess = JSON.stringify([
    error,
    shown && [hint != null, ...matches.map(standing)]
  ])
  return (
    <View ref={start} collapsable={false} style={styles.sections}>
      {searchFieldOnTop() && (
        <AccountSearch disabled={busy} onSearch={search} />
      )}
      <AccountsProblem />
      <MovedReveal
        shown={shown}
        gapBefore={columnSpace(theme)}
        after={error}
        style={styles.section}
      >
        <SectionHeader title="Search results" />
        <EasedText
          message={hint}
          gap={theme.rem(SECTION_GAP_REM)}
          style={styles.hint}
        />
        <AccountList
          accounts={matches}
          answers={asked}
          busy={busy}
          onAct={act}
        />
      </MovedReveal>
      <Below after={aboveAccess} style={styles.section}>
        <SectionHeader title="Node access" />
        <AccountList accounts={currentAdmins} busy={busy} onAct={act} />
      </Below>
    </View>
  )
}

/**
 * What is typed in the search field, which draws alone at a key press.
 * `onSearch` is told what to search for once typing pauses.
 */
function useAccountQuery(
  onSearch: (asked: string) => void
): [string, (query: string) => void] {
  const [query, setQuery] = useState('')
  const asked = useDebouncedValue(
    query.trim(),
    nodeAdministrationTiming.searchPauseMs
  )
  useEffect(() => {
    onSearch(asked)
  }, [asked, onSearch])
  return [query, setQuery]
}

/** The apps' search field, in its dock; what is typed stays while it is away. */
function AccountSearchDock({
  shown,
  ...dock
}: {
  shown: boolean
  bottom: number
  active: boolean
  onHeight: (height: number) => void
}): React.ReactElement | null {
  const { busy, search } = useAccounts()
  const [query, setQuery] = useAccountQuery(search)
  const side = useColumnSide()
  if (!shown) return null
  return (
    <Animated.View
      entering={FADE_IN}
      exiting={FADE_OUT}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
    >
      <SearchFieldDock
        {...dock}
        side={side}
        field={
          <SearchField
            testID="Account search"
            placeholder="Find an account"
            value={query}
            disabled={busy}
            onChangeText={setQuery}
          />
        }
      />
    </Animated.View>
  )
}

/** The browser's search field, in the page. */
function AccountSearch({
  disabled,
  onSearch
}: {
  disabled: boolean
  onSearch: (asked: string) => void
}): React.ReactElement {
  const [query, setQuery] = useAccountQuery(onSearch)
  return (
    <TextField
      label="Find an account"
      value={query}
      disabled={disabled}
      placeholder="Name or email"
      onChangeText={setQuery}
    />
  )
}

function RevokeSheet(): React.ReactElement | null {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { confirmation, error, busy, revoke, close } = useAccounts()
  const { height } = useWindowDimensions()
  const insets = useInsets()
  // Whom it asked about last, still drawn as it slides away.
  const asked = useRef<NodeAccount | undefined>(undefined)
  if (confirmation != null) asked.current = confirmation
  // Its button stays as it was drawn too, and then revokes nobody.
  const revokeNow = useRef(revoke)
  revokeNow.current = revoke
  if (asked.current == null) return null
  return (
    // Kept while hidden, so it leaves along the path it came by.
    <Sheet
      visible={confirmation != null}
      onClose={close}
      closeLabel="Cancel revoke"
      closable={!busy}
      bottom={theme.rem(2)}
      style={[styles.sheet, { maxHeight: height - insets.top }]}
    >
      {/* On a short screen it is taller than its room. */}
      <ScrollView
        alwaysBounceVertical={false}
        style={styles.question}
        contentContainerStyle={styles.section}
      >
        <Text style={styles.name}>
          Revoke node access for {asked.current.displayName}?
        </Text>
        <Text style={styles.hint}>
          They will no longer manage the node. Their account, group memberships
          and game history remain.
        </Text>
      </ScrollView>
      <EasedText
        message={error === '' ? undefined : error}
        alert
        gap={theme.rem(SECTION_GAP_REM)}
        style={styles.error}
      />
      <Below after={error} style={styles.section}>
        <Button
          label="Revoke"
          accessibilityLabel="Confirm revoke"
          color={theme.dangerColor}
          busy={busy}
          eases
          onPress={() => {
            revokeNow.current()
          }}
        />
        <CancelAction
          destructivePrimary
          label="Cancel"
          disabled={busy}
          onPress={close}
        />
      </Below>
    </Sheet>
  )
}

/** An account's row by what gives it its place and its height. */
function standing(account: NodeAccount): string {
  const { userId, isNodeAdmin, canRemoveNodeRole, suspended } = account
  return `${userId} ${isNodeAdmin ? !canRemoveNodeRole : suspended}`
}

/**
 * What the rows above one are, in a number that takes in each row in turn:
 * the text of them all would grow with every row, and be kept by each.
 */
function withRow(above: number, row: string): number {
  let next = above
  for (let at = 0; at < row.length; at++)
    next = Math.imul(next ^ row.charCodeAt(at), 16777619)
  return next
}

interface RowActions {
  busy: boolean
  /** Its button was pressed: Add, or Revoke. */
  onAct: (account: NodeAccount) => void
}

/**
 * Accounts under their section's header. The list comes and goes whole; in
 * one that stays, each account does, moving those below it. Those of another
 * search are another list: they stand in it at once, and it alone eases.
 */
function AccountList({
  accounts,
  answers = '',
  ...actions
}: RowActions & {
  accounts: NodeAccount[]
  /** The search they answer. */
  answers?: string
}): React.ReactElement {
  return (
    <MovedReveal
      shown={accounts.length > 0}
      gapBefore={useTheme().rem(SECTION_GAP_REM)}
      after=""
    >
      <AccountRows key={answers} accounts={accounts} {...actions} />
    </MovedReveal>
  )
}

function AccountRows({
  accounts,
  ...actions
}: RowActions & { accounts: NodeAccount[] }): React.ReactElement {
  const rows = useLeaving(accounts, account => account.userId)
  let above = 0
  return (
    <ActionList>
      {rows.entries.map(({ key, item, shown, fresh }) => {
        const after = String(above)
        above = withRow(above, `${standing(item)} ${shown}\n`)
        return (
          <AccountRow
            key={key}
            account={item}
            shown={shown}
            appear={fresh}
            after={after}
            onGone={() => {
              rows.gone(key)
            }}
            {...actions}
          />
        )
      })}
    </ActionList>
  )
}

function AccountRow({
  account,
  shown,
  appear,
  after,
  onGone,
  busy,
  onAct
}: RowActions & {
  account: NodeAccount
  shown: boolean
  appear: boolean
  /** The rows above it, for Reduce Motion. */
  after: string
  onGone: () => void
}): React.ReactElement {
  const theme = useTheme()
  const act = (
    <Button
      label={account.isNodeAdmin ? 'Revoke' : 'Add'}
      accessibilityLabel={`${account.isNodeAdmin ? 'Revoke' : 'Add'} ${account.displayName}`}
      kind="text"
      textColor={account.isNodeAdmin ? theme.dangerColor : theme.successColor}
      disabled={
        busy ||
        (account.isNodeAdmin ? !account.canRemoveNodeRole : account.suspended)
      }
      eases
      onPress={() => {
        onAct(account)
      }}
    />
  )
  return (
    <MovedReveal shown={shown} appear={appear} after={after} onGone={onGone}>
      <ListRow
        title={account.displayName}
        titleNumberOfLines={1}
        subtitle={account.email ?? undefined}
        subtitleNumberOfLines={2}
        person={{
          userId: account.userId,
          uri: account.avatarUrl
        }}
        end={act}
      />
      <EasedText
        message={
          account.isNodeAdmin
            ? account.canRemoveNodeRole
              ? undefined
              : 'This is the final active node administrator.'
            : account.suspended
              ? 'This account is suspended.'
              : undefined
        }
        style={getStyles(theme).rowHint}
      />
    </MovedReveal>
  )
}

/** The gap in a section, and in the sheet, in rem. */
const SECTION_GAP_REM = 0.75

const getStyles = cacheStyles((theme: Theme) => ({
  /** As the screen's own column, which these stand in. */
  sections: { gap: columnSpace(theme) },
  section: { gap: theme.rem(SECTION_GAP_REM) },
  /** As tall as what it says, and no taller than its sheet has room for. */
  question: { flexGrow: 0, flexShrink: 1 },
  title: {
    color: theme.primaryTextColor,
    fontSize: theme.rem(1.5),
    fontFamily: theme.semiBoldTextFont
  },
  name: {
    color: theme.primaryTextColor,
    fontSize: theme.rem(1.125),
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.3)
  },
  rowHint: {
    paddingHorizontal: theme.rem(1),
    paddingBottom: theme.rem(0.75),
    color: theme.secondaryTextColor,
    fontSize: theme.rem(0.875)
  },
  error: { color: theme.dangerColor, fontSize: theme.rem(0.875) },
  sheet: {
    backgroundColor: theme.cardBackgroundColor,
    padding: theme.rem(theme.spaceLgRem),
    gap: theme.rem(SECTION_GAP_REM)
  }
}))
