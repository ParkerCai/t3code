# P3

P3 is a Windows and macOS fork of [T3 Code](https://github.com/pingdotgg/t3code) with reply highlighting based on [ParkerCai/highlighter](https://github.com/ParkerCai/highlighter/tree/8bed4aef1b9417eca6fd8c3089ce5e175e379171). This update uses [upstream main at 1fde146d](https://github.com/pingdotgg/t3code/commit/1fde146d6d528dd8ccead0cd844c08e9130f3994). After syncing, run `bun fork/sync.ts --check` to see the exact base revision.

## Install on macOS

The bundled runtime requires macOS 13 or later. Use **About This Mac** to [identify the chip](https://support.apple.com/en-us/116943). Choose `P3-macOS-Apple-Silicon.zip` for an Apple M-series chip or `P3-macOS-Intel.zip` for an Intel processor.

1. Transfer the ZIP intact to the Mac. Double-click it in Finder.
2. Drag `P3.app` to **Applications** and open it. The app includes its own runtime. You do not need to install Bun or clone this repository.
3. This is a personal build with an ad hoc signature and no Apple notarization. If macOS cannot verify the developer, confirm you have the expected file before following [Apple's per-app approval instructions](https://support.apple.com/en-us/102445). Do not override a damaged app or malware warning.
4. Use the official Claude Code or Codex CLI on this Mac. Confirm the account with `claude auth status` or `codex login status`. Windows credentials, local chats and settings are not transferred with the ZIP.

P3 stores Mac data under `~/Library/Application Support/P3/data` and its desktop profile under `~/Library/Application Support/P3/profile`. To update, quit P3 and replace the app in Applications. The Mac builds omit the optional upstream resource monitor and Apple Speech helper.

## Run on Windows

Download `P3-Windows-x64.zip` from [P3 releases](https://github.com/ParkerCai/t3code/releases). Use **Extract All**, then open **P3.exe** inside the extracted folder. Keep the app and runtime folders beside the launcher. The ZIP includes Electron and does not require a source checkout or Bun. This is an unsigned personal build.

### From source

Quit the previous Highlighter desktop app before opening **Start P3.cmd** in the project folder. From PowerShell in that folder you can also run `bun fork/start.ts`. P3 reuses the previous fork's chats, preferences and sign-ins. It keeps the server data and desktop profile separate from a stock install. Close P3 before rebuilding.

## Reply highlights

On the welcome screen, **Start** skips importing your past projects. Choose **Settings → Appearance → Reply highlights** to switch providers or turn highlighting off. Search settings for “highlighter” to jump there.

| Control | What happens |
| --- | --- |
| Match conversation | Uses the matching default CLI login for local Codex and Claude replies. Other providers are skipped. |
| Always Codex or Always Claude | Sends eligible local replies and prompts from any provider to the selected provider. |
| Highlight colors | Auto uses the Codex colors for Codex replies and the app theme for Claude. You can also force the light or dark palette. |
| Color swatches | Colors six- and eight-digit hex codes and RGB values on the device while replies stream. |
| Recent replies | Sets the default number for `/highlight`, initially three. |
| Highlight model | Leave blank for `gpt-6-luna` on Codex or `claude-haiku-5-5` on Claude. A retired Claude model can fall back to the `haiku` alias. |

Type `/highlight-preview` alone for a local color key. Use `/highlight` or `/highlight 10` to check recent eligible replies in the loaded conversation. Counts range from 1 to 20. A successful cached selection costs no additional call. Yellow marks a decision, blue a key result, orange-red a warning and green a verified result. Treat these colors as reading aids.

The side model selects passages independently of the main conversation. Its choices can vary. For fresh and cached selections that omit a verified result, P3 also checks the first sentence below a table for a measured match within the noise or margin of error. This local check does not change the reply, call a model or write a new cache entry.

## Logins, cost and privacy

- For a fresh SSH server P3 sets `T3CODE_TELEMETRY_ENABLED=false`. An already running server keeps its own policy. Check that server before connecting. Private P3 profiles skip stock browser storage imports and automatic installation of the system `t3` command.
- On Windows the selector recognizes native executables and supported CLI shims. If Codex is absent from PATH, the selector can use the managed Codex installation. Repeated automatic requests back off for one minute after a failed selection. A manual `/highlight` can retry immediately.

- Use the official `codex` and `claude` executables on PATH. Check the default sign-ins with `codex login status` and `claude auth status`. Use `codex login` or `claude auth login` for an account that is signed out. The selector uses the default CLI account even if you configured additional provider profiles in P3.
- No separate API key is needed. The side call uses subscription quota. It does not switch providers on failure. If a login, model or CLI option is unavailable, the answer stays readable without model colors.
- The separate call receives up to 4,000 characters of the preceding user message and the completed reply. The model never needs instructions in the main conversation or a repository instruction file. It receives no separate file attachments or previous chat history. Text quoted in the prompt or answer is still text sent to that provider.
- Automatic calls cover newly completed, visible local replies from 80 through 48,000 characters. Reopening older messages only looks up saved highlights. Up to two calls run at a time with an overall limit of eight pending or running and a 35-second deadline per call.
- The renderer uses browser highlight ranges over the displayed Markdown. Selection, copy, links and the saved answer keep their original contents. The last 500 selections are saved as hashes, ranges and categories in `data\userdata\highlighter\ranges-v1.json` under the app directory. T3's normal local conversation storage still contains the messages.
- Windows data lives under `%LOCALAPPDATA%\Highlighter Desktop`. Both launchers set a private server home and desktop profile. Stock app updates are disabled.
- This build disables T3 analytics and reporting, telemetry identifiers, feedback delivery, relay tracing, activity publishing and the mobile crash reporting client. Activity-based remote push and Live Activities are unavailable. Local logs, local resource statistics, explicitly configured OpenTelemetry destinations and optional online features remain. Signing in to a cloud service or using remote connections still uses its network. Claude and Codex keep their own configuration and reporting policies.

## Build and check

Use Windows, Git, Bun and a current Node runtime for the upstream tools. The initial build used Bun 1.3.2 and Node 24. Use Bun to install and run scripts. Run commands from the repository root.

```powershell
bun fork/setup.ts
bun fork/build.ts
bun run vp test run apps/server/src/highlighter/index.test.ts apps/web/src/highlighter/rules.test.ts apps/desktop/src/app/DesktopUserData.test.ts
bun fork/start.ts
```

Setup reads upstream's lockfile for direct dependencies, uses `fork/bun.lock` for the desktop build, skips automatic install scripts and links local workspaces with Windows junctions. Build checks privacy before compiling the server, web UI and desktop shell. It obtains the matching Electron runtime and scans compiled JavaScript for known reporting endpoints. Keep this checkout at its installed location because junctions use absolute paths. For a different location, check out the source and run setup there.

For a focused privacy check use `bun scripts/check-privacy.ts`. For the DOM tests use `bun run vp test run apps/web/src/highlighter/paint.browser.test.ts` with the matching Playwright Chromium installed.

### Package the Windows build

After building, run `bun fork/windows.ts` on Windows x64. It uses the system .NET Framework C# compiler and tar, plus the locked runtime dependencies in `fork/win-x64.lock`. The default output is `.generated/fork-win/artifacts`. Set `P3_WIN_OUT` to a new folder for another package.

### Package macOS builds

After building the desktop bundles, use `bun fork/mac.ts` for both architectures, or append `arm64` or `x64` for one. The packager reads the upstream external dependency lists and the matching `fork/mac-*.lock` files. Use `--refresh` after a dependency update, then review the lock changes. The default destination is `.generated/fork-mac/artifacts`. Set `P3_MAC_OUT` to another folder for a new build. Existing archives are protected from replacement.

Building the Mac ZIPs from Windows needs WSL with an x86-64 Linux distribution, Python 3.10 or later, zip and unzip. It checks the pinned Electron release and signing tool downloads before use. A native Mac packaging host uses the system codesign tool. The packaging helper stages macOS libraries separately from the Windows install and keeps the Electron framework links and executable permissions intact.

## Sync with upstream

`origin` points to [ParkerCai/t3code](https://github.com/ParkerCai/t3code). `upstream` fetches [pingdotgg/t3code](https://github.com/pingdotgg/t3code). The working branch is `p3`. For a fresh clone, check out this branch and configure the upstream remote and base once. A linked worktree created by the sync helper already records its base. Keep its main checkout in place.

```powershell
git remote add upstream https://github.com/pingdotgg/t3code.git
git remote set-url --push upstream DISABLED
git config --local push.default nothing
git rev-parse 1fde146d6d528dd8ccead0cd844c08e9130f3994 | Set-Content -Encoding ascii (git rev-parse --git-path highlighter-base)
```

1. Run `bun fork/sync.ts --check` to verify the current source patch against its local base. Save a backup with `bun fork/sync.ts --export ../highlighter-backup.patch`. Use a new name for each export. The patch includes selected tracked sources and new fork files. Check the log for excluded paths and review it before sharing. A file with separate staged and unstaged edits needs to be reconciled first.
2. For the latest upstream changes, run `bun fork/sync.ts --check main`. For a stable release, replace `main` with an exact tag. Fetching updates the tracking ref or tag. The trial uses a private temporary index and leaves the current checkout intact.
3. If the check succeeds, run `bun fork/sync.ts main` or use the chosen tag. The script creates a separate sibling folder on that exact revision and reapplies the fork changes there. It does not run downloaded code, install packages, commit or push. Keep the original checkout because the sibling shares its Git repository.
4. If the check reports conflicts, use `bun fork/sync.ts --review main` with the same target. This creates a separate folder for the merge. Partial application returns a nonzero status. Review its `.rej` files and the printed conflict report for renamed or missing files. The corresponding complete patch is stored next to that report. Resolve the changes and inspect new analytics paths before launching an update.
5. In the new folder review the source and dependency changes. Run `bun fork/setup.ts`. If the upstream dependencies changed, run `bun fork/setup.ts --refresh` and inspect the new Bun lock. Rebuild, run the tests and verify the privacy check. Never open two different builds on the same live profile simultaneously. Back up your app data before testing an update that changes the database.

To restore a backup in a clean checkout of its exact base, run `git apply --check path/to/p3-main.patch` and then `git apply path/to/p3-main.patch`. The patch contains source only. In an independent checkout, record the base with `git rev-parse HEAD | Set-Content -Encoding ascii (git rev-parse --git-path highlighter-base)`. Rebuild after applying it.

## Where to make changes

- `apps/web/src/highlighter` contains the renderer, local preferences, commands, and settings.
- `apps/server/src/highlighter` contains CLI sign-in checks, selection, queuing and the range cache.
- `packages/shared/src/highlighter` holds the original matching rules, selector prompt and license.
- `scripts/check-privacy.ts` checks known reporting paths and exercises the disabled services.
- `fork/` holds setup, build, startup, dependency pins, and the sync helper.
