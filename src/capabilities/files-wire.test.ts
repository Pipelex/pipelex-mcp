import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildProblem } from "@pipelex/sdk";
import type { PipeIOValidReport } from "@pipelex/sdk";

import { listMthdsFiles } from "./org-files.js";
import { prepareMthdsInputs } from "./prepare.js";

/**
 * The wire the files list and a test upload leave on: the real
 * `PipelexApiClient` over a stubbed `fetch`, so these prove what the platform
 * receives, the query `GET /v1/files` reads and the `kind` and `method_id`
 * every `POST /v1/upload/grant` of a test preparation carries. Every other test of
 * these tools fakes the client and sees only what the workshop hands the SDK.
 */

interface SentRequest {
  method: string;
  url: URL;
  body: Record<string, unknown> | undefined;
}

/** A pipe I/O answer for a pipe taking one document, which the SDK's walk uploads. */
const PIPE_IO_REPORT = {
  is_valid: true,
  pipe_ref: "invoice.main",
  pipe_io_contracts: {},
  input_form: {
    "invoice.main": { fields: [{ name: "invoice", kind: "document", required: true }] },
  },
  output_form: {},
  default_pipe_ref: "invoice.main",
  pending_signatures: [],
  is_runnable: true,
} as unknown as PipeIOValidReport;

/** A grant for a file the organization already holds, so no byte is sent to storage. */
const STORED_GRANT = {
  uri: "pipelex-storage://org/assets/abc.pdf",
  stored: true,
  url: null,
  headers: null,
  expires_at: null,
  max_bytes: 52_428_800,
};

function stubDeployment(answers: Record<string, unknown>): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    sent.push({ method, url, body });
    if (url.pathname === "/v1/version") {
      return Promise.resolve(Response.json({ version: "1.0.0" }));
    }
    const answer = answers[url.pathname];
    if (typeof answer === "function") return Promise.resolve((answer as () => Response)());
    return Promise.resolve(
      answer === undefined ? new Response("", { status: 404 }) : Response.json(answer),
    );
  });
  return sent;
}

describe("the files list and a test upload on the wire", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the list's filters under the route's names", async () => {
    const sent = stubDeployment({ "/v1/files": { items: [], next_cursor: null } });

    const result = await listMthdsFiles(
      { query: "invoice", kind: "test", format: [".PDF", "image"], method_id: "mt_abc" },
      { baseUrl: "https://files.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent).toMatchObject({ status: "ok", next_cursor: null });
    const listed = sent.filter((request) => request.url.pathname === "/v1/files");
    expect(listed).toHaveLength(1);
    const params = listed[0]!.url.searchParams;
    expect(params.get("q")).toBe("invoice");
    expect(params.get("kind")).toBe("test");
    expect(params.getAll("format")).toEqual(["pdf", "image"]);
    expect(params.get("method_id")).toBe("mt_abc");
    expect(params.get("limit")).toBe("20");
  });

  it("sends kind test and the method's bare id with every upload of the walk", async () => {
    const sent = stubDeployment({
      "/v1/pipe-io": PIPE_IO_REPORT,
      "/v1/upload/grant": STORED_GRANT,
    });

    const result = await prepareMthdsInputs(
      {
        method_id: "mt_abc",
        inputs: { invoice: "data:application/pdf;base64,JVBERi0xLjQK" },
        kind: "test",
      },
      { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent).toMatchObject({
      status: "ok",
      kind: "test",
      test_method_id: "mt_abc",
    });
    const uploads = sent.filter((request) => request.url.pathname === "/v1/upload/grant");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.body).toMatchObject({ kind: "test", method_id: "mt_abc" });
  });

  it("sends no kind with an upload the caller did not mark", async () => {
    const sent = stubDeployment({
      "/v1/pipe-io": PIPE_IO_REPORT,
      "/v1/upload/grant": STORED_GRANT,
    });

    await prepareMthdsInputs(
      { method_id: "mt_abc", inputs: { invoice: "data:application/pdf;base64,JVBERi0xLjQK" } },
      { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
    );

    const uploads = sent.filter((request) => request.url.pathname === "/v1/upload/grant");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.body).not.toHaveProperty("kind");
    expect(uploads[0]?.body).not.toHaveProperty("method_id");
  });

  it("answers a file over the server's upload limit as its refusal, naming the file and the limit", async () => {
    // As the platform words it: the problem says the limit, never the file.
    const refusal = {
      ...buildProblem("request.too_large", { limit: 52_428_800, size: 52_428_801 }),
      status: 413,
      detail: "Declared file size exceeds the 50 MiB limit.",
    };
    const sent = stubDeployment({
      "/v1/pipe-io": PIPE_IO_REPORT,
      "/v1/upload/grant": () =>
        Response.json(refusal, {
          status: 413,
          headers: { "content-type": "application/problem+json" },
        }),
    });

    const result = await prepareMthdsInputs(
      { method_id: "mt_abc", inputs: { invoice: "data:application/pdf;base64,JVBERi0xLjQK" } },
      { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent.status).toBe("error");
    expect(result.structuredContent.problem).toMatchObject({
      code: "request.too_large",
      domain: "input",
      retry: "no",
      params: { limit: 52_428_800, size: 52_428_801 },
    });
    for (const said of [
      "Declared file size exceeds the 50 MiB limit.",
      "The file is 52428801 bytes. The server's limit is 52428800 bytes.",
      "reference it by an http(s) URL",
    ]) {
      expect(result.summary).toContain(said);
    }
    expect(result.structuredContent.problem?.message).toMatch(/^The server rejected "/);
    expect(sent.filter((request) => request.method === "PUT")).toEqual([]);
  });

  it("keeps a message the server sent with that refusal, ahead of what is added", async () => {
    const refusal = {
      ...buildProblem("request.too_large", { limit: 10, size: 11 }),
      status: 413,
      message: "Ask your administrator for a higher limit.",
    };
    stubDeployment({
      "/v1/pipe-io": PIPE_IO_REPORT,
      "/v1/upload/grant": () =>
        Response.json(refusal, {
          status: 413,
          headers: { "content-type": "application/problem+json" },
        }),
    });

    const result = await prepareMthdsInputs(
      { method_id: "mt_abc", inputs: { invoice: "data:application/pdf;base64,JVBERi0xLjQK" } },
      { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent.problem?.message).toMatch(
      /^Ask your administrator for a higher limit\. The server rejected ".*The file is 11 bytes\./,
    );
  });

  // Skipped until the audio release train pins the `@pipelex/sdk` that uploads
  // the value at an `audio` position and sends an M4A as `audio/mp4`: no
  // published SDK does either. Unskip it with that bump.
  it.skip("uploads an M4A given as an audio input, through a grant", async () => {
    const uri = "pipelex-storage://org/assets/interview.m4a";
    const sent = stubDeployment({
      "/v1/pipe-io": {
        ...PIPE_IO_REPORT,
        input_form: {
          "invoice.main": { fields: [{ name: "recording", kind: "audio", required: true }] },
        },
      },
      "/v1/upload/grant": {
        uri,
        stored: false,
        url: "https://storage.example/interview.m4a",
        headers: { "Content-Type": "audio/mp4" },
        expires_at: "2099-01-01T00:00:00Z",
        max_bytes: 52_428_800,
      },
      "/interview.m4a": {},
    });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pipelex-mcp-audio-"));
    try {
      const recording = path.join(dir, "interview.m4a");
      await fs.writeFile(recording, "not really a recording");

      const result = await prepareMthdsInputs(
        { method_id: "mt_abc", inputs: { recording } },
        { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
      );

      expect(result.structuredContent).toMatchObject({
        status: "ok",
        inputs: { recording: { url: uri } },
        uploads: [uri],
      });
      const grants = sent.filter((request) => request.url.pathname === "/v1/upload/grant");
      expect(grants).toHaveLength(1);
      expect(grants[0]?.body).toMatchObject({
        filename: "interview.m4a",
        content_type: "audio/mp4",
      });
      const puts = sent.filter((request) => request.method === "PUT");
      expect(puts.map((request) => request.url.href)).toEqual([
        "https://storage.example/interview.m4a",
      ]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("relays the platform's 422 with the wire field it names, translating none", async () => {
    stubDeployment({
      "/v1/files": () =>
        Response.json(
          {
            type: "https://mthds.ai/errors/request.invalid",
            title: "The request was refused",
            status: 422,
            detail: "The request does not match the route's schema.",
            code: "request.invalid",
            domain: "input",
            retry: "no",
            next_step: { kind: "change_input", detail: "Correct the request, then try again." },
            errors: [
              {
                code: "request.invalid",
                detail: "String should have at most 200 characters",
                location: { field: "q" },
              },
            ],
          },
          { status: 422, headers: { "content-type": "application/problem+json" } },
        ),
    });

    const result = await listMthdsFiles(
      { query: "invoice" },
      { baseUrl: "https://files.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent).toMatchObject({
      status: "error",
      problem: {
        code: "request.invalid",
        domain: "input",
        retry: "no",
        errors: [{ location: { field: "q" } }],
      },
    });
    expect(result.summary).toContain("String should have at most 200 characters");
  });

  it("uploads nothing for a test preparation whose method is unknown", async () => {
    const sent = stubDeployment({
      "/v1/pipe-io": PIPE_IO_REPORT,
      "/v1/upload/grant": STORED_GRANT,
    });

    const result = await prepareMthdsInputs(
      {
        files: [{ content: 'domain = "invoice"' }],
        inputs: { invoice: "data:application/pdf;base64,JVBERi0xLjQK" },
        kind: "test",
      },
      { baseUrl: "https://upload.example", apiKey: "plx_sk_test" },
    );

    expect(result.structuredContent.problem).toMatchObject({
      code: "client.argument_invalid",
      location: { field: "kind" },
    });
    expect(sent.filter((request) => request.url.pathname === "/v1/upload/grant")).toHaveLength(0);
  });
});
