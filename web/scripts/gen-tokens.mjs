// Offline, dependency-free generation. Run from any directory.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const web = fileURLToPath(new URL('../', import.meta.url))
const keyPattern = /^[a-z][a-z0-9-]*$/
const required = ['background', 'foreground', 'canvas', 'card', 'card-foreground', 'popover', 'popover-foreground', 'primary', 'primary-foreground', 'secondary', 'secondary-foreground', 'muted', 'muted-foreground', 'accent', 'accent-foreground', 'destructive', 'border', 'input', 'ring', 'link', 'sidebar', 'sidebar-foreground', 'sidebar-primary', 'sidebar-primary-foreground', 'sidebar-accent', 'sidebar-accent-foreground', 'sidebar-border', 'sidebar-ring', 'success', 'warning', 'notice', 'notice-foreground', 'syntax-keyword', 'syntax-string', 'syntax-number', 'syntax-comment', 'syntax-deletion', 'syntax-addition', 'media-stage', 'embed-background', 'shadow', 'shadow-soft', 'backdrop']

export function validate(tokens) {
  if (tokens.version !== 1) throw new Error('Unsupported token version')
  for (const [name, color] of Object.entries(tokens.colors)) {
    if (!Array.isArray(color) || ![3, 4].includes(color.length) || color.some((v, i) => !Number.isFinite(v) || v < 0 || v > (i === 3 ? 1 : 255) || (i < 3 && !Number.isInteger(v)))) throw new Error(`Invalid sRGB color ${name}`)
  }
  if (Object.keys(tokens.themes).sort().join() !== 'dark,light') throw new Error('Expected light and dark themes')
  for (const [theme, roles] of Object.entries(tokens.themes)) {
    if (Object.keys(roles).sort().join() !== [...required].sort().join()) throw new Error(`Invalid roles in ${theme}`)
    for (const [role, color] of Object.entries(roles)) if (!keyPattern.test(role) || !Object.hasOwn(tokens.colors, color)) throw new Error(`Unknown color ${theme}.${role}`)
  }
  const dimensionNames = ['radius', 'radius-sm', 'radius-md', 'radius-lg', 'space-1', 'space-2', 'space-3', 'space-4', 'space-5', 'space-6', 'space-7', 'text-xs', 'text-sm', 'text-body', 'text-page', 'text-lg', 'text-title', 'leading-sm', 'leading-body', 'leading-title', 'control-sm', 'control', 'control-touch', 'focus-width', 'focus-offset']
  if (Object.keys(tokens.dimensions ?? {}).sort().join() !== dimensionNames.sort().join()) throw new Error('Invalid dimension names')
  if (Object.keys(tokens.lineHeights ?? {}).sort().join() !== 'body,compact') throw new Error('Invalid line height names')
  for (const values of [tokens.dimensions, tokens.lineHeights]) {
    if (!values || !Object.keys(values).length) throw new Error('Missing dimensions')
    for (const [name, value] of Object.entries(values)) if (!keyPattern.test(name) || !Number.isFinite(value) || value <= 0 || value > 256) throw new Error(`Invalid dimension ${name}`)
  }
  if (Object.keys(tokens.fonts).sort().join() !== 'mono,sans') throw new Error('Expected system sans and mono fonts')
  for (const font of Object.values(tokens.fonts)) if (typeof font !== 'string' || !/^[a-zA-Z0-9 ,'-]+$/.test(font)) throw new Error('Invalid font stack')
  checkContrast(tokens)
  return tokens
}

export function composite(fg, bg) {
  const a = fg[3] ?? 1
  return fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a))
}
function luminance(rgb) {
  return rgb.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
}
export function contrast(fg, bg) {
  const a = luminance(composite(fg, bg)), b = luminance(bg)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
export function checkContrast(tokens) {
  for (const [name, theme] of Object.entries(tokens.themes)) {
    const color = role => tokens.colors[theme[role]]
    const base = color('background')
    if ((base[3] ?? 1) !== 1) throw new Error('Background must be opaque')
    const pairs = [
      ['foreground', 'background'], ['foreground', 'canvas'], ['card-foreground', 'card'], ['popover-foreground', 'popover'],
      ['primary-foreground', 'primary'], ['secondary-foreground', 'secondary'], ['accent-foreground', 'accent'],
      ['sidebar-foreground', 'sidebar'], ['sidebar-primary-foreground', 'sidebar-primary'], ['sidebar-accent-foreground', 'sidebar-accent'], ['notice-foreground', 'notice'],
      ...['background', 'canvas', 'card', 'popover'].flatMap(bg => ['muted-foreground', 'link', 'destructive', 'success', 'warning', ...required.filter(r => r.startsWith('syntax-'))].map(fg => [fg, bg])),
    ]
    for (const [fg, bg] of pairs) {
      const ratio = contrast(color(fg), composite(color(bg), base))
      if (ratio < 4.5) throw new Error(`${name} ${fg} on ${bg}: ${ratio.toFixed(2)} < 4.5`)
    }
    for (const bg of ['background', 'canvas', 'card', 'popover']) {
      if (contrast(color('ring'), composite(color(bg), base)) < 3) throw new Error(`${name} focus ring on ${bg} < 3`)
    }
  }
}
export function cssColor(c) {
  return c.length === 4 ? `rgba(${c.join(', ')})` : `#${c.map(v => v.toString(16).padStart(2, '0')).join('')}`
}
export function browserCSS(tokens) {
  const declarations = theme => Object.entries(tokens.themes[theme]).map(([key, ref]) => `  --rd-${key}: ${cssColor(tokens.colors[ref])};`).join('\n')
  const dimensions = Object.entries(tokens.dimensions).map(([key, value]) => `  --rd-${key}: ${value}px;`).join('\n')
  const fonts = Object.entries(tokens.fonts).map(([key, value]) => `  --rd-font-${key}: ${value};`).join('\n')
  const lines = Object.entries(tokens.lineHeights).map(([key, value]) => `  --rd-line-${key}: ${value};`).join('\n')
  return `/* Generated by scripts/gen-tokens.mjs. Do not edit. */\n:root {\n  color-scheme: light;\n${declarations('light')}\n${dimensions}\n${fonts}\n${lines}\n}\n@media (prefers-color-scheme: dark) {\n  :root:not(.light):not([data-theme="light"]) {\n    color-scheme: dark;\n${declarations('dark')}\n  }\n}\n:root.dark, :root[data-theme="dark"] {\n  color-scheme: dark;\n${declarations('dark')}\n}\n`
}
export async function generate(check = false) {
  const tokens = validate(JSON.parse(await readFile(path.join(web, 'design/tokens.json'), 'utf8')))
  const css = browserCSS(tokens)
  const email = Object.fromEntries(Object.entries(tokens.themes).map(([theme, roles]) => [theme, Object.fromEntries(Object.entries(roles).map(([key, ref]) => [key, cssColor(tokens.colors[ref])]))]))
  const outputs = {
    'shared/tokens.css': css,
    'shared/email-tokens.ts': `// Generated by scripts/gen-tokens.mjs. Do not edit.\nexport const emailTokens = ${JSON.stringify({ ...email, fonts: tokens.fonts, dimensions: tokens.dimensions }, null, 2)} as const\n`,
    '../internal/content/templates/style.css': `${css}\n${await readFile(path.join(web, 'shared/ui/recipes.css'), 'utf8')}\n${await readFile(path.join(web, 'shared/ui/page.css'), 'utf8')}`,
    '../internal/content/static/viewer.css': `${css}\n${await readFile(path.join(web, 'shared/ui/recipes.css'), 'utf8')}\n${await readFile(path.join(web, 'shared/ui/viewer.css'), 'utf8')}`,
  }
  for (const [name, content] of Object.entries(outputs)) {
    const file = path.resolve(web, name)
    if (check) {
      if (await readFile(file, 'utf8') !== content) throw new Error(`Generated token drift: ${name}. Run npm run gen:tokens`)
    } else {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await generate(process.argv.includes('--check'))
