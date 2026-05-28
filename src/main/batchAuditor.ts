import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import OpenAI from "openai";
import type { AuditVerdict, BatchInfo, SlowJob, VerificationResult } from "../shared/types";
import { AUDIT_VERDICT_SCHEMA } from "../shared/auditSchema";
import { SecureStore } from "./secureStore";

export interface AuditContext {
  job: SlowJob;
  diffStat: string;
  diff: string;
  verificationResults: VerificationResult[];
  model: string;
}

export class MissingApiKeyError extends Error {
  constructor() {
    super("OpenAI API key is not configured for GPT-5.5 Batch audits.");
  }
}

export class BatchAuditor {
  private jobsRoot: string;

  constructor(userDataPath: string, private secureStore: SecureStore) {
    this.jobsRoot = path.join(userDataPath, "jobs");
  }

  async submit(context: AuditContext): Promise<BatchInfo> {
    const apiKey = await this.secureStore.getOpenAiApiKey();
    if (!apiKey) {
      throw new MissingApiKeyError();
    }
    const client = new OpenAI({ apiKey });
    const jobRoot = path.join(this.jobsRoot, context.job.id);
    await mkdir(jobRoot, { recursive: true });
    const inputPath = path.join(jobRoot, `batch-input-iteration-${context.job.iteration}.jsonl`);
    const customId = `${context.job.id}:iteration:${context.job.iteration}`;

    await writeFile(inputPath, `${JSON.stringify(createBatchRequest(customId, context))}\n`, "utf8");
    const uploaded = await client.files.create({
      file: createReadStream(inputPath),
      purpose: "batch"
    });
    const batch = await client.batches.create({
      input_file_id: uploaded.id,
      endpoint: "/v1/responses",
      completion_window: "24h"
    });

    return {
      batchId: batch.id,
      inputFileId: uploaded.id,
      inputPath,
      status: batch.status,
      submittedAt: new Date().toISOString()
    };
  }

  async poll(batchId: string): Promise<BatchInfo> {
    const apiKey = await this.secureStore.getOpenAiApiKey();
    if (!apiKey) {
      throw new MissingApiKeyError();
    }
    const client = new OpenAI({ apiKey });
    const batch = await client.batches.retrieve(batchId);
    return {
      batchId: batch.id,
      inputFileId: batch.input_file_id,
      outputFileId: batch.output_file_id ?? undefined,
      status: batch.status,
      completedAt: isTerminalBatchStatus(batch.status) ? new Date().toISOString() : undefined,
      error: batch.errors ? JSON.stringify(batch.errors) : undefined
    };
  }

  async cancel(batchId: string): Promise<void> {
    const apiKey = await this.secureStore.getOpenAiApiKey();
    if (!apiKey) {
      throw new MissingApiKeyError();
    }
    const client = new OpenAI({ apiKey });
    await client.batches.cancel(batchId);
  }

  async retrieveVerdict(jobId: string, batch: BatchInfo): Promise<{ verdict: AuditVerdict; outputPath: string }> {
    if (!batch.outputFileId) {
      throw new Error("Batch output file is not ready.");
    }
    const apiKey = await this.secureStore.getOpenAiApiKey();
    if (!apiKey) {
      throw new MissingApiKeyError();
    }
    const client = new OpenAI({ apiKey });
    const response = await client.files.content(batch.outputFileId);
    const text = await response.text();
    const jobRoot = path.join(this.jobsRoot, jobId);
    await mkdir(jobRoot, { recursive: true });
    const outputPath = path.join(jobRoot, `batch-output-${batch.outputFileId}.jsonl`);
    await writeFile(outputPath, text, "utf8");
    return { verdict: parseBatchOutput(text), outputPath };
  }

  async readInputPreview(inputPath: string): Promise<string> {
    return await readFile(inputPath, "utf8");
  }
}

export function createBatchRequest(customId: string, context: AuditContext): Record<string, unknown> {
  return {
    custom_id: customId,
    method: "POST",
    url: "/v1/responses",
    body: {
      model: context.model,
      input: [
        {
          role: "system",
          content:
            "You are the Pro audit pass for Audit.Pro. Decide whether the xhigh worker has fully met the frozen goal. Return only the required structured verdict."
        },
        {
          role: "user",
          content: createAuditPrompt(context)
        }
      ],
      reasoning: { effort: "xhigh" },
      text: {
        format: {
          type: "json_schema",
          name: "audit_verdict",
          strict: true,
          schema: AUDIT_VERDICT_SCHEMA
        }
      }
    }
  };
}

export function parseBatchOutput(jsonl: string): AuditVerdict {
  const firstLine = jsonl
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) {
    throw new Error("Batch output was empty.");
  }
  const line = JSON.parse(firstLine) as Record<string, unknown>;
  const response = line.response as { status_code?: number; body?: unknown } | undefined;
  if (!response || response.status_code !== 200) {
    throw new Error(`Batch request failed: ${JSON.stringify(line)}`);
  }
  const outputText = extractResponseText(response.body);
  const verdict = JSON.parse(outputText) as AuditVerdict;
  validateVerdict(verdict);
  return verdict;
}

function createAuditPrompt(context: AuditContext): string {
  const job = context.job;
  return [
    `Goal:\n${job.goal}`,
    `Frozen acceptance criteria:\n${job.acceptanceCriteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n")}`,
    `Iteration: ${job.iteration} of ${job.maxIterations}`,
    `xhigh worker final message:\n${job.workerFinalMessage ?? "(none)"}`,
    `Local verification results:\n${JSON.stringify(context.verificationResults, null, 2)}`,
    `Diff stat:\n${context.diffStat || "(no diff stat)"}`,
    `Diff:\n${context.diff || "(no diff)"}`,
    "Return complete=true only if the goal is actually satisfied. If not complete, write next_prompt_for_xhigh as a direct continuation prompt for the same Codex CLI thread."
  ].join("\n\n---\n\n");
}

function extractResponseText(body: unknown): string {
  if (!body || typeof body !== "object") {
    throw new Error("Response body was not an object.");
  }
  const object = body as Record<string, unknown>;
  if (typeof object.output_text === "string") {
    return object.output_text;
  }
  const output = Array.isArray(object.output) ? object.output : [];
  const chunks: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = Array.isArray((item as Record<string, unknown>).content)
      ? ((item as Record<string, unknown>).content as unknown[])
      : [];
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const record = part as Record<string, unknown>;
      if (typeof record.text === "string") {
        chunks.push(record.text);
      }
    }
  }
  if (chunks.length === 0) {
    throw new Error(`Could not find output text in response body: ${JSON.stringify(body).slice(0, 1000)}`);
  }
  return chunks.join("\n");
}

function validateVerdict(verdict: AuditVerdict): void {
  if (typeof verdict.complete !== "boolean") throw new Error("Audit verdict missing complete boolean.");
  if (!Array.isArray(verdict.blocking_issues)) throw new Error("Audit verdict missing blocking_issues.");
  if (!Array.isArray(verdict.acceptance_results)) throw new Error("Audit verdict missing acceptance_results.");
  if (!Array.isArray(verdict.required_local_checks)) throw new Error("Audit verdict missing required_local_checks.");
  if (typeof verdict.next_prompt_for_xhigh !== "string") throw new Error("Audit verdict missing next_prompt_for_xhigh.");
  if (typeof verdict.risk_summary !== "string") throw new Error("Audit verdict missing risk_summary.");
}

function isTerminalBatchStatus(status: string): boolean {
  return ["completed", "failed", "expired", "cancelled"].includes(status);
}
