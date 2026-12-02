// 成果目录名相对于每个对象，不是相对于库根的位置。
import { join } from 'node:path'
import { lstatSync } from 'node:fs'
import { sectionTable } from './mapping.mjs'

export function outputFolder(text, owner) {
  const value = sectionTable(text, '成果')?.rows.find(([key]) => key === '成果文件夹')?.[1] || 'output'
  if (!/^[\p{L}\p{N}_ -]+$/u.test(value) || value !== value.trim() || ['资料','node_modules'].includes(value)) throw new Error('成果文件夹须为独立目录名')
  if (owner) for (const name of new Set([value, 'output', '产出', '草稿'])) {
    const entry = lstatSync(join(owner, name), {throwIfNoEntry:false})
    if (!entry) continue
    if (!entry.isDirectory()) throw new Error('成果位置不是普通目录：' + name)
    return name
  }
  return value
}
