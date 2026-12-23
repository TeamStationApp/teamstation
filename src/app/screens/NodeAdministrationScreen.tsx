import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Switch, Text } from 'react-native'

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
import { CrossFade } from '../components/CrossFade'
import { Reveal, useLeaving } from '../components/Reveal'
import { columnSpace } from '../components/Screen'
import { Sheet } from '../components/Sheet'
import { useHeldScroll } from '../components/useHeldScroll'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  Below,
  EasedText,
  MovedReveal,
  NodeSettingsCard
} from './NodeSettingsCard'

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
    <HeldScreen>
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
      {/* They move along as the settings above them change height. */}
      <NodeSettingsCard client={client} onSettled={settingsReady}>
        {settingsSettled ? <AccountSections /> : undefined}
      </NodeSettingsCard>
      {/* A failure is said at once, while the accounts still wait. */}
      {!settingsSettled && <AccountsProblem />}
      <RevokeSheet />
    </HeldScreen>
  )
}

/** The page's scroller: what it holds is its own, and draws none of the page. */
function HeldScreen({
  children
}: {
  children: React.ReactNode
}): React.ReactElement {
  return <Screen {...useHeldScroll()}>{children}</Screen>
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
      const read =
        nodes.status === 'fulfilled' && matching.status === 'fulfilled'
      setFound(last => ({
        asked,
        accounts:
          matching.status === 'fulfilled'
            ? shownOf(matching.value, asked)
            : NONE,
        loaded: read || (last.asked === asked && last.loaded)
      }))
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
        end={
          <Switch
            accessibilityLabel="Account emails"
            value={accountMessages}
            disabled={busy || mailBusy}
            onValueChange={setMail}
          />
        }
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
      <CrossFade change={error}>
        <Text accessibilityRole="alert" style={getStyles(theme).error}>
          {error}
        </Text>
      </CrossFade>
      <Button label="Retry accounts" kind="text" onPress={retry} />
    </Reveal>
  )
}

/** The search with what it found, and who has node access. */
function AccountSections(): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const { admins, asked, search, matches, loaded, error, busy, act } =
    useAccounts()
  const currentAdmins = useMemo(() => {
    const shown = new Set(matches.map(account => account.userId))
    return admins.filter(account => !shown.has(account.userId))
  }, [admins, matches])
  const searching = asked !== ''
  // What the search says while it has no account to show.
  const hint = matches.length > 0 ? 'none' : loaded ? 'no match' : 'looking'
  // What changes the height of what is above each part, for Reduce Motion.
  const aboveAccess = `${error}\n${searching}\n${hint}\n${matches.map(standing).join('\n')}`
  return (
    <>
      <AccountSearch disabled={busy} onSearch={search} />
      <AccountsProblem />
      <MovedReveal
        shown={searching}
        gapBefore={columnSpace(theme)}
        after={error}
        style={styles.section}
      >
        <SectionHeader title="Search results" />
        <EasedText
          message={
            matches.length > 0
              ? undefined
              : loaded
                ? 'No accounts match.'
                : 'Looking for accounts…'
          }
          gap={theme.rem(SECTION_GAP_REM)}
          style={styles.hint}
        />
        <AccountList
          accounts={matches}
          answers={asked}
          after={hint}
          busy={busy}
          onAct={act}
        />
      </MovedReveal>
      <Below after={aboveAccess} style={styles.section}>
        <SectionHeader title="Node access" />
        <AccountList accounts={currentAdmins} busy={busy} onAct={act} />
      </Below>
    </>
  )
}

/** The search field. What is typed is its own, so a key press draws it alone. */
function AccountSearch({
  disabled,
  onSearch
}: {
  disabled: boolean
  /** Told what to search for once typing pauses. */
  onSearch: (asked: string) => void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const asked = useDebouncedValue(
    query.trim(),
    nodeAdministrationTiming.searchPauseMs
  )
  useEffect(() => {
    onSearch(asked)
  }, [asked, onSearch])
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
  // Whom it asked about last, still drawn as it slides away.
  const asked = useRef<NodeAccount | undefined>(undefined)
  if (confirmation != null) asked.current = confirmation
  if (asked.current == null) return null
  return (
    // Kept while hidden, so it leaves along the path it came by.
    <Sheet
      visible={confirmation != null}
      onClose={close}
      closeLabel="Cancel revoke"
      closable={!busy}
      bottom={theme.rem(2)}
      style={styles.sheet}
    >
      <Text style={styles.name}>
        Revoke node access for {asked.current.displayName}?
      </Text>
      <Text style={styles.hint}>
        They will no longer manage the node. Their account, group memberships
        and game history remain.
      </Text>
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
          onPress={revoke}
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
  after = '',
  ...actions
}: RowActions & {
  accounts: NodeAccount[]
  /** The search they answer. */
  answers?: string
  /** What comes and goes between the header and the list. */
  after?: string
}): React.ReactElement {
  return (
    <MovedReveal
      shown={accounts.length > 0}
      gapBefore={useTheme().rem(SECTION_GAP_REM)}
      after={after}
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
  return (
    <MovedReveal shown={shown} appear={appear} after={after} onGone={onGone}>
      <ListRow
        title={account.displayName}
        subtitle={account.email ?? undefined}
        subtitleNumberOfLines={2}
        person={{
          userId: account.userId,
          uri: account.avatarUrl
        }}
        end={
          <Button
            label={account.isNodeAdmin ? 'Revoke' : 'Add'}
            accessibilityLabel={`${account.isNodeAdmin ? 'Revoke' : 'Add'} ${account.displayName}`}
            kind="text"
            textColor={
              account.isNodeAdmin ? theme.dangerColor : theme.successColor
            }
            disabled={
              busy ||
              (account.isNodeAdmin
                ? !account.canRemoveNodeRole
                : account.suspended)
            }
            eases
            onPress={() => {
              onAct(account)
            }}
          />
        }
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
  section: { gap: theme.rem(SECTION_GAP_REM) },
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
