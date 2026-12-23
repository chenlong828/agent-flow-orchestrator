import { describe, expect, test } from "bun:test";
import { ClientObservabilityInvalidError } from "../../../src/core/kernel/index.ts";
import { previewImage } from "../../../src/components/http-gateway/respond.ts";

function streamOf(bytes: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array> {
  return new Response(bytes).body as ReadableStream<Uint8Array>;
}

describe("预览图片响应", () => {
  test("TC-PREVIEW-001 大图缓冲后保留 Content-Length 与字节", async () => {
    const bytes = new Uint8Array(20 * 1024);
    bytes.set([0x89, 0x50, 0x4e, 0x47]);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async () =>
        await previewImage({
          stream: streamOf(bytes),
          sizeBytes: bytes.byteLength,
          mediaType: "image/png",
          name: "big.png",
        }),
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(response.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''big.png");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    } finally {
      server.stop(true);
    }
  });

  test("TC-PREVIEW-002 字节数与声明长度不一致拒绝", async () => {
    await expect(
      previewImage({
        stream: streamOf(new Uint8Array(8)),
        sizeBytes: 9,
        mediaType: "image/png",
        name: "x.png",
      }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
  });
});
