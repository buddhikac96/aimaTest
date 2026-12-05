import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export type Mode = 'instructor' | 'mentor';

export interface CourseRef {
  courseId: string;
  moduleIndex: number;
}

export interface Environment {
  label: string;
  baseUrl: string;
  apiUrl: string;
  credentialsFile: string;
  courses: Record<string, CourseRef>;
}

interface Group {
  count: number;
  mode: Mode;
  course?: string;
}

interface RawConfig {
  environment: string;
  scenario: string;
  environments: Record<string, Environment>;
  scenarios: Record<string, { description: string; groups: Group[] }>;
  questionsFile: string;
  firstQuestionAfterSeconds: number;
  questionIntervalSeconds: { min: number; max: number };
  answerTimeoutSeconds: number;
  rampUpSeconds: number;
  sessionMinutes: number;
  statsIntervalSeconds: number;
  leaveMode: 'close' | 'leave';
  headless: boolean;
  lectureStartTimeoutSeconds: number;
  avatarTimeoutSeconds: number;
  resultsDir: string;
}

export interface Credential {
  email: string;
  password: string;
}

export interface Question {
  id: string;
  length: string;
  text: string;
}

export interface Assignment {
  index: number;
  cred: Credential;
  mode: Mode;
  courseKey: string | null;
  course: CourseRef | null;
}

const root = path.resolve(__dirname, '..');

function num(envName: string, fallback: number): number {
  const v = process.env[envName];
  return v !== undefined && v !== '' ? Number(v) : fallback;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

if (!process.env.RUN_TS) {
  process.env.RUN_TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
if (!process.env.SHUFFLE_SEED) {
  process.env.SHUFFLE_SEED = String(Math.floor(Math.random() * 2 ** 31));
}

const raw = YAML.parse(fs.readFileSync(path.join(root, 'config.yaml'), 'utf8')) as RawConfig;

export const envName = (process.env.ENV ?? raw.environment).toLowerCase();
export const scenarioName = (process.env.SCENARIO ?? raw.scenario).toUpperCase();

const env = raw.environments[envName];
if (!env) throw new Error(`unknown environment "${envName}" (config.yaml environments: ${Object.keys(raw.environments).join(', ')})`);
const scenario = raw.scenarios[scenarioName];
if (!scenario) throw new Error(`unknown scenario "${scenarioName}" (config.yaml scenarios: ${Object.keys(raw.scenarios).join(', ')})`);

export const environment = env;
export const scenarioDescription = scenario.description;

export const cfg = {
  ...raw,
  rampUpSeconds: num('RAMP_UP_SECONDS', raw.rampUpSeconds),
  sessionMinutes: num('SESSION_MINUTES', raw.sessionMinutes),
  firstQuestionAfterSeconds: num('FIRST_QUESTION_AFTER_SECONDS', raw.firstQuestionAfterSeconds),
  questionIntervalSeconds: {
    min: num('QUESTION_INTERVAL_MIN', raw.questionIntervalSeconds.min),
    max: num('QUESTION_INTERVAL_MAX', raw.questionIntervalSeconds.max),
  },
  answerTimeoutSeconds: num('ANSWER_TIMEOUT_SECONDS', raw.answerTimeoutSeconds),
  headless: process.env.HEADED ? false : raw.headless,
  leaveMode: (process.env.LEAVE_MODE as RawConfig['leaveMode']) ?? raw.leaveMode,
  maxStudents: num('MAX_STUDENTS', Number.POSITIVE_INFINITY),
};

function loadCredentials(file: string): Credential[] {
  const full = path.resolve(root, file);
  if (!fs.existsSync(full)) throw new Error(`credentials file not found: ${file}`);
  return parseCsv(fs.readFileSync(full, 'utf8'))
    .filter((r) => r[0] && r[0].trim().toLowerCase() !== 'email')
    .map((r) => ({ email: r[0].trim(), password: (r[1] ?? '').trim() }))
    .filter((c) => c.email && c.password);
}

function loadQuestions(file: string): Question[] {
  return parseCsv(fs.readFileSync(path.resolve(root, file), 'utf8'))
    .slice(1)
    .map((r) => ({ id: r[0].trim(), length: r[1].trim(), text: r[2].trim() }))
    .filter((q) => q.text);
}

export const questions = loadQuestions(cfg.questionsFile);

function buildAssignments(): Assignment[] {
  const creds = loadCredentials(env.credentialsFile);
  const slots: Omit<Assignment, 'index' | 'cred'>[] = [];
  for (const g of scenario.groups) {
    let course: CourseRef | null = null;
    if (g.mode === 'instructor') {
      const c = g.course ? env.courses[g.course] : undefined;
      if (!c || !c.courseId) {
        throw new Error(`scenario ${scenarioName} needs course "${g.course}" but environments.${envName}.courses.${g.course}.courseId is empty in config.yaml`);
      }
      course = c;
    }
    for (let i = 0; i < g.count; i++) slots.push({ mode: g.mode, courseKey: g.course ?? null, course });
  }
  const total = Math.min(slots.length, creds.length, cfg.maxStudents);
  if (creds.length < slots.length) {
    console.warn(`[config] scenario ${scenarioName} needs ${slots.length} learners but ${env.credentialsFile} has ${creds.length}; running ${total}.`);
  }
  const rnd = mulberry32(Number(process.env.SHUFFLE_SEED));
  const shuffled = creds.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const pickedSlots = total < slots.length ? spread(slots, total) : slots;
  return pickedSlots.map((s, index) => ({ index, cred: shuffled[index], ...s }));
}

function spread<T>(items: T[], n: number): T[] {
  if (n <= 0) return [];
  const byKey = new Map<string, T[]>();
  for (const it of items) {
    const k = JSON.stringify(it);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push(it);
  }
  const queues = [...byKey.values()];
  const out: T[] = [];
  while (out.length < n && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && out.length < n) out.push(q.shift()!);
  }
  return out;
}

export const assignments = buildAssignments();
export const runId = `${envName}-${scenarioName}-${process.env.RUN_TS}`;
export const runDir = path.resolve(root, cfg.resultsDir, runId);
