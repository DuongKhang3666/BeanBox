// Tóm tắt báo cáo ZAP (JSON) theo mức rủi ro thành bảng Markdown (D-088).
import { readFileSync } from 'node:fs';

const j = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const levels = ['High', 'Medium', 'Low', 'Informational'];
const alerts = (j.site ?? []).flatMap((s) => s.alerts ?? []);
const risk = (a) => String(a.riskdesc ?? '').split(' ')[0];
const lines = ['## ZAP (' + (j['@version'] ?? '?') + ')', '', '| Mức | Số cảnh báo |', '|---|---|'];
for (const l of levels) lines.push(`| ${l} | ${alerts.filter((a) => risk(a) === l).length} |`);
if (alerts.length > 0) {
  lines.push('', '| Mức | Plugin | Cảnh báo | Số vị trí |', '|---|---|---|---|');
  const order = (a) => levels.indexOf(risk(a));
  for (const a of [...alerts].sort((x, y) => order(x) - order(y))) {
    lines.push(`| ${risk(a)} | ${a.pluginid} | ${a.name} | ${a.count} |`);
  }
}
console.log(lines.join('\n'));
