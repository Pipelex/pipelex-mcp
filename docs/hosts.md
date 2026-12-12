# Registering the workshop in a host

The workshop is this repository's stdio server. This page gives its registration in each host that spawns it, the environment variables it reads, and the working directory it is bound to. On Claude Code and Codex, the [Pipelex Code plugin](https://github.com/Pipelex/pipelex-plugins/blob/main/docs/install.md) runs this server for you, under the server key `pipelex-code`, beside the skills that build methods, and on Mistral Vibe the plugin's install registers it with one `vibe mcp add` command (see [Mistral Vibe](#mistral-vibe-tui)). Register it by hand only where you do not use the plugin, and never beside it. A chatbot adds the hosted Pipelex connector by its address instead: see [Chat hosts use the Pipelex connector](../README.md#chat-hosts-use-the-pipelex-connector). The connector's tools are `pipelex_*` and the workshop's are `mthds_*`, so a host that ends up with both, as Claude Code does when a claude.ai connector syncs into it, can tell them apart, and the workshop's instructions tell the model to use its `mthds_*` tools for all method work there.

The workshop is published as [`@pipelex/code-mcp`](https://www.npmjs.com/package/@pipelex/code-mcp). Hosts spawn it on demand with `npx -y @pipelex/code-mcp@latest` (bin `pipelex-code-mcp`); you do not install it globally. Every registration below spells it with `@latest`, which has `npx` look up the newest release at each start: with the bare package name, `npx` keeps starting whatever copy it cached first, an old server that ignores what was added since, the `login` argument included. It needs **Node.js 24.14.1 or later** and a `plx_sk_` platform key, saved by the login or passed in the host's registration as `PIPELEX_API_KEY` (see [Your API key](#your-api-key)): against the hosted Pipelex API every tool needs one, and only a local `pipelex-api` runner started without authentication answers `mthds_validate`, `mthds_inputs_template` and `mthds_codegen` without a key.

The registration name is yours to choose; these snippets use `pipelex-code`, the server key the Pipelex Code plugin registers the workshop under, and each host builds the tool names it shows from that key. Avoid `pipelex`: the Pipelex plugin registers the hosted Pipelex MCP under that key, and in Codex and Mistral Vibe a server key is global, so the two would clash. Whatever you call it, the server reports itself as `pipelex-plugin` in its MCP handshake.

## Your API key

The simplest way to give the workshop its key is to log in once, in a terminal:

```bash
npx -y @pipelex/code-mcp@latest login
```

The command prints a sign-in link and opens your browser on it, and says so when no browser could be opened, the printed link then being the way through; on Linux it opens one only in a graphical session, where `DISPLAY` or `WAYLAND_DISPLAY` is set. Once you sign in at [app.pipelex.com](https://app.pipelex.com), the page shows the organization the key will act for and waits for one click, "Create the key", before it creates a key for your current organization and hands it back to the command, which waits up to five minutes for it. The command checks the key with the Pipelex API and saves it as `PIPELEX_API_KEY` in `~/.pipelex/.env`, or in the `.env` of `PIPELEX_HOME` when you set that, keeping the file's other lines. When your shell sets `PIPELEX_BASE_URL`, the key is checked against that API, and the login saves `PIPELEX_BASE_URL` beside the key whenever the file would otherwise name another, so every host pairs the key with that API, even one that does not pass your shell's environment, and so does the pipelex CLI, which reads that file over its own environment. The base URL must be host-only, such as `https://api.pipelex.com`, with no path such as `/v1`: the login refuses any other before a key is created, whether your shell or the file sets it. A key the API refuses is not saved, and one it could not check is saved with a warning. When no key arrives within the five minutes, the command says that a key the page may have created went unused, so you can revoke it on the Developer page of the Pipelex Studio. The key is never printed, and the command exits as soon as it is done, with code `0` when the key is saved and a non-zero code when nothing was. The workshop uses that key whenever its host passes no `PIPELEX_API_KEY` of its own, from its next tool call, with no restart, and a tool call made with no key at all says so and names the command. The pipelex CLI's `pipelex login` writes the same file, so either login serves both.

Each such login adds a key to your account, which the page labels `Pipelex CLI`. To keep one key per machine or per job instead, name it:

```bash
npx -y @pipelex/code-mcp@latest login --label my-laptop
```

The page then offers "Replace the key" when you already hold a key of that label in the organization, which stops working once you click, or "Create the key" when you hold none, and the new key carries the label. A later login with the same label replaces that key again, so a machine or a test job that logs in over and over keeps one live key, and a labelled key that never reached the command, or that it could not save, is replaced by the next login with the same label instead of having to be revoked. The label is trimmed and must be 1 to 64 characters, with no control characters and not starting with `plx_sk_`, as a key does: the command refuses any other before it opens the browser. Quote a label that holds spaces, and write `--label=<name>` for one that starts with `-`.

On a machine whose browser cannot reach the command, over SSH or in a container, `npx -y @pipelex/code-mcp@latest login --paste` asks instead for a key you created on the Developer page of the Pipelex Studio, and reads it without showing it. It needs a terminal to read from, so it refuses under Claude Code's `!`, where the browser login works, and it takes no `--label`, since a pasted key already exists and nothing can be replaced. `login --help` prints the usage, any other argument after `login` prints it too and exits with a non-zero code, and `PIPELEX_APP_URL` points the login at a deployment of the Pipelex Studio other than app.pipelex.com, for development.

Spell the command with `@latest`: a copy of the package that `npx` cached before the login existed ignores the word `login` and starts the server, which then waits silently for a host. In Windows PowerShell 5.1, type `npx.cmd` where these commands say `npx`, as in `npx.cmd -y @pipelex/code-mcp@latest login`: under the execution policy Windows ships with, or one your IT department sets, PowerShell 5.1 refuses to run a typed `npx`, because it resolves to the `npx.ps1` script, while `npx.cmd` runs there, in PowerShell 7 and in `cmd` alike. On Windows, the login's own hints and the tools' messages that name it already spell it `npx.cmd`.

The alternative is to set the key in the host's own configuration, as each registration below does with `PIPELEX_API_KEY`, pasting a key you created on the Developer page of the Pipelex Studio. A key the host passes always wins over the saved one, so to use the login's key, leave `PIPELEX_API_KEY` out of the registration, or empty; with the Pipelex Code plugin, leave its API key option empty on Claude Code, and on Codex leave `PIPELEX_API_KEY` unset in the shell you start it from; on Mistral Vibe the plugin's registration passes no key, so the workshop always uses the login's. A host that does not pass your shell's environment must also be given `PIPELEX_HOME` when you set it (see [Environment](#environment)).

## Claude Code

```bash
claude mcp add pipelex-code --env PIPELEX_API_KEY=plx_sk_... -- npx -y @pipelex/code-mcp@latest
```

## Codex

In `~/.codex/config.toml`:

```toml
[mcp_servers.pipelex-code]
command = "npx"
args = ["-y", "@pipelex/code-mcp@latest"]
env = { PIPELEX_API_KEY = "plx_sk_..." }
```

## Cursor

In `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pipelex-code": {
      "command": "npx",
      "args": ["-y", "@pipelex/code-mcp@latest"],
      "env": { "PIPELEX_API_KEY": "plx_sk_..." }
    }
  }
}
```

## Cowork / Claude Desktop (builder mode)

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "pipelex-code": {
      "command": "npx",
      "args": ["-y", "@pipelex/code-mcp@latest"],
      "env": { "PIPELEX_API_KEY": "plx_sk_..." }
    }
  }
}
```

## Mistral Vibe (TUI)

**With the Pipelex Code plugin, this command is how the workshop is registered.** It is one step of the plugin's install, copied verbatim from [the plugin's install guide](https://github.com/Pipelex/pipelex-plugins/blob/main/docs/install.md#mistral-vibe), which gives the rest of it, the plugin's skills and hook:

```bash
vibe mcp add pipelex-code --transport stdio --command npx --arg=-y --arg @pipelex/code-mcp@latest --startup-timeout-sec 60
```

It writes a `pipelex-code` server into `~/.vibe/config.toml` (`$VIBE_HOME/config.toml` when `VIBE_HOME` is set), with no key in it. Keep the name `pipelex-code`, as the guide asks: the name `pipelex` belongs to the hosted Pipelex MCP, so a `pipelex` entry an earlier install wrote for the workshop is to be removed with `vibe mcp remove pipelex`, as the guide's [Coming from an earlier setup](https://github.com/Pipelex/pipelex-plugins/blob/main/docs/install.md#coming-from-an-earlier-setup) says. Mistral Vibe spawns stdio servers with a minimal environment plus the server's own `env` table and expands no variables, so a key exported in your shell never reaches the workshop, which uses the key the login saved (see [Your API key](#your-api-key)). For the same reason, a `PIPELEX_HOME` you set goes on the command as `--env PIPELEX_HOME=<folder>`, and behind a proxy the command takes `--env HTTPS_PROXY=<proxy> --env NODE_USE_ENV_PROXY=1`, since Node.js's `fetch` reads the proxy variables only when `NODE_USE_ENV_PROXY` is set. Add them before you run it: a second `vibe mcp add pipelex-code` is refused. To have the plugin's hook validate your methods too, export the key in the shell you start Vibe from, `export PIPELEX_API_KEY=plx_sk_...`: the hook reads it there. `--startup-timeout-sec 60` raises Mistral Vibe's 10-second default because the first `npx` spawn fills the npm cache and takes longer than that. The same command registers the workshop without the plugin too.

**Never register it both ways.** Mistral Vibe holds one server per name, so the command's `pipelex-code` entry and a hand-written one cannot sit side by side: `vibe mcp add` refuses a second one, saying the name is already configured, and a configuration that holds two servers of the same name refuses to start. If you already wrote the entry below, keep it, or swap it for the command's with `vibe mcp remove pipelex-code` followed by the command above, which keeps your key out of Vibe's session logs; an entry an earlier version of this page had you name `pipelex` goes with `vibe mcp remove pipelex`, or rename it `pipelex-code`.

**By hand, in place of the command.** Append this to `~/.vibe/config.toml`:

```toml
[[mcp_servers]]
name = "pipelex-code"
transport = "stdio"
command = "npx"
args = ["-y", "@pipelex/code-mcp@latest"]
startup_timeout_sec = 60.0

[mcp_servers.env]
PIPELEX_API_KEY = "plx_sk_..."
PIPELEX_BASE_URL = ""
```

**Append it at the end of the file**, after every top-level setting: pasted above one, the `[mcp_servers.env]` header claims that setting as an environment variable of the server, silently. And **Mistral Vibe copies its whole configuration, this `env` table included, into every session log** under `~/.vibe/logs/session/`, so your key is written there unredacted — redact it before you share a log, or leave `PIPELEX_API_KEY` empty here and run the login (see [Your API key](#your-api-key)). `PIPELEX_BASE_URL` stays empty for the hosted API — an empty value counts as unset — and any other variable `npx` needs, such as `HTTPS_PROXY` behind a proxy, goes in the same table. Two things to clear out of the file first: a `mcp_servers = []` line, which Mistral Vibe writes into a new config and which makes it refuse to start, since TOML cannot add a `[[mcp_servers]]` table to an array already written inline; and any `pipelex-code` server already there, the one `vibe mcp add` wrote included, as well as a workshop entry an earlier version of this page had you name `pipelex`.

## Environment

- `PIPELEX_API_KEY` — a `plx_sk_` platform key. Required for `mthds_list_methods` because the returned catalog is the key's active, workspace-shared organization catalog. Optional for `mthds_validate` / `mthds_inputs_template` / `mthds_codegen` calls that submit `files` against a key-less API; effectively required for the run family and for any `method_id` call on any tool, since the catalog is org-scoped (a missing or refused key is an `auth.missing_credential` or `auth.invalid_credential` problem, whose summary carries a note saying which key it was and naming the login). When the host passes a non-empty `PIPELEX_API_KEY`, the workshop uses that key and reads nothing else. When the host passes none, or passes it empty, the workshop uses the key saved in `~/.pipelex/.env`, or in the `.env` of `PIPELEX_HOME` when that is set, which is the file `npx -y @pipelex/code-mcp@latest login` writes, and the pipelex CLI's `pipelex login` too. It reads that file afresh at the start of every tool call, so a key saved there while a session runs is used from the next call, with no restart. The working directory's `.env` is never read: the host spawns the workshop in your project, and a cloned repository could ship one.
- `PIPELEX_BASE_URL` — defaults to the hosted Pipelex API (`https://api.pipelex.com`). Set it to `http://localhost:8081` to develop against a local `pipelex-api` runner. Durable runs need the hosted API; a bare runner has no run lifecycle. When the key is the one saved in the home `.env`, the environment's `PIPELEX_BASE_URL` still wins, but when the environment sets none, the `PIPELEX_BASE_URL` saved in the same file applies, so a development key saved beside `PIPELEX_BASE_URL=https://api-dev.pipelex.com` is sent to the development API and not to production. A base URL in the file never applies to a key the host passes, nor to a call that has no key at all. When the file's base URL is the one in use, an error the base URL causes, such as an unreachable API, says that it was read from that file.
- `PIPELEX_HOME` — optional: the directory that holds the home `.env` in place of `~/.pipelex`, as it is for the pipelex CLI. It must be an absolute path or start with `~/`. A relative value is refused, the file is then not read, and a call's error says so, since a relative home would resolve against the project the host spawned the workshop in. A host that does not pass your shell's environment must be given `PIPELEX_HOME` whenever you set it, or the workshop reads `~/.pipelex/.env` while the key was saved elsewhere: Codex passes a server only a short list of variables of its own plus the ones its registration names (`env` or `env_vars`), and Mistral Vibe passes only the server's `env` table, so name `PIPELEX_HOME` there, with `--env PIPELEX_HOME=<folder>` on `vibe mcp add`.
- `PIPELEX_MCP_ARTIFACTS_ALLOW_HTTP` — optional. `mthds_download_artifacts`, `mthds_show_images` and `mthds_run_results` accept a plain `http:` storage link only when `PIPELEX_BASE_URL` is itself `http:` (the local compose stack, whose object store mints such links). Set it to `true` to accept them from any deployment, or `false` to refuse them everywhere; any other value refuses. A link on the origin of `PIPELEX_BASE_URL` itself is always accepted.

## Long tool calls

`mthds_download_artifacts` can spend up to five minutes reading a large output before it saves anything, and then downloads the run's files, and a large upload in `mthds_prepare_inputs` can take minutes too. A host that limits how long one tool call may run can drop such a call; if yours does, raise that limit. The workshop does not stop when the host gives up, so a dropped download may still finish: look in the save directory before calling again, since a second call saves another copy beside the first.

## The working directory

**The working directory matters.** The host spawns the workshop in your project, and that directory is the boundary for everything the server touches on disk: `files: { path }` items resolve inside it, `mthds_download_artifacts` saves under it, `mthds_codegen`'s `output_dir` writes under it, and so do `mthds_get_method`'s `output_dir` and the link file `mthds_save_method` writes. Nothing outside it is ever read or written — an absolute path, a `..`, or a symlink pointing out of the tree is refused.
