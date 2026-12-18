import { describe, expect, it } from "vitest";
import { MetaProvider } from "../src/providers/meta";
import { SEED_MODELS } from "../src/catalog/models/index";
import { estimateCost } from "../src/cost/index";
import { createFakeFetch, jsonResponse, makeRequest } from "./_helpers";

const model = SEED_MODELS.find((m) => m.id === "muse_video_2")!;
const binding = model.bindings[0]!;
const request = makeRequest({ model: model.id, duration: 6, aspect_ratio: "9:16" });
const ref = { provider: "meta", providerJobId: "video_123", endpoint: binding.endpoint } as const;

describe("Meta Muse", () => {
  it("keeps the model and trace ID on a rejected submission without retrying", async () => {
    const ff = createFakeFetch(() => jsonResponse({ error: { code: "model_not_found" } }, 404, { "x-request-id": "trace_42" }));
    await expect(new MetaProvider({ apiKey: "fixture", fetch: ff.fetch }).submit({ model, binding, request, medias: [] }))
      .rejects.toMatchObject({ submissionOutcome: "rejected", message: expect.stringContaining("muse-video-2.0, model_not_found, trace_42") });
    expect(ff.calls).toHaveLength(1);
  });

  it("maps mixed references in order and keeps credentials out of the job", async () => {
    const ff = createFakeFetch(() => jsonResponse({ id: ref.providerJobId }));
    const provider = new MetaProvider({ apiKey: "private-key", fetch: ff.fetch });
    const medias = (["image_references", "image_references", "video_references", "audio_references", "video"] as const)
      .map((role, i) => ({ role, kind: (["image", "image", "video", "audio", "video"] as const)[i]!, source: String(i), url: "https://example.org/" + i }));
    const result = await provider.submit({ model, binding, request, medias });
    expect(ff.calls[0]).toMatchObject({ method: "POST", url: "https://api.meta.ai/v1/videos", headers: { authorization: "Bearer private-key" } });
    expect(ff.calls[0]?.json).toEqual({
      model: "muse-video-2.0", prompt: request.prompt, ratio: "9:16", resolution: "720p", duration: 6,
      reference_images: [{ image_url: medias[0]!.url }, { image_url: medias[1]!.url }],
      reference_videos: [{ video_url: medias[2]!.url }], reference_audios: [{ audio_url: medias[3]!.url }],
      previous_video: { video_url: medias[4]!.url },
    });
    expect(result.ref).toEqual(ref);
    expect(JSON.stringify(result)).not.toContain("private-key");
  });

  it("reserves the input maximum once", () => {
    expect(estimateCost(model, binding, request)?.usd).toBe(0.48);
    expect(estimateCost(model, binding, { ...request, medias: [{ role: "audio_references", value: "a" }] })?.usd).toBe(0.48);
    expect(estimateCost(model, binding, { ...request, medias: [{ role: "video", value: "a" }] })).toMatchObject({ quantity: 6, verified: false, usd: 2.88 });
    expect(estimateCost(model, binding, { ...request, medias: [{ role: "video", value: "a" }, { role: "video_references", value: "b" }] })?.usd).toBe(2.88);
  });

  it.each([200, 502])("does not retry an ambiguous HTTP %i submission", async (status) => {
    const ff = createFakeFetch(() => jsonResponse({}, status));
    await expect(new MetaProvider({ apiKey: "test", fetch: ff.fetch }).submit({ model, binding, request, medias: [] })).rejects.toMatchObject({ submissionOutcome: "unknown" });
    expect(ff.calls).toHaveLength(1);
  });

  it("polls, handles refusals and only downloads from the authenticated content route", async () => {
    const ff = createFakeFetch(() => jsonResponse({ status: "in_progress", progress: 36 }));
    const provider = new MetaProvider({ apiKey: "private-key", fetch: ff.fetch });
    expect(await provider.getStatus(ref, binding)).toMatchObject({ state: "running", progress: 36 });
    ff.use(() => jsonResponse({ status: "failed", error: { code: "content_policy_violation", retryable: false } }));
    expect(await provider.getStatus(ref, binding)).toMatchObject({ state: "failed", error: { retryable: false } });
    ff.use(() => jsonResponse({ status: "completed", size: "720x1280", seconds: "6", url: "https://invalid.example" }));
    const result = await provider.getStatus(ref, binding);
    expect(result.outputs?.[0]).toMatchObject({ width: 720, height: 1280, duration_seconds: 6 });
    ff.use(() => new Response("mp4", { headers: { "content-type": "video/mp4" } }));
    await result.outputs![0]!.download!();
    expect(ff.calls[3]).toMatchObject({ url: "https://api.meta.ai/v1/videos/video_123/content", headers: { authorization: "Bearer private-key" } });
    await expect(provider.getStatus({ ...ref, providerJobId: "../other" }, binding)).rejects.toThrow();
    expect(ff.calls).toHaveLength(4);
  });
});
