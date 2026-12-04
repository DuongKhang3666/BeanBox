import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_AFTER_LOGIN, safeRedirect } from "@/features/auth/safeRedirect";
import { isValidPhone, normalizePhone, validatePassword } from "@/features/auth/validation";
import { serializeJsonLd } from "@/features/catalog/jsonld";

/**
 * D-095: property test hàm thuần với seed CỐ ĐỊNH và số lần chạy cố định (lặp lại được, không flake).
 * Khi một property đỏ, fast-check in `seed` và `path` để chạy lại đúng ca đó.
 */
const FC = { seed: 20261204, numRuns: 300 } as const;
const ORIGIN = "http://app.test";

const anyString = fc.oneof(
  fc.string({ unit: "binary", maxLength: 80 }),
  fc.string({ unit: "grapheme", maxLength: 80 }),
  fc.string({
    unit: fc.constantFrom(
      "/",
      "\\",
      "\t",
      "\n",
      "\r",
      ":",
      "@",
      ".",
      "%",
      "a",
      "?",
      "#",
      "\u0000",
      " ",
    ),
    maxLength: 12,
  }),
);

describe("safeRedirect (chống open redirect)", () => {
  it("kết quả luôn là đường dẫn nội bộ: phân giải với origin của app vẫn ở origin đó", () => {
    fc.assert(
      fc.property(fc.oneof(anyString, fc.constant(null), fc.constant(undefined)), (next) => {
        const out = safeRedirect(next);
        const url = new URL(out, ORIGIN);
        return out.startsWith("/") && !out.startsWith("//") && url.origin === ORIGIN;
      }),
      FC,
    );
  });

  it("đường dẫn nội bộ sạch được giữ nguyên; mọi biến thể '//' hoặc '/\' bị chặn", () => {
    const clean = fc.stringMatching(/^\/[a-z0-9][a-z0-9\-/]{0,30}$/);
    fc.assert(
      fc.property(clean, (p) => safeRedirect(p) === p),
      FC,
    );
    fc.assert(
      fc.property(fc.constantFrom("//", "/\\"), anyString, (pre, rest) => {
        return safeRedirect(pre + rest) === DEFAULT_AFTER_LOGIN;
      }),
      FC,
    );
  });
});

describe("serializeJsonLd (nhúng trong <script>)", () => {
  it("không bao giờ chứa '</script' (không phân biệt hoa thường) hay '<'; parse lại ra dữ liệu gốc", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          fc.record({
            name: anyString,
            tags: fc.array(fc.constantFrom("</script>", "</SCRIPT", "<!--", "<")),
          }),
          fc.constant({ "</ScRiPt>": "</script><script>alert(1)</script>" }),
        ),
        (data) => {
          const out = serializeJsonLd(data);
          const roundTrip: unknown = JSON.parse(out);
          return (
            !/<\/script/i.test(out) &&
            !out.includes("<") &&
            JSON.stringify(roundTrip) === JSON.stringify(data)
          );
        },
      ),
      FC,
    );
  });
});

describe("validate phía client", () => {
  it("normalizePhone idempotent; isValidPhone chỉ đúng với 0[35789]xxxxxxxx; không ném lỗi", () => {
    fc.assert(
      fc.property(anyString, (s) => {
        const n = normalizePhone(s);
        if (normalizePhone(n) !== n) return false;
        return !isValidPhone(s) || /^0[35789]\d{8}$/.test(n);
      }),
      FC,
    );
  });

  it("validatePassword: chỉ theo độ dài 8..128, không ném lỗi", () => {
    fc.assert(
      fc.property(anyString, (s) => {
        const r = validatePassword(s);
        if (s.length === 0) return r !== null;
        if (s.length < 8 || s.length > 128) return r !== null;
        return r === null;
      }),
      FC,
    );
    expect(validatePassword("a".repeat(128))).toBeNull();
  });
});
