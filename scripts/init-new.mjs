// 默认按航海手册建库。编号版仅用于已有 /3 或 --numbered。
import { putRegistration, resolveRegistration } from "./registration.mjs";
import { existsSync, mkdirSync, writeFileSync, readdirSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { LOG_KEY, ROOT_PROFILE, TYPE_LIBRARY, PHASES, isNewSkeleton, handbookFormat, HANDBOOK_FORMAT, isCustomType, readMapping, hasProjectTeam, customTypeProblem, parseStatusMap, toPhase, cleanPath, safeRel, formatStatusMap } from "./mapping.mjs";
import { profileSections, agentsBlock, emptyReadme, rootReadme } from "./upgrade.mjs";
import { REPORT_PARTS, reportPartReadme } from "./upgrade-places.mjs";
import { today, realInside, KB_MARK, readRuleText, writeTextAtomic } from "./access-lib.mjs";
import { cloudStatus, CLOUD_KEEP_NOTE } from "./lib.mjs";

export const NEW_FORMAT = "老板知识库/3";
/** 新骨架的几层：文件夹、放什么、什么时候读。原来九层的名字各对到哪，见 references/新结构.md */
export const NEW_LAYERS = [
  { id: "00-收件箱", what: "拿不准放哪的、还没整理的、等我确认的", when: "整理新材料时" },
  { id: "01-关于我", what: "我是谁、怎么跟我说话和配合、哪些东西不能碰", when: "替我起草、拿不准我的偏好时" },
  { id: "02-项目", what: "有终点的事，一件一份；近期要事也在这", when: "推进、检查某件事时" },
  { id: "03-生意", what: "生意总览、产品与服务（价格在这）、品牌与口吻", when: "报价、写方案、写内容时" },
  { id: "05-方法与资料", what: "做事的方法、判断规则和样本、参考资料", when: "做一类工作之前" },
  { id: "10-客户", what: "付钱或可能付钱的人和公司，一位一份", when: "跟进、回复客户时" },
  { id: "90-日志与报告", what: "日志、周报、待确认的发现、体检报告、写不进原文件的往来记录", when: "复盘、看最近改了什么时" },
  { id: "99-原始材料", what: "聊天、通话、会议、采访的原件，只增不改", when: "核对原话和数字时" },
];
/** 没说“我关注的”有哪几类时，建库就登记这三类：项目、客户、产品（产品不单独成一层，留在生意里） */
const NEW_CLASSES = [["项目", "02-项目"], ["客户", "10-客户"], ["产品", "03-生意/产品与服务"]];
const DEFAULT_FOLDER = { 项目: "02-项目", 客户: "10-客户", 产品: "03-生意/产品与服务" };
/** 一直都建的几层（客户那一层只在老板管客户时建） */
const FIXED_LAYERS = NEW_LAYERS.filter((l) => l.id !== "10-客户");
/** 建库方式：梳理（先读老板已有的资料，确认后再搭，默认）、采访（没有现成资料，一问一答）、空（只搭架子） */
export const HOWS = { 梳理: "梳理进行中", 采访: "快速版进行中", 空: "空库" };

/**
 * --focus：梳理后老板确认的“我关注的”（约定 2.2：AI 按资料提 2—4 类，本人确认）。逗号隔开，每项写成
 *   类型 | 类型|文件夹 | 类型|文件夹|状态对照（如 学员|11-学员|报名=未开始；在读=进行中；结业=已结束）。
 * 项目固定在 02-项目，不写也有；客户默认 10-客户，产品默认 03-生意/产品与服务；别的类型库里的和自定义的一类，
 * 文件夹默认 11-<类型>、12-<类型>……按写的先后排。自定义的一类（类型库里没有的）一定要写状态对照：三个阶段之一。
 */
export function parseFocus(raw, numbered = false) {
  if (raw === undefined || raw === null) return null;
  const items = (Array.isArray(raw) ? raw : String(raw).split(/[,，]/)).map((x) => String(x).trim()).filter(Boolean);
  if (!items.length) throw new Error("--focus 后面没写类型（比如 --focus \"客户,产品\"）");
  const folders = numbered ? DEFAULT_FOLDER : { 项目: "工作", 客户: "客户", 产品: "产品" };
  const out = [{ type: "项目", folder: folders.项目, statusMap: {} }];
  let next = 11;
  for (const item of items) {
    const [type, rawFolder = "", rawMap = ""] = item.split("|").map((x) => x.trim());
    const bad = isCustomType(type) ? customTypeProblem(type) : null;
    if (bad) throw new Error(`--focus：${bad}`);
    const map = {};
    for (const [k, v] of Object.entries(parseStatusMap(rawMap))) {
      const phase = toPhase(type, v);
      if (!phase) throw new Error(`--focus：“${type}”的状态对照里“${k}=${v}”右边要写三个阶段之一（${PHASES.join("、")}）`);
      map[k] = phase;
    }
    if (isCustomType(type) && !Object.keys(map).length) throw new Error(`--focus：“${type}”是你自己的一类（类型库里没有），要写它有哪几种状态、各算哪个阶段，比如 ${type}|11-${type}|报名=未开始；在读=进行中；结业=已结束`);
    if (type === "项目") {
      if (rawFolder && cleanPath(rawFolder) !== folders.项目) throw new Error(`--focus：项目固定放在 ${folders.项目}`);
      out[0].statusMap = map;
      continue;
    }
    if (out.some((c) => c.type === type)) throw new Error(`--focus：“${type}”写了两次`);
    if (!numbered) {
      const folder = rawFolder || folders[type] || type;
      if (!safeRel(folder) || /[\\/:*?"<>|\x00-\x1f]/.test(folder) || /^\d+-/.test(folder) ||
          ["全局", "工作", "规范", "data", "工作台", "AGENTS.md", "CLAUDE.md", "README.md", "index.md"].includes(folder) ||
          out.some(c => c.folder === folder) || (type === "客户" && folder !== "客户")) {
        throw new Error(`--focus：“${type}”的目录 ${folder} 不能用。请用未占用的无编号目录名，客户放在 客户。`);
      }
      out.push({ type, folder, statusMap: map });
      continue;
    }
    let folder = cleanPath(rawFolder) || DEFAULT_FOLDER[type] || "";
    if (!folder) { while (out.some((c) => c.folder.startsWith(`${next}-`))) next += 1; folder = `${next}-${type}`; next += 1; }
    if (!safeRel(folder) || FIXED_LAYERS.some((l) => l.id === folder) || out.some((c) => c.folder === folder)) throw new Error(`--focus：“${type}”的文件夹 ${folder} 不能用：要写知识库里面、还没被别的层占的文件夹（多出来的一类从 11- 起编号）`);
    if (!DEFAULT_FOLDER[type] && !/^1[1-9]-[^/]+$/.test(folder)) throw new Error(`--focus：“${type}”放在最外层、从 11- 起编号的文件夹里（比如 11-${type}），现在是 ${folder}`);
    out.push({ type, folder, statusMap: map });
  }
  return out;
}

const classLayer = (c) => ({ id: c.folder, what: `${c.type}，一个一份文件（东西多的用一个文件夹）`, when: `看、跟进${c.type}时` });
/** 这次要建的几层：固定的几层，客户（管客户才建），再加多出来的几类（11- 起） */
function layersOf(classes, reportDir = "90-日志与报告") {
  const extra = classes.filter((c) => /^1\d-[^/]+$/.test(c.folder) && c.folder !== "10-客户").map(classLayer);
  const out = [...FIXED_LAYERS];
  if (classes.some((c) => c.folder === "10-客户")) out.splice(out.findIndex((l) => l.id === "90-日志与报告"), 0, NEW_LAYERS.find((l) => l.id === "10-客户"));
  out.splice(out.findIndex((l) => l.id === "90-日志与报告"), 0, ...extra);
  return out.map(layer => layer.id === "90-日志与报告" ? { ...layer, id: reportDir } : layer);
}
const defaultClasses = () => NEW_CLASSES.map(([type, folder]) => ({ type, folder, statusMap: {} }));

/** 新骨架的登记：给 profileSections / agentsBlock 用的一份“已经都对得上”的草案 */
export function newPlan(root = "", chosen = defaultClasses()) {
  // 先在项目里建了总助的老板，继续用同一套花名册和报告。
  const projectTeam = hasProjectTeam(root);
  const registered = root && isNewSkeleton(root) ? readMapping(root).positions : {};
  const reportDir = registered.报告?.from === "登记" ? registered.报告.path : projectTeam ? "报告" : "90-日志与报告";
  const assistantDir = registered.助理?.from === "登记" ? registered.助理.path : projectTeam ? "助理" : "";
  const logDir = registered[LOG_KEY]?.from === "登记" ? registered[LOG_KEY].path : reportDir + "/往来记录";
  const position = (key, path, state = "对得上") => ({ key, path, state });
  return {
    root, kind: "已有登记", ours: true, profile: "AGENTS.md", profileTarget: "AGENTS.md",
    positions: [
      position("关于我", "01-关于我"), position("你是谁这一页", "01-关于我/USER.md", "没有"), position("助理", assistantDir || "01-关于我/助理", assistantDir ? "对得上" : "没有"),
      position("报告", reportDir), position("原件", "99-原始材料"), position("收件箱", "00-收件箱"), position(LOG_KEY, logDir),
    ],
    classes: chosen.map(({ type, folder, statusMap }) => ({ type, folder, confirm: "已确认", state: "对得上", count: 1, patterns: [], nameFrom: "", statusField: "状态", statusMap: { ...statusMap }, customType: isCustomType(type), names: { sections: {}, fields: {}, stripDate: false, writable: false } })),
  };
}

const labels = (type) => PHASES.map((p) => { const own = Object.entries(TYPE_LIBRARY[type] || {}).filter(([, v]) => v === p).map(([k]) => k); return own.length ? `${own.join("、")}（${p}）` : null; }).filter(Boolean).join("，");

const NEXT = {
  梳理: { missing: "资料还没梳理完：本轮先选一个资料最多的来源，读一份熟悉的正文核对，再出一屏“我看到的你”", next: "接着梳理资料（说“继续建库”）；梳理完只补问资料里没有的" },
  采访: { missing: "快慢选择和本轮要问的主题还没记录", next: "从第 0 题开始（先问哪些东西不放进来；继续时说“继续建库”）" },
  空: { missing: "还没放任何资料", next: "想把生意、客户讲给 AI 听，说“继续建库”：先问资料都在哪，读过再整理" },
};
function statusHint(classes) {
  const parts = classes.map((c) => (isCustomType(c.type) ? `${c.type}：按上面登记的状态对照` : (TYPE_LIBRARY[c.type] && Object.keys(TYPE_LIBRARY[c.type]).length ? `${c.type}：${labels(c.type)}` : null))).filter(Boolean);
  return parts.length ? `默认叫法——${parts.join("；")}。` : "";
}

function profileText({ date, name, shop, how, classes, plan, manual }) {
  const secs = profileSections(plan);
  const info = manual ? `## 建库信息

| 项目 | 内容 |
|---|---|
| 格式 | ${HANDBOOK_FORMAT} |
| 建库方式 | ${HOWS[how]} |
| 更新 | ${date} |
| 确认 | 已确认 |
| 隐私 | 内部 |
| 来源 | 老板知识库 Skill 建骨架 |` : `---
类型: 知识库登记
格式: ${NEW_FORMAT}
建库方式: ${HOWS[how]}
更新: ${date}
确认: 已确认
隐私: 内部
来源:
  - 老板知识库 Skill 建骨架
---`;
  return `${info}

${name || "<称呼>"}${shop ? `（${shop}）` : ""}的知识库，${date} 建。这份是登记：各样东西在哪、每类怎么认、建到哪一步了。AI 和工作台都按这份来读。

## 类型画像
${how === "采访" ? "（第 2 题后填：主类型 + 叠加）" : "（读完资料后填：主类型 + 叠加）"}

## 老板最关心（工作台首页按这个排）
1. ${how === "采访" ? "（第 10 题后填）" : "（读完资料后填，资料里看不出来再问一句）"}

## 位置

${secs["位置"]}

## 我关注的

${secs["我关注的"]}

状态怎么写：用你自己的叫法就行，只要说得清它算哪个阶段（${PHASES.join("、")}）。${statusHint(classes)}想用别的叫法，在上面那张表的“状态对照”里写“我的叫法=阶段”，多个用分号隔开。

${Object.entries(secs).filter(([key]) => key.startsWith("叫法：")).map(([key, table]) => `## ${key}\n\n${table}\n`).join("\n")}

## 候选类型

| 是什么 | 出现次数 | 记于 |
|---|---|---|

## 信息渠道

| 渠道 | 怎么接 | 范围 | 上次取到 | 多久取一次 | 不取什么 |
|---|---|---|---|---|---|

“怎么接”只写四种之一：直接读、指给我、导出来、手动贴。“范围”写“盘点后自动选读：列到 N 份、读了 R 份、上限 40 份”，再补窗口、完整/部分/抽读数量和入口缺口。未约定频率写“本人再接时”；未读清单与原因放原件位置的资料地图，再接时按链接或 token 对旧件，只补新增和变化。

## 报告

| 报告 | 开关 | 什么时候出 |
|---|---|---|
| 日报 | 关 | 每天晚上 |
| 周报 | 开 | 每周五 |
| 月报 | 关 | 每月最后一天 |

## 已完成
- ${date} 搭好骨架

## 还缺什么
- ${NEXT[how].missing}

## 冲突
- 暂无

## 下次补访
${NEXT[how].next}
`;
}

function agentsText({ name, shop, classes, plan, layers }) {
  const rows = layers.map((l) => `| ${l.id} | ${l.what} | ${l.when} |`).join("\n");
  return `# ${name || "<称呼>"}的知识库：地图和规矩

## 我和我的生意
${name || "<称呼>"}${shop ? `，${shop}` : ""}。<一句话：做什么生意、卖给谁>

## 地图
| 文件夹 | 放什么 | 什么时候读 |
|---|---|---|
${rows}

总目录在 \`index.md\`，每层一句话、每个对象一行。各样东西在哪、每类怎么认、建到哪一步，见本页“知识库登记”。

## 怎么读
- 先读这份，再看 \`AGENTS.md\` 里的登记；进到某一层先看那里的 README，只打开最相关的三到八份。
- \`99-原始材料\` 只用来核对原话和数字；\`00-收件箱\` 里没整理的只当“待看”，不当结论。
- 回答写明用了哪份文件；标着“待确认”的要说出来；找不到就说没找到，不编。

## 怎么写
- 我说“帮我记住……”或亲口定了一件事：先列出记什么、记到哪，我说“确认”就直接记进该去的地方（偏好进叫到的那个助理的 MEMORY.md，没有助理就进 \`01-关于我/协作偏好.md\`；客户、项目的事进它的往来记录），不放收件箱。
- 改价格、规则、已确认的内容，改“关于我”里的基本情况、协作偏好这些：先列要写什么、写到哪，我说“确认”再写。“关于你”那一页（\`01-关于我/USER.md\`，以后建助理时才有）不在此列，照它自己的规矩直接更新、写完说一句。
- 你替我做的方案、报价、稿子直接存成草稿：放在那个${classes.filter((c) => c.type !== "项目").map((c) => c.type)[0] || "项目"}或项目旁边的 \`草稿/\` 文件夹里（如 \`${(classes.find((c) => c.type !== "项目") || classes[0]).folder}/草稿/\`），开头写 \`类型: 草稿\`、关于哪个客户或项目、\`确认: 待确认\`，不用问。
- 收件箱只放两种：拿不准放哪的；AI 自己整理出来、还没人确认的。
- 只新增和追加，不覆盖、不移动、不改名、不删除我的文件。
- ${classes.map((c) => c.type).join("、")}一个一份文件：开头写类型、名称、状态、更新、确认、隐私、来源；正文四节：现在、下一步、往来记录、来源。
- 状态用我自己的叫法，说得清算哪个阶段就行（未开始、进行中、已结束；先放着的算已结束，想接着做再改回来）；在 \`AGENTS.md\` 里的登记中补上新叫法的“状态对照”。
- AI 记的都标“待确认”、写明来源。跟我说话不提工具和流程的名字。
- 指到别的文件写双链：\`[[从最外层写起的路径，不带 .md]]\`。

## 隐私
- 以文件开头写的“隐私”为准：私密只帮你理解我，不进任何给别人看的东西；内部可以进我和团队的草稿；可公开才能对外。
- 没写的按内部；\`99-原始材料\`、\`00-收件箱\`、\`01-关于我\` 里没写的按私密。密码、验证码、密钥不存。

## 跟我说话
<第 10 题后填：先结论还是先过程、长短、称呼>


## 我加的规矩
（我自己的补充写在这里）
`;
}

/** 约定 11.2：新建的空文件夹各放一份三行以内的说明：放什么、谁往里放、对应工作台哪一页 */
const LAYER_README = {
  "00-收件箱": "收件箱", "01-关于我": "关于我", "02-项目": "项目", "10-客户": "客户", "90-日志与报告": "报告", "报告": "报告", "99-原始材料": "原件",
};
const readmeText = (layer, classes = []) => {
  const c = classes.find((x) => x.folder === layer.id && !DEFAULT_FOLDER[x.type]);
  if (c) return `# ${layer.id}\n${c.type}放这里，一个一份文件；你自己放，或跟 AI 聊完让它整理进来。\n对应工作台“我关注的”里的${c.type}。\n`;
  return emptyReadme(LAYER_README[layer.id]) || `# ${layer.id}\n${layer.what}。\n${layer.when}读；工作台不出单独的页面。\n`;
};

function handbookRules({ name, plan }) {
  const original = plan.positions.find(p => p.key === "原件").path;
  return `# ${name || "我"}的知识库

从 README.md 进入，按本页登记找到当前事项和原件。工作按领域分，一件事一个文件夹。财务与资产、个人与家庭、知识与研究按实际需要建。
事项和客户的 README.md 开头写类型、名称、状态、更新、确认、隐私、来源；正文写为什么做、当前情况、下一步、资料与成果入口。已发生的变化追加到动态.md，资料放资料/，方案、报价、稿子放产出/，草稿标待确认，不用问。
我说“帮我记住”时先列出内容与位置，我说“确认”再写。偏好记进所叫助理的 MEMORY.md，没有助理时记进全局/协作偏好.md。状态叫法写在 AGENTS.md 里的登记中。
${original} 只增不改。回答注明来源，待确认的单列。私密信息只供本人使用；密码、密钥和验证码不入库。已有文件不移动、不改名。
`;
}

const indexText = ({ name, classes, layers }) => `# 总目录

${name || "<称呼>"}的知识库。每层一句话；每个对象一行，建一个加一行。

${layers.map((l) => `- [[${l.id}/README]]：${l.what}`).join("\n")}

${classes.map((c) => `## ${c.type}\n`).join("\n")}`;

const interviewText = ({ date, name }) => `---
类型: 采访记录
日期: ${date}
说话人: ${name || "（第 1 题后填）"}
记录人: AI
隐私: 私密
---

# ${name ? `${name}｜` : ""}建库采访 ${date}

> 原话一字不改；每问完一题就追加，不用等确认。AI 的理解写在括号里。
`;

/** 这个文件夹能不能建新骨架：已经是老板知识库（旧骨架或新骨架）的不重复建；里面有别的资料的，请走梳理或升级检查 */
/** 以前九层骨架建的库：有 01-AI协作/ 文件夹，或 AGENTS.md 里有“老板知识库 v2”标记 */
export function isOldSkeleton(root) {
  if (existsSync(join(root, "01-AI协作"))) return true;
  try { return KB_MARK.test(readFileSync(join(root, "AGENTS.md"), "utf8")); } catch { return false; }
}

function refuse(root) {
  if (isOldSkeleton(root)) return "这个文件夹已经是按以前的九层骨架建的知识库：接着用就行；要接工作台，说“检查一下我的知识库”。";
  if (resolveRegistration(root).path && !isNewSkeleton(root)) return `这个文件夹里已经有知识库登记，不是新骨架写的：不在这里建。已有库继续按登记使用。`;
  return null;
}

const isRealDir = p => { try { return lstatSync(p).isDirectory(); } catch { return false; } };
const lexists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
/** 写之前查一遍：每个位置都在知识库里面（顺着链接也不出去）；该是文件夹的不是文件、不是链接。有一处不对就整体不做，不留建了一半的骨架 */
function preflight(root, actions) {
  for (const a of actions) {
    const abs = join(root, a.path);
    if (!realInside(root, abs)) throw new Error(`${a.path} 指到了知识库外面（可能是一个链接），这次什么都不建：告诉老板。`);
    if (a.kind === "mkdir" && lexists(abs)) {
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${a.path} 已经有一个同名的文件或链接，不是文件夹，这次什么都不建：问老板这是什么，挪开以后再来。`);
    }
  }
}

/** 列出要建的东西（只补缺的）。返回 { root, actions: [{ kind: "mkdir"|"write"|"skip", path, content? }], notes } */
export function planInitNew(rootArg, opts = {}) {
  const root = resolve(rootArg);
  const why = refuse(root);
  if (why) throw new Error(why);
  const date = opts.date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date 要写成 2026-10-27（现在是 ${date}）`);
  const how = opts.how || "梳理";
  if (!Object.hasOwn(HOWS, how)) throw new Error(`--how 只能写 ${Object.keys(HOWS).join("、")}（现在是 ${how}）`);
  const source = resolveRegistration(root);
  if (source.warnings.some(w => /标记不完整|登记为空/.test(w))) throw new Error(source.warnings.join("；"));
  const manual = source.path ? handbookFormat(source.text) : !opts.numbered;
  const prior = source.path ? readMapping(root) : null;
  if (prior?.problems.length) throw new Error(prior.problems.join("；"));
  const classes = prior?.classes ?? parseFocus(opts.focus, !manual) ?? (manual ? [{ type: "项目", folder: "工作", statusMap: {} }] : defaultClasses());
  const plan = newPlan(root, classes);
  plan.handbook = manual;
  if (manual) {
    const global = "全局";
    const places = { 关于我: global, 你是谁这一页: global + "/USER.md", 助理: global + "/助理",
      报告: global + "/报告", 原件: "data/原始资料", 收件箱: global + "/收件箱", [LOG_KEY]: global + "/往来记录" };
    for (const p of plan.positions) {
      const prev = prior?.positions[p.key];
      if (prev?.from === "登记") p.path = prev.path;
      else if (!(hasProjectTeam(root) && ["助理", "报告"].includes(p.key))) p.path = places[p.key];
      if (p.key === "你是谁这一页" || p.key === "助理") {
        p.state = prev?.from === "登记" || (p.key === "助理" && hasProjectTeam(root)) ? "已登记" : "没有";
      } else p.state = "对得上";
    }
    for (const c of plan.classes) {
      c.patterns = [c.type === "项目" ? "*/*/README.md" : "*/README.md"];
      c.names = { sections: { 现在: "当前情况", 下一步: "下一步", 往来记录: "动态.md", 来源: "资料与成果入口" }, fields: {}, writable: true };
    }
  }
  const at = key => plan.positions.find(p => p.key === key).path;
  const layers = manual ? [
    { id: "工作", what: "按领域列出在办事项", when: "推进一件事时" },
    { id: "规范", what: "本人确认的工作标准和规则", when: "做同类工作前" },
    ...classes.filter(c => c.folder !== "工作").map(c => ({ id: c.folder, what: `每个${c.type}一个文件夹，主文件是 README.md`, when: `跟进${c.type}时` }))
  ] : layersOf(classes, at("报告"));
  const ctx = { date, name: opts.name || "", shop: opts.shop || "", how, classes, plan, layers, manual };
  const subDirs = manual ? [at("关于我"), at("助理"), at("报告"), at("收件箱"), at("原件")] :
    classes.filter(c => c.type === "产品").map(c => c.folder);
  if (how === "采访") subDirs.push(at("原件") + "/采访记录");
  const actions = [];
  const notes = [];
  const file = (path, content) => actions.push(lexists(join(root, path)) ? { kind: "skip", path } : { kind: "write", path, content });
  for (const d of [...layers.map((l) => l.id), ...subDirs]) {
    const abs = join(root, d);
    if (!lexists(abs)) actions.push({ kind: "mkdir", path: d });
    else if (lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isDirectory()) actions.push({ kind: "mkdir", path: d }); // 交给 preflight 报出来
  }
  for (const l of layers) file(`${l.id}/README.md`, manual ? `# ${l.id}\n\n${l.what}。\n` : readmeText(l, classes));
  // 报告按工作台的读法分日报、周报（和升级检查建的一样）：<报告>/日报/、<报告>/周报/
  const reportDir = plan.positions.find((p) => p.key === "报告").path;
  for (const k of Object.keys(REPORT_PARTS)) {
    if (!isRealDir(join(root, reportDir, k))) actions.push({ kind: "mkdir", path: `${reportDir}/${k}` });
    file(`${reportDir}/${k}/README.md`, reportPartReadme(k));
  }
  if (manual) for (const title of ["关于我", "目标和责任", "当前事项", "待确认"]) {
    file(`${at("关于我")}/${title}.md`, `# ${title}\n`);
  }
  const rules = manual ? handbookRules(ctx) : agentsText(ctx);
  const registered = resolveRegistration(root);
  const entry = join(root, "AGENTS.md");
  if (lexists(entry) && !registered.path) {
    if (!realInside(root, entry)) throw new Error("AGENTS.md 指向知识库外面");
    const original = readRuleText(entry);
    actions.push({ kind: "register", path: "AGENTS.md", original, content: putRegistration(original, profileText(ctx), { guide: agentsBlock(plan) }) });
  } else file("AGENTS.md", registered.path ? rules : putRegistration(rules, profileText(ctx), { guide: agentsBlock(plan) }));
  file("CLAUDE.md", "@AGENTS.md\n");
  file("index.md", indexText(ctx));
  file("README.md", rootReadme(plan));

  // 一问一答建库才先放一份空的采访记录；已经有了（以前建过）就不再多建。梳理的记录由 AI 梳理时写进 99-原始材料/梳理记录/
  let interviews = [];
  try { interviews = readdirSync(join(root, at("原件"), "采访记录")).filter((n) => n.endsWith(".md")); } catch { /* 还没有 */ }
  if (how === "采访" && !interviews.length) file(`${at("原件")}/采访记录/${date}-建库采访.md`, interviewText(ctx));
  if (!registered.path && actions.some((a) => a.kind === "skip" && a.path === "AGENTS.md")) notes.push("AGENTS.md 已经有了，没动它：里面还没写各样东西在哪的话，说“检查一下我的知识库”可以在末尾补一段。");
  let others = [];
  try { others = readdirSync(root).filter((n) => !n.startsWith(".") && !NEW_LAYERS.some((l) => l.id === n) && !layers.some((l) => l.id === n) && !subDirs.some(d => d.split("/")[0] === n) && !["README.md", "AGENTS.md", "CLAUDE.md", "index.md", ROOT_PROFILE, "工作台"].includes(n)); } catch { /* 文件夹还不存在 */ }
  if (others.length) notes.push(`这个文件夹里原来就有东西（${others.slice(0, 6).join("、")}${others.length > 6 ? " 等" : ""}）：没动它们。它们要是你原有的资料，先说“帮我梳理一下我的资料”或“检查一下我的知识库”，按你的放法登记，不用搬进新文件夹。`);
  // 在云盘同步的位置：提醒一次“保持下载”（和以前的骨架同一套判断）
  const cloud = cloudStatus(root);
  if (cloud.synced || cloud.maybe) notes.push(CLOUD_KEEP_NOTE);
  preflight(root, actions);
  return { root, format: manual ? HANDBOOK_FORMAT : NEW_FORMAT, date, how, cloud, classes: classes.map((c) => ({ type: c.type, folder: c.folder, ...(Object.keys(c.statusMap).length ? { 状态对照: formatStatusMap(c.statusMap) } : {}) })), actions, notes };
}

export function runInitNew(rootArg, opts = {}) {
  const plan = planInitNew(rootArg, opts);
  if (!opts.dryRun) {
    for (const a of plan.actions) {
      const abs = join(plan.root, a.path);
      if (a.kind === "mkdir") mkdirSync(abs, { recursive: true });
      else if (a.kind === "register") { if (readRuleText(abs) !== a.original) throw new Error("AGENTS.md 已改变，请重新建库"); writeTextAtomic(abs, a.content); }
      else if (a.kind === "write") { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, a.content, { flag: "wx" }); }
    }
  }
  return {
    root: plan.root, format: plan.format, dry_run: Boolean(opts.dryRun), how: plan.how, classes: plan.classes,
    created: plan.actions.filter((a) => a.kind !== "skip").map((a) => a.path), skipped: plan.actions.filter((a) => a.kind === "skip").map((a) => a.path),
    notes: plan.notes, cloud: plan.cloud,
  };
}
