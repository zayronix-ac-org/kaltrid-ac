'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import {
  Wallet,
  Building2,
  User,
  Pencil,
  Loader2,
  Search,
  Calendar,
  ArrowUpRight,
  ArrowDownRight,
  SlidersHorizontal,
  History,
  X,
} from 'lucide-react'
import { format, subDays, startOfMonth } from 'date-fns'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/lib/auth-context'

type AccountName = 'Rashid' | 'Siyad' | 'Company'
type DatePreset = '30d' | '7d' | 'month' | 'all' | 'custom'

interface FundAccount {
  id: string
  name: AccountName
  balance: number
  updated_at: string
}

interface AccountTransaction {
  id: string
  account_name: AccountName
  transaction_type:
    | 'payment'
    | 'expense'
    | 'salary'
    | 'manual_edit'
    | 'payment_deleted'
    | 'expense_deleted'
    | 'salary_deleted'
  title: string
  amount_change: number
  balance_before: number
  balance_after: number
  reference_id: string | null
  note: string | null
  created_at: string
}

const ACCOUNT_ORDER: AccountName[] = ['Rashid', 'Siyad', 'Company']

export default function AccountsPage() {
  const { isAdmin, isFounder } = useAuth()
  const supabase = createClient()

  const [accounts, setAccounts] = useState<FundAccount[]>([])
  const [transactions, setTransactions] = useState<AccountTransaction[]>([])
  const [loadingAccounts, setLoadingAccounts] = useState(true)
  const [loadingLogs, setLoadingLogs] = useState(true)

  // Filters
  const [accountFilter, setAccountFilter] = useState<'all' | AccountName>('all')
  const [datePreset, setDatePreset] = useState<DatePreset>('30d')
  const [fromDate, setFromDate] = useState(() => format(subDays(new Date(), 30), 'yyyy-MM-dd'))
  const [toDate, setToDate] = useState(() => format(new Date(), 'yyyy-MM-dd'))
  const [search, setSearch] = useState('')

  // Manual Edit Modal
  const [editingAccount, setEditingAccount] = useState<FundAccount | null>(null)
  const [newBalanceInput, setNewBalanceInput] = useState('')
  const [editNote, setEditNote] = useState('')
  const [isSavingEdit, setIsSavingEdit] = useState(false)

  const fetchAccounts = useCallback(async () => {
    setLoadingAccounts(true)
    try {
      const { data, error } = await supabase.from('fund_accounts').select('*')
      if (error) {
        console.error('Failed to load accounts:', error)
        toast.error(`Failed to load accounts: ${error.message}`)
        return
      }
      if (data) {
        const sorted = [...data].sort(
          (a, b) => ACCOUNT_ORDER.indexOf(a.name as AccountName) - ACCOUNT_ORDER.indexOf(b.name as AccountName)
        )
        setAccounts(sorted as FundAccount[])
      }
    } finally {
      setLoadingAccounts(false)
    }
  }, [supabase])

  const fetchTransactions = useCallback(async () => {
    setLoadingLogs(true)
    try {
      let query = supabase
        .from('account_transactions')
        .select('*')
        .order('created_at', { ascending: false })

      if (accountFilter !== 'all') {
        query = query.eq('account_name', accountFilter)
      }

      const now = new Date()
      if (datePreset === '30d') {
        query = query.gte('created_at', subDays(now, 30).toISOString())
      } else if (datePreset === '7d') {
        query = query.gte('created_at', subDays(now, 7).toISOString())
      } else if (datePreset === 'month') {
        query = query.gte('created_at', startOfMonth(now).toISOString())
      } else if (datePreset === 'custom') {
        if (fromDate) {
          query = query.gte('created_at', new Date(`${fromDate}T00:00:00`).toISOString())
        }
        if (toDate) {
          query = query.lte('created_at', new Date(`${toDate}T23:59:59.999`).toISOString())
        }
      }

      const { data, error } = await query
      if (error) {
        console.error('Failed to load account history:', error)
        toast.error(`Failed to load history: ${error.message}`)
        return
      }
      setTransactions((data || []) as AccountTransaction[])
    } finally {
      setLoadingLogs(false)
    }
  }, [supabase, accountFilter, datePreset, fromDate, toDate])

  useEffect(() => {
    fetchAccounts()
  }, [fetchAccounts])

  useEffect(() => {
    fetchTransactions()
  }, [fetchTransactions])

  const openEditModal = (acc: FundAccount) => {
    setEditingAccount(acc)
    setNewBalanceInput(String(Number(acc.balance)))
    setEditNote('')
  }

  const parsedNewBalance = newBalanceInput.trim() === '' ? NaN : Number(newBalanceInput)
  const balanceDelta =
    editingAccount && !Number.isNaN(parsedNewBalance)
      ? parsedNewBalance - Number(editingAccount.balance)
      : 0

  const handleSaveBalanceEdit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isAdmin || !editingAccount || isSavingEdit) return

    if (Number.isNaN(parsedNewBalance)) {
      toast.error('Please enter a valid amount')
      return
    }

    if (balanceDelta === 0) {
      toast.info('Balance is unchanged')
      setEditingAccount(null)
      return
    }

    setIsSavingEdit(true)
    try {
      const { error } = await supabase.rpc('adjust_account_balance', {
        p_account_name: editingAccount.name,
        p_new_balance: parsedNewBalance,
        p_note: editNote.trim() || null,
      })

      if (error) {
        toast.error(error.message)
        return
      }

      const sign = balanceDelta > 0 ? '+' : '-'
      toast.success(
        `${editingAccount.name} updated (${sign}₹${Math.abs(balanceDelta).toLocaleString()})`
      )
      setEditingAccount(null)
      setEditNote('')
      await Promise.all([fetchAccounts(), fetchTransactions()])
    } catch (err: any) {
      toast.error(err.message || 'Failed to update balance')
    } finally {
      setIsSavingEdit(false)
    }
  }

  const totalCombinedBalance = useMemo(
    () => accounts.reduce((sum, a) => sum + Number(a.balance || 0), 0),
    [accounts]
  )

  const filteredTransactions = useMemo(() => {
    if (!search.trim()) return transactions
    const q = search.toLowerCase()
    return transactions.filter((tx) => {
      const displayTitle =
        isFounder && (tx.transaction_type === 'salary' || tx.transaction_type === 'salary_deleted')
          ? 'Salary Payout'
          : tx.title
      return (
        displayTitle.toLowerCase().includes(q) ||
        tx.account_name.toLowerCase().includes(q) ||
        (tx.note && tx.note.toLowerCase().includes(q))
      )
    })
  }, [transactions, search, isFounder])

  const getTypeLabel = (type: AccountTransaction['transaction_type']) => {
    switch (type) {
      case 'payment':
        return { label: 'Payment', className: 'border-emerald-500/30 text-emerald-400 bg-emerald-500/10' }
      case 'expense':
        return { label: 'Expense', className: 'border-rose-500/30 text-rose-400 bg-rose-500/10' }
      case 'salary':
        return { label: 'Salary', className: 'border-rose-500/30 text-rose-400 bg-rose-500/10' }
      case 'manual_edit':
        return { label: 'Manual Edit', className: 'border-white/15 text-zinc-300 bg-white/[0.06]' }
      case 'payment_deleted':
      case 'expense_deleted':
      case 'salary_deleted':
        return { label: 'Reversed', className: 'border-amber-500/30 text-amber-400 bg-amber-500/10' }
    }
  }

  const getAccountIcon = (name: AccountName) =>
    name === 'Company' ? <Building2 className="h-4 w-4 text-zinc-300" /> : <User className="h-4 w-4 text-zinc-300" />

  return (
    <div className="p-4 md:p-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Accounts</h1>
          <p className="text-xs text-muted-foreground mt-1">
            Track funds held across Rashid, Siyad, and Company with complete edit history.
          </p>
        </div>

        <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-card px-4 py-2.5">
          <div className="h-8 w-8 rounded-lg bg-white/[0.06] flex items-center justify-center">
            <Wallet className="h-4 w-4 text-zinc-200" />
          </div>
          <div>
            <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Total Combined</p>
            <p className="text-lg font-bold tracking-tight text-foreground">
              ₹{totalCombinedBalance.toLocaleString()}
            </p>
          </div>
        </div>
      </div>

      {/* 3 Account Cards */}
      {loadingAccounts ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-7 w-7 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-3">
          {accounts.map((acc) => {
            const isNegative = Number(acc.balance) < 0
            return (
              <Card
                key={acc.id}
                className="bg-gradient-to-br from-white/[0.03] to-transparent border-white/[0.08] hover:border-white/[0.16] transition-colors"
              >
                <CardHeader className="flex flex-row items-center justify-between pb-2">
                  <div className="flex items-center gap-2.5">
                    <div className="h-8 w-8 rounded-lg bg-white/[0.06] border border-white/[0.08] flex items-center justify-center">
                      {getAccountIcon(acc.name)}
                    </div>
                    <div>
                      <CardTitle className="text-sm font-semibold">{acc.name}</CardTitle>
                      <p className="text-[11px] text-muted-foreground">
                        {acc.name === 'Company' ? 'Company Account' : 'Founder Account'}
                      </p>
                    </div>
                  </div>

                  {isAdmin && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEditModal(acc)}
                      className="h-7 px-2.5 text-xs border-white/15 bg-white/[0.03] hover:bg-white/[0.08] cursor-pointer"
                    >
                      <Pencil className="mr-1.5 h-3 w-3" />
                      Edit
                    </Button>
                  )}
                </CardHeader>
                <CardContent className="pt-2">
                  <div
                    className={`text-3xl font-bold tracking-tight ${
                      isNegative ? 'text-rose-400' : 'text-foreground'
                    }`}
                  >
                    ₹{Number(acc.balance).toLocaleString()}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-2">
                    Updated {format(new Date(acc.updated_at), 'dd MMM yyyy, hh:mm a')}
                  </p>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* History Log Card */}
      <Card className="border-white/[0.08]">
        <CardHeader className="border-b border-border/80 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base font-semibold">Account Activity Log</CardTitle>
              <Badge variant="outline" className="text-[11px] border-white/10 text-muted-foreground">
                {filteredTransactions.length} entries
              </Badge>
            </div>

            {/* Search */}
            <div className="relative w-full lg:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search project, expense, note..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8 pr-8 h-8 text-xs bg-background/60"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Account Filter + Calendar Date Range */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            {/* Account Tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'Rashid', 'Siyad', 'Company'] as const).map((tab) => {
                const active = accountFilter === tab
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setAccountFilter(tab)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-secondary/70 text-muted-foreground hover:text-foreground hover:bg-secondary'
                    }`}
                  >
                    {tab === 'all' ? 'All Accounts' : tab}
                  </button>
                )
              })}
            </div>

            {/* Date Range Presets + Custom Calendar Inputs */}
            <div className="flex flex-wrap items-center gap-1.5">
              <Calendar className="h-3.5 w-3.5 text-muted-foreground mr-1 hidden sm:inline" />
              {(
                [
                  { id: '30d', label: 'Last 30 Days' },
                  { id: '7d', label: 'Last 7 Days' },
                  { id: 'month', label: 'This Month' },
                  { id: 'all', label: 'All Time' },
                  { id: 'custom', label: 'Custom Range' },
                ] as const
              ).map((preset) => {
                const active = datePreset === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDatePreset(preset.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-white/15 text-foreground border border-white/20'
                        : 'bg-background/50 text-muted-foreground hover:text-foreground border border-border/60'
                    }`}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
          </div>

          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-end gap-3 pt-1">
              <div className="grid gap-1">
                <Label htmlFor="from_date" className="text-[11px] text-muted-foreground">
                  From Date
                </Label>
                <Input
                  id="from_date"
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="h-8 text-xs w-40 bg-background/60"
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="to_date" className="text-[11px] text-muted-foreground">
                  To Date
                </Label>
                <Input
                  id="to_date"
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  className="h-8 text-xs w-40 bg-background/60"
                />
              </div>
            </div>
          )}
        </CardHeader>

        <CardContent className="p-0">
          {loadingLogs ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : filteredTransactions.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center px-4">
              <SlidersHorizontal className="h-8 w-8 text-muted-foreground/30 mb-3" />
              <p className="text-sm font-medium text-foreground">No account activity found</p>
              <p className="text-xs text-muted-foreground mt-1">
                Try changing the account filter or calendar date range.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[175px]">Date &amp; Time</TableHead>
                    <TableHead className="w-[120px]">Account</TableHead>
                    <TableHead>Details</TableHead>
                    <TableHead className="text-right w-[160px]">Balance</TableHead>
                    <TableHead className="text-right w-[140px]">Change</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredTransactions.map((tx) => {
                    const isPositive = Number(tx.amount_change) > 0
                    const typeBadge = getTypeLabel(tx.transaction_type)
                    const displayTitle =
                      isFounder &&
                      (tx.transaction_type === 'salary' || tx.transaction_type === 'salary_deleted')
                        ? tx.transaction_type === 'salary'
                          ? 'Salary Payout'
                          : 'Salary Reversed'
                        : tx.title

                    return (
                      <TableRow key={tx.id}>
                        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                          {format(new Date(tx.created_at), 'dd MMM yyyy, hh:mm a')}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className="text-xs font-medium border-white/15 bg-white/[0.04]"
                          >
                            {tx.account_name}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-medium text-sm text-foreground">
                                {displayTitle}
                              </span>
                              <Badge
                                variant="outline"
                                className={`text-[10px] px-1.5 py-0 h-4 ${typeBadge.className}`}
                              >
                                {typeBadge.label}
                              </Badge>
                            </div>
                            {tx.note && (
                              <span className="text-xs text-muted-foreground">{tx.note}</span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-xs text-muted-foreground whitespace-nowrap font-mono">
                          ₹{Number(tx.balance_before).toLocaleString()} →{' '}
                          <span className="text-foreground font-medium">
                            ₹{Number(tx.balance_after).toLocaleString()}
                          </span>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center justify-end gap-1 font-bold text-sm ${
                              isPositive ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {isPositive ? (
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            ) : (
                              <ArrowDownRight className="h-3.5 w-3.5" />
                            )}
                            {isPositive ? '+' : '-'}₹
                            {Math.abs(Number(tx.amount_change)).toLocaleString()}
                          </span>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Manual Balance Edit Modal */}
      <Dialog
        open={Boolean(editingAccount)}
        onOpenChange={(open) => {
          if (!open && !isSavingEdit) setEditingAccount(null)
        }}
      >
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Edit {editingAccount?.name} Balance</DialogTitle>
            <DialogDescription>
              Update the current balance manually. The exact difference and timestamp will be logged
              in the history.
            </DialogDescription>
          </DialogHeader>

          {editingAccount && (
            <form onSubmit={handleSaveBalanceEdit}>
              <div className="grid gap-4 py-4">
                <div className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3.5 py-2.5">
                  <span className="text-xs text-muted-foreground">Current Balance</span>
                  <span className="text-sm font-bold">
                    ₹{Number(editingAccount.balance).toLocaleString()}
                  </span>
                </div>

                <div className="grid gap-2">
                  <Label htmlFor="new_balance">New Balance (₹)</Label>
                  <Input
                    id="new_balance"
                    type="number"
                    step="0.01"
                    required
                    value={newBalanceInput}
                    onChange={(e) => setNewBalanceInput(e.target.value)}
                    placeholder="Enter new balance"
                  />
                </div>

                {/* Live Difference Preview */}
                {!Number.isNaN(parsedNewBalance) && balanceDelta !== 0 && (
                  <div
                    className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium flex items-center justify-between ${
                      balanceDelta > 0
                        ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-400'
                        : 'bg-rose-500/10 border-rose-500/25 text-rose-400'
                    }`}
                  >
                    <span>
                      {balanceDelta > 0
                        ? `Adding to ${editingAccount.name}`
                        : `Deducting from ${editingAccount.name}`}
                    </span>
                    <span className="font-bold text-sm">
                      {balanceDelta > 0 ? '+' : '-'}₹{Math.abs(balanceDelta).toLocaleString()}
                    </span>
                  </div>
                )}

                <div className="grid gap-2">
                  <Label htmlFor="edit_note">Note (Optional)</Label>
                  <Textarea
                    id="edit_note"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder="e.g. Transferred to company bank, cash handover..."
                    rows={3}
                  />
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={isSavingEdit}
                  onClick={() => setEditingAccount(null)}
                  className="cursor-pointer"
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isSavingEdit} className="cursor-pointer">
                  {isSavingEdit ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Saving...
                    </>
                  ) : (
                    'Update Balance'
                  )}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
