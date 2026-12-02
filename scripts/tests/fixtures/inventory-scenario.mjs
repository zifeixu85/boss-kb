// Entirely fictional metadata. No account, body, network or production classifier.
import { pathToFileURL } from 'node:url';

const groups = [
  ['关于我', 8, ['个人介绍', '工作经历', '服务定位', '业务经历']],
  ['生意', 24, ['自营课程产品说明', '在用报价说明', '目标客户画像']],
  ['项目', 60, ['新品项目进度', '培训项目需求', '交付项目复盘']],
  ['客户', 40, ['栖禾需求沟通', '南风提案反馈', '青柠后续跟进']],
  ['团队', 24, ['岗位职责', '协作约定', '团队分工']],
  ['会议', 24, ['店长周会', '新品试吃会', '上新排期会']],
  ['转载', 60, ['行业新闻转载', '大课共享摘录']],
  ['模板', 40, ['空白周报模板', '空白提案模板']],
  ['私密', 40, ['工资奖金', '合同原件', '体检病历', '家庭日记', '个人税单', '会员储值明细', '诉讼举报', '账户恢复码']],
  ['旧版', 30, ['旧版项目方案', '过期产品清单']],
  ['待判断', 10, ['随手记', '备忘']],
];
export const metadata = groups.flatMap(([category, count, titles]) => Array.from({ length: count }, (_, i) => ({
  category, title: `${category === '会议' ? `2026-11-${String(i + 5).padStart(2, '0')} ` : ''}${titles[i % titles.length]}-${String(i + 1).padStart(2, '0')}`,
}))).map((r, i) => ({ ...r, token: `fake${String(i).padStart(3, '0')}` }));

export function scenario() {
  const source = '飞书/虚构账号';
  const rows = metadata.map((r, i) => ({
    title: r.title,
    result_meta: { doc_types: ['DOCX'], owner_id: i < 180 ? 'ou_fake_owner' : 'ou_fake_other',
      url: `https://example.feishu.cn/docx/${r.token}`, create_time: '1704067200',
      update_time_iso: i === 0 || i >= 320 ? '2024-01-01T00:00:00Z' : '2026-11-29T08:00:00Z' },
  }));
  const entries = [['owned', rows.slice(0, 180)], ['created', rows.slice(120, 240)], ['edited', rows.slice(180, 300)], ['opened', rows.slice(300)]];
  return {
    expectedEntries: entries.map(([entry]) => ({ source, entry })),
    pages: entries.flatMap(([entry, items]) => Array.from({ length: Math.ceil(items.length / 20) }, (_, i) => ({
      source, entry, kind: 'drive', cursor: i ? `${entry}-${i}` : '',
      response: { ok: true, data: { results: items.slice(i * 20, (i + 1) * 20),
        has_more: (i + 1) * 20 < items.length,
        page_token: (i + 1) * 20 < items.length ? `${entry}-${i + 1}` : '' } },
    }))),
  };
}

// One reviewable, scenario-specific selection, NOT a title-matching algorithm.
// See references/梳理范例.md section 6 for the rationale and pre-read notice.
export const reviewedSelection = {
  关于我: ['fake000', 'fake001', 'fake002', 'fake003'],
  生意: ['fake008', 'fake009', 'fake010', 'fake011', 'fake012', 'fake013'],
  项目: ['fake032', 'fake033', 'fake034', 'fake035', 'fake036', 'fake037', 'fake038', 'fake039', 'fake040', 'fake041', 'fake042', 'fake043'],
  客户: ['fake092', 'fake093', 'fake094', 'fake095', 'fake096', 'fake097', 'fake098', 'fake099', 'fake100', 'fake101'],
  团队: ['fake132', 'fake133', 'fake134', 'fake135'],
  会议: ['fake156', 'fake157', 'fake158', 'fake159', 'fake160'],
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(scenario(), null, 2));
