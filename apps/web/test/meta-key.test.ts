import { afterEach, expect, it, vi } from "vitest";
import { testProvider } from "@/lib/settings/provider-keys";

afterEach(() => vi.unstubAllGlobals());

it("tests Muse visibility using only the read-only model list", async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ data: [{ id: "muse-video-2.0" }] }));
  vi.stubGlobal("fetch", send);
  expect(await testProvider("meta", "fixture")).toEqual({ ok: true });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]?.[0]).toBe("https://api.meta.ai/v1/models");
  expect(send.mock.calls[0]?.[1].method ?? "GET").toBe("GET");
  expect(send.mock.calls[0]?.[1].redirect).toBe("error");
});

it("distinguishes a missing model from a rejected key or bad response", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: "another-model" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({})));
  expect((await testProvider("meta", "fixture")).error).toContain("did not list");
  expect((await testProvider("meta", "fixture")).error).toContain("401");
  expect((await testProvider("meta", "fixture")).error).toContain("unreadable");
});
