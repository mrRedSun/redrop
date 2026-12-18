// Offline, dependency-free generation of TypeScript types for every component
// schema in openapi.json, the API description the server generates
// (npm run gen:api; CI checks it is current). src/lib/openapi-contract.ts
// asserts at compile time that each dashboard wire Schema matches these
// types, so a server change that the dashboard's Schemas do not follow fails
// `npm run typecheck`. --check fails on drift instead of writing.
import { emit, isMain, readSource } from './generated-files.mjs'

const SOURCE = 'openapi.json'
const OUTPUT = 'apps/dashboard/src/lib/openapi.gen.ts'
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const REF = /^#\/components\/schemas\/([^/]+)$/
// Keywords that only document a schema: they never change its TypeScript type.
const ANNOTATIONS = new Set(['description', 'example', 'examples', 'format', 'title', 'deprecated', 'readOnly', 'writeOnly', 'default'])
const KNOWN = new Set([...ANNOTATIONS, 'type', 'properties', 'required', 'items', 'additionalProperties', 'nullable', 'enum', '$ref'])

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** A component name as a TypeScript identifier: `unknown-interface` becomes `UnknownInterface`. */
export function typeName(name) {
  const pascal = name.split(/[^A-Za-z0-9]+/).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join('')
  if (!IDENTIFIER.test(pascal)) throw new Error(`${SOURCE}: schema name ${JSON.stringify(name)} has no TypeScript name`)
  return pascal
}

const propertyKey = key => (IDENTIFIER.test(key) ? key : JSON.stringify(key))

/** A JSDoc line from a description, safe inside a comment. */
function doc(schema, indent) {
  if (typeof schema.description !== 'string' || schema.description === '' || / schema$/.test(schema.description)) return ''
  return `${indent}/** ${schema.description.replace(/\*\//g, '*\\/').replace(/\s+/g, ' ').trim()} */\n`
}

/** The TypeScript type of one schema; `names` maps component names to type names. */
export function typeOf(schema, names, where, indent = '') {
  if (!isObject(schema)) throw new Error(`${SOURCE}: ${where}: expected a schema object`)
  for (const key of Object.keys(schema)) if (!KNOWN.has(key)) throw new Error(`${SOURCE}: ${where}: unsupported keyword ${key}`)
  if (schema.$ref !== undefined) {
    const match = REF.exec(schema.$ref)
    if (!match || !names.has(match[1])) throw new Error(`${SOURCE}: ${where}: unknown $ref ${schema.$ref}`)
    return names.get(match[1])
  }
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  const nullable = schema.nullable === true || types.includes('null')
  const concrete = types.filter(type => type !== 'null')
  if (concrete.length > 1) throw new Error(`${SOURCE}: ${where}: more than one non-null type`)
  let type
  switch (concrete[0]) {
    case undefined:
      if (schema.properties !== undefined) type = objectType(schema, names, where, indent)
      else type = 'unknown'
      break
    case 'string':
      type = schema.enum ? enumType(schema.enum, 'string', where) : 'string'
      break
    case 'integer':
    case 'number':
      type = schema.enum ? enumType(schema.enum, 'number', where) : 'number'
      break
    case 'boolean':
      type = 'boolean'
      break
    case 'array': {
      const item = typeOf(schema.items, names, `${where}.items`, indent)
      type = /^[A-Za-z0-9_$]+$/.test(item) ? `readonly ${item}[]` : `ReadonlyArray<${item}>`
      break
    }
    case 'object':
      type = objectType(schema, names, where, indent)
      break
    default:
      throw new Error(`${SOURCE}: ${where}: unsupported type ${concrete[0]}`)
  }
  return nullable && type !== 'unknown' ? `${type} | null` : type
}

function enumType(values, kind, where) {
  if (!Array.isArray(values) || values.length === 0 || values.some(value => typeof value !== kind)) {
    throw new Error(`${SOURCE}: ${where}: enum must list ${kind} values`)
  }
  return values.map(value => JSON.stringify(value)).join(' | ')
}

function objectType(schema, names, where, indent) {
  const properties = schema.properties ?? {}
  if (!isObject(properties)) throw new Error(`${SOURCE}: ${where}: properties must be an object`)
  const required = new Set(schema.required ?? [])
  for (const name of required) if (!Object.hasOwn(properties, name)) throw new Error(`${SOURCE}: ${where}: required ${name} is not a property`)
  const inner = `${indent}  `
  const lines = Object.entries(properties).map(([key, property]) =>
    `${doc(property, inner)}${inner}readonly ${propertyKey(key)}${required.has(key) ? '' : '?'}: ${typeOf(property, names, `${where}.${key}`, inner)}`)
  // JSON Schema admits any other member unless additionalProperties is false.
  const extra = schema.additionalProperties ?? (lines.length === 0 ? true : undefined)
  if (extra !== undefined && extra !== false) {
    // An index signature must admit the named members too, so beside them it is unknown.
    const value = extra === true || lines.length > 0 ? 'unknown' : typeOf(extra, names, `${where}.additionalProperties`, inner)
    lines.push(`${inner}readonly [key: string]: ${value}`)
  }
  return lines.length === 0 ? 'Readonly<Record<string, never>>' : `{\n${lines.join('\n')}\n${indent}}`
}

export function generate(spec) {
  const schemas = spec?.components?.schemas
  if (!isObject(schemas)) throw new Error(`${SOURCE}: expected components.schemas`)
  const names = new Map(Object.keys(schemas).map(name => [name, typeName(name)]))
  if (new Set(names.values()).size !== names.size) throw new Error(`${SOURCE}: two schema names map to one TypeScript name`)
  const blocks = Object.entries(schemas).map(([name, schema]) => {
    const type = typeOf(schema, names, name)
    const declaration = type.startsWith('{\n') && type.endsWith('}') ? `export interface ${names.get(name)} ${type}` : `export type ${names.get(name)} = ${type}`
    return `${doc(schema, '')}${declaration}`
  })
  const map = [...names].map(([name, type]) => `  readonly ${propertyKey(name)}: ${type}`).join('\n')
  return `// Generated by scripts/gen-openapi-types.mjs from openapi.json. Do not edit.
// The wire shapes the server's OpenAPI description declares, one type per
// component schema. apps/dashboard/src/lib/openapi-contract.ts checks the dashboard's
// Schemas against them at compile time.

${blocks.join('\n\n')}

/** Every component schema by its OpenAPI name. */
export interface OpenApiSchemas {
${map}
}
`
}

if (isMain(import.meta.url)) {
  const check = process.argv.includes('--check')
  await emit({ [OUTPUT]: generate(await readSource(SOURCE)) }, check, 'npm run gen:openapi-types')
}
