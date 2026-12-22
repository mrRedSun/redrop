// Offline, dependency-free generation of one Effect Schema for every
// component schema in openapi.json, the API description the server generates
// (npm run gen:api; CI checks it is current). The dashboard's feature
// schemas use these directly or refine them, so each wire shape is described
// once, by the server. --check fails on drift instead of writing.
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = 'openapi.json'
const OUTPUT = 'apps/dashboard/src/lib/openapi.gen.ts'
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const REF = /^#\/components\/schemas\/([^/]+)$/
// Keywords that only document a schema: they never change what it decodes.
const ANNOTATIONS = new Set(['description', 'example', 'examples', 'title', 'deprecated', 'readOnly', 'writeOnly', 'default'])
const KNOWN = new Set([...ANNOTATIONS, 'format', 'type', 'properties', 'required', 'items', 'additionalProperties', 'nullable', 'enum', '$ref'])
// Tree shaking drops a schema the dashboard never uses only when every call building it is marked pure.
const PURE = '/*#__PURE__*/ '

type JsonSchema = { readonly [key: string]: unknown }

const isObject = (value: unknown): value is JsonSchema => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const fail = (where: string, message: string): never => {
  throw new Error(`${SOURCE}: ${where}: ${message}`)
}
const call = (fn: string, ...args: ReadonlyArray<string>) => `${PURE}Schema.${fn}(${args.join(', ')})`

/** A component name as a TypeScript identifier: `unknown-interface` becomes `UnknownInterface`. */
export function schemaName(name: string): string {
  const pascal = name.split(/[^A-Za-z0-9]+/).filter(Boolean).map(part => part[0].toUpperCase() + part.slice(1)).join('')
  if (!IDENTIFIER.test(pascal)) fail(name, 'schema name has no TypeScript name')
  return pascal
}

const propertyKey = (key: string) => (IDENTIFIER.test(key) ? key : JSON.stringify(key))

/** A JSDoc line from a description, safe inside a comment. */
function doc(schema: JsonSchema, indent: string): string {
  const text = schema.description
  if (typeof text !== 'string' || text === '' || / schema$/.test(text)) return ''
  return `${indent}/** ${text.replace(/\*\//g, '*\\/').replace(/\s+/g, ' ').trim()} */\n`
}

/** The components a schema refers to, for declaring them first. */
function refs(schema: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const item of schema) refs(item, found)
  else if (isObject(schema)) {
    if (typeof schema.$ref === 'string') {
      const match = REF.exec(schema.$ref)
      if (match) found.add(match[1])
    }
    for (const value of Object.values(schema)) refs(value, found)
  }
  return found
}

/** The Effect Schema expression of one schema; `names` maps component names to their constants. */
export function schemaOf(schema: unknown, names: ReadonlyMap<string, string>, where: string, indent = ''): string {
  if (!isObject(schema)) return fail(where, 'expected a schema object')
  for (const key of Object.keys(schema)) if (!KNOWN.has(key)) fail(where, `unsupported keyword ${key}`)
  if (schema.$ref !== undefined) {
    const match = typeof schema.$ref === 'string' ? REF.exec(schema.$ref) : null
    const name = match && names.get(match[1])
    return name ?? fail(where, `unknown $ref ${String(schema.$ref)}`)
  }
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  const nullable = schema.nullable === true || types.includes('null')
  const concrete = types.filter(type => type !== 'null')
  if (concrete.length > 1) fail(where, 'more than one non-null type')
  let out: string
  switch (concrete[0]) {
    case undefined:
      out = schema.properties !== undefined ? objectOf(schema, names, where, indent) : 'Schema.Unknown'
      break
    case 'string':
      if (schema.enum !== undefined) out = literals(schema.enum, 'string', where)
      else out = schema.format === 'date-time' ? 'DateTime' : 'Schema.String'
      break
    case 'integer':
      out = schema.enum !== undefined ? literals(schema.enum, 'number', where) : 'Schema.Int'
      break
    case 'number':
      out = schema.enum !== undefined ? literals(schema.enum, 'number', where) : 'Schema.Number'
      break
    case 'boolean':
      out = 'Schema.Boolean'
      break
    case 'array':
      out = call('Array', schemaOf(schema.items, names, `${where}.items`, indent))
      break
    case 'object':
      out = objectOf(schema, names, where, indent)
      break
    default:
      return fail(where, `unsupported type ${String(concrete[0])}`)
  }
  return nullable && out !== 'Schema.Unknown' ? call('NullOr', out) : out
}

function literals(values: unknown, kind: 'string' | 'number', where: string): string {
  if (!Array.isArray(values) || values.length === 0 || values.some(value => typeof value !== kind)) {
    return fail(where, `enum must list ${kind} values`)
  }
  return call('Literals', `[${values.map(value => JSON.stringify(value)).join(', ')}]`)
}

function objectOf(schema: JsonSchema, names: ReadonlyMap<string, string>, where: string, indent: string): string {
  const properties = schema.properties ?? {}
  if (!isObject(properties)) return fail(where, 'properties must be an object')
  const required = new Set(Array.isArray(schema.required) ? schema.required : [])
  for (const name of required) if (typeof name !== 'string' || !Object.hasOwn(properties, name)) fail(where, `required ${String(name)} is not a property`)
  const extra = schema.additionalProperties
  if (Object.keys(properties).length === 0) {
    // A map: a Record of its additionalProperties schema, or of anything.
    const value = extra === undefined || extra === true ? 'Schema.Unknown' : extra === false ? null : schemaOf(extra, names, `${where}.additionalProperties`, indent)
    return value === null ? call('Struct', '{}') : call('Record', 'Schema.String', value)
  }
  // Beside named members, other members are ignored on decode, as JSON Schema admits them.
  const inner = `${indent}  `
  const fields = Object.entries(properties).map(([key, property]) => {
    const value = schemaOf(property, names, `${where}.${key}`, inner)
    return `${isObject(property) ? doc(property, inner) : ''}${inner}${propertyKey(key)}: ${required.has(key) ? value : call('optionalKey', value)},`
  })
  return call('Struct', `{\n${fields.join('\n')}\n${indent}}`)
}

export function generate(spec: unknown): string {
  const schemas = isObject(spec) && isObject(spec.components) ? spec.components.schemas : undefined
  if (!isObject(schemas)) return fail('components', 'expected components.schemas')
  const names = new Map(Object.keys(schemas).map(name => [name, schemaName(name)]))
  if (new Set(names.values()).size !== names.size) fail('components', 'two schema names map to one TypeScript name')
  // Declare each schema after the ones it refers to; a cycle would need Schema.suspend.
  const order: string[] = []
  const state = new Map<string, 'visiting' | 'done'>()
  const visit = (name: string, from: string) => {
    if (state.get(name) === 'done') return
    if (state.get(name) === 'visiting') fail(from, `cycle through ${name} is not supported`)
    if (!Object.hasOwn(schemas, name)) fail(from, `unknown $ref #/components/schemas/${name}`)
    state.set(name, 'visiting')
    for (const ref of [...refs(schemas[name])].sort()) visit(ref, name)
    state.set(name, 'done')
    order.push(name)
  }
  for (const name of Object.keys(schemas)) visit(name, name)
  const blocks = order.map(name => {
    const schema = schemas[name]
    return `${isObject(schema) ? doc(schema, '') : ''}export const ${names.get(name)} = ${schemaOf(schema, names, name)}`
  })
  return `// Generated by scripts/gen-openapi-schemas.ts from openapi.json. Do not edit.
// One Effect Schema per component schema of the server's OpenAPI description,
// decoding the JSON on the wire. features/*/schemas.ts use these as they are
// or refine them; no other code describes a wire shape.
import { Schema } from 'effect'

/** \`format: date-time\`: an RFC 3339 string on the wire, a Date in the app. */
const DateTime = Schema.DateFromString

${blocks.join('\n\n')}
`
}

const web = fileURLToPath(new URL('../', import.meta.url))

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const content = generate(JSON.parse(await readFile(path.join(web, SOURCE), 'utf8')))
  const file = path.join(web, OUTPUT)
  if (process.argv.includes('--check')) {
    const current = await readFile(file, 'utf8').catch(() => '')
    if (current !== content) throw new Error(`Generated file drift: ${OUTPUT}. Run npm run gen:openapi-schemas`)
  } else {
    await writeFile(file, content)
  }
}
