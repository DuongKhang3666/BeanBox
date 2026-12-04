#!/usr/bin/env node
// Cổng npm audit (D-094): đỏ khi có advisory mức >= high không nằm trong danh sách ngoại lệ còn hạn.
// Node thuần, không phụ thuộc. Dùng:
//   node scripts/audit-gate.mjs --dir backend [--now 2026-12-04] [--exceptions security/audit-exceptions.json] [--input audit.json]
// Không có --input thì chạy `npm audit --omit=dev --json` trong --dir.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_EXCEPTION_DAYS = 90;
const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toDay(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value ? null : ms;
}

/** Lấy mã advisory (GHSA/CVE) từ một mục `via` của npm audit. */
export function advisoryId(via) {
  const url = typeof via.url === 'string' ? via.url : '';
  const m = /(GHSA(?:-[a-z0-9]{4}){3})/i.exec(url);
  if (m) return m[1].toLowerCase().replace(/^ghsa/, 'GHSA');
  return via.source !== undefined ? `npm:${via.source}` : url || `unknown:${via.name}`;
}

/** Kiểm cấu trúc danh sách ngoại lệ; trả về mảng lỗi (rỗng nếu hợp lệ). */
export function validateExceptions(list) {
  const errors = [];
  if (!Array.isArray(list)) return ['"exceptions" phải là mảng'];
  list.forEach((e, i) => {
    const tag = `ngoại lệ #${i + 1} (${e && e.id})`;
    if (!e || typeof e !== 'object') return errors.push(`${tag}: không phải object`);
    for (const k of ['id', 'package', 'reason']) {
      if (typeof e[k] !== 'string' || e[k].trim() === '') errors.push(`${tag}: thiếu "${k}"`);
    }
    if (e.scope !== undefined && !['backend', 'frontend', 'all'].includes(e.scope)) {
      errors.push(`${tag}: scope phải là backend, frontend hoặc all`);
    }
    const added = toDay(e.added);
    const expires = toDay(e.expires);
    if (added === null) errors.push(`${tag}: "added" phải là YYYY-MM-DD`);
    if (expires === null) errors.push(`${tag}: "expires" phải là YYYY-MM-DD`);
    if (added !== null && expires !== null) {
      if (expires < added) errors.push(`${tag}: expires trước added`);
      else if ((expires - added) / 86_400_000 > MAX_EXCEPTION_DAYS) {
        errors.push(`${tag}: hạn quá ${MAX_EXCEPTION_DAYS} ngày`);
      }
    }
  });
  return errors;
}

/** Gom các advisory mức >= minSeverity từ JSON của `npm audit --json` (định dạng v2). */
export function collectFindings(audit, minSeverity = 'high') {
  const min = RANK[minSeverity];
  const found = new Map();
  const vulns = (audit && audit.vulnerabilities) || {};
  for (const [name, v] of Object.entries(vulns)) {
    const vias = Array.isArray(v.via) ? v.via : [];
    const objects = vias.filter((x) => x && typeof x === 'object');
    for (const via of objects) {
      if ((RANK[via.severity] ?? 0) < min) continue;
      const id = advisoryId(via);
      const pkg = via.name || name;
      found.set(`${id}|${pkg}`, { id, package: pkg, severity: via.severity, title: via.title || '' });
    }
    // Gói có mức >= min nhưng không có advisory trực tiếp nào: vẫn phải bị chặn nếu không có gì giải thích.
    if (objects.length === 0 && (RANK[v.severity] ?? 0) >= min && !vias.some((x) => typeof x === 'string')) {
      found.set(`unknown|${name}`, { id: `unknown:${name}`, package: name, severity: v.severity, title: '' });
    }
  }
  return [...found.values()];
}

/**
 * Đánh giá: trả { ok, failures[], accepted[], unused[], errors[] }.
 * `now` là chuỗi YYYY-MM-DD để test tất định.
 */
export function evaluate({ audit, exceptions, now, scope = 'all', minSeverity = 'high' }) {
  const errors = validateExceptions(exceptions);
  const nowMs = toDay(now);
  if (nowMs === null) errors.push('"now" phải là YYYY-MM-DD');
  const failures = [];
  const accepted = [];
  const used = new Set();
  const list = Array.isArray(exceptions) ? exceptions : [];
  for (const f of collectFindings(audit, minSeverity)) {
    const idx = list.findIndex(
      (e) =>
        e && e.id === f.id && e.package === f.package && (!e.scope || e.scope === 'all' || e.scope === scope),
    );
    if (idx === -1) {
      failures.push({ ...f, reason: 'không có ngoại lệ' });
      continue;
    }
    used.add(idx);
    const exp = toDay(list[idx].expires);
    if (nowMs !== null && exp !== null && exp < nowMs) {
      failures.push({ ...f, reason: `ngoại lệ đã hết hạn ${list[idx].expires}` });
    } else {
      accepted.push({ ...f, expires: list[idx].expires });
    }
  }
  const unused = list.filter((_, i) => !used.has(i)).map((e) => `${e.id} (${e.package})`);
  return { ok: errors.length === 0 && failures.length === 0, failures, accepted, unused, errors };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const dir = args.dir || '.';
  const now = args.now || new Date().toISOString().slice(0, 10);
  const excPath = args.exceptions || fileURLToPath(new URL('../security/audit-exceptions.json', import.meta.url));
  const exceptions = JSON.parse(readFileSync(excPath, 'utf8')).exceptions;
  let raw;
  if (args.input) raw = readFileSync(args.input, 'utf8');
  else {
    try {
      raw = execFileSync('npm', ['audit', '--omit=dev', '--json'], {
        cwd: dir,
        encoding: 'utf8',
        shell: process.platform === 'win32',
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (err) {
      raw = err.stdout; // npm audit thoát khác 0 khi có phát hiện nhưng vẫn in JSON
      if (!raw) throw err;
    }
  }
  const audit = JSON.parse(raw);
  if (audit.error) {
    console.error(`npm audit lỗi: ${audit.error.summary || JSON.stringify(audit.error)}`);
    process.exit(2);
  }
  const scope = args.scope || (/frontend/.test(dir) ? 'frontend' : /backend/.test(dir) ? 'backend' : 'all');
  const r = evaluate({ audit, exceptions, now, scope });
  console.log(`audit-gate [${dir}] ngày ${now}: ${r.ok ? 'ĐẠT' : 'KHÔNG ĐẠT'}`);
  for (const a of r.accepted) console.log(`  ngoại lệ còn hạn: ${a.id} ${a.package} (đến ${a.expires})`);
  for (const u of r.unused) console.log(`  ngoại lệ không còn dùng (nên xóa): ${u}`);
  for (const e of r.errors) console.error(`  LỖI cấu hình: ${e}`);
  for (const f of r.failures) {
    console.error(`  CHẶN: ${f.id} ${f.package} [${f.severity}] ${f.title} -> ${f.reason}`);
  }
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
