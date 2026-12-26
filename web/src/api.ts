import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createContext, useContext } from 'react'

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: 'The server sent an unreadable reply.' }))
  if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status })
  return data
}

export const useGet = <T = any>(path: string, refresh?: number | false) => useQuery<T, Error>({ queryKey: [path], queryFn: () => call<T>('GET', path), refetchInterval: refresh })

/** Runs a change, then reloads whatever is on screen. */
export function useSend<T = any>(onDone?: (data: T) => void) {
  const client = useQueryClient()
  return useMutation<T, Error, [method: string, path: string, body?: unknown]>({
    mutationFn: (args) => call<T>(...args),
    onSuccess: (data) => { void client.invalidateQueries(); onDone?.(data) },
  })
}

export interface Me { email: string; role: 'admin' | 'viewer' }
export const MeContext = createContext<Me>({ email: '', role: 'viewer' })
export const useCanEdit = () => useContext(MeContext).role === 'admin'

export const rupees = (n: number | null | undefined) => (n == null ? '–' : `₹${n === 0 || n >= 100 ? Math.round(n).toLocaleString('en-IN') : n >= 1 ? n.toFixed(2) : n.toPrecision(2)}`)
export const count = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-IN'))
export const ms = (n: number | null | undefined) => (n == null ? '–' : n >= 10_000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n).toLocaleString('en-IN')} ms`)
export const percent = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(part && part / whole < 0.1 ? 1 : 0)}%` : '–')
export const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
