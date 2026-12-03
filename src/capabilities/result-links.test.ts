import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { FollowArtifactLinksOptions, RunResultState, RunResults } from "@pipelex/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DOWNLOAD_MAX_FILE_BYTES, downloadMthdsArtifacts } from "./artifacts.js";
import type { ArtifactClient } from "./artifacts.js";
import { showMthdsRunImages } from "./images.js";
import { getMthdsRunResults, runResultsToolResult } from "./run.js";
import {
  LINKED_RESULT_BOUNDS,
  conceptsUnreadNote,
  createPipelexApiClient,
  withStoredTextConcepts,
} from "./shared.js";
import { STORED_REPORT } from "./stored-text-fixtures.js";

/**
 * The results the platform hands back by reference (`artifact_links`), read by
 * the real client over a stubbed `fetch`: each tool that reads a run's results
 * follows the links it needs, within its own bound, and no other.
 */

const RUN_ID = "run_linked";
const STORE = "https://storage.example";
const CONTEXT = { baseUrl: "https://api.example", apiKey: "plx_sk_test" };
const OVER_BOUND = { "content-length": String(LINKED_RESULT_BOUNDS.maxBytes + 1) };

/** Stub the results route with `answer` and storage with `files`, keyed by path; returns the storage paths fetched. */
function stubRun(answer: Record<string, unknown>, files: Record<string, () => Response>): string[] {
  const fetched: string[] = [];
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin === STORE) {
      fetched.push(url.pathname);
      const file = files[url.pathname];
      return Promise.resolve(file === undefined ? new Response("", { status: 404 }) : file());
    }
    if (url.pathname === `/v1/runs/${RUN_ID}/results`) {
      return Promise.resolve(Response.json({ pipeline_run_id: RUN_ID, ...answer }));
    }
    return Promise.resolve(new Response("", { status: 404 }));
  });
  return fetched;
}

const linkTo = (name: string) => ({
  url: `${STORE}/${name}`,
  expires_at: "2099-01-01T00:00:00Z",
});

const json =
  (value: unknown, headers: Record<string, string> = {}) =>
  (): Response =>
    new Response(JSON.stringify(value), { headers });

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pipelex-mcp-links-")));
  tempDirs.push(dir);
  return dir;
}

describe("mthds_run_results over an output handed back by reference", () => {
  it("shows the bounded output and the usage, and carries neither whole, _meta included", async () => {
    const long = "x".repeat(200_000);
    const fetched = stubRun(
      {
        main_stuff: null,
        tokens_usages: null,
        usage_assembly_error: null,
        artifact_links: {
          main_stuff: linkTo("main.json"),
          tokens_usages: linkTo("usage.json"),
        },
      },
      {
        "/main.json": json({ text: long }),
        "/usage.json": json({ tokens_usages: [], usage_assembly_error: null }),
      },
    );

    const result = runResultsToolResult(await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT));

    expect(fetched).toEqual(["/main.json", "/usage.json"]);
    expect(result.structuredContent).toMatchObject({
      status: "ok",
      state: "completed",
      truncated: true,
      usage: { state: "no_inference" },
    });
    expect(result._meta.main_stuff).toBeUndefined();
    expect(result._meta.tokens_usages).toBeUndefined();
    expect(JSON.stringify(result).length).toBeLessThan(long.length);
  });

  it("refuses an output over the bound, saying the run completed and how to save it", async () => {
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json({ text: "x" }, OVER_BOUND) },
    );

    const result = await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT);

    expect(result.structuredContent).toMatchObject({
      status: "error",
      problem: {
        code: "client.download_limit_exceeded",
        params: { limit: LINKED_RESULT_BOUNDS.maxBytes },
      },
    });
    expect(result.summary).toContain("completed, but its output is too large");
    expect(result.summary).toContain("mthds_download_artifacts");
    expect(JSON.stringify(result)).not.toContain(STORE);
  });

  it("answers the output when the usage records alone cannot be read, and says so", async () => {
    stubRun(
      {
        main_stuff: { answer: 42 },
        tokens_usages: null,
        artifact_links: { tokens_usages: linkTo("usage.json") },
      },
      { "/usage.json": json({ tokens_usages: [] }, OVER_BOUND) },
    );

    const result = runResultsToolResult(await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT));

    expect(result.structuredContent).toMatchObject({
      status: "ok",
      main_stuff: { answer: 42 },
      usage: { state: "unavailable", assembly_error: null },
    });
    expect(result._meta.main_stuff).toEqual({ answer: 42 });
    expect(result.content[0]?.text).toContain("usage records were handed back by reference");
  });
});

describe("mthds_show_images over an output handed back by reference", () => {
  it("reads the output for its references", async () => {
    const fetched = stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json({ text: "no picture here" }) },
    );

    const result = await showMthdsRunImages({ run_id: RUN_ID }, CONTEXT);

    expect(fetched).toEqual(["/main.json"]);
    expect(result.structuredContent).toMatchObject({ status: "ok", state: "completed" });
  });

  it("refuses an output over the bound, naming the tool that saves it", async () => {
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json({ text: "x" }, OVER_BOUND) },
    );

    const result = await showMthdsRunImages({ run_id: RUN_ID }, CONTEXT);

    expect(result.structuredContent.problem?.code).toBe("client.download_limit_exceeded");
    expect(result.summary).toContain("mthds_download_artifacts");
  });
});

describe("mthds_download_artifacts over an output handed back by reference", () => {
  it("saves the whole output, past the bound the other tools read within", async () => {
    const root = await makeTempDir();
    const output = { text: "the whole output" };
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json(output, OVER_BOUND) },
    );

    const result = await downloadMthdsArtifacts({ run_id: RUN_ID }, { ...CONTEXT, saveRoot: root });

    expect(result.structuredContent).toMatchObject({ status: "ok", state: "completed" });
    const saved = result.structuredContent.output?.path ?? "";
    expect(JSON.parse(await fs.readFile(path.join(root, saved), "utf8"))).toEqual(output);
  });

  it("holds the output to the bound on one saved file, and passes the plain-http rule", async () => {
    const followed: (FollowArtifactLinksOptions | undefined)[] = [];
    const client: ArtifactClient = {
      getRunResult: () =>
        Promise.resolve({
          state: "completed",
          pipeline_run_id: RUN_ID,
          result: {
            pipeline_run_id: RUN_ID,
            main_stuff: null,
            artifact_links: { main_stuff: linkTo("main.json") },
          } as RunResults,
        }),
      getRunStatus: () => Promise.reject(new Error("getRunStatus must not be called")),
      followArtifactLinks: (results, options) => {
        followed.push(options);
        return Promise.resolve({ ...results, main_stuff: { text: "x" } });
      },
      downloadArtifacts: () =>
        Promise.resolve({ scope: "main_stuff", artifacts: [], saved_paths: [], all_saved: true }),
    };

    await downloadMthdsArtifacts(
      { run_id: RUN_ID },
      { ...CONTEXT, client, allowHttp: true, saveRoot: await makeTempDir() },
    );

    expect(followed).toEqual([
      { artifacts: ["main_stuff"], maxBytes: DOWNLOAD_MAX_FILE_BYTES, allowHttp: true },
    ]);
  });
});

describe("the concept facts handed back by reference", () => {
  it("degrades to the references' shape when the working memory is over the bound", async () => {
    stubRun(
      { working_memory: null, artifact_links: { working_memory: linkTo("memory.json") } },
      { "/memory.json": json({}, OVER_BOUND) },
    );
    const first: RunResultState = {
      state: "completed",
      pipeline_run_id: RUN_ID,
      result: { pipeline_run_id: RUN_ID, main_stuff: STORED_REPORT } as RunResults,
    };

    const read = await withStoredTextConcepts(createPipelexApiClient(CONTEXT), first, false);

    expect(read.state).toBe(first);
    expect(read.conceptsProblem?.code).toBe("client.download_limit_exceeded");
    // A larger file than the bound stays larger: calling again reads nothing more.
    expect(conceptsUnreadNote(read.conceptsProblem)).not.toContain("Calling again");
  });
});
