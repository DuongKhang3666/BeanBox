import { afterEach, describe, expect, it, vi } from "vitest";
import { serverGet } from "./server";

function mockFetch() {
  const fn = vi.fn(
    async () =>
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function sentHeaders(fn: ReturnType<typeof mockFetch>): Record<string, string> {
  const call = fn.mock.calls[0] as unknown as [string, RequestInit];
  return call[1].headers as Record<string, string>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("serverGet", () => {
  it("gửi X-Internal-Secret khi có INTERNAL_API_SECRET", async () => {
    vi.stubEnv("INTERNAL_API_SECRET", "s3cret-value");
    const fn = mockFetch();
    await serverGet("/categories");
    expect(sentHeaders(fn)["X-Internal-Secret"]).toBe("s3cret-value");
  });

  it("không gửi header khi không có biến môi trường", async () => {
    vi.stubEnv("INTERNAL_API_SECRET", "");
    const fn = mockFetch();
    await serverGet("/categories");
    expect(sentHeaders(fn)).not.toHaveProperty("X-Internal-Secret");
    expect(sentHeaders(fn).Accept).toBe("application/json");
  });
});

describe("serverGet: lỗi không mang URL, secret hay dữ liệu từ lỗi gốc (D-096, T-50)", () => {
  it("lỗi mạng: ApiError chung, không chứa URL, query hay secret của lỗi gốc", async () => {
    vi.stubEnv("INTERNAL_API_SECRET", "s3cret-value");
    const leak = new Error(
      "connect ECONNREFUSED http://backend:4000/api/v1/x?token=abc&phone=0901234567 s3cret-value",
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(leak));
    const err = await serverGet("/x", { query: { token: "abc" } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const e = err as Error & { code?: string; cause?: unknown };
    expect(e.code).toBe("NETWORK_ERROR");
    expect(e.cause).toBeUndefined();
    const text = `${e.message} ${e.stack ?? ""} ${JSON.stringify(e)}`;
    for (const secret of ["s3cret-value", "token=abc", "0901234567", "backend:4000"]) {
      expect(text).not.toContain(secret);
    }
  });
});
