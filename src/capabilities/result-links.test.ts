import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { ArtifactFetchError } from "@pipelex/sdk";
import type { FollowArtifactLinksOptions, RunResultState, RunResults } from "@pipelex/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DOWNLOAD_LINKED_TIMEOUT_MS,
  DOWNLOAD_MAX_LINKED_BYTES,
  downloadMthdsArtifacts,
} from "./artifacts.js";
import type { ArtifactClient } from "./artifacts.js";
import { showMthdsRunImages } from "./images.js";
import { getMthdsRunResults, runResultsToolResult } from "./run.js";
import type { RunContext } from "./run.js";
import {
  LINKED_RESULT_BOUNDS,
  conceptsUnreadNote,
  createPipelexApiClient,
  withStoredTextConcepts,
} from "./shared.js";
import { PICTURE_URI, STORED_REPORT, workingMemoryFor } from "./stored-text-fixtures.js";

/**
 * The results the platform hands back by reference (`artifact_links`), read by
 * the real client over a stubbed `fetch`: each tool that reads a run's results
 * follows the links it needs, within its own bound, and no other.
 */

const RUN_ID = "run_linked";
const STORE = "https://storage.example";
const CONTEXT = { baseUrl: "https://api.example", apiKey: "plx_sk_test" };
const OVER_BOUND = { "content-length": String(LINKED_RESULT_BOUNDS.maxBytes + 1) };

/** An integer past `Number.MAX_SAFE_INTEGER`, which the SDK reads as a `bigint`. */
const BIG_INTEGER = "12345678901234567890";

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
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "pipelex-code-mcp-links-")),
  );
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
    expect(result.summary).toContain("limit cannot be raised: `mthds_download_artifacts`");
    expect(JSON.stringify(result)).not.toContain(STORE);
  });

  it("names the download tool only for a failure its larger bounds may get past", async () => {
    const answer = { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } };
    const root = await makeTempDir();
    stubRun(answer, { "/main.json": () => new Response("not JSON") });

    const read = await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT);
    const shown = await showMthdsRunImages({ run_id: RUN_ID }, CONTEXT);
    const saved = await downloadMthdsArtifacts({ run_id: RUN_ID }, { ...CONTEXT, saveRoot: root });

    for (const result of [read, shown, saved]) {
      expect(result.structuredContent).toMatchObject({
        status: "error",
        problem: { code: "client.response_unreadable" },
      });
      expect(result.summary).toContain("completed, but its output is too large");
      expect(result.summary).not.toContain("mthds_download_artifacts");
      // What failed is the storage, so the note on the API in use is no help.
      expect(result.summary).not.toContain("PIPELEX_BASE_URL");
    }
    expect(saved.summary).toContain("Nothing was saved.");
    expect(await fs.readdir(root)).toEqual([]);
  });

  /**
   * Read a run whose output and usage records are both linked, on a clock that
   * each read moves by what `seconds` says it takes, and a usage link that
   * stalls: what time each read was given, in order.
   */
  async function readOnAClock(seconds: { output: number; concepts: number }) {
    const order: [string, number | undefined][] = [];
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const client = {
      getRunResult: (_runId: string, options?: { artifacts?: readonly string[] }) => {
        const concepts = options?.artifacts?.includes("working_memory") === true;
        if (concepts) {
          order.push(["concepts", undefined]);
          now += seconds.concepts * 1000;
        }
        return Promise.resolve({
          state: "completed",
          pipeline_run_id: RUN_ID,
          result: (concepts
            ? {
                pipeline_run_id: RUN_ID,
                working_memory: workingMemoryFor("native.Markdown", STORED_REPORT),
              }
            : {
                pipeline_run_id: RUN_ID,
                main_stuff: null,
                tokens_usages: null,
                artifact_links: {
                  main_stuff: linkTo("main.json"),
                  tokens_usages: linkTo("usage.json"),
                },
              }) as unknown as RunResults,
        } as RunResultState);
      },
      followArtifactLinks: (results: RunResults, options?: FollowArtifactLinksOptions) => {
        order.push([(options?.artifacts ?? []).join(), options?.timeoutMs]);
        if (options?.artifacts?.includes("main_stuff") === true) {
          now += seconds.output * 1000;
          return Promise.resolve({ ...results, main_stuff: STORED_REPORT } as RunResults);
        }
        return Promise.reject(new Error("stalled"));
      },
    } as unknown as NonNullable<RunContext["client"]>;
    const result = await getMthdsRunResults({ run_id: RUN_ID }, { ...CONTEXT, client });
    return { result, order };
  }

  it("reads the concept facts before the usage records, which get what is left of one budget", async () => {
    const { result, order } = await readOnAClock({ output: 45, concepts: 5 });

    expect(order).toEqual([
      ["main_stuff", 60_000],
      ["concepts", undefined],
      ["tokens_usages", 10_000],
    ]);
    // The stalled usage link costs the totals alone: the stored text is told by its concept.
    expect(result.structuredContent).toMatchObject({
      status: "ok",
      stored_texts: [{ uri: STORED_REPORT.url }],
      usage: { state: "unavailable" },
    });
    expect(result.summary).not.toContain("concept facts");
    expect(result.summary).toContain("usage records were handed back by reference");
  });

  it("requests neither the concept facts nor the usage records once the output spent the budget", async () => {
    const { result, order } = await readOnAClock({ output: 60, concepts: 0 });

    expect(order).toEqual([["main_stuff", 60_000]]);
    expect(result.structuredContent).toMatchObject({
      status: "ok",
      usage: { state: "unavailable" },
    });
    expect(result.summary).toContain("client.timeout");
  });

  it("says the links inside an output read by reference may have expired already", async () => {
    const output = { url: PICTURE_URI, public_url: "https://signed.example/cover.png" };
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json(output) },
    );
    const linked = await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT);
    stubRun({ main_stuff: output }, {});
    const inline = await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT);

    expect(linked.summary).toContain("may have expired already");
    expect(linked.summary).not.toContain("expire within the hour");
    expect(inline.summary).toContain("expire within the hour");
    expect(inline.summary).not.toContain("may have expired already");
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

describe("an integer past Number.MAX_SAFE_INTEGER", () => {
  /** The results route answering `body` as text, since `JSON.stringify` cannot write the integer. */
  function stubText(body: string): void {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(body, { headers: { "content-type": "application/json" } })),
    );
  }

  it("is shown as its digits in a string, in a result JSON can carry whole", async () => {
    stubText(
      `{"pipeline_run_id":"${RUN_ID}","main_stuff":{"id":${BIG_INTEGER},"n":[1]},"tokens_usages":[{"odd":${BIG_INTEGER}}]}`,
    );

    const result = runResultsToolResult(await getMthdsRunResults({ run_id: RUN_ID }, CONTEXT));

    expect(result.structuredContent).toMatchObject({
      status: "ok",
      main_stuff: { id: BIG_INTEGER, n: [1] },
    });
    expect(result.content[0]?.text).toContain(`"id": "${BIG_INTEGER}"`);
    const sent = JSON.parse(JSON.stringify(result)) as typeof result;
    expect(sent._meta.main_stuff).toEqual({ id: BIG_INTEGER, n: [1] });
    expect(sent._meta.tokens_usages).toEqual([{ odd: BIG_INTEGER }]);
  });

  it("is saved to disk digit for digit", async () => {
    const root = await makeTempDir();
    stubText(`{"pipeline_run_id":"${RUN_ID}","main_stuff":{"id":${BIG_INTEGER}}}`);

    const result = await downloadMthdsArtifacts({ run_id: RUN_ID }, { ...CONTEXT, saveRoot: root });

    const saved = result.structuredContent.output?.path ?? "";
    expect(await fs.readFile(path.join(root, saved), "utf8")).toBe(
      `{\n  "id": ${BIG_INTEGER}\n}\n`,
    );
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

  it("advises saving the files, not another call, when the output left no time for a picture", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      {
        "/main.json": () => {
          now += 61_000;
          return json({ url: "pipelex-storage://org/runs/run_1/picture.png" })();
        },
      },
    );

    const result = await showMthdsRunImages({ run_id: RUN_ID }, CONTEXT);

    expect(result.structuredContent.images).toMatchObject([{ withheld: "deadline" }]);
    expect(result.summary).toContain("save the full files with `mthds_download_artifacts`");
    expect(result.summary).not.toContain("to retry one on its own");
  });

  it("advises another call when the pictures, not the output, used the time", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      {
        "/main.json": () => {
          now += 1_000;
          return json([
            { url: "pipelex-storage://org/runs/run_1/first.png" },
            { url: "pipelex-storage://org/runs/run_1/second.png" },
          ])();
        },
      },
    );
    const client = createPipelexApiClient(CONTEXT);
    vi.spyOn(client, "fetchArtifact").mockImplementation((uri) => {
      now += 60_000;
      return Promise.reject(new ArtifactFetchError("The store stalled.", uri, "timeout"));
    });

    const result = await showMthdsRunImages({ run_id: RUN_ID }, { ...CONTEXT, client });

    expect(result.structuredContent.images).toMatchObject([
      { inlined: false },
      { withheld: "deadline" },
    ]);
    expect(result.summary).toContain("to retry one on its own");
    expect(result.summary).not.toContain("Reading this run's output used most");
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

  it("holds the output to its own bounds, and passes the plain-http rule", async () => {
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
      {
        artifacts: ["main_stuff"],
        maxBytes: DOWNLOAD_MAX_LINKED_BYTES,
        timeoutMs: DOWNLOAD_LINKED_TIMEOUT_MS,
        allowHttp: true,
      },
    ]);
    // What mthds_run_results says when it sends a caller here: a larger limit, and more time.
    expect(DOWNLOAD_MAX_LINKED_BYTES).toBeGreaterThan(LINKED_RESULT_BOUNDS.maxBytes);
    expect(DOWNLOAD_LINKED_TIMEOUT_MS).toBeGreaterThan(LINKED_RESULT_BOUNDS.timeoutMs);
  });

  it("refuses an output past its bound, saying the run completed and leaving nothing on disk", async () => {
    const root = await makeTempDir();
    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      {
        "/main.json": json(
          { text: "x" },
          { "content-length": String(DOWNLOAD_MAX_LINKED_BYTES + 1) },
        ),
      },
    );

    const result = await downloadMthdsArtifacts({ run_id: RUN_ID }, { ...CONTEXT, saveRoot: root });

    expect(result.structuredContent).toMatchObject({
      status: "error",
      problem: {
        code: "client.download_limit_exceeded",
        params: { limit: DOWNLOAD_MAX_LINKED_BYTES },
      },
    });
    expect(result.summary).toContain("completed, but its output is too large");
    expect(result.summary).toContain("Nothing was saved.");
    expect(result.summary).toContain("read the output on the platform");
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("writes an output read by reference on one line, and an inline one indented", async () => {
    const output = { rows: [{ a: 1 }, { a: 2 }] };
    const save = async (): Promise<string> => {
      const root = await makeTempDir();
      const result = await downloadMthdsArtifacts(
        { run_id: RUN_ID },
        { ...CONTEXT, saveRoot: root },
      );
      return fs.readFile(path.join(root, result.structuredContent.output?.path ?? ""), "utf8");
    };

    stubRun(
      { main_stuff: null, artifact_links: { main_stuff: linkTo("main.json") } },
      { "/main.json": json(output) },
    );
    expect(await save()).toBe(`${JSON.stringify(output)}\n`);
    stubRun({ main_stuff: output }, {});
    expect(await save()).toBe(`${JSON.stringify(output, null, 2)}\n`);
  });

  it("holds the concept facts to the bound of the other tools", async () => {
    const followed: (FollowArtifactLinksOptions | undefined)[] = [];
    const client: ArtifactClient = {
      getRunResult: (_runId, options) =>
        Promise.resolve({
          state: "completed",
          pipeline_run_id: RUN_ID,
          result: (options?.artifacts?.includes("working_memory") === true
            ? {
                pipeline_run_id: RUN_ID,
                working_memory: null,
                artifact_links: { working_memory: linkTo("memory.json") },
              }
            : { pipeline_run_id: RUN_ID, main_stuff: STORED_REPORT }) as RunResults,
        }),
      getRunStatus: () => Promise.reject(new Error("getRunStatus must not be called")),
      followArtifactLinks: (results, options) => {
        followed.push(options);
        return Promise.resolve(results);
      },
      downloadArtifacts: () =>
        Promise.resolve({ scope: "main_stuff", artifacts: [], saved_paths: [], all_saved: true }),
    };

    await downloadMthdsArtifacts(
      { run_id: RUN_ID },
      { ...CONTEXT, client, saveRoot: await makeTempDir() },
    );

    expect(followed).toHaveLength(1);
    expect(followed[0]?.maxBytes).toBe(LINKED_RESULT_BOUNDS.maxBytes);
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

  it("promises nothing of calling again for a file that is no JSON", async () => {
    stubRun(
      { working_memory: null, artifact_links: { working_memory: linkTo("memory.json") } },
      { "/memory.json": () => new Response("not JSON") },
    );
    const first: RunResultState = {
      state: "completed",
      pipeline_run_id: RUN_ID,
      result: { pipeline_run_id: RUN_ID, main_stuff: STORED_REPORT } as RunResults,
    };

    const read = await withStoredTextConcepts(createPipelexApiClient(CONTEXT), first, false);

    expect(read.conceptsProblem?.code).toBe("client.response_unreadable");
    expect(conceptsUnreadNote(read.conceptsProblem)).not.toContain("Calling again");
  });
});
