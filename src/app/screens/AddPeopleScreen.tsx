import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import {
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import { parseEmailList } from '../../common/emailList'
import type { GroupRef } from '../../common/groupCreation'
import type { RoleFlag } from '../../common/roles'
import { Button, Card, Screen, TextField } from '../components'
import { CancelAction } from '../components/CancelAction'
import { DisabledFade } from '../components/DisabledFade'
import { Reveal } from '../components/Reveal'
import { RoleSwitches } from '../components/RoleSwitches'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  PeopleAccountSearch,
  type SelectedAccount
} from './PeopleAccountSearch'

interface Failure {
  /** Whose it is: two accounts can have one name. */
  key: string
  email: string
  message: string
}

export function AddPeopleScreen({
  client,
  group,
  scopeName,
  admin = false,
  onDone,
  onCancel
}: {
  client: TeamStationClient
  group: GroupRef
  scopeName: string
  /** Opens with Admin checked, as Add Admin opens it. */
  admin?: boolean
  onDone: (notice?: string) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const [addresses, setAddresses] = useState('')
  const [selected, setSelected] = useState<SelectedAccount[]>([])
  const [roles, setRoles] = useState<{ admin: boolean; flags: RoleFlag[] }>({
    admin,
    flags: []
  })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Failure[]>([])
  const [notice, setNotice] = useState('')
  const keys = useRef(new Map<string, string>())
  const working = useRef(false)
  const begin = useLatestRequest()
  // Read by the account results alone, on the UI thread: a scroll draws nothing.
  const scrolled = useSharedValue(0)
  const handleScroll = useAnimatedScrollHandler(event => {
    scrolled.value = event.contentOffset.y
  })
  useEffect(() => {
    begin()
    setSelected([])
  }, [group.kind, group.id, begin])
  const parsed = parseEmailList(addresses)
  const unready =
    (parsed.valid.length === 0 && selected.length === 0) ||
    parsed.invalid.length > 0
  const send = async (): Promise<void> => {
    if (working.current || unready) return
    working.current = true
    setBusy(true)
    setErrors([])
    setNotice('')
    const current = begin()
    let added = 0
    let invited = 0
    const failedAccounts: SelectedAccount[] = []
    const counted = new Set<string>()
    const labels = new Map<string, string>()
    const failed: Failure[] = []
    try {
      for (const account of selected) {
        if (!current()) return
        const body = JSON.stringify({ group, userId: account.userId, roles })
        let key = keys.current.get(body)
        if (key == null) {
          key = `people-${Date.now()}-${Math.random().toString(36).slice(2)}`
          keys.current.set(body, key)
        }
        try {
          const result = await client.addPersonAccount(group, account.userId, {
            ...roles,
            idempotencyKey: key
          })
          labels.set(account.userId, account.displayName)
          if (result.person != null) counted.add(result.person.userId)
          if (result.added) added++
        } catch (error) {
          failedAccounts.push(account)
          failed.push({
            key: account.userId,
            email: account.displayName,
            message:
              error instanceof Error
                ? error.message
                : 'Account could not be added. Try again.'
          })
        }
      }
      const failedAddresses: string[] = []
      for (const email of parsed.valid) {
        if (!current()) return
        const body = JSON.stringify({ group, email, roles })
        let key = keys.current.get(body)
        if (key == null) {
          key = `people-${Date.now()}-${Math.random().toString(36).slice(2)}`
          keys.current.set(body, key)
        }
        try {
          const result = await client.addPerson(group.kind, group.id, email, {
            ...roles,
            idempotencyKey: key
          })
          if (
            result.added &&
            (result.person == null || !counted.has(result.person.userId))
          )
            added++
          const identity = result.person?.userId ?? email
          if (!labels.has(identity)) labels.set(identity, email)
          if (result.person != null) counted.add(result.person.userId)
          else if (result.invited != null) invited++
        } catch (error) {
          failedAddresses.push(email)
          failed.push({
            key: email,
            email,
            message:
              error instanceof Error
                ? error.message
                : 'Invitation could not be sent. Try again.'
          })
        }
      }
      if (!current()) return
      if (failed.length === 0)
        onDone(
          `${scopeName}: Added ${added}, invited ${invited} — ${[...labels.values()].join(', ')}`
        )
      else {
        setAddresses(failedAddresses.join(', '))
        setSelected(failedAccounts)
        setErrors(failed)
        setNotice(`Added ${added}, invited ${invited}, ${failed.length} failed`)
      }
    } finally {
      working.current = false
      if (current()) setBusy(false)
    }
  }
  // Kept through the keys typed to correct them.
  const failures = useMemo(
    () => (
      <View style={styles.page}>
        {errors.map(({ key, email, message }) => (
          <Text key={key} accessibilityRole="alert" style={styles.error}>
            {email}: {message}
          </Text>
        ))}
      </View>
    ),
    [errors, styles]
  )
  return (
    <Screen onScroll={handleScroll}>
      <View style={styles.page}>
        <Text accessibilityRole="header" style={styles.title}>
          Add People
        </Text>
        <Text style={styles.hint}>{scopeName}</Text>
        <Card>
          <View style={styles.accountSearch}>
            <PeopleAccountSearch
              client={client}
              scrolled={scrolled}
              group={group}
              selected={selected}
              onChange={setSelected}
              disabled={busy}
            />
          </View>
          <TextField
            label="E-mail addresses"
            value={addresses}
            onChangeText={setAddresses}
            multiline
            disabled={busy}
            placeholder="parent@example.com, coach@example.com"
          />
          <Text style={styles.hint}>
            Enter one address, or several separated by commas. Everybody you add
            gets the roles below. Somebody with an account is added at once;
            anybody else receives an invitation lasting seven days.
          </Text>
          <Reveal shown={parsed.invalid.length > 0} resizes>
            <Text accessibilityRole="alert" style={styles.error}>
              Invalid addresses: {parsed.invalid.join(', ')}
            </Text>
          </Reveal>
          <RoleSwitches
            scopeKind={group.kind}
            scopeName={scopeName}
            admin={roles.admin}
            flags={roles.flags}
            busy={busy}
            onChange={setRoles}
            spectator={
              group.kind === 'team'
                ? lstrings.role_spectator_detail_team
                : group.kind === 'league'
                  ? lstrings.role_spectator_detail_league
                  : lstrings.role_spectator_detail
            }
          />
        </Card>
        {/* One for them all: a lost connection fails every address of a list. */}
        <Reveal shown={errors.length > 0} gapBefore={gap}>
          {failures}
        </Reveal>
        <Reveal shown={notice !== ''} gapBefore={gap}>
          <Text style={styles.hint}>{notice}</Text>
        </Reveal>
        <DisabledFade disabled={busy || unready}>
          <Button
            label="Add people"
            testID="add-people-submit"
            block
            busy={busy}
            disabled={unready}
            style={LIT}
            onPress={() => {
              send().catch(() => undefined)
            }}
          />
        </DisabledFade>
        <DisabledFade disabled={busy}>
          <CancelAction label="Cancel" disabled={busy} lit onPress={onCancel} />
        </DisabledFade>
      </View>
    </Screen>
  )
}
// Its `DisabledFade` owns its opacity.
const LIT = { opacity: 1 }

const getStyles = cacheStyles((theme: Theme) => ({
  page: { gap: theme.rem(1) },
  accountSearch: { paddingBottom: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    fontFamily: theme.semiBoldTextFont,
    color: theme.primaryTextColor
  },
  hint: { fontSize: theme.rem(0.875), color: theme.secondaryTextColor },
  error: { color: theme.dangerColor }
}))
