// 两种目录迁移单独预览、单独选择。只移动已定位的整目录；冲突时保留原件。
import { lstatSync, readdirSync, renameSync, readFileSync, realpathSync, mkdirSync, mkdtempSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, posix, dirname } from 'node:path'
import { resolveRegistration, registrationSection, putRegistration } from './registration.mjs'
import { readMapping, listObjects } from './mapping.mjs'
import { resolveLayout, isUrlLike, isDrivePath } from './lib.mjs'
import { locations, writeTextAtomic, readRuleText } from './access-lib.mjs'

const inside = (path, dir) => path === dir || path.startsWith(dir + '/')
const stat = path => lstatSync(path,{throwIfNoEntry:false})
function teamFolders(root, mapping) {
  const base = mapping.positions.助理.path
  if (!stat(join(root,base))?.isDirectory() || realpathSync(join(root,base)) !== join(realpathSync(root),base)) return []
  const layout = resolveLayout(root)
  if ([...layout.excluded,...layout.noread].some(d=>inside(base,d))) return []
  return readdirSync(join(root,base),{withFileTypes:true}).filter(e=>e.isDirectory() && !e.name.startsWith('.')).map(e=>{
    const path = posix.join(base,e.name)
    const protectedDir = [...layout.excluded,...layout.noread].some(d=>inside(path,d))
    return {path,known:!protectedDir && ['IDENTITY.md','身份.md','角色.md'].some(n=>stat(join(root,path,n))?.isFile())}
  })
}
export function layoutMoves(root) {
  const mapping = readMapping(root)
  const moves = []
  function add(kind, from, to) {
    const source = join(root,from)
    if (stat(source)?.isDirectory() && realpathSync(source) === join(realpathSync(root),from) && !moves.some(m => m.from === from)) moves.push({kind,from,to})
  }
  if (mapping.positions.助理.path === '全局/助理') add('assistants','全局/助理','助理')
  for (const cls of mapping.classes) for (const obj of listObjects(root,cls)) {
    if (!/\/README\.md$/i.test(obj.rel) && !cls.patterns?.some(p=>p.includes('/') && posix.basename(p) === posix.basename(obj.rel))) continue
    const dir = posix.dirname(obj.rel)
    add('output', dir + '/产出',dir + '/output')
  }
  for (const owner of teamFolders(root,mapping)) if (owner.known) add('output',owner.path+'/产出',owner.path+'/output')
  return moves
}

function updateLinks(text, file, moved) {
  const nextFile = moved(file)
  const update = (target, wiki) => {
    const parts = /^([^#?|]*)([\s\S]*)$/.exec(target)
    if (!parts[1] || isUrlLike(target) || isDrivePath(target) || /^\/\//.test(target)) return target
    let decoded
    try { decoded = decodeURIComponent(parts[1]) } catch { return target }
    const rooted = decoded.startsWith('/') || wiki && !/^\.{1,2}\//.test(decoded)
    const old = posix.normalize(rooted ? decoded.replace(/^\/+/, '') : posix.join(posix.dirname(file),decoded)).replace(/\/$/,'')
    if (old.startsWith('../')) return target
    const dest = moved(old)
    if (dest === old && (rooted || file === nextFile)) return target
    let path = rooted ? (decoded.startsWith('/') ? '/' : '') + dest : posix.relative(posix.dirname(nextFile),dest) || '.'
    if (decoded.startsWith('./') && !path.startsWith('.')) path = './' + path
    if (decoded.endsWith('/')) path += '/'
    if (decoded !== parts[1]) path = path.split('/').map(encodeURIComponent).join('/')
    return path + parts[2]
  }
  return text.replace(/^(\s*\[[^\]\n]+\]:\s*)(?:<([^>\n]+)>|(\S+))/gm, (_,start,angle,bare) => start + (angle ? '<'+update(angle,false)+'>' : update(bare,false)))
    .replace(/\[\[([^\]\n]+)\]\]/g, (_,t) => '[['+update(t,true)+']]')
    .replace(/(\]\(\s*)(?:<([^>\n]+)>|([^\s)]+))(?=\s|\))/g, (_,open,angle,bare) => open + (angle ? '<'+update(angle,false)+'>' : update(bare,false)))
}
export function moveLayout(root, kind, {backupRoot = locations().backupRoot} = {}) {
  const moves = layoutMoves(root).filter(m=>m.kind === kind)
  if (!moves.length) return []
  const source = resolveRegistration(root)
  if (stat(join(root,'AGENTS.md'))?.isSymbolicLink()) throw new Error('登记入口是链接，请核对原件')
  if (source.path !== 'AGENTS.md') throw new Error('请先确认把旧登记合并到 AGENTS.md，再搬目录。')
  const layout = resolveLayout(root)
  const mapping = readMapping(root)
  const team = teamFolders(root,mapping)
  const denied = [...layout.excluded,...layout.noread,...team.filter(r=>!r.known).map(r=>r.path)]
  const readonly = [...layout.readonly, mapping.positions.原件.path]
  const moved = path => {
    const match = moves.find(m=>inside(path,m.from))
    return match ? match.to + path.slice(match.from.length) : path
  }
  for (const m of moves) {
    if (stat(join(root,m.to))) throw new Error(m.to+' 已存在，需核对，未合并目录')
    if ([...denied,...readonly].some(d=>inside(m.from,d)||inside(d,m.from)||inside(m.to,d))) throw new Error(m.from+' 涉及受保护的资料')
  }
  // Markdown/YAML 中也可能直接以库根相对路径记来源、登记或文件清单。
  const plainPaths = moves.map(m => ({
    from:new RegExp('(?<![\\p{L}\\p{N}_/.-])' + m.from.replace(/[.*+?^${}()|[\]\\]/g,'\\$&') + '(?=/|[\\s`#|<>）。，、"\'\\]()]|$)','gu'),
    to:m.to,
  }))
  const replacePlainPaths = text => plainPaths.reduce((s,m)=>s.replace(m.from,()=>m.to),text)
  const edits = []
  function walk(dir) {
    for (const entry of readdirSync(join(root,dir),{withFileTypes:true})) {
      const file = posix.join(dir,entry.name)
      if (entry.name.startsWith('.') || ['node_modules','工作台'].includes(entry.name) || denied.some(d=>inside(file,d))) continue
      if (entry.isSymbolicLink()) {
        if (moved(file)!==file) throw new Error('搬移范围含链接，请人工核对：'+file)
        continue
      }
      if (entry.isDirectory()) { walk(file); continue }
      if (!entry.isFile() || !file.toLowerCase().endsWith('.md')) continue
      const before = readRuleText(join(root,file))
      let after = replacePlainPaths(updateLinks(before,file,moved))
      if (file === 'AGENTS.md') {
        const section = registrationSection(before)
        if (!section || section.problem) throw new Error('请先修复登记边界')
        const prefix = before.slice(0,section.start), suffix = before.slice(section.end)
        if (moves.some(m=>prefix.includes(m.from) || suffix.includes(m.from)) || updateLinks(prefix,file,moved)!==prefix || updateLinks(suffix,file,moved)!==suffix) throw new Error('根目录登记段外有链接需要原作者先调整')
        let block = replacePlainPaths(updateLinks(before.slice(section.start,section.end),file,moved))
        if (kind === 'output') block = block.replace(/^(\|\s*成果文件夹\s*\|\s*)产出(\s*\|)/gm,'$1output$2')
        const parsed = registrationSection(block)
        let text = parsed.text
        if (kind === 'assistants' && !/^\|\s*助理\s*\|/m.test(text)) {
          const table = /(^## 位置[^\n]*\r?\n(?:[ \t]*\r?\n)*\|[^\n]+\n\|[-| :]+\|[ \t]*\r?$)/m
          if (!table.test(text)) throw new Error('请先用升级检查登记助理位置')
          text = text.replace(table,'$1\n| 助理 | 助理 |')
        }
        if (kind === 'output' && !/^## 成果\s*$/m.test(text)) text += '\n## 成果\n\n| 项目 | 内容 |\n|---|---|\n| 成果文件夹 | output |\n'
        if (text !== parsed.text) block = putRegistration(block,text)
        after = prefix + block + suffix
      }
      if (before !== after) {
        if (readonly.some(d=>inside(file,d))) throw new Error('只读来源有受影响的链接：'+file)
        edits.push({file,before,after})
      }
    }
  }
  walk('')
  const entries = []
  if (kind === 'assistants') for (const {path,known} of team) {
    if (!known || stat(join(root,path,'AGENTS.md'))) continue
    const order = ['IDENTITY.md','SOUL.md','MEMORY.md','角色.md','规矩.md','记忆.md','身份.md','性格.md','会用的家伙.md']
    const files = order.filter(name=>stat(join(root,path,name))?.isFile())
    const links = files.map((name,i)=>(i+1)+'. ['+name+'](./'+name+')')
    entries.push({file:moved(path)+'/AGENTS.md',text:['你是'+posix.basename(path)+'。依次读取同目录的文件。','',...links,''].join('\n')})
  }
  mkdirSync(backupRoot,{recursive:true})
  const backup = mkdtempSync(join(backupRoot,'目录迁移-'))
  for (const e of edits) {
    const dest = join(backup,e.file)
    mkdirSync(dirname(dest),{recursive:true})
    writeFileSync(dest,e.before)
  }
  writeFileSync(join(backup,'迁移清单.json'),JSON.stringify({moves,created:entries.map(e=>e.file)},null,2))
  const renamed = [], written = [], created = []
  try {
    for (const m of moves) {
      if (stat(join(root,m.to))) throw new Error(m.to+' 已出现，请重新预览')
      renameSync(join(root,m.from),join(root,m.to)); renamed.push(m)
    }
    for (const e of edits) {
      const file = join(root,moved(e.file))
      if (!stat(file)?.isFile() || realpathSync(file) !== join(realpathSync(root),moved(e.file)) || readFileSync(file,'utf8') !== e.before) throw new Error(e.file+' 已改变，请重新预览')
      writeTextAtomic(file,e.after); written.push(e)
    }
    for (const e of entries) {
      writeFileSync(join(root,e.file),e.text,{flag:'wx'}); created.push(e.file)
    }
  } catch (err) {
    for (const file of created.reverse()) unlinkSync(join(root,file))
    for (const e of written.reverse()) writeTextAtomic(join(root,moved(e.file)),e.before)
    for (const m of renamed.reverse()) renameSync(join(root,m.to),join(root,m.from))
    throw err
  }
  return {moves, links:edits.map(e=>moved(e.file)),created,backup}
}
