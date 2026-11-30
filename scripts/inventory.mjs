#!/usr/bin/env node
// 只合并清单，不联网、不读正文、不挑资料、不写文件。模型负责选读。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const str = (v) => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
const first = (...v) => v.map(str).find(Boolean) || '';
const uniq = (v) => [...new Set(v.filter(Boolean))].sort();
const typeOf = (v) => first(Array.isArray(v) ? v[0] : v).toLowerCase().replace(/^base$/, 'bitable').replace(/^sheets$/, 'sheet');
function time(v) {
  if (!v) return '';
  const s = str(v), n = Number(s);
  const d = new Date(Number.isFinite(n) && n > 0 ? n * (n < 1e12 ? 1000 : 1) : s);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}
function link(value) {
  try {
    const u = new URL(value);
    if (!['https:', 'http:', 'file:'].includes(u.protocol) || u.username || u.password) return '';
    u.hash = '';
    if (/\/(docx|docs|doc|wiki|sheets|base|bitable|file|minutes)\/[^/]+\/?$/.test(u.pathname)) u.search = '';
    else for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k);
    u.pathname = u.pathname.replace(/\/$/, '') || '/';
    return u.href;
  } catch { return ''; }
}
function tokenFromURL(url) {
  const m = url.match(/\/(docx|docs|doc|wiki|sheets|base|bitable|file|minutes)\/([^/?#]+)\/?$/);
  return m ? `${typeOf(m[1])}:${m[2]}` : '';
}
function normalize(row, page) {
  const m = row.result_meta || {}, mm = row.meta_data || {};
  const type = typeOf(first(row.obj_type, row.doc_type, row.type) || m.doc_types || (page.kind === 'minutes' ? 'minutes' : ''));
  const url = link(first(row.url, row.link, m.url, mm.app_link));
  const token = first(row.obj_token, row.doc_token, m.obj_token, m.doc_token, row.minute_token, row.token);
  const aliases = uniq([
    token && type && `${type}:${token}`,
    row.node_token && `wiki:${row.node_token}`,
    tokenFromURL(url), url && `url:${url}`, row.path && `path:${row.path}`,
  ]);
  if (!aliases.length) return null;
  return {
    source: page.source, aliases,
    title: first(row.title, row.name, row.title_highlighted).replace(/<\/?(?:h|hb)>/g, ''),
    type, owner: first(row.owner, row.owner_id, m.owner_id, m.owner?.open_id),
    createdTime: time(first(row.obj_create_time, row.createdTime, row.create_time, row.created_time, m.create_time_iso, m.create_time)),
    updatedTime: time(first(row.obj_edit_time, row.updatedTime, row.update_time, row.modified_time, m.update_time_iso, m.update_time)),
    url, token, path: first(row.path),
    spaces: uniq([page.space, row.space_id]), entries: [page.entry],
    nodeToken: first(row.node_token), hasChild: row.has_child === true,
  };
}

/** Input: {pages:[{source,entry,kind,cursor?,space?,response}], expectedEntries?:[{source,entry}]}.
 * kind: drive/wiki/spaces/minutes/local. Every entry is one pagination chain; a wiki
 * parent or time slice gets its own entry. Unknown response shapes are gaps, not zero.
 */
export function mergeInventory(input, previous = { documents: [] }) {
  if (!input || !Array.isArray(input.pages)) throw new Error('需要 pages 数组；不能把正文传给盘点工具');
  if (!Array.isArray(previous.documents)) throw new Error('previous 需要 documents 数组');
  const gaps = [], observations = [], spaces = [], chains = new Map();
  let listed = 0;
  for (const p of input.pages) {
    if (!p.source || !p.entry || !['drive', 'wiki', 'spaces', 'minutes', 'local'].includes(p.kind)) throw new Error('每页需要 source、entry 和受支持的 kind');
    const chainID = JSON.stringify([p.source, p.entry]);
    if (!chains.has(chainID)) chains.set(chainID, { source: p.source, entry: p.entry, pages: [] });
    const r = p.response || {}, d = r.data || r;
    const fields = p.kind === 'drive' ? ['results', 'res_units', 'items'] : p.kind === 'wiki' ? ['nodes', 'items'] : p.kind === 'spaces' ? ['spaces', 'items'] : ['items'];
    const rows = fields.map(k => d[k]).find(Array.isArray);
    const error = r.ok === false || (r.code !== undefined && r.code !== 0) || !!r.error;
    const valid = !error && !!rows;
    chains.get(chainID).pages.push({ cursor: first(p.cursor), next: first(d.page_token), more: d.has_more, valid });
    if (!valid) {
      gaps.push({ source: p.source, entry: p.entry, reason: error ? '接口失败或无权限' : '未知清单结构，未按零条处理' });
      continue;
    }
    if (d.notice || p.gap) gaps.push({ source: p.source, entry: p.entry, reason: '接口有覆盖提示；需核对原响应或入口说明' });
    if (p.kind === 'spaces') {
      for (const row of rows) if (row.space_id) spaces.push({ source: p.source, id: str(row.space_id), title: first(row.name, row.title) });
      continue;
    }
    for (const row of rows) {
      listed++;
      const item = row && typeof row === 'object' ? normalize(row, p) : null;
      if (item) observations.push(item);
      else gaps.push({ source: p.source, entry: p.entry, reason: '有条目缺少可核对的链接、类型与 token 或路径，未去重计入' });
    }
  }
  const entries = [];
  for (const c of chains.values()) {
    const byCursor = new Map(), seen = new Set();
    let reason = '', cursor = '', complete = false;
    for (const p of c.pages) {
      if (byCursor.has(p.cursor)) reason = '同一游标收到多页，请去掉重复响应后重算';
      byCursor.set(p.cursor, p);
    }
    while (!reason) {
      if (seen.has(cursor)) { reason = '分页游标循环'; break; }
      seen.add(cursor);
      const p = byCursor.get(cursor);
      if (!p) { reason = '分页缺页或未从首页开始'; break; }
      if (!p.valid) { reason = '有失败页'; break; }
      if (p.more === false) { complete = true; break; }
      if (p.more !== true || !p.next) { reason = '缺少明确的 has_more 或下一页游标'; break; }
      cursor = p.next;
    }
    if (complete && seen.size !== byCursor.size) { complete = false; reason = '有无法接入分页链的页面'; }
    if (reason) gaps.push({ source: c.source, entry: c.entry, reason });
    entries.push({ source: c.source, entry: c.entry, pages: c.pages.length, complete });
  }
  for (const e of input.expectedEntries || []) if (!chains.has(JSON.stringify([e.source, e.entry]))) {
    entries.push({ ...e, pages: 0, complete: false });
    gaps.push({ ...e, reason: '该入口未提供清单' });
  }

  // Union by explicit identities, including bridges between wiki nodes and objects.
  // Never merge by title; source includes the account boundary.
  const parent = observations.map((_, i) => i), identity = new Map();
  const root = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  observations.forEach((o, i) => o.aliases.forEach(a => {
    const key = JSON.stringify([o.source, a]);
    if (identity.has(key)) parent[root(i)] = root(identity.get(key));
    else identity.set(key, i);
  }));
  const groups = new Map();
  observations.forEach((o, i) => { const key = root(i); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(o); });
  const documents = [...groups.values()].map(group => {
    const sorted = [...group].sort((a, b) => b.updatedTime.localeCompare(a.updatedTime));
    const out = { ...sorted[0] };
    for (const field of ['title', 'type', 'owner', 'createdTime', 'updatedTime', 'url', 'token', 'path']) out[field] = sorted.map(r => r[field]).find(Boolean) || '';
    for (const field of ['aliases', 'spaces', 'entries']) out[field] = uniq(group.flatMap(r => r[field]));
    out.nodes = group.filter(r => r.nodeToken).map(r => ({ token: r.nodeToken, hasChild: r.hasChild, spaces: r.spaces }));
    delete out.nodeToken; delete out.hasChild;
    out.conflicts = ['title', 'type', 'owner'].filter(f => uniq(group.map(r => r[f])).length > 1);
    out.missing = ['title', 'type', 'owner', 'createdTime', 'updatedTime', 'url'].filter(f => !out[f]);
    const old = previous.documents.filter(r => r.source === out.source && r.aliases?.some(a => out.aliases.includes(a)));
    if (!old.length) out.delta = 'new';
    else if (!out.updatedTime || old.some(r => !r.updatedTime)) out.delta = 'unknown';
    else out.delta = old.every(r => r.updatedTime === out.updatedTime) ? 'unchanged' : 'changed';
    return out;
  }).sort((a, b) => a.source.localeCompare(b.source) || a.aliases[0].localeCompare(b.aliases[0]));
  const unseen = previous.documents.filter(r => !documents.some(d => r.source === d.source && r.aliases?.some(a => d.aliases.includes(a)))).length;
  return { version: 1, stats: { listed, unique: documents.length, duplicates: observations.length - documents.length, unidentifiable: listed - observations.length, previousNotSeen: unseen }, entries, gaps, spaces: [...new Map(spaces.map(s => [JSON.stringify([s.source, s.id]), s])).values()], documents };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.includes('--help')) {
      console.log('node scripts/inventory.mjs [输入.json|-] [--previous 旧盘点.json]\n默认从标准输入读，仅向标准输出给 JSON；不联网、不保存、不自动选读。输入约定见 references/盘点脚本.md。');
    } else {
      const pos = args.indexOf('--previous');
      const previous = pos >= 0 ? JSON.parse(readFileSync(args[pos + 1], 'utf8')) : { documents: [] };
      if (pos >= 0) args.splice(pos, 2);
      if (args.length > 1 || (args[0]?.startsWith('--'))) throw new Error('参数不正确；用 --help 查看');
      const input = JSON.parse(readFileSync(args[0] && args[0] !== '-' ? args[0] : 0, 'utf8'));
      console.log(JSON.stringify(mergeInventory(input, previous), null, 2));
    }
  } catch (error) { console.error(`盘点失败：${error.message}`); process.exitCode = 1; }
}
