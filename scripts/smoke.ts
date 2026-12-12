/**
 * `make smoke` — the one check in this repo that talks to the real Pipelex API.
 *
 * Why it exists: every capability reaches `@pipelex/sdk` through a hand-written
 * narrow interface, and every unit test injects a fake satisfying that
 * interface. A *type* change on the SDK side therefore fails `tsc`, while a
 * *wire-shape* change fails nothing at all — `make all` stays green while the
 * shipped client is broken against the live platform. That is not hypothetical:
 * `mthds_list_methods` failed every real call with `wire.map is not a function`
 * (the platform had reshaped `GET /v1/methods` into a page object) and no check
 * in this repo noticed.
 *
 * What it does: spawns the workshop stdio server the way a host does
 * (`tsx src/main.ts`), completes the MCP handshake, then calls the
 * read-only tools against the configured API and asserts on their
 * `structuredContent`. Nothing here executes a method, so a run spends no
 * inference credit and is safe to run unattended (a scheduled canary reuses it).
 *
 * Run it through `make smoke`, which resolves the live pair from the
 * environment, preflights `/v1/version`, and refuses to start without a key and
 * its expectations. `npm run smoke` runs the same script without those guards,
 * which is what a keyless local OSS runner needs; a run that carries a key
 * still checks its account first (`src/capabilities/e2e-account.ts`).
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { checkLiveAccount } from "../src/capabilities/e2e-account.js";
import { LIVE_API_KEY_ENV, liveApiTarget } from "../src/capabilities/e2e-support.js";
import { emptySmokeHome, smokeChildEnv } from "./smoke-env.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRYPOINT = path.join(REPO_ROOT, "src", "main.ts");
const TSX_BIN = path.join(REPO_ROOT, "node_modules", ".bin", "tsx");

/** Generous: a cold hosted API can take seconds, and a hang must still end in a verdict. */
const CALL_TIMEOUT_MS = 60_000;

/**
 * The catalog's non-negotiable projection invariant, restated on live data.
 * These are the fields the index projection must never carry into a tool result;
 * `capabilities/catalog.ts` validates what *arrives* rather than trusting the
 * declared type, and this asserts the same thing against the real server.
 */
const FORBIDDEN_CATALOG_KEYS = new Set([
  "mthds",
  "python",
  "input_data",
  "pipe_output",
  "org_id",
  "created_by_user_id",
]);

/** The canonical bundle from `@pipelex/sdk`'s e2e fixtures: lints clean, validates, runs. */
const VALID_BUNDLE = `domain      = "quick_start"
description = "Discovering Pipelex"
main_pipe   = "hello_world"

[pipe.hello_world]
type = "PipeLLM"
description = "Write text about Hello World."
output = "Text"
prompt = """
Write a haiku about Hello World.
"""
`;

const VALID_BUNDLE_URI = "smoke/quick_start.mthds";

/**
 * A second fixture, because the canonical bundle above declares no inputs: its
 * template is `{}` and its signature has an empty input list, so an assertion
 * on either would pass just as happily if the projection dropped every field.
 * This one declares an input, so `mthds_inputs_template`'s template check and
 * `mthds_validate`'s `main_pipe.inputs` check both prove a declared input
 * actually survives the wire.
 */
const INPUTS_BUNDLE = `domain      = "smoke_inputs"
description = "pipelex-code-mcp smoke fixture with one declared input"
main_pipe   = "write_about_topic"

[pipe.write_about_topic]
type = "PipeLLM"
description = "Write a short paragraph about a given topic."
inputs = { topic = "Text" }
output = "Text"
prompt = """
Write a short, engaging paragraph about the following topic:

$topic
"""
`;

const INPUTS_BUNDLE_URI = "smoke/smoke_inputs.mthds";

interface ToolCallResult {
  isError?: boolean;
  content?: unknown;
  structuredContent?: unknown;
  _meta?: unknown;
}

const failures: string[] = [];

function write(text: string): void {
  process.stdout.write(`${text}\n`);
}

function section(title: string): void {
  write("");
  write(title);
}

function pass(label: string, note?: string): void {
  write(`  PASS  ${label}${note === undefined ? "" : ` — ${note}`}`);
}

function fail(label: string, detail: string): void {
  failures.push(`${label}: ${detail}`);
  write(`  FAIL  ${label} — ${detail}`);
}

function note(text: string): void {
  write(`        ${text}`);
}

function expect(condition: boolean, label: string, detail: string, passNote?: string): boolean {
  if (condition) {
    pass(label, passNote);
    return true;
  }
  fail(label, detail);
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  const rendered = JSON.stringify(value);
  if (rendered === undefined) return String(value);
  return rendered.length > 300 ? `${rendered.slice(0, 300)}…` : rendered;
}

/** Join every text block of a tool result — the Markdown summary the model reads. */
function summaryText(result: ToolCallResult): string {
  if (!Array.isArray(result.content)) return "";
  return result.content
    .filter(
      (item): item is { type: string; text: string } =>
        isRecord(item) && item.type === "text" && typeof item.text === "string",
    )
    .map((item) => item.text)
    .join("\n");
}

/**
 * Walk the whole tool result for forbidden *keys*. Keys rather than substrings:
 * a method description may legitimately contain the word "python", and a false
 * positive on a security invariant is how the invariant gets switched off.
 */
function findForbiddenKeys(
  value: unknown,
  forbidden: Set<string>,
  location = "$",
  found: string[] = [],
): string[] {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      findForbiddenKeys(item, forbidden, `${location}[${index}]`, found),
    );
    return found;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      const childLocation = `${location}.${key}`;
      if (forbidden.has(key)) found.push(childLocation);
      findForbiddenKeys(child, forbidden, childLocation, found);
    }
  }
  return found;
}

/**
 * Report a no-verdict result the way the agent would read it, then bail out of
 * that check: the problem's code on the failure line, then its Markdown.
 */
function reportToolFailure(label: string, result: ToolCallResult): void {
  const problem = isRecord(result.structuredContent) ? result.structuredContent.problem : undefined;
  const code = isRecord(problem) && typeof problem.code === "string" ? ` (${problem.code})` : "";
  fail(label, `the tool returned an error result${code}`);
  const text = summaryText(result);
  if (text !== "") {
    for (const line of text.split("\n")) note(line);
  } else {
    note(describe(result.structuredContent));
  }
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  return (await client.callTool({ name, arguments: args }, undefined, {
    timeout: CALL_TIMEOUT_MS,
  })) as ToolCallResult;
}

async function checkListMethods(client: Client): Promise<void> {
  section("mthds_list_methods");

  let result: ToolCallResult;
  try {
    result = await callTool(client, "mthds_list_methods", { limit: 3 });
  } catch (err) {
    fail("mthds_list_methods call", errorMessage(err));
    return;
  }

  if (result.isError === true) {
    reportToolFailure("mthds_list_methods verdict", result);
    return;
  }

  const structured = result.structuredContent;
  if (!isRecord(structured)) {
    fail("structuredContent", `expected an object, got ${describe(structured)}`);
    return;
  }

  if (
    !expect(
      structured.status === "ok",
      "status",
      `expected "ok", got ${describe(structured.status)}`,
    )
  ) {
    return;
  }

  const methods = structured.methods;
  if (!expect(Array.isArray(methods), "methods", `expected an array, got ${describe(methods)}`)) {
    return;
  }
  const rows = methods as unknown[];

  expect(
    structured.returned_count === rows.length,
    "returned_count",
    `expected ${rows.length}, got ${describe(structured.returned_count)}`,
    `${rows.length} method(s) returned`,
  );

  expect(
    structured.next_cursor === null || typeof structured.next_cursor === "string",
    "next_cursor",
    `expected a string or null, got ${describe(structured.next_cursor)}`,
    structured.next_cursor === null ? "end of catalog" : "more pages available",
  );

  // The empty page is a real, passing state — it is also the state that made the
  // previous live probe vacuous, so say so out loud rather than reporting green.
  if (rows.length === 0) {
    note("catalog is EMPTY — row projection was not exercised by this run.");
  }

  let rowsValid = true;
  rows.forEach((row, index) => {
    if (!isRecord(row)) {
      fail(`methods[${index}]`, `expected an object, got ${describe(row)}`);
      rowsValid = false;
      return;
    }
    for (const field of ["method_id", "name", "created_at"] as const) {
      if (typeof row[field] !== "string" || (row[field] as string) === "") {
        fail(
          `methods[${index}].${field}`,
          `expected a non-empty string, got ${describe(row[field])}`,
        );
        rowsValid = false;
      }
    }
    if (row.description !== null && typeof row.description !== "string") {
      fail(
        `methods[${index}].description`,
        `expected a string or null, got ${describe(row.description)}`,
      );
      rowsValid = false;
    }
  });
  if (rowsValid && rows.length > 0) {
    pass("row shape", "every row carries method_id, name, created_at, description");
  }

  const leaked = findForbiddenKeys(result, FORBIDDEN_CATALOG_KEYS);
  expect(
    leaked.length === 0,
    "projection invariant",
    `method source or org fields leaked at ${leaked.join(", ")}`,
    "no source, stored inputs/outputs, or org fields anywhere in the result",
  );
}

/**
 * The model deck, read and checked through the real server: the LLM presets it
 * lists, and one of them checked back. An empty list here is the drift this
 * catches, the presets arriving without a category the tool can place.
 */
async function checkModels(client: Client): Promise<void> {
  section("mthds_models");

  let listed: ToolCallResult;
  try {
    listed = await callTool(client, "mthds_models", { category: "llm" });
  } catch (err) {
    fail("mthds_models listing call", errorMessage(err));
    return;
  }
  if (listed.isError === true) {
    reportToolFailure("mthds_models listing", listed);
    return;
  }

  const deck = isRecord(listed.structuredContent) ? listed.structuredContent.deck : undefined;
  const llm = Array.isArray(deck) ? deck[0] : undefined;
  const presets =
    isRecord(llm) && Array.isArray(llm.presets)
      ? llm.presets.filter((preset): preset is string => typeof preset === "string")
      : [];
  if (
    !expect(
      presets.length > 0,
      "llm presets",
      `expected at least one, got ${describe(listed.structuredContent)}`,
      `${presets.length} listed`,
    )
  ) {
    return;
  }

  const preset = presets[0] as string;
  let checked: ToolCallResult;
  try {
    checked = await callTool(client, "mthds_models", { reference: preset });
  } catch (err) {
    fail("mthds_models check call", errorMessage(err));
    return;
  }
  if (checked.isError === true) {
    reportToolFailure("mthds_models check", checked);
    return;
  }
  const resolution = isRecord(checked.structuredContent)
    ? checked.structuredContent.resolution
    : undefined;
  expect(
    resolution === "resolved",
    "check a listed preset",
    `expected "resolved", got ${describe(resolution)}`,
    preset,
  );
}

async function checkValidate(client: Client): Promise<void> {
  section("mthds_validate");

  let result: ToolCallResult;
  try {
    result = await callTool(client, "mthds_validate", {
      files: [{ content: VALID_BUNDLE, uri: VALID_BUNDLE_URI }],
    });
  } catch (err) {
    fail("mthds_validate call", errorMessage(err));
    return;
  }

  if (result.isError === true) {
    reportToolFailure("mthds_validate verdict", result);
    return;
  }

  const structured = result.structuredContent;
  if (!isRecord(structured)) {
    fail("structuredContent", `expected an object, got ${describe(structured)}`);
    return;
  }

  expect(structured.status === "ok", "status", `expected "ok", got ${describe(structured.status)}`);
  expect(
    structured.is_valid === true,
    "is_valid",
    `the canonical bundle did not validate: ${describe(structured.errors)}`,
    "the canonical bundle validates",
  );
  expect(
    structured.is_runnable === true,
    "is_runnable",
    `expected true, got ${describe(structured.is_runnable)} (pending: ${describe(structured.pending_signatures)})`,
  );

  // The main pipe's signature — the field an agent types a call site from, and
  // a projection over a wire shape (`pipe_io_contracts`) no mocked test sees.
  // The canonical bundle declares no inputs, so only the output half proves
  // anything here; the input half is covered by the second pass below, over a
  // fixture that declares one.
  const mainPipe = structured.main_pipe;
  if (
    expect(
      isRecord(mainPipe),
      "main_pipe",
      `the main pipe signature is missing: ${describe(mainPipe)}`,
    ) &&
    isRecord(mainPipe)
  ) {
    const output = mainPipe.output;
    const conceptRef = isRecord(output) ? output.concept_ref : undefined;
    expect(
      typeof conceptRef === "string" && conceptRef.length > 0,
      "main_pipe.output.concept_ref",
      `expected the produced concept, got ${describe(conceptRef)}`,
      describe(conceptRef),
    );
    // The produces-images signal, read from the `output_form` descriptor the
    // capability opts into. An ARRAY is the assertion, not a particular
    // content: this bundle produces text, so the array is empty, and an absent
    // member would mean the `views` token stopped round-tripping — which is
    // exactly the drift a mocked suite cannot see.
    const images = isRecord(output) ? output.images : undefined;
    expect(
      Array.isArray(images),
      "main_pipe.output.images",
      `expected an array of image paths, got ${describe(images)}`,
      describe(images),
    );
  }

  const summary = summaryText(result);
  expect(
    summary.trim() !== "",
    "markdown summary",
    "the API report carried no rendered_markdown",
    `${summary.length} characters`,
  );

  await checkMainPipeInputs(client);
}

/**
 * The input half of the signature, over the fixture that declares one. It needs
 * its own call: the canonical bundle declares no inputs, so an assertion on its
 * empty list cannot tell a working projection from one that drops every slot —
 * and the contract's `inputs` map is exactly the wire shape no mocked test
 * sees. Stays under the `mthds_validate` section it belongs to.
 */
async function checkMainPipeInputs(client: Client): Promise<void> {
  let result: ToolCallResult;
  try {
    result = await callTool(client, "mthds_validate", {
      files: [{ content: INPUTS_BUNDLE, uri: INPUTS_BUNDLE_URI }],
    });
  } catch (err) {
    fail("main_pipe.inputs call", errorMessage(err));
    return;
  }

  if (result.isError === true) {
    reportToolFailure("main_pipe.inputs verdict", result);
    return;
  }

  const structured = result.structuredContent;
  const mainPipe = isRecord(structured) ? structured.main_pipe : undefined;
  const inputs = isRecord(mainPipe) ? mainPipe.inputs : undefined;
  const topic = Array.isArray(inputs)
    ? inputs.find((input) => isRecord(input) && input.name === "topic")
    : undefined;

  if (
    expect(
      isRecord(topic),
      "main_pipe.inputs",
      `the declared input did not survive into the signature: ${describe(inputs)}`,
    ) &&
    isRecord(topic)
  ) {
    expect(
      typeof topic.concept_ref === "string" && topic.concept_ref.length > 0,
      "main_pipe.inputs[topic].concept_ref",
      `expected the concept the slot takes, got ${describe(topic.concept_ref)}`,
      describe(topic.concept_ref),
    );
  }
}

async function checkInputsTemplate(client: Client): Promise<void> {
  section("mthds_inputs_template");

  let result: ToolCallResult;
  try {
    result = await callTool(client, "mthds_inputs_template", {
      files: [{ content: INPUTS_BUNDLE, uri: INPUTS_BUNDLE_URI }],
    });
  } catch (err) {
    fail("mthds_inputs_template call", errorMessage(err));
    return;
  }

  if (result.isError === true) {
    reportToolFailure("mthds_inputs_template verdict", result);
    return;
  }

  const structured = result.structuredContent;
  if (!isRecord(structured)) {
    fail("structuredContent", `expected an object, got ${describe(structured)}`);
    return;
  }

  expect(structured.status === "ok", "status", `expected "ok", got ${describe(structured.status)}`);
  expect(
    structured.is_valid === true,
    "is_valid",
    `the canonical bundle produced no template: ${describe(structured.errors)}`,
  );
  expect(
    structured.pipe_ref === "smoke_inputs.write_about_topic",
    "pipe_ref",
    `expected the resolved main_pipe, got ${describe(structured.pipe_ref)}`,
  );
  const template = structured.inputs;
  if (
    expect(
      isRecord(template),
      "inputs",
      `the json template field is missing: ${describe(template)}`,
      `keys: ${isRecord(template) ? describe(Object.keys(template)) : "n/a"}`,
    )
  ) {
    expect(
      Object.prototype.hasOwnProperty.call(template, "topic"),
      "inputs.topic",
      `the declared input did not survive into the template: ${describe(template)}`,
      describe((template as Record<string, unknown>).topic),
    );
  }
  expect(
    structured.inputs_toml === undefined,
    "inputs_toml",
    `the unselected format field must be absent, got ${describe(structured.inputs_toml)}`,
  );
}

async function checkCodegen(client: Client): Promise<void> {
  section("mthds_codegen");

  let result: ToolCallResult;
  try {
    result = await callTool(client, "mthds_codegen", {
      files: [{ content: VALID_BUNDLE, uri: VALID_BUNDLE_URI }],
      target: "ts-zod",
    });
  } catch (err) {
    fail("mthds_codegen call", errorMessage(err));
    return;
  }

  if (result.isError === true) {
    reportToolFailure("mthds_codegen verdict", result);
    return;
  }

  const structured = result.structuredContent;
  if (!isRecord(structured)) {
    fail("structuredContent", `expected an object, got ${describe(structured)}`);
    return;
  }

  expect(structured.status === "ok", "status", `expected "ok", got ${describe(structured.status)}`);
  expect(
    structured.is_valid === true,
    "is_valid",
    `the canonical bundle produced no artifacts: ${describe(structured.errors)}`,
  );
  expect(
    structured.target === "ts-zod",
    "target",
    `expected the requested target echoed, got ${describe(structured.target)}`,
  );

  const artifacts = structured.artifacts;
  if (
    expect(
      Array.isArray(artifacts),
      "artifacts",
      `expected an array, got ${describe(artifacts)}`,
      `${Array.isArray(artifacts) ? artifacts.length : 0} artifact(s)`,
    )
  ) {
    const paths = (artifacts as unknown[])
      .map((artifact) => (isRecord(artifact) ? artifact.path : undefined))
      .sort();
    expect(
      JSON.stringify(paths) === JSON.stringify(["binder.ts", "types.ts"]),
      "artifact paths",
      `expected binder.ts and types.ts, got ${describe(paths)}`,
      "types.ts + binder.ts",
    );
    const withContent = (artifacts as unknown[]).every(
      (artifact) =>
        isRecord(artifact) && typeof artifact.content === "string" && artifact.content !== "",
    );
    expect(
      withContent && structured.truncated === false,
      "artifact content",
      `a small method must ride whole: truncated=${describe(structured.truncated)}`,
      "every artifact carries its content",
    );
  }

  const lock = structured.lock;
  if (expect(isRecord(lock), "lock", `expected an object, got ${describe(lock)}`)) {
    expect(
      (lock as Record<string, unknown>).filename === "codegen.lock",
      "lock.filename",
      `expected codegen.lock, got ${describe((lock as Record<string, unknown>).filename)}`,
    );
    expect(
      typeof (lock as Record<string, unknown>).content === "string",
      "lock.content",
      "the lock content is missing",
    );
  }

  expect(
    result._meta === undefined,
    "no _meta",
    `a plain tool must carry nothing on _meta, got ${describe(result._meta)}`,
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function main(): Promise<void> {
  const config = liveApiTarget();

  write("pipelex-code-mcp smoke — the workshop stdio server against a live Pipelex API");
  write(`  target:  ${config.baseUrl}`);
  write(`  key:     ${config.apiKey === undefined ? "NOT SET" : "set"}`);
  if (config.apiKey === undefined) {
    // Keyless is the bare local runner's case (`npm run smoke`): no key, no
    // account to check, and every org-scoped call fails as a config error.
    note(`Without ${LIVE_API_KEY_ENV} every org-scoped call will fail as a config error.`);
  } else {
    // A key always acts for a registered test account, checked before the
    // server starts, so a key of another organization stops here with its cause.
    const verdict = await checkLiveAccount();
    if (verdict.status === "refused") {
      write("");
      write(verdict.message);
      process.exitCode = 1;
      return;
    }
    write(`  account: ${verdict.account}`);
  }

  if (!existsSync(TSX_BIN)) {
    write("");
    write(`Cannot start the workshop server: ${TSX_BIN} is missing. Run 'npm install' first.`);
    process.exitCode = 1;
    return;
  }

  // The child resolves exactly the API and the key this script just reported:
  // the live pair, and an empty PIPELEX_HOME of its own, so a run without a key
  // never falls back to the developer's saved one (`smoke-env.ts`).
  const childEnv = smokeChildEnv(config, emptySmokeHome());

  const transport = new StdioClientTransport({
    command: TSX_BIN,
    args: [SERVER_ENTRYPOINT],
    cwd: REPO_ROOT,
    env: childEnv,
    stderr: "inherit",
  });
  const client = new Client({ name: "pipelex-code-mcp-smoke", version: "1" }, { capabilities: {} });

  section("handshake");
  try {
    await client.connect(transport);
  } catch (err) {
    fail("connect", `the workshop server did not start: ${errorMessage(err)}`);
    await transport.close().catch(() => undefined);
    finish();
    return;
  }

  try {
    const info = client.getServerVersion();
    pass("initialize", `${info?.name ?? "unknown"} ${info?.version ?? "?"}`);

    const advertised = (await client.listTools()).tools.map((tool) => tool.name);
    const required = [
      "mthds_list_methods",
      "mthds_models",
      "mthds_validate",
      "mthds_inputs_template",
      "mthds_codegen",
      // Advertised only — this smoke run starts no run, so there is no run id
      // to show images from. The live walk is the e2e suite's, once Phase 3's
      // fixture gives it a run that really produces a picture.
      "mthds_show_images",
    ];
    const missing = required.filter((name) => !advertised.includes(name));
    expect(
      missing.length === 0,
      "tools/list",
      `the workshop did not advertise ${missing.join(", ")}`,
      `${advertised.length} tools advertised`,
    );

    if (missing.length === 0) {
      await checkListMethods(client);
      await checkModels(client);
      await checkValidate(client);
      await checkInputsTemplate(client);
      await checkCodegen(client);
    }
  } catch (err) {
    fail("smoke run", errorMessage(err));
  } finally {
    await client.close().catch(() => undefined);
  }

  finish();
}

function finish(): void {
  write("");
  if (failures.length === 0) {
    write("SMOKE PASSED — the shipped client agrees with the live API.");
    return;
  }
  write(`SMOKE FAILED — ${failures.length} check(s) failed:`);
  for (const failure of failures) write(`  - ${failure}`);
  write("");
  write(
    "A failure here is the real client disagreeing with the real API — the class of break " +
      "`make all` cannot see. If the API moved, the fix belongs in ../pipelex-sdk/js, then a bump here.",
  );
  process.exitCode = 1;
}

await main();
