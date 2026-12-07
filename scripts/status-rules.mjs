// 状态规则真源；由 boss-workbench 的 sync-kb-rules.mjs 原样同步，勿在副本修改。
/**
 * 类型库：工作台和本 Skill 各带一份同样的；改了要升版本。
 * 本体层只定三个大阶段（2026-11-26 A梦 定）：未开始、进行中、已结束。状态叫什么按用户自己的来，每个状态归到一个阶段，
 * 想加状态就加（在“状态对照”里写“我的叫法=阶段”）。下面每类列的是默认叫法和它归哪个阶段，用户没写对照时按这个认。
 * “搁着、暂停”归已结束，以后可以从已结束恢复成进行中；客户“沉默”归进行中（只是很久没跟进，老板还想跟），
 * 只有老板自己说结束才算已结束，工具不因为很久没动就自动改（都是 2026-11-26 A梦 定，约定 10.2）。案例没有生命周期（可对外、仅内部说的是能不能公开），不套阶段。
 */
export const TYPE_LIBRARY_VERSION = "2026-12-08";
export const PHASES = ["未开始", "进行中", "已结束"];
export const TYPE_LIBRARY = {
  项目: { 还没开始: "未开始", 进行中: "进行中", 方案中: "进行中", 合作中: "进行中", 在谈: "进行中", 搁着: "已结束", 已结束: "已结束" },
  客户: { 在谈: "进行中", 方案中: "进行中", 合作中: "进行中", 沉默: "进行中" },
  产品: { 筹备: "未开始", 在卖: "进行中", 下架: "已结束" },
  案例: {},
  作品: { 草稿: "未开始", 已发: "已结束", 下线: "已结束" },
  渠道: { 观察: "未开始", 在做: "进行中", 停了: "已结束" },
  门店: { 筹备: "未开始", 营业: "进行中", 关停: "已结束" },
  伙伴: { 在合作: "进行中", 暂停: "已结束", 不再合作: "已结束" },
  主题: { 想学: "未开始", 在学: "进行中", 放着: "已结束" },
  // 人物档案一律优先叫联系人（2026-12-08 A梦 定）：团队成员、客户对接人是联系人里的“分组”，不另起类型；人没有生命周期，不套阶段。
  联系人: {},
};

/**
 * 大类（2026-12-08 A梦 定）：人、事、物、场。类型名只是举例，最终以老板库里实际有的为准；
 * 自定义的一类登记时可在“叫法：<类>”表里写一行“属于 | 人”。
 */
export const CATEGORIES = ["人", "事", "物", "场"];
export const TYPE_CATEGORY = { 客户: "人", 伙伴: "人", 联系人: "人", 项目: "事", 主题: "事", 产品: "物", 作品: "物", 案例: "物", 渠道: "场", 门店: "场" };
/** 自定义的一类没写“属于”时，按名字给一个建议（只是建议，不写死清单） */
const CATEGORY_HINT = [
  [/学员|会员|达人|老师|员工|成员|对接人|嘉宾|用户|粉丝|人脉|人物|供应商|合作方/, "人"],
  [/活动|课题|事项|任务|赛事|比赛|会议|计划|专题/, "事"],
  [/课程|商品|服务|套餐|资源|工具|模板|素材|物料|稿件/, "物"],
  [/平台|账号|店铺|网店|分店|场地|社群|群|阵地/, "场"],
];
/** 属于哪个大类：登记里写的“属于”优先，再看类型库；guess 为真时才按名字猜（只给建议用，计数、显示以登记为准） */
export function categoryOf(type, declared = "", guess = false) {
  if (CATEGORIES.includes(declared)) return declared;
  if (Object.hasOwn(TYPE_CATEGORY, type)) return TYPE_CATEGORY[type];
  return guess ? CATEGORY_HINT.find(([re]) => re.test(String(type || "")))?.[1] || null : null;
}

/**
 * 字段的定义（2026-12-08 A梦 定：可以多定义，实际用哪些看老板资料里有什么）。
 * required：必填，尽量少（对象开头的类型、名称、状态、更新、确认、隐私、来源另有约定，不在这里重复）；
 * known：认得的字段，资料里读得出值才写，读不出不写空字段、不写“待补”，缺了不报错。
 * 联系方式只写“在哪”（微信、企业微信群、邮件……），不存手机号、邮箱这些号码本身。
 */
export const CATEGORY_FIELDS = {
  人: { required: [], known: ["分组", "角色", "所在", "管什么", "联系方式", "上次联系", "下次跟进", "负责人"] },
  事: { required: [], known: ["开始", "截止", "负责人", "关联", "业务线"] },
  物: { required: [], known: ["价格", "上线", "链接", "负责人", "业务线"] },
  场: { required: [], known: ["平台", "地址", "负责人", "数据看哪"] },
};
export const TYPE_OWN_FIELDS = {
  客户: { known: ["阶段", "联系人", "业务线"] },
  伙伴: { known: ["合作内容"] },
  联系人: { known: ["关联"] },
  项目: { known: ["截止"] },
  主题: { known: ["为什么学"] },
  产品: { known: ["价格"] },
  作品: { known: ["平台", "日期", "形式"] },
  案例: { known: ["日期", "结果"] },
  渠道: { known: ["平台"] },
  门店: { known: ["地址", "营业时间"] },
};
/** 这一类认得哪些字段、哪些必填：大类共用的 + 这一类自己的 */
export function fieldsFor(type, declared = "") {
  const cat = CATEGORY_FIELDS[categoryOf(type, declared, true)] || { required: [], known: [] };
  const own = TYPE_OWN_FIELDS[type] || {};
  return { required: [...new Set([...cat.required, ...(own.required || [])])], known: [...new Set([...cat.known, ...(own.known || [])])] };
}
/** 联系方式里写了号码本身（手机号、邮箱、座机）：只该写“在哪” */
export const looksLikeContactNumber = (value) => {
  const text = String(value ?? "");
  const digits = text.replace(/(\d)[\s-]+(?=\d)/g, "$1"); // 138 0013 8000、010-1234 5678 这种中间带空格横线的也认
  return /(?:^|\D)1[3-9]\d{9}(?:\D|$)|(?:^|\D)0\d{9,11}(?:\D|$)|(?:^|\D)\+?\d{11,15}(?:\D|$)/.test(digits) || /[\w.+-]+@[\w-]+\.[\w.]+/.test(text);
};
// 升级检查已支持且有约定的精确叫法；与日常读取共用，不按“交付”“筹备”等词根猜。
const KNOWN_LABELS = {
  项目: { 暂停: "已结束", 已完成: "已结束", 报了价没回: "未开始", 草稿: "未开始" },
  客户: { 暂停: "已结束", 报了价没回: "未开始" },
};
/**
 * 状态对照右边的值换成阶段：本来就是阶段的照用；是这一类的默认或已约定叫法（以前的登记右边写的是“在谈”“搁着”“合作中”这些）的，
 * 换成它归的那个阶段；都不是返回 null。
 */
export function toPhase(type, value) {
  if (PHASES.includes(value)) return value;
  const lib = TYPE_LIBRARY[type] || {};
  const known = KNOWN_LABELS[type] || {};
  return Object.hasOwn(lib, value) ? lib[value] : Object.hasOwn(known, value) ? known[value] : null;
}

/** “状态对照”格子：active=进行中；waiting=搁着 → { active: "进行中", … }（分号中英文都认） */
export function parseStatusMap(cell) {
  const out = {};
  for (const part of String(cell || "").split(/[；;]/)) {
    const i = part.search(/[=＝]/);
    if (i > 0 && part.slice(0, i).trim() && part.slice(i + 1).trim()) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
export const formatStatusMap = (map) => Object.entries(map || {}).map(([k, v]) => `${k}=${v}`).join("；");

/** 同一条登记，两边用同一处换算、检查；保留无效值，避免错误登记退回默认阶段。 */
export function normalizeStatusMap(type, cell, location = `“我关注的”中“${type}”这一行`) {
  const map = parseStatusMap(cell);
  const problems = [];
  let legacy = false;
  for (const part of String(cell || "").split(/[；;]/).map((s) => s.trim()).filter(Boolean)) {
    if (!/^.+?[=＝].+$/.test(part) || !Object.keys(parseStatusMap(part)).length) {
      problems.push(`${location}：状态对照“${part}”要写成“自己的值=阶段”，右边选 ${PHASES.join("、")} 之一（先确认它算哪个阶段）`);
    }
  }
  for (const [label, value] of Object.entries(map)) {
    const phase = toPhase(type, value);
    if (phase) { map[label] = phase; legacy ||= phase !== value; }
    else problems.push(`${location}：状态对照“${label}=${value}”认不出；右边要写三个阶段之一（${PHASES.join("、")}），建议把“${label}=”右边改成其中一个（先确认它算哪个阶段）`);
  }
  return { map, problems, legacy, normalized: formatStatusMap(map) };
}

/** 提示落到实际档案和物理行号；兼容 BOM、CRLF、旧档案路径，代码块里的例子不算。 */
export function statusMapLocation(text, type, profile = "AGENTS.md") {
  if (profile === "AGENTS.md") profile += " 登记正文";
  let inFocus = false, fence = false;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    if (/^#{1,2}\s/.test(line)) inFocus = /^##\s+我关注的\s*$/.test(line);
    if (inFocus && line.trim().startsWith("|") && line.trim().split("|")[1]?.trim().replace(/^`|`$/g, "") === type) {
      return `${profile} 第 ${i + 1} 行（“我关注的”中“${type}”这一行）`;
    }
  }
  return `${profile} “我关注的”中“${type}”这一行`;
}
