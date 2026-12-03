// Tóm tắt kết quả Semgrep (JSON) thành bảng Markdown; thoát 1 nếu còn mức ERROR (D-087).
import { readFileSync } from 'node:fs';

const j = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const levels = ['ERROR', 'WARNING', 'INFO'];
const count = (s) => j.results.filter((r) => r.extra.severity === s).length;
const lines = ['## Semgrep (SAST)', '', '| Mức | Số phát hiện |', '|---|---|'];
for (const s of levels) lines.push(`| ${s} | ${count(s)} |`);
const others = j.results.filter((r) => !levels.includes(r.extra.severity)).length;
if (others > 0) lines.push(`| Khác | ${others} |`);
if (j.results.length > 0) {
  lines.push('', '| Mức | Rule | Vị trí |', '|---|---|---|');
  for (const r of j.results.slice(0, 60)) {
    lines.push(`| ${r.extra.severity} | \`${r.check_id.split('.').pop()}\` | ${r.path}:${r.start.line} |`);
  }
}
if (j.errors?.length) lines.push('', `Cảnh báo phân tích (không phải phát hiện): ${j.errors.length}`);
console.log(lines.join('\n'));
process.exit(count('ERROR') > 0 ? 1 : 0);
