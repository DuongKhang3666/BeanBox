import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advisoryId, collectFindings, evaluate, validateExceptions } from './audit-gate.mjs';

const ghsa = 'GHSA-ghv9-86vm-4v8m';
const audit = (severity = 'critical') => ({
  vulnerabilities: {
    'cross-spawn': {
      name: 'cross-spawn',
      severity,
      via: [{ source: 1, name: 'cross-spawn', title: 'Command injection', url: `https://github.com/advisories/${ghsa}`, severity }],
    },
    parent: { name: 'parent', severity, via: ['cross-spawn'] },
    lowpkg: { name: 'lowpkg', severity: 'low', via: [{ source: 2, name: 'lowpkg', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'low' }] },
  },
});
const exc = (over = {}) => ({
  id: ghsa,
  package: 'cross-spawn',
  reason: 'chỉ ảnh hưởng Windows, không gọi từ runtime',
  added: '2026-12-01',
  expires: '2027-01-15',
  ...over,
});

test('advisoryId lấy GHSA từ url, chuẩn hóa chữ hoa/thường', () => {
  assert.equal(advisoryId({ url: 'https://github.com/advisories/ghsa-ghv9-86vm-4v8m' }), ghsa);
  assert.equal(advisoryId({ source: 7, name: 'x' }), 'npm:7');
});

test('collectFindings bỏ mức dưới high và gói chỉ có via chuỗi', () => {
  const f = collectFindings(audit());
  assert.deepEqual(f.map((x) => x.package), ['cross-spawn']);
});

test('không phát hiện, không ngoại lệ: đạt', () => {
  assert.equal(evaluate({ audit: { vulnerabilities: {} }, exceptions: [], now: '2026-12-04' }).ok, true);
});

test('phát hiện high không có ngoại lệ: đỏ', () => {
  const r = evaluate({ audit: audit('high'), exceptions: [], now: '2026-12-04' });
  assert.equal(r.ok, false);
  assert.equal(r.failures[0].id, ghsa);
});

test('ngoại lệ còn hạn: xanh, và hết hạn đúng ngày sau thì đỏ', () => {
  const ok = evaluate({ audit: audit(), exceptions: [exc()], now: '2027-01-15' });
  assert.equal(ok.ok, true);
  assert.equal(ok.accepted.length, 1);
  const late = evaluate({ audit: audit(), exceptions: [exc()], now: '2027-01-16' });
  assert.equal(late.ok, false);
  assert.match(late.failures[0].reason, /hết hạn/);
});

test('ngoại lệ sai gói hoặc sai scope không có tác dụng', () => {
  assert.equal(evaluate({ audit: audit(), exceptions: [exc({ package: 'other' })], now: '2026-12-04' }).ok, false);
  assert.equal(
    evaluate({ audit: audit(), exceptions: [exc({ scope: 'frontend' })], now: '2026-12-04', scope: 'backend' }).ok,
    false,
  );
});

test('ngoại lệ không còn dùng được liệt kê để dọn', () => {
  const r = evaluate({ audit: { vulnerabilities: {} }, exceptions: [exc()], now: '2026-12-04' });
  assert.equal(r.ok, true);
  assert.equal(r.unused.length, 1);
});

test('validateExceptions: hạn quá 90 ngày, ngày sai, thiếu lý do', () => {
  assert.match(validateExceptions([exc({ expires: '2027-06-01' })])[0], /90 ngày/);
  assert.match(validateExceptions([exc({ expires: '2026-13-40' })])[0], /expires/);
  assert.match(validateExceptions([exc({ reason: ' ' })])[0], /reason/);
  assert.match(validateExceptions([exc({ expires: '2026-11-01' })])[0], /trước added/);
  assert.deepEqual(validateExceptions([exc()]), []);
});

test('cấu hình ngoại lệ sai làm cổng đỏ dù không có phát hiện', () => {
  const r = evaluate({ audit: { vulnerabilities: {} }, exceptions: [exc({ expires: '2027-06-01' })], now: '2026-12-04' });
  assert.equal(r.ok, false);
});

test('"now" không hợp lệ làm cổng đỏ', () => {
  assert.equal(evaluate({ audit: { vulnerabilities: {} }, exceptions: [], now: 'hôm nay' }).ok, false);
});
