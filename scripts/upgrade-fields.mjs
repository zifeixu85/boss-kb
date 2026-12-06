// 升级时用的线索和开头补齐。正文只在这里读一次，日常状态读取不依赖它。
import { readFileSync, statSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { head, sections, safeRel } from './mapping.mjs';
import { originalSources } from './upgrade-sources.mjs';

export const STATUS_KEYS = ['状态', 'status', '阶段', 'opportunity_stage', 'stage'];
export const FIELD_SYNONYM = {
  更新: /^(更新|last_reviewed|last_updated|updated(_at)?|modified|date[-_ ]?modified|修改日期|更新日期)$/i,
  隐私: /^(隐私|sensitivity|privacy|密级)$/i,
  工作文件夹: /^(工作文件夹|external_folder_path|repo_url|repo_path|folder_path|local_path|code_path)$/i,
  确认: /^(确认|confirmed|verified)$/i,
  来源: /^(来源|sources?)$/i,
};
const scalar = (v) => Array.isArray(v) ? (v.length === 1 ? v[0] : '') : v;
export function bodyOf(text) {
  const t = text.replace(/^\uFEFF/, '');
  if (!/^---\r?\n/.test(t)) return t;
  const block = t.match(/^---\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/m);
  return block ? t.slice(block[0].length) : t;
}

/** 只看当前小节的明确状态行；没有当前小节的旧单文件，只看第一个二级标题之前。 */
export function bodyStatusClue(text, cls) {
  const body = bodyOf(text);
  const title = cls.legacyStatus?.split('/')[1] || cls.names?.sections?.现在;
  const key = cls.legacyStatus?.split('/')[2];
  const current = sections(body).filter((s) => title ? s.title === title : /^(现在|当前情况|当前状态|现状|当前进展|状态)$/.test(s.title));
  const strict = Boolean(title || current.length || /\.md$/i.test(cls.names?.sections?.往来记录 || ''));
  const selected = current.length === 1 ? current[0].body : strict ? '' : body.split(/^##\s/m)[0];
  const values = new Set();
  let fence = false;
  for (const line of selected.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence || /^\s*>/.test(line)) continue;
    const m = line.replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '').trim().match(/^([^:：]+)[:：]\s*(\S.*?)\s*$/);
    if (m && (key ? m[1].trim() === key : /^(状态|阶段|进度)$/.test(m[1].trim()))) values.add(m[2]);
  }
  return { value: values.size === 1 ? [...values][0] : '', seen: [...values].join('；') || selected.trim().slice(0, 120), strict, conflict: current.length > 1 || values.size > 1 };
}

/** 现有同义属性继续沿用，不重复补一份中文属性。空属性可以补值。 */
export function fieldKey(fm, cls, key) {
  const candidates = key === '状态' ? [cls.statusField || '状态', ...STATUS_KEYS]
    : [key, ...(cls.names?.fields?.[key] || []), ...Object.keys(fm).filter((k) => FIELD_SYNONYM[key]?.test(k))];
  return candidates.find((k) => Object.hasOwn(fm, k)) || (key === '状态' ? cls.statusField || '状态' : cls.names?.fields?.[key]?.[0] || key);
}
export const missingFields = (text, cls) => {
  const fm = head(text) || {};
  return ['类型', '名称', '状态', '更新', '确认', '隐私'].filter((key) => {
    const v = fm[fieldKey(fm, cls, key)];
    return v === undefined || v === '' || (Array.isArray(v) && !v.length);
  });
};

const datePattern = '(\\d{4})[-./年](\\d{1,2})[-./月](\\d{1,2})日?';
const dateOf = (m) => {
  const s = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === s ? s : null;
};
export function updateClue(root, rel, text, cls) {
  const dates = [];
  for (const m of bodyOf(text).matchAll(new RegExp(`截至(?:日期)?[：:\\s]*${datePattern}`, 'g'))) {
    const value = dateOf(m); if (value) dates.push({ value, from: '正文明确的截至日期' });
  }
  const name = cls.names?.sections?.往来记录 || '往来记录.md';
  if (/\.md$/i.test(name) && safeRel(name) && !/[\\/]/.test(name) && /\/README\.md$/i.test(rel)) {
    const path = join(root, dirname(rel), name);
    try {
      if (lstatSync(path).isFile()) {
        const log = readFileSync(path, 'utf8');
        for (const m of log.matchAll(new RegExp(`^(?:#{1,6}\\s+|[-*]\\s+)${datePattern}`, 'gm'))) {
          const value = dateOf(m); if (value) dates.push({ value, from: `${name} 最近一条` });
        }
      }
    } catch { /* 没有记录时用文件修改日期 */ }
  }
  return dates.sort((a, b) => b.value.localeCompare(a.value))[0] || { value: statSync(join(root, rel)).mtime.toISOString().slice(0, 10), from: '文件修改日期（没有明确的业务日期）' };
}

/**
 * 补“隐私”的预填值（老板确认前只是建议）。外测 P1-10：正文“小雨一个人回不过来”被当成个人隐私，客户项目标成私密。
 * 只看路径、标题和开头字段里的隐私类词；正文只认明确的隐私词（身份证号、家庭住址这类），不看顺口的“一个人”“家庭房”。
 */
const PRIVATE_PLACE = /个人|家庭|家人|健康|体检|病历|医疗|证件|身份证|银行卡|隐私|私密|私人/;
const PRIVATE_BODY = /个人隐私|个人信息|身份证号|银行卡号|家庭住址|病历|病史|体检报告|工资条/;
export function privacyClue(rel, text, fm = head(text) || {}) {
  const title = (bodyOf(text).match(/^#\s+(.+)$/m) || [])[1] || '';
  const meta = Object.entries(fm).filter(([k]) => !/^(隐私|privacy|名称|name|title)$/i.test(k)).map(([, v]) => (Array.isArray(v) ? v.join(' ') : String(v ?? ''))).join(' ');
  return PRIVATE_PLACE.test(`${rel} ${title} ${meta}`) || PRIVATE_BODY.test(bodyOf(text)) ? '私密' : '内部';
}

export function objectFieldPlan(root, obj, cls, text, value, sourceOptions) {
  const fm = head(text) || {};
  const date = updateClue(root, obj.rel, text, cls);
  const privacy = privacyClue(obj.rel, text, fm);
  const defaults = { 类型: cls.type, 名称: obj.name, 状态: value, 更新: date.value, 确认: '待确认', 隐私: privacy };
  const fields = {};
  for (const key of missingFields(text, cls)) fields[fieldKey(fm, cls, key)] = defaults[key];
  const sourceKey = fieldKey(fm, cls, '来源');
  const hasSource = Object.hasOwn(fm, sourceKey);
  const sources = hasSource ? [] : originalSources(root, obj.rel, bodyOf(text), cls, sourceOptions);
  if (sources.length) fields[sourceKey] = sources;
  return { fields, updated: scalar(fm[fieldKey(fm, cls, '更新')]) || date.value, dateFrom: fm[fieldKey(fm, cls, '更新')] ? '原有开头字段' : date.from,
    source: hasSource ? `沿用原有${sourceKey}，不动` : sources.length ? `补 ${sources.join('、')}` : '没有原件，不补',
    confirm: scalar(fm[fieldKey(fm, cls, '确认')]) || '待确认', privacy: scalar(fm[fieldKey(fm, cls, '隐私')]) || privacy };
}

/** 只改两条横线之间；BOM、混合换行和正文末尾的空白都原样留下。 */
export function insertFields(original, fields, yamlScalar) {
  const bom = original.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = original.slice(bom.length);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = /^---\r?\n/.test(text) && text.match(/^---\r?\n([\s\S]*?)(^---[ \t]*(?:\r?\n|$))/m);
  if (/^---(?:\r?\n|$)/.test(text) && !block) throw new Error('开头有一行 --- 但没找到结束的那一行，我不敢动');
  let opening = block ? block[1] : '';
  const fm = head(original) || {};
  for (const [key, value] of Object.entries(fields)) {
    if (fm[key] !== undefined && fm[key] !== '') continue;
    const line = Array.isArray(value) ? `${key}:${eol}${value.map((v) => `  - ${JSON.stringify(String(v))}`).join(eol)}` : `${key}: ${yamlScalar(value)}`;
    const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:.*(?:\\r?\\n|$)`, 'm');
    opening = re.test(opening) ? opening.replace(re, `${line}${eol}`) : `${opening}${line}${eol}`;
  }
  return block ? `${bom}${text.slice(0, text.indexOf('\n') + 1)}${opening}${text.slice(block[0].length - block[2].length)}`
    : `${bom}---${eol}${opening}---${eol}${text}`;
}
