# AIMA AI response-time load test

This test opens many browsers at once. Each browser logs in as a different learner and asks
the AI questions. The test measures how long the AI takes to answer.

It covers two features:

- **AI Instructor**: a live lecture with an avatar. Learners type questions during the lecture.
- **AI Mentor**: a 1:1 chat with an avatar.

---

## Quick start (first time)

### 1. Install the tools

You need these on your computer:

- [Node.js](https://nodejs.org) 20 or newer
- [Git](https://git-scm.com)

### 2. Get the code

```powershell
git clone https://github.com/buddhikac96/aimaTest.git
cd aimaTest
npm install
npx playwright install chromium
```

### 3. Add the learner accounts

The accounts are **not** in the repo. You have to create the file yourself.

1. Copy `credentials.example.csv` and name the copy `credentials.singapore.csv`.
   For the Tokyo site, name it `credentials.tokyo.csv`.
2. Put one learner per line:

```
email,password
student01@trainocate.com,Password1
student02@trainocate.com,Password2
```

Rules:

- Use a **different account on every line**. If two browsers use the same account, the
  second one kicks the first one out.
- For Instructor tests, every account must be enrolled in the course being tested.
- A full test needs 30 accounts. With fewer, the test runs with as many as you have.

### 4. Run a small test first (1 learner, 2 minutes)

```powershell
npm run smoke:instructor
```

```powershell
npm run smoke:mentor
```

If it ends with `1 passed`, your setup works.

### 5. Open the report

The last line of the output shows where the report is, for example:

```
Report: ...\results\singapore-I1-2026-12-05T19-11-18\report.html
```

Open that `report.html` file in a browser.

---

## Running the real test

The simplest way is to edit two lines at the top of `config.yaml`:

```yaml
environment: singapore   # singapore or tokyo
scenario: I1             # M1, I1, I2, X1 or SMOKE
```

Then run:

```powershell
npm run load
```

A full test takes about **13 minutes** (1 minute to start everyone, 10 minutes of questions,
then time to finish).

### Scenarios

| Scenario | What it does |
|---|---|
| **M1** | 30 learners use the Mentor at the same time |
| **I1** | 30 learners in the same Instructor lecture (course A) |
| **I2** | 30 learners in Instructor lectures, 10 each on courses A, B and C |
| **X1** | Both at once: 5 on Instructor course A, 5 on course B, 20 on Mentor |
| **SMOKE** | 1 Instructor learner and 1 Mentor learner |

### Before an Instructor test: set the course IDs

Open the course in the AIMA site. The address looks like
`.../my-courses/d4734ea0-f3fd-44c9-a1e0-7a758e10cf57`. The last part is the course ID.
Put it in `config.yaml` under the right environment and course letter:

```yaml
courses:
  A:
    courseId: d4734ea0-f3fd-44c9-a1e0-7a758e10cf57
    moduleIndex: 0      # 0 = first "Start session" button on the course page
```

If a scenario needs a course that has no ID, the test stops and tells you which one is missing.

### Compare runs

After you have run several scenarios or both regions:

```powershell
npm run compare
```

This writes `results/comparison.html` with the latest run of every region and scenario in
one table.

---

## Reading the report

All times are in milliseconds (1000 ms = 1 second), counted from the moment the learner
sends the question.

| Name | Meaning |
|---|---|
| **FWRT** | First Word Response Time: when the first word of the answer arrives |
| **FSRT** ★ | First Sentence Response Time: when the first full sentence has arrived. This is the main number. |
| **Overall** | when the whole answer has arrived |
| **(text)** | measured on the answer text the browser receives |
| **heard** | measured on what the avatar says (captions or sound) |
| **median** | half of the answers were faster than this |
| **P95** | 95% of the answers were faster than this |
| **Error rate** | questions with no answer (timeout or error), as a % of questions asked |
| **Timeout** | no full answer within 120 seconds |

The report also shows login and join times, video quality, and a table with one row per
learner. Yellow boxes at the top explain anything unusual found in that run.

Files in each run folder (`results/<region>-<scenario>-<time>/`):

| File | Contents |
|---|---|
| `report.html` | the report to read |
| `questions.csv` | one row per question, with every time (open in Excel) |
| `learners.csv` | one row per learner |
| `summary.json` | the numbers in the report, for other tools |
| `learner-XX-*.json` | all raw data for one learner |

---

## Important rules

- **Wait at least 4 minutes between Instructor runs.** If you start too soon, the lecture can
  get stuck on "Waiting for the lecture to begin...".
- **Use a strong computer.** Each learner is a full browser playing video. 30 learners need
  about 16 CPU cores, 16 GB RAM and 100 Mbps internet. If the computer is at 100% CPU, the
  results show your computer is slow, not the app. You can split the accounts across
  several computers instead.
- **Don't run on the company network for Mentor sound timings.** The company firewall blocks
  the Mentor avatar (`api.anam.ai`).

## Known issues (QA, December 2026)

- The Instructor avatar does not speak answers to typed questions; it only shows them as text.
  So the "heard" Instructor numbers are empty.
- On the company network the Mentor answer arrives all at once, so FWRT, FSRT and Overall are
  the same. It is not yet known if the server or the network causes this.

---

## Extra settings (optional)

Other settings in `config.yaml`:

| Setting | Meaning | Default |
|---|---|---|
| `sessionMinutes` | how long each learner keeps asking questions | 10 |
| `rampUpSeconds` | learners start spread over this many seconds | 60 |
| `firstQuestionAfterSeconds` | wait before the first question | 30 |
| `questionIntervalSeconds` | random wait between questions | 30–120 |
| `answerTimeoutSeconds` | after this, a question counts as a timeout | 120 |
| `leaveMode` | `close` = close the browser; `leave` = click the Leave button | close |
| `headless` | `false` = show the browser windows | true |

Questions are in `questions.csv` (short, medium and long). You can edit them; keep the same
file for every run so the results can be compared.

You can also change a setting for one run without editing files (PowerShell):

```powershell
$env:SCENARIO="X1"; $env:ENV="tokyo"; npm run load
```

Other names: `MAX_STUDENTS`, `SESSION_MINUTES`, `RAMP_UP_SECONDS`, `HEADED=1` (show browsers).
Close the PowerShell window afterwards, or these stay set for the next run.

## Problems?

| Message | What to do |
|---|---|
| `credentials file not found` | Create `credentials.singapore.csv` (step 3) |
| `needs course "C" but ... courseId is empty` | Add that course ID to `config.yaml` |
| `lecture did not start within 120s` | Wait 4 minutes and run again |
| `login failed` | Check the email and password in the credentials file |
| `unknown scenario` / `unknown environment` | Check the spelling in `config.yaml` |
