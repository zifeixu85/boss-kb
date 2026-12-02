// The registration is a Markdown document embedded verbatim in a bounded section.
// Consumers parse only its body, even when AGENTS has its own frontmatter and tables.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, isAbsolute, sep } from 'node:path'

export const AGENTS = 'AGENTS.md'
export const ROOT_PROFILE = '知识库档案.md'
export const OLD_PROFILE = '01-AI协作/建库档案.md'
export const START = '<!-- boss-kb:registration:start -->'
export const END = '<!-- boss-kb:registration:end -->'
const GUIDE = '<!-- boss-kb:registration:guide -->'
const HEADING = '## 知识库登记'
const OLD_LAYOUT = '<!-- boss-kb:layout:v2 -->'
const broken = 'AGENTS.md 的知识库登记标记不完整或重复，请修好成对的标记再写入。'

export function registrationSection(agents) {
  const marks = []
  let fence = ''
  for (const match of agents.matchAll(/^[^\r\n]+/gm)) {
    const line = match[0].replace(/^\uFEFF/, '')
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (delimiter) {
      const [, run, rest] = delimiter
      if (!fence) fence = run
      else if (run.startsWith(fence) && !rest.trim()) fence = ''
    } else if (!fence && (line === START || line === END)) {
      marks.push({ line, at: match.index + match[0].length - line.length })
    }
  }
  if (!marks.length) return null
  if (marks.length !== 2 || marks[0].line !== START || marks[1].line !== END) return { problem: broken }
  const start = marks[0].at
  const end = marks[1].at + END.length
  const body = agents.slice(start + START.length, marks[1].at).replace(/^\r?\n/, '')
  const content = body.replace(/^## 知识库登记\r?\n/, '')
  const old = content.startsWith(OLD_LAYOUT + '\n') || content.startsWith(OLD_LAYOUT + '\r\n')
  const data = old ? content.slice(OLD_LAYOUT.length).replace(/^\r?\n/, '') : content
  const split = /^<!-- boss-kb:registration:guide -->\r?$/m.exec(data)
  const text = split ? data.slice(0, split.index) : data
  return { start, end, text, old, guide: split ? data.slice(split.index + split[0].length).trim() : '' }
}

export function putRegistration(agents, text, options = {}) {
  const section = registrationSection(agents)
  if (section?.problem) throw new Error(section.problem)
  if (/^<!-- boss-kb:registration:(?:start|end|guide) -->\r?$/m.test(text)) throw new Error('登记正文含保留标记，无法自动合并。')
  const eol = agents.includes('\r\n') ? '\r\n' : '\n'
  const old = options.old ?? section?.old
  const guide = options.guide ?? section?.guide
  const body = text.replace(/\r\n/g, '\n').replace(/^# 知识库登记[ \t]*\n+(?!$)/, '').replace(/\n$/, '');
  const lines = [START, HEADING, ...(old ? [OLD_LAYOUT] : []), body, ...(guide ? [GUIDE, guide.replace(/\r\n/g, '\n')] : []), END]
  const block = lines.join(eol)
  if (section) return agents.slice(0, section.start) + block + agents.slice(section.end)
  return agents + (agents && !agents.endsWith('\n') ? eol : '') + (agents ? eol : '') + block + eol
}

export function legacyProfiles(root) {
  return [ROOT_PROFILE, OLD_PROFILE].filter(p => existsSync(join(root, p)) && statSync(join(root, p)).isFile())
}

function readInside(root, rel) {
  const file = realpathSync(join(root, rel))
  const local = relative(realpathSync(root), file)
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) throw new Error(rel + ' 是指向知识库外面的链接')
  return readFileSync(file, 'utf8')
}

// Some v3 profiles were added alongside a v2 folder map. Keep its access
// restrictions when reading or migrating the two legacy files together.
function retainLegacyScope(profile, earlier) {
  const directorySection = /^## 目录对应[^\n]*\n(?:(?!^#{1,2} )[^\n]*(?:\n|$))*/m
  const scope = earlier.match(directorySection)?.[0] || ''
  const rows = scope.split(/\r?\n/).filter(line => /^\s*\|[^|]*(?:不读|只读)[^|]*\|/.test(line))
  if (!rows.length) return profile
  const current = profile.match(directorySection)
  const existing = new Set((current?.[0] || '').split(/\r?\n/).map(line => line.trim()))
  const extra = rows.filter(row => !existing.has(row.trim()))
  if (!extra.length) return profile
  const header = '| 层 | 实际位置 | 说明 |\n|---|---|---|'
  if (!current) return profile.trimEnd() + '\n\n## 目录对应\n' + header + '\n' + extra.join('\n') + '\n'
  const body = current[0]
  const table = /^\s*\|[^\n]*实际位置[^\n]*\n(?:[ \t]*\|[^\n]*(?:\n|$))+/m.exec(body)
  const section = table
    ? body.slice(0, table.index + table[0].trimEnd().length) + '\n' + extra.join('\n') + body.slice(table.index + table[0].trimEnd().length)
    : body.trimEnd() + '\n' + header + '\n' + extra.join('\n') + '\n\n'
  return profile.slice(0, current.index) + section + profile.slice(current.index + body.length)
}

export function resolveRegistration(root, read = p => readInside(root, p)) {
  const agents = join(root, AGENTS)
  const section = existsSync(agents) && statSync(agents).isFile() ? registrationSection(read(AGENTS)) : null
  const legacy = legacyProfiles(root)
  const warnings = []
  if (section?.problem) warnings.push(section.problem)
  else if (section && !section.text.trim()) warnings.push('AGENTS.md 里的登记为空。')
  else if (section) {
    if (legacy.length) warnings.push('AGENTS.md 里的登记已生效，单独那份可以收掉。')
    return { path: AGENTS, text: section.text, old: section.old, warnings }
  }
  if (legacy.length) {
    const primary = read(legacy[0])
    const text = legacy.length === 2 ? retainLegacyScope(primary, read(OLD_PROFILE)) : primary
    return { path: legacy[0], text, old: legacy[0] === OLD_PROFILE, warnings }
  }
  return { path: null, text: '', old: false, warnings }
}
