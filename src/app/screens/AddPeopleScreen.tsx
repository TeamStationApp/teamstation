import React, { useEffect, useRef, useState } from 'react'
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
import { RoleSwitches } from '../components/RoleSwitches'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  PeopleAccountSearch,
  type SelectedAccount
} from './PeopleAccountSearch'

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
  const styles = getStyles(useTheme())
  const [addresses, setAddresses] = useState('')
  const [selected, setSelected] = useState<SelectedAccount[]>([])
  const [roles, setRoles] = useState<{ admin: boolean; flags: RoleFlag[] }>({
    admin,
    flags: []
  })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<
    Array<{ email: string; message: string }>
  >([])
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
  const send = async (): Promise<void> => {
    if (
      working.current ||
      (parsed.valid.length === 0 && selected.length === 0) ||
      parsed.invalid.length > 0
    )
      return
    working.current = true
    setBusy(true)
    setErrors([])
    const current = begin()
    let added = 0
    let invited = 0
    const failedAccounts: SelectedAccount[] = []
    const counted = new Set<string>()
    const labels = new Map<string, string>()
    const failed: Array<{ email: string; message: string }> = []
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
          {parsed.invalid.length > 0 && (
            <Text accessibilityRole="alert" style={styles.error}>
              Invalid addresses: {parsed.invalid.join(', ')}
            </Text>
          )}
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
        {errors.map(row => (
          <Text key={row.email} accessibilityRole="alert" style={styles.error}>
            {row.email}: {row.message}
          </Text>
        ))}
        {notice !== '' && <Text style={styles.hint}>{notice}</Text>}
        <Button
          label="Add people"
          testID="add-people-submit"
          block
          busy={busy}
          disabled={
            (parsed.valid.length === 0 && selected.length === 0) ||
            parsed.invalid.length > 0
          }
          onPress={() => {
            send().catch(() => undefined)
          }}
        />
        <CancelAction label="Cancel" disabled={busy} onPress={onCancel} />
      </View>
    </Screen>
  )
}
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
