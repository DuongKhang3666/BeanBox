// Kiểm siết container ở compose (D-092). Trivy không đọc docker-compose nên kiểm bằng script này:
//   node .docker-lint/check-compose-hardening.mjs <file-compose.json> <tên-file> [tên-service-ngoại-lệ=lý do ...]
// Đầu vào là kết quả `docker compose ... config --format json`. Mỗi service (trừ ngoại lệ có lý do) phải có
// cap_drop chứa ALL, security_opt no-new-privileges:true, read_only: true; cap_add (nếu có) in ra để rà soát.
// Không có `privileged`, `network_mode: host`, `pid: host`; mọi cổng publish phải bind 127.0.0.1, trừ ngoại lệ.
import { readFileSync } from 'node:fs';

const [, , jsonPath, label, ...exceptionArgs] = process.argv;
const exceptions = new Map(
  exceptionArgs.map((a) => {
    const i = a.indexOf('=');
    return [a.slice(0, i), a.slice(i + 1)];
  }),
);
const cfg = JSON.parse(readFileSync(jsonPath, 'utf8'));
const errors = [];
const notes = [];
for (const [name, svc] of Object.entries(cfg.services ?? {})) {
  const ex = exceptions.get(name);
  const dropAll = (svc.cap_drop ?? []).map((c) => String(c).toUpperCase()).includes('ALL');
  const nnp = (svc.security_opt ?? []).some((o) => /^no-new-privileges(:true|=true)?$/.test(o));
  if (svc.privileged) errors.push(`${label}: ${name} chạy privileged`);
  if (svc.network_mode === 'host') errors.push(`${label}: ${name} dùng network_mode host`);
  if (svc.pid === 'host') errors.push(`${label}: ${name} dùng pid host`);
  for (const p of svc.ports ?? []) {
    const host = p.host_ip ?? '';
    if (host !== '127.0.0.1' && !exceptions.has(`${name}:port`)) {
      errors.push(`${label}: ${name} publish cổng ${p.published} trên ${host || '0.0.0.0'} (chỉ 127.0.0.1)`);
    }
  }
  if (svc.cap_add?.length) notes.push(`${label}: ${name} cap_add ${svc.cap_add.join(',')}`);
  if (ex) {
    notes.push(`${label}: ${name} được miễn kiểm siết (${ex})`);
    continue;
  }
  if (!dropAll) errors.push(`${label}: ${name} thiếu cap_drop: [ALL]`);
  if (!nnp) errors.push(`${label}: ${name} thiếu security_opt no-new-privileges:true`);
  if (svc.read_only !== true) errors.push(`${label}: ${name} thiếu read_only: true`);
}
for (const n of notes) console.log(`ghi chú  ${n}`);
for (const e of errors) console.error(`LỖI     ${e}`);
if (errors.length === 0) console.log(`OK       ${label}: ${Object.keys(cfg.services ?? {}).length} service đạt`);
process.exit(errors.length === 0 ? 0 : 1);
