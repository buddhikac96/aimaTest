# AIMA AI response-time load test (Playwright)

Simulates learners using the AI Instructor (live lecture with avatar) and the AI Mentor
(1:1 chat with avatar) at the same time, asks questions at random intervals and records
FWRT, FSRT and Overall response time per question, per region.

## Setup

```powershell
npm install
npx playwright install chromium
```

## Environments

`config.yaml` → `environments`. Pick one with `environment:` or `ENV=singapore|tokyo`.

| Env | Site | Credentials file |
|---|---|---|
| singapore | https://qa.aima.dxdydigital.com | `credentials.singapore.csv` |
| tokyo | https://qa-tokyo.aima.vsoneworld.com | `credentials.tokyo.csv` |

Each environment has `courses: A/B/C` with a `courseId` and `moduleIndex`. Fill the empty ones
before running a scenario that needs them (the run stops with a clear error otherwise).

## Credentials

One file per environment, header `email,password` (see `credentials.example.csv`):

```
email,password
student01@trainocate.com,Password1
```

- Every account must be different (the same account twice kicks the first session).
- Instructor learners must be enrolled in the course they are assigned to.
- Accounts are shuffled each run; `MAX_STUDENTS` caps the number used.
- The files are git-ignored.

## Scenarios

Pick one with `scenario:` or `SCENARIO=...`.

| Scenario | Learners |
|---|---|
| M1 | 30 Mentor |
| I1 | 30 Instructor, course A |
| I2 | 10 Instructor on each of courses A, B, C |
| X1 | 5 Instructor A + 5 Instructor B + 20 Mentor |
| SMOKE | 1 Instructor A + 1 Mentor |

If there are fewer credentials than slots, the run uses what it has and keeps the scenario's mix.

## Questions

`questions.csv` – `id,length,text`, where `length` is `short`, `medium` or `long`.
The same file is used for every scenario and region so results compare. Each learner asks the
first question after `firstQuestionAfterSeconds`, then waits a random
`questionIntervalSeconds.min`–`max` (30–120 s) between questions. A Mentor learner never asks
while its previous answer is still streaming.

## Settings – `config.yaml`

| Key | Meaning |
|---|---|
| `rampUpSeconds` | spread learner start over this many seconds |
| `sessionMinutes` | how long each learner keeps asking questions |
| `answerTimeoutSeconds` | a question with no complete answer after this is a timeout |
| `lectureStartTimeoutSeconds` | Instructor: max wait for the first slide |
| `leaveMode` | `close` = close the browser; `leave` = click Leave (shows the feedback dialog) |

Env overrides: `ENV`, `SCENARIO`, `MAX_STUDENTS`, `SESSION_MINUTES`, `RAMP_UP_SECONDS`,
`FIRST_QUESTION_AFTER_SECONDS`, `QUESTION_INTERVAL_MIN`, `QUESTION_INTERVAL_MAX`,
`ANSWER_TIMEOUT_SECONDS`, `LEAVE_MODE`, `HEADED=1`.

## Run

```powershell
npm run smoke:instructor
npm run smoke:mentor
npx cross-env ENV=singapore SCENARIO=X1 npm run load
npm run compare
```

- `smoke:*` – 1 learner, 2 minutes.
- `load` – full run, then the report.
- `report` – rebuild the report of the latest run (or `npm run report -- <runFolder>`).
- `compare` – one table with the latest run of every region/scenario (or pass run folders).

Output in `results/<env>-<scenario>-<time>/`:

- `learner-XX-<mode>.json` – raw data per learner
- `questions.csv` – one row per question with every timing
- `learners.csv` – one row per learner
- `summary.json`, `report.html` – min/avg/median/P90/P95/P99/max, error rate and timeouts,
  per mode, per question length and per course

`results/comparison.html` – written by `compare`.

## Metrics

All times are measured from the moment the learner submits the question.

| Metric | Instructor | Mentor |
|---|---|---|
| FWRT (text) | first streamed `transcript-entry` text for the question | first SSE `delta` from `/ai-tutor/mentor-chat/stream` |
| FSRT (text) ★ | streamed text first contains a complete sentence | same, on the SSE text |
| Overall (text) | final (non-streaming) `transcript-entry` | SSE stream finished |
| FWRT heard | the answer's first words appear in the avatar captions | avatar audio energy starts (can be the filler phrase) |
| FSRT heard | the first sentence's last words appear in the captions | – |
| Overall heard | the answer's last words appear in the captions | – |
| App "avatar speaking" | – | the app's own `[mentor-latency] avatar speaking` console mark |
| Error rate | (timeouts + errors) / asked | same |

Plus join timings (login, page load, join/token API, first slide, avatar), media quality
(fps, freezes, packet loss, RTT) and "N students watching".

## Known limits

- **Instructor typed questions are answered in text only** on QA (2026-12-06): the avatar does
  not speak them, so the "heard" metrics are empty. The report says so when it happens.
- **Mentor avatar (Anam) is blocked by the Cato firewall** on the company network
  (`api.anam.ai`). The text metrics still work; the "heard" metrics need a network where
  Anam is reachable. The report counts learners where it was blocked.
- **Mentor answer arrives in one piece** from the company network (2026-12-06): the whole SSE
  body lands at once, so FWRT ≈ FSRT ≈ Overall. The report flags it. Run from a network
  without a proxy to tell whether the backend or the network buffers the stream.
- **Wait at least 4 minutes between Instructor runs.** Joining while the previous session is
  still shutting down leaves the room stuck on "Waiting for the lecture to begin..."
  (seen on QA, 2026-12-05).

## Machine size

Each learner is a headless Chromium decoding avatar video (~3 Mbps, ~1 CPU core).
30 learners need roughly 16+ cores, 16 GB RAM and ~100 Mbps download. If the load machine
hits 100% CPU, results reflect the machine, not the app – split the run across machines
with different credential files.
