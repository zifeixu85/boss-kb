// 升级补来源：只找和这件事有明确关系的原件，不读原件正文。
import { readdirSync, lstatSync } from 'node:fs';
import { join, dirname, posix } from 'node:path';
import { safeRel, sections } from './mapping.mjs';
import { linksIn, wikiLinksIn, stripCode, stripInline, isUrlLike, isDrivePath } from './lib.mjs';

export const SOURCE_LIMIT = 5;
const MATERIAL_DIRS = ['资料', '原件', '原始资料', '原始材料', '附件'];
const under = (file, dir) => file === dir || file.startsWith(`${dir}/`);
const notOriginal = (rel) => rel.split('/').some((part) => /草稿|初稿|产出|成果|成稿|定稿|^(drafts?|outputs?)([._-]|$)/i.test(part));

export function originalSources(root, rel, body, cls, { rawRoot = '99-原始材料', excluded = [] } = {}) {
  const dir = dirname(rel).replace(/\\/g, '/');
  const logs = new Set(['动态.md', '往来记录.md', ...Object.values(cls.names?.sections || {}).filter((s) => /\.md$/i.test(s))]);
  const safe = (path) => {
    if (!safeRel(path) || path.startsWith('/') || excluded.some((x) => under(path, x))) return false;
    try {
      let current = root;
      for (const part of path.split('/')) {
        current = join(current, part);
        if (lstatSync(current).isSymbolicLink()) return false;
      }
      return true;
    } catch { return false; }
  };
  const eligible = (path) => path !== rel && !notOriginal(path) && !logs.has(posix.basename(path))
    && !/^(README(?:-知识库)?|AGENTS|CLAUDE|index|索引)\.md$/i.test(posix.basename(path)) && safe(path);
  const found = new Set();
  const add = (path) => {
    if (eligible(path) && lstatSync(join(root, path)).isFile()) found.add(path);
  };
  const walk = (path) => {
    if (!eligible(path)) return;
    const stat = lstatSync(join(root, path));
    if (stat.isFile()) { add(path); return; }
    if (stat.isDirectory()) for (const name of readdirSync(join(root, path)).sort()) walk(`${path}/${name}`);
  };
  // 单文件和别的事项共用一个文件夹时，不能把旁边的资料都算给它。
  if (/\/README\.md$/i.test(rel) || /\/[^/]+\/(项目总览|项目母舰)\.md$/i.test(rel)) {
    for (const name of MATERIAL_DIRS) walk(posix.join(dir, name));
  }
  const resolveLink = (target, wiki) => {
    if (isUrlLike(target) || isDrivePath(target) || /^[\\/]/.test(target)) return null; // 网址和绝对路径（含 Windows 盘符）不算资料目录里的原件
    const local = posix.normalize(posix.join(dir, target));
    const fromRoot = posix.normalize(target);
    const candidates = wiki && !/^\.\.?\//.test(target) ? [fromRoot, local] : [local, fromRoot];
    // 普通链接按所在文件解析；带路径的双链先按库根解析，和日常读链接的顺序一致。
    if (!wiki || target.includes('/')) {
      for (const path of candidates.flatMap((p) => wiki ? [p, `${p}.md`] : [p])) {
        if (safe(path) && lstatSync(join(root, path)).isFile()) return path;
      }
      return null;
    }
    // 双链只写文件名时，也认登记的原件目录里的同名文件；不在全库猜同名原件。
    if (wiki && !target.includes('/') && safeRel(rawRoot)) candidates.push(posix.join(rawRoot, target));
    const hits = [...new Set(candidates.flatMap((p) => wiki ? [p, `${p}.md`] : [p]))]
      .filter((p) => safe(p) && lstatSync(join(root, p)).isFile());
    return hits.length === 1 ? hits[0] : null;
  };
  const collect = (text, sourceSection) => {
    const clean = stripInline(stripCode(text));
    for (const [targets, wiki] of [[linksIn(clean), false], [wikiLinksIn(clean), true]]) {
      for (const target of targets) {
        const path = resolveLink(target, wiki);
        if (path && (sourceSection || under(path, rawRoot))) add(path);
      }
    }
  };
  const title = cls.names?.sections?.来源 || '来源';
  for (const section of sections(body).filter((s) => s.title === title)) collect(section.body, true);
  collect(body, false);
  return [...found].sort().slice(0, SOURCE_LIMIT);
}
