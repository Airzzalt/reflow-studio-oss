import { extractOutputs, prepareProviderRequest } from "../catalog/mapping";
import type { ProviderBinding } from "../catalog/types";
import type { ProviderJobRef } from "../jobs/types";
import { ambiguousSubmit, isAmbiguousSubmitStatus, StudioError } from "../util/errors";
import { requestJson } from "../util/http";
import type { FetchLike, JobStatusResult, ProviderAdapter, SubmitInput, SubmitResult, WebhookEvent } from "./types";

const videos = "https://api.meta.ai/v1/videos";
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id);

interface Video {
  id?: string;
  status?: string;
  progress?: number;
  seconds?: string;
  size?: string;
  error?: { code?: string; message?: string; retryable?: boolean };
}

export class MetaProvider implements ProviderAdapter {
  readonly id = "meta";
  private readonly fetchImpl: FetchLike;
  private readonly key: string;

  constructor(options: { apiKey?: string; fetch?: FetchLike } = {}) {
    this.key = options.apiKey?.trim() ?? "";
    const send = options.fetch ?? fetch;
    this.fetchImpl = (url, init) => send(url, { ...init, redirect: "error" });
  }

  isConfigured() {
    return !!this.key;
  }

  private headers() {
    if (!this.key) throw new StudioError("provider_unavailable", "Meta API key missing", { submissionOutcome: "rejected" });
    return { authorization: "Bearer " + this.key };
  }

  async submit(input: SubmitInput): Promise<SubmitResult> {
    const { endpoint, body, adjustments } = prepareProviderRequest(input);
    const providerInput = { ...body, model: endpoint };
    const response = await requestJson<Video>(this.fetchImpl, videos, {
      method: "POST", headers: this.headers(), body: providerInput, ambiguousOnTransportError: true,
    });
    if (!response.ok) {
      if (isAmbiguousSubmitStatus(response.status)) throw ambiguousSubmit("provider_unavailable", "Meta may have accepted this job", { status: response.status });
      const message = response.json?.error?.message ?? "Video request rejected";
      const trace = response.headers.get("x-request-id") ?? response.headers.get("x-fb-trace-id");
      const context = [endpoint, response.json?.error?.code, trace].filter((s) => s && /^[a-zA-Z0-9._:-]{1,128}$/.test(s)).join(", ");
      throw new StudioError("provider_error", "Meta HTTP " + response.status + " (" + context + "): " + message, { status: response.status, submissionOutcome: "rejected" });
    }
    const id = response.json?.id;
    if (!validId(id)) throw ambiguousSubmit("provider_error", "Meta returned no valid job ID. The job may still run.");
    return { ref: { provider: this.id, providerJobId: id, endpoint }, providerInput, adjustments };
  }

  async getStatus(ref: ProviderJobRef, binding: ProviderBinding): Promise<JobStatusResult> {
    if (!validId(ref.providerJobId)) throw new StudioError("invalid_request", "Invalid Meta video ID");
    const url = videos + "/" + ref.providerJobId;
    const response = await requestJson<Video>(this.fetchImpl, url, { headers: this.headers() });
    const job = response.json;
    if (!response.ok || !job || (job.id && job.id !== ref.providerJobId)) {
      throw new StudioError("provider_error", "Could not read Meta video status (HTTP " + response.status + ")", { status: response.status });
    }
    switch (job.status) {
      case "queued":
      case "in_progress":
        return { state: job.status === "queued" ? "queued" : "running", progress: job.progress };
      case "failed":
        return { state: "failed", error: { code: job.error?.code, message: job.error?.message ?? "Meta video failed", retryable: job.error?.retryable } };
      case "completed": {
        const content = url + "/content";
        const [width, height] = job.size?.split("x") ?? [];
        const outputs = extractOutputs(binding.output, { video: { url: content, width, height, duration: job.seconds, content_type: "video/mp4" } });
        if (!outputs.length) throw new StudioError("provider_error", "Missing Meta content mapping");
        for (const output of outputs) {
          output.download = async () => {
            const mp4 = await this.fetchImpl(content, { headers: this.headers(), signal: AbortSignal.timeout(120_000) });
            if (!mp4.ok || !/^(video\/mp4|application\/octet-stream)(;|$)/i.test(mp4.headers.get("content-type") ?? "")) {
              throw new StudioError("provider_error", "Meta MP4 unavailable (HTTP " + mp4.status + ")", { retryable: true });
            }
            return mp4;
          };
        }
        return { state: "succeeded", outputs };
      }
      default:
        throw new StudioError("provider_error", "Unknown Meta video status");
    }
  }

  async parseWebhook(): Promise<WebhookEvent> {
    return { provider: this.id, providerJobId: "", state: "failed", verified: false, raw: null };
  }
}
