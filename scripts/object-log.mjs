// 单独的往来记录文件：只安排新记录的位置，旧文字原样留下；真正写入仍先给老板看、备份。
export function logOrder(text) {
  const marks = [...text.matchAll(/^(?:#{1,6}\s+|[-*]\s+)(\d{4}-\d{2}-\d{2})\b/gm)];
  const dates = marks.map((m) => m[1]);
  const asc = dates.every((d, i) => !i || d >= dates[i - 1]);
  const desc = dates.every((d, i) => !i || d <= dates[i - 1]);
  if (!asc && !desc) throw new Error('往来记录的日期排法不一致，先请老板定放在前面还是后面');
  return { prepend: !asc && desc, first: marks[0]?.index ?? text.length };
}

/** entry 是已经确认的新记录（日期、小标题和文字照原排法拟好），只返回写入稿，不改磁盘。 */
export function appendLogText(text, entry) {
  if (!entry.trim()) throw new Error('新往来记录不能是空的');
  const { prepend, first } = logOrder(text);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const addition = entry.replace(/\r?\n/g, eol).replace(/(?:\r?\n)+$/, '') + eol + eol;
  return prepend ? text.slice(0, first) + addition + text.slice(first)
    : text + (text && !text.endsWith('\n') ? eol : '') + addition;
}
