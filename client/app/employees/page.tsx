'use client'

import { showSessionRetry } from '@/components/SessionBoundary'
import { useEffect, useState, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Layout from '@/components/Layout'
import api from '@/lib/api'
import { getCurrentUser } from '@/lib/auth'
import logger from '@/lib/logger'
import { useDebounce } from '@/hooks/useDebounce'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { EmployeeRow } from '@/components/EmployeeRow'
import { useToast } from '@/components/Toast'
import ConfirmationDialog from '@/components/ConfirmationDialog'

interface Employee {
  id: string
  name: string
  email: string | null
  payroll_only: boolean
  role: string
  status: 'active' | 'inactive'
  has_pin: boolean
  pay_rate: number | null
  preferred_name?: string | null
  phone?: string | null
  job_role?: string | null
  created_at: string
  last_login_at: string | null
  last_punch_at: string | null
  is_clocked_in: boolean | null
}

function StatCard({
  label,
  value,
  hint,
}: {
  label: string
  value: string | number
  hint?: string
}) {
  return (
    <div className="min-w-0 px-2 py-3">
      <p className="text-xs font-medium text-foreground-muted">
        {label}
      </p>
      <p className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
        {value}
      </p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  )
}

export default function AdminEmployeesPage() {
  const router = useRouter()
  const toast = useToast()
  const [employees, setEmployees] = useState<Employee[]>([])
  const [loading, setLoading] = useState(false)
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [deletingEmployee, setDeletingEmployee] = useState<string | null>(null)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [employeeToDelete, setEmployeeToDelete] = useState<{ id: string; name: string } | null>(
    null
  )

  const debouncedSearchQuery = useDebounce(searchQuery, 300)

  useEffect(() => {
    const checkAdminAndFetch = async () => {
      try {
        const user = await getCurrentUser()
        if (!(user.permissions || []).includes('user_management')) {
          router.push('/dashboard')
          return
        }
        fetchEmployees()
      } catch {
        showSessionRetry()
      }
    }
    checkAdminAndFetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router])

  const fetchEmployees = async () => {
    setLoading(true)
    try {
      const response = await api.get('/users/admin/employees?limit=1000')
      logger.debug('Employees data fetched', { count: response.data?.length })
      setEmployees(response.data || [])
    } catch (error: any) {
      logger.error('Failed to fetch employees', error as Error, {
        endpoint: '/users/admin/employees',
      })
      if (error.response?.status === 403) {
        router.push('/dashboard')
      }
    } finally {
      setLoading(false)
    }
  }

  const deleteEmployee = (employeeId: string, employeeName: string) => {
    setEmployeeToDelete({ id: employeeId, name: employeeName })
    setShowDeleteConfirm(true)
  }

  const confirmDeleteEmployee = async () => {
    if (!employeeToDelete) return
    setShowDeleteConfirm(false)
    const { id } = employeeToDelete
    setEmployeeToDelete(null)

    setDeletingEmployee(id)
    try {
      await api.delete(`/users/admin/employees/${id}`)
      toast.success('Employee deleted successfully!')
      fetchEmployees()
    } catch (error: any) {
      toast.error(error.response?.data?.detail || 'Failed to delete employee')
    } finally {
      setDeletingEmployee(null)
    }
  }

  const stats = useMemo(() => {
    const active = employees.filter((e) => e.status === 'active').length
    const onShift = employees.filter((e) => e.is_clocked_in).length
    return {
      total: employees.length,
      active,
      inactive: employees.length - active,
      onShift,
    }
  }, [employees])

  const filteredEmployees = useMemo(() => {
    return employees.filter((emp) => {
      if (statusFilter !== 'all' && emp.status !== statusFilter) {
        return false
      }

      if (debouncedSearchQuery.trim()) {
        const query = debouncedSearchQuery.toLowerCase()
        return (
          emp.name.toLowerCase().includes(query) ||
          (emp.payroll_only ? 'payroll only' : emp.email || '').toLowerCase().includes(query) ||
          (emp.preferred_name || '').toLowerCase().includes(query) ||
          (emp.job_role || '').toLowerCase().includes(query)
        )
      }

      return true
    })
  }, [employees, statusFilter, debouncedSearchQuery])

  return (
    <Layout>
      <div className="relative mx-auto max-w-6xl">

        <div className="relative space-y-8 pb-8">
          <header className="workspace-title">
            <div>
              <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="text-xs font-medium text-foreground-muted">
                    Team
                  </p>
                  <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
                    Employees
                  </h1>
                  <p className="mt-2 max-w-lg text-sm leading-relaxed text-foreground-muted">
                    Manage employee profiles, access and pay.
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-stretch gap-3 sm:items-end">
                  {stats.onShift > 0 && (
                    <div className="sm:text-right">
                      <p className="text-xs font-medium text-foreground-muted">
                        On shift
                      </p>
                      <p className="mt-1 text-3xl font-semibold leading-none tracking-tight tabular-nums text-foreground-muted sm:text-4xl">
                        {stats.onShift}
                      </p>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => router.push('/employees/create')}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-white shadow-none hover:bg-accent-hover"
                  >
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 4v16m8-8H4"
                      />
                    </svg>
                    Add employee
                  </button>
                </div>
              </div>
            </div>
          </header>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Total" value={stats.total} hint="All team members" />
            <StatCard label="Active" value={stats.active} hint="Can clock in" />
            <StatCard label="On shift" value={stats.onShift} hint="Clocked in now" />
            <StatCard label="Inactive" value={stats.inactive} hint="Disabled accounts" />
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center gap-3">
            <div className="relative flex-1 max-w-md">
              <svg
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-foreground-muted"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-4.35-4.35M11 18a7 7 0 100-14 7 7 0 000 14z"
                />
              </svg>
              <input
                type="search"
                placeholder="Search name, email, or title…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-surface border border-border rounded-lg pl-10 pr-3 py-2.5 text-sm text-slate-900 placeholder:text-foreground-subtle shadow-none focus:outline-none focus:ring-2 focus:ring-accent focus:border-slate-300"
                aria-label="Search employees"
              />
            </div>
            <div className="inline-flex rounded-lg border border-border bg-surface p-1 shadow-none">
              {(['all', 'active', 'inactive'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setStatusFilter(f)}
                  aria-pressed={statusFilter === f}
                  className={`px-3.5 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                    statusFilter === f
                      ? 'bg-accent/10 text-accent'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'active' ? 'Active' : 'Inactive'}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <TableSkeleton rows={6} columns={8} />
          ) : (
            <div className="overflow-hidden rounded-lg border border-border bg-surface shadow-none">
              <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Directory</p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {filteredEmployees.length}{' '}
                    {filteredEmployees.length === 1 ? 'person' : 'people'}
                    {statusFilter !== 'all' || debouncedSearchQuery.trim()
                      ? ' matching filters'
                      : ''}
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-100 bg-slate-50/80">
                      <th className="px-5 py-3 text-left text-xs font-medium text-foreground-muted">
                        Employee
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        Role
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        Status
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        Clock
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        PIN
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        Pay
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-medium text-foreground-muted">
                        Last punch
                      </th>
                      <th className="px-5 py-3 text-center text-xs font-medium text-foreground-muted">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredEmployees.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-16">
                          <div className="flex flex-col items-center justify-center text-center">
                            <p className="text-sm font-semibold text-foreground">
                              {employees.length ? 'No matching employees' : 'No employees yet'}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                if (!employees.length) return router.push('/employees/create')
                                setSearchQuery('')
                                setStatusFilter('all')
                              }}
                              className="mt-4 rounded-md bg-accent px-4 py-3 text-sm font-medium text-white hover:bg-accent-hover"
                            >
                              {employees.length ? 'Clear filters' : 'Add employee'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredEmployees.map((employee) => (
                        <EmployeeRow
                          key={employee.id}
                          employee={employee}
                          onEdit={(emp) => router.push(`/employees/${emp.id}?edit=1`)}
                          onDelete={deleteEmployee}
                          deletingEmployee={deletingEmployee}
                        />
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <ConfirmationDialog
            isOpen={showDeleteConfirm}
            title="Delete Employee"
            message={
              employeeToDelete
                ? `Are you sure you want to delete ${employeeToDelete.name}? This action cannot be undone and will delete all associated time entries, leave requests, and sessions.`
                : ''
            }
            confirmText="Delete"
            cancelText="Cancel"
            type="warning"
            onConfirm={confirmDeleteEmployee}
            onCancel={() => {
              setShowDeleteConfirm(false)
              setEmployeeToDelete(null)
            }}
          />
        </div>
      </div>
    </Layout>
  )
}
