// 升级摸底：按事项本身的写法找，不靠领域文件夹的名字；原件、动态和产出不另算事项。
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { head, sections, safeRel, isSummaryName } from './mapping.mjs';
import { STATUS_KEYS, bodyOf } from './upgrade-fields.mjs';

const SKIP = new Set(['工作台', 'node_modules', '.git', '.obsidian', '.trash']);
const SYSTEM = /^(?:readme(?:-知识库)?|index|索引|agents|claude|知识库档案|建库档案|动态|往来记录)\.md$/i;
const marker = (entries) => entries.some((e) => e.isFile() && /^(动态|往来记录)\.md$/i.test(e.name)
  || e.isDirectory() && /^(资料|产出|output|草稿)$/.test(e.name));
const allowed = (rel) => safeRel(rel) && !/[;；*|\r\n]/.test(rel);

/** 只用于发现“像事项”的线索，不拿这里的正文状态当日常读取结果。 */
function signals(text) {
  const fm = head(text) || {};
  let fence = false;
  const lines = bodyOf(text).split(/\r?\n/).filter((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return false; }
    return !fence && !/^\s*>/.test(line);
  });
  const body = lines.join('\n');
  return {
    typed: fm.类型,
    status: STATUS_KEYS.some((k) => Object.hasOwn(fm, k)) || lines.some((l) => /^\s*(?:[-*]\s+)?(?:状态|阶段|进度|status)\s*[:：]/i.test(l.replace(/\*\*/g, ''))),
    possible: sections(body).some((s) => /^(当前情况|当前状态|现状|现在|下一步)$/.test(s.title)) || /^\s*- \[[ xX]\]/m.test(body),
  };
}

export function discoverItems(root, { blocked = [], known = [] } = {}) {
  const objects = [], uncertain = [];
  const knownSet = new Set(known);
  const blockedPath = (rel) => blocked.some((p) => rel.toLowerCase() === p.toLowerCase() || rel.toLowerCase().startsWith(`${p.toLowerCase()}/`));
  const add = (rel, sure, reason, sig = {}) => {
    if (knownSet.has(rel)) return;
    if (['待办', '往来记录', '知识库档案', '建库档案'].includes(sig.typed)) return; // 已明确标成辅助记录的，不重新问是不是项目
    if (sig.typed && !['项目', 'project'].includes(sig.typed)) { sure = false; reason = `开头类型是“${sig.typed}”，要确认属于哪一类`; }
    if (!allowed(rel) || !rel.includes('/')) { sure = false; reason = '现有登记不能直接表达这个入口，请确认认法'; }
    (sure ? objects : uncertain).push({ rel, reason });
  };
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !SKIP.has(e.name) && !e.isSymbolicLink()).sort((a, b) => a.name.localeCompare(b.name)); }
    catch { if (dir) uncertain.push({ rel: dir, reason: '这个文件夹没能读取，请确认里面有没有事项' }); return; }
    const relOf = (e) => dir ? `${dir}/${e.name}` : e.name;
    const read = (rel) => { try { return readFileSync(join(root, rel), 'utf8'); } catch { uncertain.push({ rel, reason: '这份文件没能读取，请确认是不是事项' }); return null; } };
    const readme = entries.find((e) => e.isFile() && /^readme\.md$/i.test(e.name) && !blockedPath(relOf(e)));
    if (dir && readme) {
      const rel = relOf(readme), text = read(rel);
      const sig = text === null ? {} : signals(text);
      const sure = marker(entries.filter((e) => !blockedPath(relOf(e)))) || sig.status;
      if (sure || sig.possible) {
        if (text !== null) add(rel, sure, '有事项小标题，但缺少状态和配套的动态、资料或产出', sig);
        if (sure) return; // 一件事的资料、动态、产出都归它；拿不准的导航不能挡住下面的事项
      }
    }
    for (const e of entries) {
      const rel = relOf(e);
      if (blockedPath(rel)) continue;
      if (e.isDirectory()) {
        walk(rel); // 领域可以叫任何名字；事项内的资料在上面遇到入口时已停止递归
      } else if (e.isFile() && /\.md$/i.test(e.name) && !SYSTEM.test(e.name) && !isSummaryName(e.name) && !knownSet.has(rel)) {
        const text = read(rel); if (text === null) continue;
        const sig = signals(text);
        if (sig.status || sig.possible) add(rel, sig.status, '有当前情况或下一步，但没写状态，请确认是不是一件事', sig);
      }
    }
    if (dir && !readme && marker(entries.filter((e) => !blockedPath(relOf(e))))) add(dir, false, '有动态、资料或产出，但没找到 README.md 入口');
  };
  walk('');
  return { objects, uncertain };
}

/** 一类仍是一行：共同父目录 + 多个明确入口；跨顶层时用已有的 . 写法。 */
export function combineLocations(locations) {
  const roots = locations.map((c) => c.folder === '.' ? [] : c.folder.split('/'));
  const common = [...roots[0]];
  for (const root of roots.slice(1)) while (common.length && !common.every((part, i) => root[i] === part)) common.pop();
  const folder = common.join('/') || '.';
  const patterns = [...new Set(locations.flatMap((c) => (c.patterns?.length ? c.patterns : ['*.md', '*/README.md'])
    .map((p) => posix.relative(folder, posix.join(c.folder, p)))))];
  return { folder, patterns };
}

export const itemLocations = (items) => items.map(({ rel }) => ({ folder: dirname(rel).replace(/\\/g, '/'), patterns: [rel.split('/').pop()] }));
