import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { START, END, putRegistration, resolveRegistration, ROOT_PROFILE } from '../registration.mjs'
import { resolveLayout } from '../lib.mjs'
import { runInitNew } from '../init-new.mjs'
import { scan, finalize, apply, report } from '../upgrade.mjs'
import { readMapping, sectionTable } from '../mapping.mjs'

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'kb-registration-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
const oldText = '# 虚构的示例库\n\n## 报告\n| 报告 | 开关 |\n|---|---|\n| 月报 | 开 |\n'

test('新建库通过登记读取位置、对象、状态对照和报告，Claude 导入同一入口', t => {
  const root = temp(t)
  runInitNew(root, { focus: '学员|学员|在读=进行中' })
  const source = resolveRegistration(root)
  assert.equal(source.path, 'AGENTS.md')
  assert.equal(existsSync(join(root, ROOT_PROFILE)), false)
  const mapping = readMapping(root)
  assert.equal(mapping.positions.关于我.path, '全局')
  assert.equal(mapping.classes.find(c => c.type === '学员').statusMap.在读, '进行中')
  assert.ok(sectionTable(source.text, '报告').rows.some(r => r[0] === '周报' && r[1] === '开'))
  assert.equal(readFileSync(join(root, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n')
})

test('旧文件可独立读取；预览不写，确认后原件在备份，重复执行无改动', t => {
  const root = temp(t), backupRoot = temp(t)
  const file = join(root, ROOT_PROFILE)
  writeFileSync(file, oldText)
  assert.equal(resolveRegistration(root).text, oldText)
  const plan = finalize(scan(root))
  assert.match(report(plan), /并进 AGENTS.md/)
  assert.equal(existsSync(join(root, 'AGENTS.md')), false)
  const { backupDir } = apply(plan, { backupRoot })
  assert.equal(readFileSync(join(backupDir, ROOT_PROFILE), 'utf8'), oldText)
  assert.equal(existsSync(file), false)
  assert.deepEqual(sectionTable(resolveRegistration(root).text, '报告').rows, [['月报','开']])
  assert.deepEqual(apply(finalize(scan(root)), { backupRoot }).todo, [])
})

test('双份时读段落，收起旧文件；保留 BOM、CRLF、前后同名表和其他工具的标记', t => {
  const root = temp(t), backupRoot = temp(t)
  const outer = '\uFEFF# 我的规矩\r\n## 位置\r\n我家。  \r\n'
  const tail = '\r\n<!-- 另一工具 -->\r\n## 报告\r\n此处不改  '
  const agents = putRegistration(outer, oldText) + tail
  writeFileSync(join(root,'AGENTS.md'), agents)
  writeFileSync(join(root,ROOT_PROFILE), oldText.replace('开 |','关 |'))
  const source = resolveRegistration(root)
  assert.deepEqual(sectionTable(source.text, '报告').rows, [['月报','开']])
  assert.match(source.warnings.join(' '), /单独那份可以收掉/)
  const { backupDir } = apply(finalize(scan(root)), { backupRoot })
  const result = readFileSync(join(root,'AGENTS.md'),'utf8')
  assert.equal(result.slice(0,result.indexOf(START)), agents.slice(0,agents.indexOf(START)))
  assert.equal(result.slice(result.indexOf(END)), agents.slice(agents.indexOf(END)))
  assert.equal(readFileSync(join(backupDir,'AGENTS.md'),'utf8'), agents)
})

for (const [name, entry] of [['只有开始', START], ['只有结束', END], ['空段', START + '\n## 知识库登记\n\n' + END]]) {
  test(name + '时读取旧登记并提示，残缺边界禁止写入', t => {
    const root = temp(t)
    writeFileSync(join(root, 'AGENTS.md'), entry)
    assert.equal(resolveRegistration(root).path, null)
    writeFileSync(join(root, ROOT_PROFILE), oldText)
    assert.equal(resolveRegistration(root).text, oldText)
    assert.ok(resolveRegistration(root).warnings.length)
    if (name !== '空段') {
      assert.throws(() => apply(finalize(scan(root)), { backupRoot: temp(t) }), /标记/)
      assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), entry)
      assert.equal(readFileSync(join(root, ROOT_PROFILE), 'utf8'), oldText)
    }
  })
}

test('规则里的 Markdown 示例不充当登记边界', t => {
  const root = temp(t)
  const example = ['# 写作规范', '````markdown', START, '举例', END, '````', ''].join('\n')
  writeFileSync(join(root, 'AGENTS.md'), example)
  assert.equal(resolveRegistration(root).path, null)
  const entry = putRegistration(example, oldText)
  assert.ok(entry.startsWith(example))
  writeFileSync(join(root, 'AGENTS.md'), entry)
  assert.equal(resolveRegistration(root).text, oldText)
})

test('两个旧文件并存，根登记生效，更早的只读与不读范围在升级前后均保留', t => {
  const root = temp(t), backupRoot = temp(t)
  const heading = '\n## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n'
  const primary = oldText + heading + '| 原有·只读 | 老材料 | 保留 |\n\n## 下一段\n原文\n'
  const earlier = heading + '| 原有·不读 | 私事 | 保留 |\n'
  mkdirSync(join(root, '01-AI协作'))
  writeFileSync(join(root, ROOT_PROFILE), primary)
  writeFileSync(join(root, '01-AI协作/建库档案.md'), earlier)
  assert.deepEqual(resolveLayout(root).excluded, ['私事'])
  assert.deepEqual(resolveLayout(root).readonly, ['老材料'])
  const { backupDir } = apply(finalize(scan(root)), { backupRoot })
  assert.equal(readFileSync(join(backupDir, ROOT_PROFILE), 'utf8'), primary)
  assert.equal(readFileSync(join(backupDir, '01-AI协作/建库档案.md'), 'utf8'), earlier)
  assert.deepEqual(resolveLayout(root).excluded, ['私事'])
  assert.deepEqual(resolveLayout(root).readonly, ['老材料'])
  assert.match(resolveRegistration(root).text, /## 下一段\n原文/)
})

test('旧登记的重复标题仍可读取，再保存时只留一个登记标题', t => {
  const root = temp(t)
  const body = '# 知识库登记\n\n## 位置\n| 是什么 | 在哪 |\n|---|---|\n| 关于我 | 全局 |\n'
  const old = [START, '## 知识库登记', body, END].join('\n')
  writeFileSync(join(root, 'AGENTS.md'), old)
  assert.equal(readMapping(root).positions.关于我.path, '全局')
  const updated = putRegistration(old, resolveRegistration(root).text)
  assert.doesNotMatch(updated, /^# 知识库登记$/m)
  writeFileSync(join(root, 'AGENTS.md'), updated)
  assert.equal(readMapping(root).positions.关于我.path, '全局')
})

for (const [label, outside] of [
  ['缺少入口', ''],
  ['学员长篇规矩', '# 哆啦的规矩\r\n' + '保留原文、缩进和尾空格。  \r\n'.repeat(110)],
  ['另一位老师的标记', '<!-- teacher:start -->\n# 学习助理\n<!-- teacher:end -->'],
]) test(label + '：建库只拥有登记段', t => {
  const root = temp(t), file = join(root, 'AGENTS.md')
  if (outside) writeFileSync(file, outside)
  runInitNew(root)
  const result = readFileSync(file, 'utf8')
  assert.equal(result.startsWith(outside), true)
  assert.equal(result.slice(outside.length, result.indexOf(START)).trim(), '')
  assert.equal(result.slice(result.indexOf(END) + END.length).trim(), '')
  assert.match(resolveRegistration(root).text, /\| 助理 \| 助理 \|/)
  assert.match(resolveRegistration(root).text, /\| 成果文件夹 \| output \|/)
})
