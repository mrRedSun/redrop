// Offline, dependency-free generation of the names, limits and icons the Go
// server and the web frontend share, from web/design/share-contract.json and
// web/design/icons.json. --check fails on drift instead of writing. Run from
// any directory.
import { emit, isMain, readSource } from './generated-files.mjs'

const CONTRACT = 'design/share-contract.json'
const ICONS = 'design/icons.json'
const outputs = {
  contractTS: 'share/contract.gen.ts',
  contractGo: '../internal/webcontract/contract_gen.go',
  iconsTS: 'shared/ui/icons.gen.ts',
  iconsGo: '../internal/webcontract/icons_gen.go',
}
const KEY = /^[a-z][A-Za-z0-9]*$/
const GO_NAME = /^[A-Z][A-Za-z0-9]*$/
const DOC = /^[\x20-\x7e]{1,200}$/
const NAME = /^[a-z][a-z0-9-]*$/
const SCRIPT = /^[a-z][a-z0-9-]*\.js$/
const PATH = /^\/[a-z0-9/._-]+$/
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]+$/
const UNITS = new Set(['bytes', 'count', 'ms'])

function check(condition, file, message) {
  if (!condition) throw new Error(`${file}: ${message}`)
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function keysAre(value, keys, file, where) {
  check(isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join(), file, `${where}: expected exactly ${keys.join(', ')}`)
}

// named validates a section of { key: { value, go, doc, ...extra } } items.
function named(section, where, valid, goNames, extra = []) {
  check(isObject(section) && Object.keys(section).length > 0, CONTRACT, `${where}: expected a non-empty object`)
  for (const [key, item] of Object.entries(section)) {
    check(KEY.test(key), CONTRACT, `${where}: invalid key ${JSON.stringify(key)}`)
    keysAre(item, ['value', 'go', 'doc', ...extra], CONTRACT, `${where}.${key}`)
    check(valid(item.value), CONTRACT, `${where}.${key}: invalid value ${JSON.stringify(item.value)}`)
    check(GO_NAME.test(item.go) && !goNames.has(item.go), CONTRACT, `${where}.${key}: invalid or duplicate Go name ${JSON.stringify(item.go)}`)
    check(DOC.test(item.doc) && !item.doc.includes('*/'), CONTRACT, `${where}.${key}: doc must be one printable ASCII line without */`)
    goNames.add(item.go)
  }
  return section
}

function nameList(list, where, pattern) {
  check(Array.isArray(list) && list.length > 0 && list.every(name => pattern.test(name)) && new Set(list).size === list.length,
    CONTRACT, `${where}: expected a non-empty list of distinct names`)
  return list
}

export function validateContract(contract) {
  keysAre(contract, ['formatVersion', 'description', 'reservedSegment', 'paths', 'params', 'formats', 'entries', 'reservedEntries', 'workers', 'securityScripts', 'limits'], CONTRACT, 'top level')
  check(contract.formatVersion === 1, CONTRACT, 'formatVersion must be 1')
  check(NAME.test(contract.reservedSegment.replace(/^__/, '')), CONTRACT, 'invalid reservedSegment')
  const goNames = new Set(['ReservedSegment', 'ReservedPrefix', 'Entries', 'ReservedEntries', 'Workers', 'SecurityScripts'])
  const reserved = `/${contract.reservedSegment}/`
  named(contract.paths, 'paths', value => typeof value === 'string' && PATH.test(value) && !value.includes('//'), goNames)
  named(contract.params, 'params', value => typeof value === 'string' && NAME.test(value), goNames)
  named(contract.formats, 'formats', value => typeof value === 'string' && NAME.test(value), goNames)
  named(contract.securityScripts, 'securityScripts', value => typeof value === 'string' && SCRIPT.test(value), goNames)
  named(contract.limits, 'limits', value => Number.isSafeInteger(value) && value > 0, goNames, ['unit'])
  for (const [key, limit] of Object.entries(contract.limits)) {
    check(UNITS.has(limit.unit), CONTRACT, `limits.${key}: unknown unit ${JSON.stringify(limit.unit)}`)
    check((limit.unit === 'ms') === key.endsWith('Ms'), CONTRACT, `limits.${key}: a millisecond limit's key ends in Ms`)
  }
  // Every server route of an artifact's host lives in the reserved space;
  // only the app origin's intake files are elsewhere.
  for (const [key, { value }] of Object.entries(contract.paths)) {
    check(value.startsWith(reserved) || key.startsWith('e2eIntake'), CONTRACT, `paths.${key}: outside ${reserved}`)
  }
  nameList(contract.entries, 'entries', NAME)
  // Entries a later build adds, named now so nothing else takes the name.
  nameList(contract.reservedEntries, 'reservedEntries', NAME)
  check(contract.reservedEntries.every(name => !contract.entries.includes(name)), CONTRACT, 'reservedEntries: a reserved entry is not yet an entry')
  nameList(contract.workers, 'workers', NAME)
  return contract
}

export function validateIcons(icons) {
  keysAre(icons, ['formatVersion', 'description', 'fileTypes', 'icons'], ICONS, 'top level')
  check(icons.formatVersion === 1, ICONS, 'formatVersion must be 1')
  check(isObject(icons.icons) && Object.keys(icons.icons).length > 0, ICONS, 'icons must be a non-empty object')
  for (const [name, paths] of Object.entries(icons.icons)) {
    check(KEY.test(name), ICONS, `invalid icon name ${JSON.stringify(name)}`)
    check(Array.isArray(paths) && paths.length > 0, ICONS, `${name}: expected a non-empty list of paths`)
    for (const p of paths) {
      check(isObject(p) && typeof p.d === 'string' && PATH_DATA.test(p.d), ICONS, `${name}: invalid path data`)
      check(Object.keys(p).every(k => k === 'd' || k === 'fill') && (p.fill === undefined || p.fill === true), ICONS, `${name}: a path has d and an optional "fill": true`)
    }
  }
  check(Array.isArray(icons.fileTypes) && icons.fileTypes.every(name => Object.hasOwn(icons.icons, name)) &&
    new Set(icons.fileTypes).size === icons.fileTypes.length, ICONS, 'fileTypes must name distinct icons')
  return icons
}

const quote = value => `'${value}'`
const tsDoc = (doc, indent = '') => `${indent}/** ${doc} */\n`

function contractTS(c) {
  const section = (name, items, render = quote) =>
    `export const ${name} = Object.freeze({\n${Object.entries(items).map(([key, item]) => `${tsDoc(item.doc, '  ')}  ${key}: ${render(item.value)},`).join('\n')}\n} as const)\n`
  const list = (name, doc, values) => `${tsDoc(doc)}export const ${name} = Object.freeze([${values.map(quote).join(', ')}] as const)\n`
  return [
    '// Generated by scripts/gen-contract.mjs from design/share-contract.json. Do not edit.',
    '',
    tsDoc('The reserved URL path segment: uploads cannot use it.') + `export const RESERVED_SEGMENT = '${c.reservedSegment}'`,
    tsDoc('The reserved URL space of every artifact host.') + `export const RESERVED_PREFIX = '/${c.reservedSegment}/'`,
    '',
    tsDoc('Server routes the frontend requests or links.') + section('PATHS', c.paths),
    tsDoc('Query parameters redrop owns on artifact URLs.') + section('PARAMS', c.params),
    tsDoc('Values of the redrop-format parameter.') + section('FORMATS', c.formats),
    list('ENTRIES', 'Share build entries; Go selects one by name for each page kind.', c.entries),
    list('RESERVED_ENTRIES', 'Entry names reserved for a later build (the review page); not built yet.', c.reservedEntries),
    list('WORKERS', 'Share build module workers.', c.workers),
    tsDoc('The end-to-end encryption\'s classic scripts, built into dist/security/.') + section('SECURITY_SCRIPTS', c.securityScripts),
    tsDoc('Limits the server enforces and the frontend respects.') + section('LIMITS', c.limits, String),
  ].join('\n')
}

function goBlock(items, render) {
  return `const (\n${Object.values(items).map(item => `\t// ${item.go}: ${item.doc}\n\t${item.go} = ${render(item)}`).join('\n')}\n)\n`
}

function contractGo(c) {
  const str = item => JSON.stringify(item.value)
  const list = values => `[]string{${values.map(v => JSON.stringify(v)).join(', ')}}`
  const scripts = Object.values(c.securityScripts).map(item => item.go).join(', ')
  const limit = item => (item.unit === 'ms' ? `${item.value} * time.Millisecond` : String(item.value))
  return `// Code generated by web/scripts/gen-contract.mjs from web/design/share-contract.json. DO NOT EDIT.

// Package webcontract holds the names, limits and icons the server shares
// with the web frontend. Its single sources are web/design/share-contract.json
// and web/design/icons.json.
package webcontract

import "time"

const (
\t// ReservedSegment is the reserved URL path segment: uploads cannot use it.
\tReservedSegment = ${JSON.stringify(c.reservedSegment)}
\t// ReservedPrefix is the reserved URL space of every artifact host.
\tReservedPrefix = "/" + ReservedSegment + "/"
)

// Server routes.
${goBlock(c.paths, str)}
// Query parameters redrop owns on artifact URLs.
${goBlock(c.params, str)}
// Values of ParamFormat.
${goBlock(c.formats, str)}
// The end-to-end encryption's classic scripts, built into dist/security/.
${goBlock(c.securityScripts, str)}
// Limits the server enforces and the frontend respects.
${goBlock(c.limits, limit)}
var (
\t// Entries are the share build entries; Go selects one by name for each page kind.
\tEntries = ${list(c.entries)}
\t// ReservedEntries are entry names reserved for a later build (the review page); not built yet.
\tReservedEntries = ${list(c.reservedEntries)}
\t// Workers are the share build module workers.
\tWorkers = ${list(c.workers)}
\t// SecurityScripts are every security script, in build order.
\tSecurityScripts = []string{${scripts}}
)
`
}

function iconsTS(icons) {
  const path = p => `{ d: '${p.d}', fill: ${p.fill === true} }`
  const rows = Object.entries(icons.icons).map(([name, paths]) => `  ${name}: [${paths.map(path).join(', ')}],`)
  return `// Generated by scripts/gen-contract.mjs from design/icons.json. Do not edit.

export interface IconPath {
  readonly d: string
  readonly fill: boolean
}

/** Icon path data: a 24x24 view box, stroked with currentColor unless fill. */
export const ICONS = {
${rows.join('\n')}
} as const satisfies Record<string, readonly IconPath[]>

export type IconName = keyof typeof ICONS

/** The icons a file type may use; the server picks one per file. */
export const FILE_TYPE_ICONS = [${icons.fileTypes.map(quote).join(', ')}] as const satisfies readonly IconName[]

export type FileTypeIcon = (typeof FILE_TYPE_ICONS)[number]
`
}

function iconsGo(icons) {
  const path = p => `{D: ${JSON.stringify(p.d)}${p.fill ? ', Fill: true' : ''}}`
  // gofmt aligns the values of a composite literal's key column.
  const width = Math.max(...Object.keys(icons.icons).map(name => name.length + 3))
  const rows = Object.entries(icons.icons).map(([name, paths]) => `\t${`${JSON.stringify(name)}:`.padEnd(width)} {${paths.map(path).join(', ')}},`)
  return `// Code generated by web/scripts/gen-contract.mjs from web/design/icons.json. DO NOT EDIT.

package webcontract

// IconPath is one path of an icon: a 24x24 view box, stroked with
// currentColor, or filled when Fill is set.
type IconPath struct {
\tD    string
\tFill bool
}

// Icons is the icon registry of redrop's own UIs.
var Icons = map[string][]IconPath{
${rows.join('\n')}
}

// FileTypeIcons are the icons a file type may use.
var FileTypeIcons = []string{${icons.fileTypes.map(name => JSON.stringify(name)).join(', ')}}
`
}

export async function generate(checkOnly = false) {
  const contract = validateContract(await readSource(CONTRACT))
  const icons = validateIcons(await readSource(ICONS))
  await emit({
    [outputs.contractTS]: contractTS(contract),
    [outputs.contractGo]: contractGo(contract),
    [outputs.iconsTS]: iconsTS(icons),
    [outputs.iconsGo]: iconsGo(icons),
  }, checkOnly, 'npm run gen:contract')
}

if (isMain(import.meta.url)) await generate(process.argv.includes('--check'))
