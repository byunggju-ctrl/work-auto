---
name: codex-progress
description: Answer plain-language questions about Codex jobs started through the Codex plugin, with no /codex command typed. Covers how far a job has got, why it took so long, whether it is finished and what it produced. Example questions are "코덱스 어디까지 했어?", "코덱스 왜 이렇게 오래 걸려?", "코덱스 끝났어?" and "코덱스 결과 뭐야?". The plugin's /codex:status and /codex:result commands can't be run by the model, so this skill reads the plugin's job records directly. Read-only.
---

# Codex progress, by asking

The OpenAI Codex plugin (`codex@openai-codex`) keeps a record of every job it runs. When the user asks how a job is going, read those records and answer in Korean. Never cancel, resume or start a job unless the user asks for that.

## 1. Find the plugin's script and its data folder

```bash
SCRIPT=$(ls -d ~/.claude/plugins/cache/*/codex/*/scripts/codex-companion.mjs 2>/dev/null | sort -V | tail -1)
DATA=$(ls -d ~/.claude/plugins/data/*codex*/ 2>/dev/null | head -1)
echo "SCRIPT=$SCRIPT"; echo "DATA=$DATA"
```

- The job records are in `$DATA/state/<folder name>-<hash>/`. Each project folder Codex worked in has one such folder. Each holds a state file listing its jobs, plus `jobs/<job-id>.json` and `jobs/<job-id>.log`.
- If `$DATA` is empty, the plugin ran without a data folder. Its records are then in `codex-companion/` under the system temp folder: `$TMP`, `$TEMP` or `/tmp`.
- If you can find neither, tell the user the Codex plugin doesn't look installed. `/codex:setup` checks it.

## 2. Status: "어디까지 했어?", "끝났어?"

Run this from the project folder where Codex was started. Include `--all`. Without it, the script shows only jobs started from the current Claude session, so a side chat or another session would see nothing.

```bash
CLAUDE_PLUGIN_DATA="$DATA" node "$SCRIPT" status --all --json
CLAUDE_PLUGIN_DATA="$DATA" node "$SCRIPT" status <job-id> --all --json
```

You may not know which project the user means, or the current folder may have no jobs. In that case, check every folder under `$DATA/state/`. Read its state file and pick the job that is running or was updated most recently.

## 3. Why it took long: "왜 오래 걸렸어?"

Read `jobs/<job-id>.log`. Every line begins with an `[ISO time]` stamp. Work out the gap between each pair of lines and report the longest two or three, saying what was going on at each. It might have been queued, waiting on the model, running commands or tests, reading files, or retrying after an error. Give the times. Also look at `jobs/<job-id>.json` for the status, the phase and when the job started and ended.

## 4. Result: "결과 뭐야?"

```bash
CLAUDE_PLUGIN_DATA="$DATA" node "$SCRIPT" result <job-id>
```

Pass on what Codex found or changed, with file paths and line numbers exactly as given. If the output includes a `codex resume <session-id>` line, mention it.

## Answer format (Korean, short)

- 작업: job ID and title
- 상태: in progress, finished, failed or cancelled, with the current phase
- 경과: time since it started, or how long it took
- 오래 걸린 이유: only when asked or when the job ran unusually long; the longest gaps from the log
- 다음: what the user can do next, e.g. look at the result or wait
