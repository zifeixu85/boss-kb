// 升级检查：报告、收件箱没有时放哪。跟着老板库里的习惯挑一处，并说出理由；已有现成的就登记现成的。
// 报告文件夹里按工作台的读法分日报、周报两个位置（工作台读 <报告>/日报/、<报告>/周报/）。

/** “都按你说的办”默认包含的新建：只有这两样；关于我、客户这些仍要单独点名 */
export const DEFAULT_BUILD = new Set(["建-报告", "建-收件箱"]);
/** 报告文件夹里分的子位置：名称、三行说明（放什么、谁往里放、对应工作台哪一页） */
export const REPORT_PARTS = {
  日报: ["日报", "每天一份，文件名写日期，如 2026-12-01.md。", "总助按时写进来；对应工作台报告页的“日报”。"],
  周报: ["周报", "每周一份，文件名写周次，如 2026-W49.md。", "总助按时写进来；对应工作台报告页的“周报”。"],
};
export const reportPartReadme = (k) => { const r = REPORT_PARTS[k]; return `# ${r[0]}\n${r[1]}\n${r[2]}\n`; };

const NUM = /^\d+[-_、]/;
/** 放全局性东西的那一层（照航海手册写的“全局”） */
const ANCHOR = /^(?:\d+[-_、])?(全局|公共|通用|global|common|shared)$/i;
/** 只装某一种报告的文件夹：登记它的上一层，工作台才读得到 <报告>/周报/ */
const PERIOD = /^(?:\d+[-_、])?(日报|周报|月报)$/;
/** 只放报告的文件夹：往来记录不往里放，放在它旁边 */
const PURE_REPORT = /^(?:\d+[-_、])?(报告|日报|周报|月报|reports?)$/i;

const base = (rel) => rel.split("/").pop();
const parent = (rel) => rel.split("/").slice(0, -1).join("/");

/**
 * 找“放全局性东西的那一层”：顶层叫“全局”这类的文件夹；否则“关于我”或助理所在的那一层（不是最外层时）。
 * me / assistant：已找到的位置路径（没找到传 null）；meIsFolder：关于我的路径就是“关于我”文件夹本身。
 */
export function findAnchor(dirs, { me = null, meIsFolder = false, assistant = null } = {}) {
  const top = dirs.find((d) => d.level === 1 && ANCHOR.test(base(d.rel)));
  if (top) return { path: top.rel, why: `你的库有“${base(top.rel)}”这一层（${top.rel}），放的就是全局性的东西` };
  const meLayer = me ? (meIsFolder ? parent(me) : me) : "";
  if (meLayer) return { path: meLayer, why: `跟“关于我”放在同一层（${meLayer}），这一层放的是全局性的东西` };
  const asLayer = assistant ? parent(assistant) : "";
  if (asLayer) return { path: asLayer, why: `跟助理放在同一层（${asLayer}），这一层放的是全局性的东西` };
  return null;
}

/** 没有现成的报告、收件箱时，提议放哪：{ path, why } */
export function proposePlace(key, { dirs, anchor, numbered }) {
  const numberedName = key === "报告" ? "90-日志与报告" : "00-收件箱";
  if (anchor) {
    const inner = dirs.some((d) => d.rel.startsWith(`${anchor.path}/`) && !d.rel.slice(anchor.path.length + 1).includes("/") && NUM.test(base(d.rel)));
    return { path: `${anchor.path}/${inner ? numberedName : key}`, why: `${anchor.why}${inner ? "；里面的文件夹带编号，跟着编号" : ""}` };
  }
  if (numbered) return { path: numberedName, why: "你最外层的文件夹带编号，跟着编号放在最外层" };
  return { path: key === "报告" ? "日志与报告" : "收件箱", why: "库里没有现成合适的位置，放在最外层；你的文件夹不带编号，这里也不带" };
}

/**
 * 现成的报告文件夹怎么登记：只装一种报告的（周报/），在“全局”这类那一层里的，登记它的上一层，周报照旧放在原处；
 * 在别的领域文件夹里（工作/周报）就登记它自己，不把整个领域当成报告位置。
 */
export function existingReport(found) {
  const up = parent(found);
  if (PERIOD.test(base(found)) && up && !up.includes("/") && ANCHOR.test(up)) {
    return { path: up, why: `你已有 ${found}，报告位置登记成它所在的 ${up}，周报照旧放在 ${found}，不新建` };
  }
  return { path: found, why: `你已有 ${found}，直接登记，不新建${PERIOD.test(base(found)) ? `；以后的新报告按工作台的读法分放在 ${found}/日报、${found}/周报，原有的不搬` : ""}` };
}

/** 往来记录（写不进原文件时放这）默认放哪：报告文件夹是综合的（日志与报告、日志）就放里面；只放报告的就放它旁边 */
export function logPlace(reportPath) {
  if (!PURE_REPORT.test(base(reportPath))) return `${reportPath}/往来记录`;
  return parent(reportPath) ? `${parent(reportPath)}/往来记录` : "往来记录";
}
