// 升级摸底：按事项本身的写法找，不靠领域文件夹的名字；原件、动态和产出不另算事项。
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { head, sections, safeRel, isSummaryName } from './mapping.mjs';
import { STATUS_KEYS, bodyOf } from './upgrade-fields.mjs';

const SKIP = new Set(['工作台', 'node_modules', '.git', '.obsidian', '.trash']);
/** 归档、旧版、备份一类的文件夹：里面是历史或测试材料，不算正在办的事项（外测 A4：归档里的试写被算成第 7 件） */
export const ARCHIVE_DIR = /归档|存档|archive|备份|backup|废弃|deprecated|^(?:\d+[-_、])?(?:旧|old$)|旧(?:版|稿|资料|的)?$/i;
/** 事项总表：放在这几处之一、带“状态”列的表格。状态以总表为准（外测 A4） */
export const ITEM_TABLES = ['全局/当前事项.md', '当前事项.md', '全局/事项总表.md', '事项总表.md'];
const SYSTEM = /^(?:readme(?:-知识库)?|index|索引|agents|claude|知识库档案|建库档案|动态|往来记录)\.md$/i;
const marker = (entries) => entries.some((e) => e.isFile() && /^(动态|往来记录)\.md$/i.test(e.name)
  || e.isDirectory() && /^(资料|产出|output|草稿)$/.test(e.name));
/** 整理时拆过的原文件：末尾有“已拆出（日期）：…”一行，以拆出的那几份为准，原文件算资料 */
export const SPLIT_DONE = /^>\s*已拆出（/m;
/** 分类文件夹里放资料、产出、草稿的子文件夹（不在某件事里面）：里面是材料，不当事项问 */
const MATERIAL_DIR = /^(资料|产出|output|草稿)$/i;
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
    split: SPLIT_DONE.test(text),
    status: STATUS_KEYS.some((k) => Object.hasOwn(fm, k)) || lines.some((l) => /^\s*(?:[-*]\s+)?(?:状态|阶段|进度|status)\s*[:：]/i.test(l.replace(/\*\*/g, ''))),
    possible: sections(body).some((s) => /^(当前情况|当前状态|现状|现在|下一步)$/.test(s.title)) || /^\s*- \[[ xX]\]/m.test(body),
  };
}

export function discoverItems(root, { blocked = [], known = [], knownNames = [] } = {}) {
  const objects = [], uncertain = [], archived = [];
  const knownSet = new Set(known);
  const nameSet = new Set(knownNames.map((n) => String(n).normalize('NFC')));
  const blockedPath = (rel) => blocked.some((p) => rel.toLowerCase() === p.toLowerCase() || rel.toLowerCase().startsWith(`${p.toLowerCase()}/`));
  const add = (rel, sure, reason, sig = {}) => {
    if (knownSet.has(rel)) return;
    if (sig.split) return; // 已拆开的原文件，不再算一件事
    if (['待办', '往来记录', '知识库档案', '建库档案', '草稿'].includes(sig.typed)) return; // 已明确标成辅助记录或替老板起草的稿子，不重新问是不是项目
    if (sig.typed && !['项目', 'project'].includes(sig.typed)) { sure = false; reason = `开头类型是“${sig.typed}”，要确认属于哪一类`; }
    if (!allowed(rel) || !rel.includes('/')) { sure = false; reason = '现有登记不能直接表达这个入口，请确认认法'; }
    (sure ? objects : uncertain).push({ rel, reason });
  };
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && !SKIP.has(e.name) && !e.isSymbolicLink()).sort((a, b) => a.name.localeCompare(b.name, 'en-US')); } // 先后不跟系统语言走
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
      if (e.isDirectory() && ARCHIVE_DIR.test(e.name)) { archived.push(rel); continue; }
      if (e.isDirectory() && dir && MATERIAL_DIR.test(e.name)) continue; // 分类下的资料夹：材料，不是事项
      if (e.isDirectory()) {
        walk(rel); // 领域可以叫任何名字；事项内的资料在上面遇到入口时已停止递归
      } else if (e.isFile() && /\.md$/i.test(e.name) && !SYSTEM.test(e.name) && !isSummaryName(e.name) && !knownSet.has(rel)) {
        const text = read(rel); if (text === null) continue;
        const sig = signals(text);
        if (sig.status || sig.possible) add(rel, sig.status, '有当前情况或下一步，但没写状态，请确认是不是一件事', sig);
      }
    }
    // 只有产出、没有入口的文件夹：名字和认出的对象一样（演示资料/项目工作/<事项>/output），或里面直接放着认出的对象（分类目录），都不算拿不准
    const ownWork = nameSet.has(dir.split('/').pop().normalize('NFC')) || entries.some((e) => e.isFile() && knownSet.has(relOf(e)))
      || [...knownSet].some((k) => k.startsWith(`${dir}/`)) || objects.some((o) => o.rel.startsWith(`${dir}/`));
    if (dir && !readme && !ownWork && marker(entries.filter((e) => !blockedPath(relOf(e))))) add(dir, false, '有动态、资料或产出，但没找到 README.md 入口');
  };
  walk('');
  return { objects, uncertain, archived };
}

const cellText = (c) => c.replace(/\*\*/g, '').trim();
const rowOf = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/**
 * 读事项总表（如 全局/当前事项.md）：第一张带“状态 / 阶段 / 进度”列的表。
 * 每行 { name, target, status }：target 是行里链接指向的知识库内路径（相对知识库根），没有链接就是 null。
 * 没有这份文件、或文件里没有带状态列的表，返回 null。
 */
export function readItemTable(root, candidates = ITEM_TABLES) {
  for (const rel of candidates) {
    if (!rel || !safeRel(rel)) continue;
    let text;
    try { text = readFileSync(join(root, rel), 'utf8'); } catch { continue; }
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i + 1 < lines.length; i++) {
      if (!lines[i].trim().startsWith('|') || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) continue;
      const header = rowOf(lines[i]).map(cellText);
      const col = header.findIndex((h) => /^(状态|阶段|进度|status)$/i.test(h));
      if (col < 0) continue;
      const rows = [];
      for (const line of lines.slice(i + 2)) {
        if (!line.trim().startsWith('|')) break;
        const cells = rowOf(line);
        const first = cells[0] || '';
        const md = first.match(/\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))\)/);
        const wiki = first.match(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/);
        let target = null, name = cellText(first);
        if (md) { name = cellText(md[1]); target = posix.normalize(posix.join(posix.dirname(rel), decodeURI(md[2] || md[3]))); }
        else if (wiki) { name = cellText(wiki[2] || wiki[1].split('/').pop()); target = posix.normalize(wiki[1].trim()); if (!/\.md$/i.test(target)) target += '.md'; }
        if (target && (!safeRel(target) || target.startsWith('..'))) target = null;
        const status = cellText(cells[col] || '');
        if (name || target) rows.push({ name, target, status });
      }
      return { rel, rows };
    }
  }
  return null;
}

/** 总表里对应这件事的那一行：链接指向它的入口（或它所在的文件夹），或名称一样 */
export function tableRowFor(table, rel, name) {
  if (!table) return null;
  const folder = /\/README\.md$/i.test(rel) ? dirname(rel) : null;
  return table.rows.find((r) => r.target && (r.target === rel || r.target.replace(/\/$/, '') === folder || (folder && r.target === `${folder}/README.md`)))
    || table.rows.find((r) => r.name && r.name === name) || null;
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
