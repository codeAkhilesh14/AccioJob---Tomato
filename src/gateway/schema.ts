import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import { ApiError } from './errors.ts'

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false, addUsedSchema: false })
const compiled = new Map<string, ValidateFunction>()

function compile(schema: object) {
  const key = JSON.stringify(schema)
  let validate = compiled.get(key)
  if (!validate) {
    validate = ajv.compile(schema)
    ajv.removeSchema(schema) // Ajv would otherwise keep every caller's schema forever
    compiled.set(key, validate)
    if (compiled.size > 200) compiled.delete(compiled.keys().next().value!)
  }
  return validate
}

export interface ResponseFormat { type: string; json_schema?: { name?: string; schema?: object; strict?: boolean } }
export interface OutputCheck { schema?: object; check: (text: string) => { json: string } | { problem: string } }

/** Returns undefined when the caller did not ask for JSON. */
export function outputCheck(format?: ResponseFormat): OutputCheck | undefined {
  if (!format || format.type === 'text') return
  const schema = format.json_schema?.schema
  let validate: ValidateFunction | undefined
  if (format.type === 'json_schema') {
    if (!schema) throw new ApiError(400, 'invalid_schema', 'response_format.json_schema.schema is required.')
    try {
      validate = compile(schema)
    } catch (err) {
      throw new ApiError(400, 'invalid_schema', `The JSON schema does not compile: ${(err as Error).message}`)
    }
  }
  return {
    schema,
    check(text) {
      const raw = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch (err) {
        return { problem: `not valid JSON: ${(err as Error).message}` }
      }
      if (validate && !validate(value)) return { problem: ajv.errorsText(validate.errors, { dataVar: 'output' }) }
      return { json: raw }
    },
  }
}

export const schemaInstruction = (schema?: object) =>
  schema ? `Reply with only a JSON value that satisfies this JSON Schema, no other text:\n${JSON.stringify(schema)}` : 'Reply with only valid JSON, no other text.'
