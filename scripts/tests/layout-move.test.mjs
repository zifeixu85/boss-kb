import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInitNew } from '../init-new.mjs'
import { newItem } from '../new-item.mjs'
import { findKb, checkWrite } from '../find_kb.mjs'
import { moveLayout, layoutMoves } from '../layout-move.mjs'

test('预览旧目录；确认单项后改登记与内外相对链接', () => {
  const root = mkdtempSync(join(tmpdir(),'哆啦 资料-'))
  runInitNew(root)
  const entry = newItem(root,{type:'项目',domain:'经营',name:'山野小铺',source:'虚构'})
  const owner = join(root,entry,'..')
  renameSync(join(owner,'output'),join(owner,'产出'))
  renameSync(join(root,'助理'),join(root,'全局/助理'))
  const reg = join(root,'AGENTS.md')
  writeFileSync(reg, readFileSync(reg,'utf8').replace('| 助理 | 助理 |','| 助理 | 全局/助理 |'))
  writeFileSync(join(root,entry),'# 事项\n[成果](产出/)\n')
  mkdirSync(join(root,'全局/助理/总助'))
  writeFileSync(join(root,'全局/助理/总助/IDENTITY.md'),'[关于我](../../关于我.md)\n')
  writeFileSync(join(root,'导航.md'),'[[全局/助理/总助/IDENTITY]]\n来源: 全局/助理/总助/IDENTITY.md\n[身份]: <全局/助理/总助/IDENTITY.md>\n')
  const before = readFileSync(reg)
  assert.ok(layoutMoves(root).length >= 2)
  assert.deepEqual(readFileSync(reg), before)
  assert.ok(checkWrite(findKb({kb:root},{}),join(owner,'产出/报价.md')).ok)
  moveLayout(root,'output',{backupRoot:mkdtempSync(join(tmpdir(),'backup-'))})
  assert.match(readFileSync(join(root,entry),'utf8'),/\(output\/\)/)
  assert.ok(existsSync(join(root,'全局/助理')))
  moveLayout(root,'assistants',{backupRoot:mkdtempSync(join(tmpdir(),'backup-'))})
  assert.match(readFileSync(reg,'utf8'),/\| 助理 \| 助理 \|/)
  assert.equal(readFileSync(join(root,'导航.md'),'utf8'),'[[助理/总助/IDENTITY]]\n来源: 助理/总助/IDENTITY.md\n[身份]: <助理/总助/IDENTITY.md>\n')
  assert.match(readFileSync(join(root,'助理/总助/AGENTS.md'),'utf8'), /\[IDENTITY.md\]\(\.\/IDENTITY.md\)/)
  assert.equal(readFileSync(join(root,'助理/总助/IDENTITY.md'),'utf8'),'[关于我](../../全局/关于我.md)\n')
})

test('第三方助理保持原样，原位置没有登记行的手册库可按项迁移', () => {
  const root = mkdtempSync(join(tmpdir(),'芳芳-'))
  const backupRoot = mkdtempSync(join(tmpdir(),'课程备份-'))
  runInitNew(root)
  const rel = newItem(root,{type:'项目',domain:'业务',name:'小铺',source:'虚构'})
  const owner = join(root,rel,'..')
  renameSync(join(owner,'output'),join(owner,'产出'))
  renameSync(join(root,'助理'),join(root,'全局/助理'))
  const reg = join(root,'AGENTS.md')
  writeFileSync(reg,readFileSync(reg,'utf8').replace('| 助理 | 助理 |\n',''))
  const teacher = join(root,'全局/助理/学习助理')
  mkdirSync(teacher)
  const source = '由另一位老师管理\n'
  writeFileSync(join(teacher,'笔记.md'),source)
  assert.throws(()=>moveLayout(root,'assistants',{backupRoot}),/保护|维护者/)
  moveLayout(root,'output',{backupRoot})
  assert.equal(readFileSync(join(teacher,'笔记.md'),'utf8'),source)
  renameSync(teacher,join(root,'课程'))
  moveLayout(root,'assistants',{backupRoot})
  assert.match(readFileSync(reg,'utf8'),/\| 助理 \| 助理 \|/)
})
