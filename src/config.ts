import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export interface Config {
  baseUrl: string;
  apiUrl: string;
  courseId: string;
  moduleIndex: number;
  credentialsFile: string;
  students: number;
  rampUpSeconds: number;
  sessionMinutes: number;
  statsIntervalSeconds: number;
  questionsPerStudent: number;
  questionStartAfterSeconds: number;
  answerTimeoutSeconds: number;
  questions: string[];
  leaveMode: 'close' | 'leave';
  headless: boolean;
  avatarTimeoutSeconds: number;
  lectureStartTimeoutSeconds: number;
  resultsDir: string;
}

export interface Credential {
  email: string;
  password: string;
}

const root = path.resolve(__dirname, '..');

function num(envName: string, fallback: number): number {
  const v = process.env[envName];
  return v !== undefined && v !== '' ? Number(v) : fallback;
}

function loadConfig(): Config {
  const raw = YAML.parse(fs.readFileSync(path.join(root, 'config.yaml'), 'utf8')) as Config;
  return {
    ...raw,
    students: num('STUDENTS', raw.students),
    rampUpSeconds: num('RAMP_UP_SECONDS', raw.rampUpSeconds),
    sessionMinutes: num('SESSION_MINUTES', raw.sessionMinutes),
    questionsPerStudent: num('QUESTIONS_PER_STUDENT', raw.questionsPerStudent),
    questionStartAfterSeconds: num('QUESTION_START_AFTER_SECONDS', raw.questionStartAfterSeconds),
    moduleIndex: num('MODULE_INDEX', raw.moduleIndex),
    headless: process.env.HEADED ? false : raw.headless,
    leaveMode: (process.env.LEAVE_MODE as Config['leaveMode']) ?? raw.leaveMode,
  };
}

function loadCredentials(file: string): Credential[] {
  const text = fs.readFileSync(path.resolve(root, file), 'utf8');
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.toLowerCase().startsWith('email,'))
    .map((l) => {
      const i = l.indexOf(',');
      return { email: l.slice(0, i).trim(), password: l.slice(i + 1).trim() };
    })
    .filter((c) => c.email && c.password);
}

export const cfg = loadConfig();
const allCredentials = loadCredentials(cfg.credentialsFile);

if (allCredentials.length < cfg.students) {
  console.warn(
    `[config] ${cfg.students} students requested but only ${allCredentials.length} credentials in ${cfg.credentialsFile}; running ${allCredentials.length}.`,
  );
}

export const students = allCredentials.slice(0, cfg.students);
if (!process.env.RUN_ID) {
  process.env.RUN_ID = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
export const runId = process.env.RUN_ID;
export const runDir = path.resolve(root, cfg.resultsDir, runId);
