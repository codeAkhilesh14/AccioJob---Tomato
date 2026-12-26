import { pino } from 'pino'
import { redactText } from './pii.ts'

/** Every string that reaches a log line goes through the PII redactor first. */
export const log = pino({
  level: process.env.LOG_LEVEL || 'info',
  timestamp: pino.stdTimeFunctions.isoTime, // epoch digits would look like a phone number to the redactor
  base: { service: process.env.SERVICE_NAME || process.argv[1]?.split(/[\\/]/).at(-2) },
  redact: ['req.headers.authorization', 'req.headers.cookie'],
  hooks: { streamWrite: (line) => redactText(line).text },
})
