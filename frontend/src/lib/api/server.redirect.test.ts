// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./errors";
import { serverGet } from "./server";

/** D-091 (PH-04): lời gọi SSR tới backend không theo redirect (X-Internal-Secret không đi tới nơi khác). */

let server: Server | undefined;
const hits: Array<{ url: string; secret: string | undefined }> = [];

async function listen(): Promise<string> {
  server = createServer((req, res) => {
    hits.push({
      url: req.url ?? "",
      secret: req.headers["x-internal-secret"] as string | undefined,
    });
    if (req.url?.startsWith("/api/v1/redirect")) {
      res.writeHead(302, { Location: "/api/v1/followed" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: { ok: true } }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  hits.length = 0;
  if (server) await new Promise((resolve) => server!.close(resolve));
  server = undefined;
});

describe("serverGet: không theo redirect", () => {
  it("backend trả 302 -> NETWORK_ERROR và không gọi tới địa chỉ chuyển hướng", async () => {
    vi.stubEnv("API_INTERNAL_URL", await listen());
    vi.stubEnv("INTERNAL_API_SECRET", "s3cret-value");
    const err = await serverGet("/redirect").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("NETWORK_ERROR");
    expect(hits.map((h) => h.url)).toEqual(["/api/v1/redirect"]);
  });

  it("đối chứng: không có redirect thì đọc được dữ liệu", async () => {
    vi.stubEnv("API_INTERNAL_URL", await listen());
    const res = await serverGet<{ ok: boolean }>("/plain");
    expect(res.data).toEqual({ ok: true });
  });
});
