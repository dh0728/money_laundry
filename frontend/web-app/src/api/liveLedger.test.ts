import { afterEach, expect, it, vi } from 'vitest'
import { fetchLedgerAccounts, fetchLedgerOwners, fetchLedgerTransactions } from './liveLedger'

afterEach(() => vi.restoreAllMocks())

it('소유주 유형 조건은 소유주·계좌 목록에만 보내고 거래 목록에는 보내지 않는다', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })))
  const filters = { query: '김', ownerTypes: ['Sole Proprietorship', 'OTHER'] }
  await fetchLedgerOwners(filters)
  await fetchLedgerAccounts(filters)
  await fetchLedgerTransactions(filters, 'account-a')
  const [owners, accounts, transactions] = fetcher.mock.calls.map(([url]) => new URL(String(url), 'http://local'))
  expect(owners.pathname.endsWith('/ledger/owners')).toBe(true)
  expect(owners.searchParams.getAll('ownerTypes')).toEqual(['Sole Proprietorship', 'OTHER'])
  expect(accounts.searchParams.getAll('ownerTypes')).toEqual(['Sole Proprietorship', 'OTHER'])
  // 거래 목록에 보내면 서버가 400을 준다.
  expect(transactions.pathname.endsWith('/ledger/transactions')).toBe(true)
  expect(transactions.searchParams.has('ownerTypes')).toBe(false)
  expect(transactions.searchParams.get('query')).toBe('김')
  expect(transactions.searchParams.get('account')).toBe('account-a')
})

it('유형을 고르지 않으면 조건을 붙이지 않는다', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    new Response(JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })))
  await fetchLedgerOwners({ query: '김' })
  expect(new URL(String(fetcher.mock.calls[0][0]), 'http://local').searchParams.has('ownerTypes')).toBe(false)
})
