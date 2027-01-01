'use client'

import { ReactNode } from 'react'
import { FieldErrors, UseFormRegister } from 'react-hook-form'
import { z } from 'zod'
import { FormField, Input, Select } from '@/components/FormField'
import { ButtonSpinner } from '@/components/LoadingSpinner'

export const EMPLOYEE_ROLE_OPTIONS = [
  { value: 'FRONTDESK', label: 'Front Desk' },
  { value: 'MAINTENANCE', label: 'Maintenance' },
  { value: 'HOUSEKEEPING', label: 'Housekeeping' },
  { value: 'RESTAURANT', label: 'Restaurant' },
  { value: 'SECURITY', label: 'Security' },
  { value: 'MANAGER', label: 'Manager' },
  { value: 'ADMIN', label: 'Administrator' },
] as const

export const PAY_METHOD_OPTIONS = [
  { value: 'HOURLY', label: 'Hourly' },
  { value: 'SALARIED', label: 'Salaried' },
  { value: 'PER_ROOM', label: 'Per room' },
] as const

export type PayMethodValue = (typeof PAY_METHOD_OPTIONS)[number]['value']

const payMethodEnum = z.enum(['HOURLY', 'PER_ROOM', 'SALARIED'])

const roleEnum = z.enum([
  'MAINTENANCE',
  'FRONTDESK',
  'HOUSEKEEPING',
  'RESTAURANT',
  'SECURITY',
  'MANAGER',
  'ADMIN',
])

const optionalPin = z
  .string()
  .optional()
  .refine((val) => !val || val.length === 0 || /^\d{4}$/.test(val), {
    message: 'PIN must be 4 digits',
  })

const optionalPayRate = z
  .string()
  .optional()
  .or(z.literal(''))
  .refine(
    (val) => {
      if (!val || val === '') return true
      const num = parseFloat(val)
      return !isNaN(num) && num >= 0
    },
    { message: 'Pay rate must be a valid non-negative number' }
  )

export const createEmployeeSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required'),
    preferred_name: z.string().max(100).optional().or(z.literal('')),
    payroll_only: z.boolean().default(false),
    email: z.string().optional(),
    phone: z.string().max(30).optional().or(z.literal('')),
    role: roleEnum.default('FRONTDESK'),
    pin: z.string().optional(),
    job_role: z.string().max(255).optional().or(z.literal('')),
    payment_method: z.enum(['', 'Cash', 'Check', 'Direct Deposit']).optional(),
    pay_method: payMethodEnum.default('HOURLY'),
    pay_rate: optionalPayRate,
  })
  .superRefine((data, ctx) => {
    if (!data.payroll_only) {
      if (!z.string().trim().email().safeParse(data.email).success) {
        ctx.addIssue({ code: 'custom', path: ['email'], message: 'Enter a valid email address' })
      }
      if (!optionalPin.safeParse(data.pin).success) {
        ctx.addIssue({ code: 'custom', path: ['pin'], message: 'PIN must be 4 digits' })
      }
    } else if (data.role === 'ADMIN') {
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'Choose an employee role' })
    }
    if (data.pay_method === 'SALARIED' && !(Number(data.pay_rate) > 0)) {
      ctx.addIssue({ code: 'custom', path: ['pay_rate'], message: 'Enter the fixed salary per pay period' })
    }
    if (data.pay_method === 'PER_ROOM' && data.role !== 'HOUSEKEEPING') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pay_method'],
        message: 'Per room pay is only available for Housekeeping',
      })
    }
  })

export const editEmployeeSchema = z
  .object({
    name: z.string().min(1, 'Name is required'),
    preferred_name: z.string().max(100).optional().or(z.literal('')),
    phone: z.string().max(30).optional().or(z.literal('')),
    status: z.enum(['active', 'inactive']),
    role: roleEnum.optional(),
    pin: z
      .string()
      .optional()
      .or(z.literal(''))
      .refine((val) => !val || val === '' || /^\d{4}$/.test(val), {
        message: 'PIN must be 4 digits',
      }),
    job_role: z.string().max(255).optional().or(z.literal('')),
    payment_method: z.enum(['', 'Cash', 'Check', 'Direct Deposit']).optional(),
    pay_method: payMethodEnum.default('HOURLY'),
    pay_rate: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.pay_method === 'SALARIED' && !(Number(data.pay_rate) > 0)) {
      ctx.addIssue({ code: 'custom', path: ['pay_rate'], message: 'Enter the fixed salary per pay period' })
    }
    if (data.pay_method === 'PER_ROOM' && data.role && data.role !== 'HOUSEKEEPING') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pay_method'],
        message: 'Per room pay is only available for Housekeeping',
      })
    }
  })

export type CreateEmployeeFormValues = z.infer<typeof createEmployeeSchema>
export type EditEmployeeFormValues = z.infer<typeof editEmployeeSchema>

type FormValues = CreateEmployeeFormValues | EditEmployeeFormValues

interface EmployeeFormProps {
  payrollOnly?: boolean
  mode: 'create' | 'edit'
  register: UseFormRegister<any>
  errors: FieldErrors<FormValues>
  emailReadOnly?: string
  hasPin?: boolean
  submitting?: boolean
  onCancel?: () => void
  submitLabel?: string
  cancelLabel?: string
  showActions?: boolean
  /** Watched pay_method for dynamic rate labels */
  payMethod?: PayMethodValue
  clearPayRate: () => void
  /** Watched role — Per room is only offered for Housekeeping */
  role?: string
}

function Section({
  title,
  description,
  step,
  children,
}: {
  title: string
  description?: string
  step?: string
  children: ReactNode
}) {
  return (
    <section className="rounded-lg border border-border bg-surface p-5 sm:p-6 shadow-none">
      <div className="mb-5 flex items-start gap-3">
        {step ? (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-[11px] font-semibold tabular-nums text-white">
            {step}
          </span>
        ) : (
          <div className="mt-0.5 h-8 w-1 rounded-sm bg-slate-900 shrink-0" aria-hidden />
        )}
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-slate-900">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">{children}</div>
    </section>
  )
}

export default function EmployeeForm({
  payrollOnly = false,
  mode,
  register,
  errors,
  emailReadOnly,
  hasPin,
  submitting = false,
  onCancel,
  submitLabel,
  cancelLabel = 'Cancel',
  showActions = true,
  payMethod = 'HOURLY',
  clearPayRate,
  role,
}: EmployeeFormProps) {
  const isCreate = mode === 'create'
  const createErrors = errors as FieldErrors<CreateEmployeeFormValues>
  const editErrors = errors as FieldErrors<EditEmployeeFormValues>
  const isHousekeeping = role === 'HOUSEKEEPING'
  const isPerRoom = isHousekeeping && payMethod === 'PER_ROOM'
  const salaried = payMethod === 'SALARIED'
  const payRateLabel = salaried ? 'Salary per pay period ($)' : isPerRoom ? 'Per-room rate' : 'Hourly pay rate'
  const payRateHint = salaried ? 'Fixed amount regardless of hours worked' : isPerRoom
    ? 'Dollars per room cleaned (optional)'
    : 'Dollars per hour (optional)'
  const payMethodOptions = isHousekeeping
    ? PAY_METHOD_OPTIONS
    : PAY_METHOD_OPTIONS.filter((opt) => opt.value !== 'PER_ROOM')

  return (
    <div className="space-y-5">
      <Section
        step={isCreate ? '01' : undefined}
        title="Identity"
        description="Legal name and how they appear to the team."
      >
        <FormField
          label="Full name"
          required
          error={isCreate ? createErrors.name?.message : editErrors.name?.message}
        >
          <Input {...register('name')} error={!!(isCreate ? createErrors.name : editErrors.name)} />
        </FormField>

        <FormField
          label="Preferred name"
          hint="Optional display name"
          error={
            isCreate ? createErrors.preferred_name?.message : editErrors.preferred_name?.message
          }
        >
          <Input
            {...register('preferred_name')}
            error={!!(isCreate ? createErrors.preferred_name : editErrors.preferred_name)}
            placeholder="Optional"
          />
        </FormField>

        {!payrollOnly && (
          <FormField
            label="Email"
            required={isCreate}
            hint={isCreate ? 'Must be unique' : 'Email cannot be changed'}
            error={isCreate ? createErrors.email?.message : undefined}
            className="sm:col-span-2"
          >
            {isCreate ? (
              <Input {...register('email')} type="email" error={!!createErrors.email} />
            ) : (
              <Input
                type="email"
                value={emailReadOnly || ''}
                disabled
                className="bg-slate-50 text-slate-500 cursor-not-allowed"
              />
            )}
          </FormField>
        )}

        <FormField
          label="Phone"
          error={isCreate ? createErrors.phone?.message : editErrors.phone?.message}
        >
          <Input
            {...register('phone')}
            type="tel"
            error={!!(isCreate ? createErrors.phone : editErrors.phone)}
            placeholder="Optional"
          />
        </FormField>
      </Section>

      <Section
        step={isCreate ? '02' : undefined}
        title={payrollOnly ? 'Role' : 'Role & access'}
        description={payrollOnly ? undefined : 'What they can do in ClockInn and at the kiosk.'}
      >
        <FormField
          label="Role"
          required={isCreate}
          error={isCreate ? createErrors.role?.message : editErrors.role?.message}
        >
          <Select {...register('role')} error={!!(isCreate ? createErrors.role : editErrors.role)}>
            {EMPLOYEE_ROLE_OPTIONS.filter(opt => !payrollOnly || opt.value !== 'ADMIN').map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </FormField>

        {!isCreate && (
          <FormField label="Status" required error={editErrors.status?.message}>
            <Select {...register('status')} error={!!editErrors.status}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
          </FormField>
        )}

        {!payrollOnly && (
          <FormField
            label="PIN"
            hint={
              isCreate
                ? '4-digit PIN for kiosk access (optional)'
                : hasPin
                  ? 'Leave empty to keep current PIN, or enter a new 4-digit PIN'
                  : 'Enter a 4-digit PIN or leave empty'
            }
            error={isCreate ? createErrors.pin?.message : editErrors.pin?.message}
          >
            <Input
              {...register('pin')}
              type="text"
              inputMode="numeric"
              maxLength={4}
              error={!!(isCreate ? createErrors.pin : editErrors.pin)}
              placeholder={isCreate ? 'Optional' : '••••'}
            />
          </FormField>
        )}
      </Section>

      <Section
        step={isCreate ? '03' : undefined}
        title="Job & pay"
        description={isCreate ? 'Optional employment details.' : undefined}
      >
        <FormField
          label="Job title"
          error={isCreate ? createErrors.job_role?.message : editErrors.job_role?.message}
        >
          <Input
            {...register('job_role')}
            error={!!(isCreate ? createErrors.job_role : editErrors.job_role)}
            placeholder="e.g. Front desk lead"
          />
        </FormField>

        <FormField
          label="Pay basis"
          error={isCreate ? createErrors.pay_method?.message : editErrors.pay_method?.message}
        >
          <Select
            aria-label="Pay basis"
            {...register('pay_method', { onChange: clearPayRate })}
            error={!!(isCreate ? createErrors.pay_method : editErrors.pay_method)}
          >
            {payMethodOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        </FormField>

        <FormField label="Payment method">
          <Select {...register('payment_method')}>
            <option value="">Not set</option>
            <option>Cash</option>
            <option>Check</option>
            <option>Direct Deposit</option>
          </Select>
        </FormField>

        <FormField
          label={payRateLabel}
          required={salaried}
          hint={payRateHint}
          error={isCreate ? createErrors.pay_rate?.message : editErrors.pay_rate?.message}
        >
          <Input
            aria-label={payRateLabel}
            {...register('pay_rate')}
            type="number"
            step="0.01"
            min={salaried ? "0.01" : "0"}
            required={salaried}
            error={!!(isCreate ? createErrors.pay_rate : editErrors.pay_rate)}
            placeholder="0.00"
          />
        </FormField>
      </Section>

      {isCreate && !payrollOnly && (
        <section className="flex gap-3 border-t border-border py-6 text-sm">
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-border-subtle text-xs font-semibold">04</span>
          <div>
            <h2 className="font-semibold">Password invite</h2>
            <p className="mt-1 leading-relaxed text-foreground-muted">
              We’ll email the employee a link to set their password when you create the account.
            </p>
          </div>
        </section>
      )}

      {showActions && (
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 border-t border-border pt-5">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="px-4 py-2.5 bg-surface border border-border hover:bg-slate-50 text-foreground text-sm font-medium rounded-lg transition-colors disabled:opacity-50 shadow-none"
            >
              {cancelLabel}
            </button>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center gap-2 shadow-none shadow-slate-900/20"
          >
            {submitting && <ButtonSpinner />}
            {submitting
              ? isCreate
                ? 'Creating…'
                : 'Saving…'
              : submitLabel || (isCreate ? 'Create employee' : 'Save changes')}
          </button>
        </div>
      )}
    </div>
  )
}

/** Build API payload from create form values. */
export function toCreatePayload(data: CreateEmployeeFormValues) {
  const role = data.role
  const payMethod =
    role !== 'HOUSEKEEPING' && data.pay_method === 'PER_ROOM' ? 'HOURLY' : data.pay_method || 'HOURLY'
  const payload: Record<string, unknown> = {
    name: data.name.trim(),
    payroll_only: data.payroll_only,
    ...(!data.payroll_only && { email: data.email?.trim(), pin: data.pin || undefined }),
    role,
    preferred_name: data.preferred_name?.trim() || undefined,
    phone: data.phone?.trim() || undefined,
    job_role: data.job_role?.trim() || undefined,
    payment_method: data.payment_method || null,
    pay_method: payMethod,
  }
  if (data.pay_rate !== undefined && data.pay_rate !== '') {
    const num = parseFloat(data.pay_rate)
    if (!isNaN(num)) payload.pay_rate = num
  }
  return payload
}

/** Build API payload from edit form values. */
export function toUpdatePayload(data: EditEmployeeFormValues) {
  const role = data.role
  const payMethod =
    role !== 'HOUSEKEEPING' && data.pay_method === 'PER_ROOM' ? 'HOURLY' : data.pay_method || 'HOURLY'
  const payload: Record<string, unknown> = {
    name: data.name.trim(),
    status: data.status,
    role,
    preferred_name: data.preferred_name?.trim() ?? '',
    phone: data.phone?.trim() ?? '',
    job_role: data.job_role?.trim() ?? '',
    payment_method: data.payment_method || null,
    pay_method: payMethod,
  }
  if (data.pin !== undefined && data.pin !== '') {
    payload.pin = data.pin
  }
  if (data.pay_rate !== undefined && data.pay_rate !== '') {
    const num = parseFloat(data.pay_rate)
    if (!isNaN(num)) payload.pay_rate = num
  }
  return payload
}

export function payMethodLabel(method?: string | null) {
  if (method === 'SALARIED') return 'Salaried'
  if (method === 'PER_ROOM') return 'Per room'
  return 'Hourly'
}

export function formatPayRateDisplay(rate: number | null | undefined, method?: string | null) {
  if (rate == null) return '—'
  const amount = `$${rate.toFixed(2)}`
  if (method === 'SALARIED') return `${amount}/period`
  return method === 'PER_ROOM' ? `${amount}/room` : `${amount}/hr`
}

export function payRateHintLabel(method?: string | null) {
  if (method === 'SALARIED') return 'per pay period'
  return method === 'PER_ROOM' ? 'per room' : 'per hour'
}
