# Changelog

This is the changelog of the workshop, `@pipelex/code-mcp` on npm (`@pipelex/mcp` up to 0.30.0): the MCP server the Pipelex Code plugin runs.

## [Unreleased]

### Changed

- **The README and the host guide install the Pipelex Code plugin, whose server key is `pipelex-code`**: the get-started installs `pipelex-code@pipelex-plugins` on Claude Code and Codex, links `pipelex-code-vibe/` as `pipelex-code` on Mistral Vibe, registers the tools there with `vibe mcp add pipelex-code … @pipelex/code-mcp@latest`, names the Vibe skills `/pipelex-code:<skill>` and logs in with `npx -y @pipelex/code-mcp@latest login`, and the host table below it calls the coding plugin the Pipelex Code plugin. The host registration guide's snippets for Claude Code, Codex, Cursor, Claude Desktop and Mistral Vibe register the workshop under `pipelex-code`, the key the plugin uses, because `pipelex` is the hosted Pipelex MCP's key; a `pipelex` Vibe entry an earlier install or an earlier version of the guide wrote is removed with `vibe mcp remove pipelex`.

## [0.31.0] - 2026-12-12

### Changed

- **The package is `@pipelex/code-mcp`, its command `pipelex-code-mcp` (Breaking)**: the workshop is published as `@pipelex/code-mcp` from the `Pipelex/pipelex-code-mcp` repository and `@pipelex/mcp` is deprecated, so a host registration runs `npx -y @pipelex/code-mcp@latest`, a key is saved with `npx -y @pipelex/code-mcp@latest login`, and the server's instructions present it as the Pipelex Code plugin's local MCP server beside the hosted Pipelex MCP; the key stays in `~/.pipelex/.env` and the `User-Agent` still names `pipelex-mcp`. What it writes follows the name: a method's link file names `pipelex-code-mcp` as its generator, the save lock moves to `~/.local/state/pipelex-code-mcp` (`~/AppData/Local/pipelex-code-mcp` on Windows), and the method graph page is marked `@pipelex/code-mcp method-graph`, so a `method-graph.html` an earlier version wrote is left alone until you delete it.
- **The method graph page draws the method's meaning**: the `method-graph.html` that `mthds_validate` writes now loads `@pipelex/mthds-ui` 0.69.0's viewer and opens in its simple style, the method in plain words, with steps titled by the `action` a pipe states, else in the method's own words, their stage, task, focus and stakes taken from the pipe's `hints` where it states them, arrows marked by the values they carry, verdicts, decisions and printed files, and folded groups the reader can open; a style switch on the viewer's toolbar turns it to the detailed drawing, framed by the method's controller groups, and back. A page written by an earlier version draws as before until the method is validated again.
- **The README's get-started saves the key first and covers Mistral Vibe, whose host registration follows the plugin**: its steps now open with the login, `npx -y @pipelex/mcp@latest login`, which saves the key the Pipelex tools use in every agent, where each agent's install asked for a key of its own; Codex installs the plugin with `codex plugin add pipelex@pipelex-plugins`, where it used to export a key and install from `/plugins`; and a Mistral Vibe install joins Claude Code and Codex, as it does in the host table below the get-started. The Vibe install says before its command to add `--env PIPELEX_HOME=<folder>` to `vibe mcp add` when you set `PIPELEX_HOME`, and the host guide says a proxy needs `--env HTTPS_PROXY=<proxy> --env NODE_USE_ENV_PROXY=1` there. The host registration guide follows: on Mistral Vibe, the plugin's `vibe mcp add pipelex …` command is how the workshop is registered, the `config.toml` entry written by hand stays for doing it without that command, and the guide says never to do both, since Vibe holds one `pipelex` server.
- **The login and the catalog tools name the Pipelex Studio**: `login`'s help and messages, and the messages of `mthds_save_method` and `mthds_get_method` that send you to the editor, now call it the Pipelex Studio, the product's new name, where they said the Pipelex app or the webapp; the address the login opens, `app.pipelex.com`, and the `PIPELEX_APP_URL` variable that overrides it are unchanged.

## [0.30.0] - 2026-12-04

### Added

- **The audio model categories in `mthds_models`**: `category` takes `transcription`, for a PipeTranscribe, and `speech_gen`, for a PipeSpeechGen, to list the deck or to check a reference, and a listing of every category includes both. A runner older than protocol 2.1.0 refuses them as a filter.
- **Audio inputs in `mthds_prepare_inputs`**: the value at an `audio` input, a `native.Audio` or a concept refining it, at any depth, is uploaded like a document or an image, and an M4A goes as `audio/mp4`, an MP3 as `audio/mpeg`, a WAV as `audio/wav`, under the type the runtime gives each audio format.
- **A run whose output is too large for one answer**: when the platform hands a run's output or usage records back by reference, `mthds_run_results`, `mthds_show_images` and `mthds_download_artifacts` now read them, where they used to fail because the output was missing. The first two read up to 32 MiB each and leave what they read that way out of `_meta`; past that, the result says the run completed and to save it with `mthds_download_artifacts`, which saves one up to 48 MiB that arrives within five minutes, on one line rather than indented. The summary of `mthds_run_results` says that the `public_url` links inside an output read this way may have expired already.

### Changed

- **`mthds_prepare_inputs` uploads straight to storage, up to the server's own limit (Breaking)**: each file goes through `POST /v1/upload/grant` to the deployment's storage, so the hosted API takes files up to 50 MiB where the workshop refused one over 7.5 MiB, and a file the organization already holds is not sent again. A file over the limit is now the server's `request.too_large`, with its `limit` and `size`, and no longer `client.argument_invalid` with the reason `upload_too_large`. A deployment without the grant route, and a machine that cannot reach the storage, cannot upload.
- **`@pipelex/sdk` moves from 0.69.0 to 0.79.0, and `mthds` to 0.39.0**: the SDK uploads audio inputs and checks a reference in the audio categories, and a plain `http:` storage link on the origin of `PIPELEX_BASE_URL` is accepted whatever `PIPELEX_MCP_ARTIFACTS_ALLOW_HTTP` says, `mthds_run_results` follows that variable too, and a self-hosted runner's refusal of a file outside the caller's scope reads as `input.reference_not_found`.
- **`usage.state` `unavailable` in `mthds_run_results`** also covers usage records that could not be read, which the summary says.

### Fixed

- **An output holding an integer past `Number.MAX_SAFE_INTEGER`**: `mthds_run_results` shows it as its digits in a string, where the call failed or was never answered, and `mthds_download_artifacts` saves it as the number it is, where it failed after creating the folder.
- **A save whose `main_stuff.json` cannot be written** no longer leaves behind the folder it created and its `.gitignore`.

## [0.29.1] - 2026-11-28

### Fixed

- **The login's command on Windows**: when the workshop runs on Windows, every text that names the login spells it `npx.cmd -y @pipelex/mcp@latest login`, and `npx.cmd -y @pipelex/mcp@latest login --paste` for a machine whose browser cannot reach it: the login's usage and hints, and the notes a tool call adds when its key is missing or refused. Windows PowerShell 5.1 under its default execution policy refuses a typed `npx`, so the hints used to fail the same way a typed login did; other platforms keep `npx`.

## [0.29.0] - 2026-11-16

### Added

- **Stored texts in `mthds_run_results`**: a large `Text`, `Markdown`, `Html` or `JSON` value the run kept in storage, which the output carries as its reference (`url`, `size`, `mime_type`, `preview`), is shown as that reference and never loaded into the result; the new `stored_texts` member lists each one by the path of its `url` (`field`, absent should no path be recorded), with its size and MIME type, the summary names them, and they are no longer counted as stored files.
- **Stored texts in `mthds_download_artifacts`**: each stored text of the output is saved beside `main_stuff.json`, in the same download as the files, as a text file named after its field with the extension of its MIME type (`.txt`, `.md`, `.html` or `.json`), and listed in the new `texts` member, apart from the files in `artifacts`.

### Changed

- **Results reads ask for the concept facts when the output may hold a stored text**: `mthds_run_results` and `mthds_download_artifacts` read the run's `working_memory`, `output_form` and `input_form` by a second read when `main_stuff` holds something shaped like a stored text's reference, to tell a stored text from a stored file by the concept the output names at each position; an output that holds none costs one read, as before. That second read never fails the call: when it fails, or the results name no concept, a reference shaped like a stored text's (a `url` with a `size` or a `preview` and no value) is taken for a stored text, every other one for a file, and the summary says so.
- **A stored text is never an image candidate**, whatever its storage key: `mthds_run_results` and `mthds_show_images` read the candidates from the output alone, leaving out every reference shaped like a stored text's, so an index names the same picture in both tools whatever a concept read did, and `mthds_show_images` makes no concept read.
- **`@pipelex/sdk` 0.69.0 and `mthds` 0.34.0**: the workshop moves from `@pipelex/sdk` 0.53.0 and `mthds` 0.33.0, so a stored text is told from a stored file by the SDK's own walk, and the problems built for the codes a run can raise carry the standard's new titles and next steps, such as "A step's result does not have the structure the method declares" for `pipe.output_invalid`; the results, image and download tools read a run with its stored texts left as references, never loaded.
- **`mthds_publish_method` relays every refusal reason (Breaking)**: `reason` on a `refused` verdict is any string the platform names, no longer only `invalid` or `not_runnable`, so a public method's thumbnail or storage-reference refusal arrives as a verdict whose `message` says what to change; the summary of a reason the workshop does not know relays that message alone, prescribing no draft save.
- **`mthds_get_method` refuses another organization's public method**: such a method has no draft, and only its owner can write it, so the pull answers `client.argument_invalid` at `method_id`, writing nothing, and says to run it by its id instead. A method read counts as the caller's own only when it carries a string draft token (`updated_at`).

## [0.28.0] - 2026-11-01

### Added

- **`login --label <name>`**: `npx -y @pipelex/mcp@latest login --label <name>` passes the Pipelex app a key label, and the app then replaces your key of that label in the active organization, which stops working, or creates one with that label when you hold none, so repeated logins under one label keep one live key instead of adding one each time. The label is trimmed and must be 1 to 64 characters, with no control characters and not starting with `plx_sk_`, and the command refuses any other before it opens the browser; `--paste` takes no label. A login without a label still creates a new key each time.

### Changed

- **The login says what the page waits for**: the browser login now prints that the page creates nothing until you click "Create the key", or "Replace the key" when a labelled login replaces one, and the message for a key that never arrived says it may have been created once you confirmed it.

### Fixed

- **The pasted login's warning for a key it could not check**: when `login --paste` saves a key the API could not check, the warning now says to run `login --paste` again if a tool call refuses it, instead of the browser login, which is what a machine that needs `--paste` cannot use.

## [0.27.2] - 2026-10-26

### Changed

- **The README opens on the workshop's get-started**: the README was titled "Pipelex MCP" and opened by calling this repository the Pipelex MCP that connects your chatbot to your Pipelex account, which is the hosted Pipelex connector, a separate product. It is now titled `pipelex-mcp` and opens with a get-started for coding agents: it says the repository holds the Pipelex tools the Pipelex plugin brings, walks through signing up, installing the plugin in Claude Code or Codex and asking the agent for a first method, and sends chatbots to the connector by its address in one line.
- **A tool call without arguments**: a `tools/call` request that omits `arguments` is now validated as empty arguments, so a tool whose fields are all optional runs instead of refusing it, and a tool with a required field still refuses it.

### Security

- **Minimum `@modelcontextprotocol/sdk` and `zod` versions**: the workshop now requires `@modelcontextprotocol/sdk` 1.32.0 or later and `zod` 4.6.6 or later, the first releases that fix their published security advisories, so installing it always brings the fixed releases. The `zod` fix is the one that reaches the workshop: a tool call whose arguments carry a very large array that fails validation could exhaust the server's memory. The `@modelcontextprotocol/sdk` advisories concern its HTTP transports, its OAuth client, bearer authentication and experimental tasks, none of which the workshop's stdio server uses.

## [0.27.1] - 2026-10-26

### Highlights

- **The workshop connects coding agents to Pipelex methods.** `@pipelex/mcp` is the local stdio MCP server the Pipelex plugin runs for coding agents such as Claude Code, Codex and Cursor. Its `mthds_*` tools work on MTHDS methods through the hosted Pipelex API: they find a saved method and the files the organization holds, validate a method, template and prepare its inputs, run it and fetch its results and files, generate typed code for it, list the model references it can name, and save it to the catalog, pull it back and publish it. A method-taking tool can read the method from disk, as its folder or its files, so the model never copies their contents by hand.
- **It is licensed under the Elastic License 2.0.** The license is source-available: you may run the workshop for your own team or company, on your own infrastructure or in your own cloud account, and `LICENSE` gives the full terms.
