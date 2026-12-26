import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { config } from './config.ts'

export interface Session { email: string; role: 'admin' | 'viewer'; exp: number }
export const COOKIE = 'tomato_session'
export const SESSION_HOURS = 12

export const hashPassword = (password: string, salt = randomBytes(16).toString('hex')) => `${salt}:${scryptSync(password, salt, 32).toString('hex')}`
export const checkPassword = (password: string, stored: string) =>
  timingSafeEqual(Buffer.from(hashPassword(password, stored.split(':')[0])), Buffer.from(stored))

const mac = (payload: string) => createHmac('sha256', config.sessionSecret).update(payload).digest('base64url')

export function signSession(s: Omit<Session, 'exp'>) {
  const payload = Buffer.from(JSON.stringify({ ...s, exp: Date.now() + SESSION_HOURS * 3_600_000 })).toString('base64url')
  return `${payload}.${mac(payload)}`
}

export function readSession(token: string | undefined): Session | undefined {
  if (config.skipLogin) return { email: 'local@tomato.local', role: 'admin', exp: Infinity }
  const [payload, signature] = (token ?? '').split('.')
  if (!payload || !signature) return
  const expected = Buffer.from(mac(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return
  const session = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Session
  return session.exp > Date.now() ? session : undefined
}
