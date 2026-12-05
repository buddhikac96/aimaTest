# AIMA AI teaching session – load test (Playwright)

Simulates N students (default 30) joining the same AI-instructor lecture on
https://qa.aima.dxdydigital.com, staying in the room, asking questions, and records
join times, Q&A latency, slide sync and WebRTC media quality.

## Setup

```powershell
npm install
npx playwright install chromium
```

## Credentials

`credentials.csv` – one student per line, header `email,password`:

```
email,password
student01@trainocate.com,Password1
student02@trainocate.com,Password2
```

- Every account must be different (the same account twice kicks the first session).
- All accounts must be enrolled in the course `courseId` in `config.yaml`, in the same classroom.
- The file is git-ignored.

## Settings – `config.yaml`

| Key | Meaning |
|---|---|
| `students` | how many lines of `credentials.csv` to use |
| `rampUpSeconds` | spread student start over this many seconds (0 = all at once) |
| `sessionMinutes` | how long each student stays in the lecture |
| `moduleIndex` | which "Start session" button on the course page (0 = first module) |
| `questionsPerStudent`, `questions` | typed Q&A questions, spread randomly over the session |
| `leaveMode` | `close` = just close the browser (no feedback row); `leave` = click Leave |

Env overrides: `STUDENTS`, `SESSION_MINUTES`, `RAMP_UP_SECONDS`, `QUESTIONS_PER_STUDENT`,
`QUESTION_START_AFTER_SECONDS`, `MODULE_INDEX`, `LEAVE_MODE`, `HEADED=1`.

## Run

```powershell
npm run smoke
npm run load
npm run report
```

- `smoke` – 1 student, 2 minutes.
- `load` – full run from `config.yaml`, then the report.
- `report` – rebuild the report of the latest run (or `npm run report -- <runFolder>`).

Output in `results/<run-id>/`:

- `student-XX.json` – raw data per student
- `summary.csv` – one row per student
- `summary.json`, `report.html` – p50/p90/p95/max for every metric

## Wait between runs

Wait at least 4 minutes after the last student left the classroom before starting a new run.
Joining while the previous session is still shutting down leaves the room stuck on
"Waiting for the lecture to begin..." (seen on QA, 2026-12-05).

## Metrics

| Metric | Source |
|---|---|
| loginMs, join/classroom/token API ms | browser network timings |
| clickToWsOpenMs | Start session click → LiveKit websocket open |
| clickToAvatarMs | click → avatar video track attached |
| clickToFirstSlideMs | click → "Slide N of M" shown |
| Q&A echoMs / firstTokenMs / answerMs | Enter → agent `transcript-entry` (matched by `entryId` / `inReplyTo`) |
| slide drift | difference in slide number between students at the same moment |
| fps, freezes, packet loss, jitter, RTT | `RTCPeerConnection.getStats()` every `statsIntervalSeconds` |
| maxWatching | "N students watching" in the room header |

## Machine size

Each student is a headless Chromium decoding the avatar video (~3 Mbps, ~1 CPU core).
30 students need roughly 16+ cores, 16 GB RAM and ~100 Mbps download. If the load machine
hits 100% CPU, results (freezes, fps) reflect the machine, not the app – split the run
across machines with different `credentials.csv` files.
