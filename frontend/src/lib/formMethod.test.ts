import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * D-088 (ZAP 10024): form React có onSubmit nhưng không đặt method sẽ gửi GET kiểu form gốc nếu bấm gửi
 * trước khi trang hydrate (hoặc JS lỗi), khiến email/mật khẩu/SĐT nằm trên URL (lịch sử, log, Referer).
 * Mọi form có onSubmit phải khai báo method="post" (POST không đưa dữ liệu lên URL).
 */
const SRC = path.join(process.cwd(), "src");

// Form lọc danh mục không chứa dữ liệu nhạy cảm; GET giữ cho lọc dùng được khi chưa có JS.
const ALLOWED_WITHOUT_METHOD = new Set(["features/catalog/components/FilterPanel.tsx"]);

function listTsx(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTsx(full));
    else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

describe("form có onSubmit phải dùng method=post", () => {
  it("không có form nào có thể gửi dữ liệu lên URL khi chưa hydrate", () => {
    const offenders: string[] = [];
    let forms = 0;
    for (const file of listTsx(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/<form\b([^>]*?)>/gs)) {
        forms += 1;
        const attrs = m[1] ?? "";
        if (!attrs.includes("onSubmit") || /\bmethod=/.test(attrs)) continue;
        if (!ALLOWED_WITHOUT_METHOD.has(rel)) offenders.push(rel);
      }
    }
    expect(forms).toBeGreaterThan(30);
    expect(offenders).toEqual([]);
  });
});
