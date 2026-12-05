import fs from 'node:fs';
import path from 'node:path';
import { envName, environment, runDir, runId, scenarioName, type Assignment } from './config';

export interface ApiCall {
  name: string;
  method: string;
  url: string;
  status: number | null;
  ms: number | null;
  t: number;
  failed?: string;
}

export interface QuestionResult {
  id: string;
  length: string;
  text: string;
  sentAt: number;
  slideAtSend: number | null;
  entryId: string | null;
  status: 'pending' | 'answered' | 'timeout' | 'error';
  error: string | null;
  echoMs: number | null;
  fwrtMs: number | null;
  fsrtMs: number | null;
  overallMs: number | null;
  spokenFwrtMs: number | null;
  spokenFsrtMs: number | null;
  spokenOverallMs: number | null;
  appSpeakingMs: number | null;
  appFillerMs: number | null;
  firstSentence: string | null;
  answerChars: number | null;
  grounding: string | null;
}

export interface Sample {
  t: number;
  slide: number | null;
  watching: number | null;
  stats: any;
}

export class Recorder {
  readonly data;
  step = 'init';

  constructor(a: Assignment) {
    this.data = {
      runId,
      environment: envName,
      region: environment.label,
      scenario: scenarioName,
      index: a.index,
      email: a.cred.email,
      mode: a.mode,
      course: a.courseKey,
      courseId: a.course?.courseId ?? null,
      userId: null as string | null,
      status: 'running' as 'running' | 'ok' | 'failed',
      error: null as string | null,
      failedStep: null as string | null,
      startedAt: Date.now(),
      endedAt: null as number | null,
      timings: {
        loginMs: null as number | null,
        pageLoadMs: null as number | null,
        clickToRoomUrlMs: null as number | null,
        clickToWsOpenMs: null as number | null,
        clickToAvatarMs: null as number | null,
        clickToFirstSlideMs: null as number | null,
        mentorReadyMs: null as number | null,
        activeSeconds: null as number | null,
      },
      api: [] as ApiCall[],
      questions: [] as QuestionResult[],
      samples: [] as Sample[],
      wsEvents: [] as { t: number; type: string; detail?: string }[],
      consoleErrors: [] as { t: number; text: string }[],
      pageErrors: [] as { t: number; text: string }[],
      notes: [] as string[],
      msgCounts: {} as Record<string, number>,
      anamBlocked: 0,
      lecturePauses: 0,
      noLecture: 0,
    };
  }

  note(text: string) {
    if (!this.data.notes.includes(text)) this.data.notes.push(text);
  }

  fail(err: unknown) {
    this.data.status = 'failed';
    this.data.failedStep = this.step;
    this.data.error = err instanceof Error ? err.message.split('\n')[0] : String(err);
  }

  save() {
    if (this.data.status === 'running') this.data.status = 'ok';
    for (const q of this.data.questions) if (q.status === 'pending') q.status = 'timeout';
    this.data.endedAt = Date.now();
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, `learner-${String(this.data.index + 1).padStart(2, '0')}-${this.data.mode}.json`);
    fs.writeFileSync(file, JSON.stringify(this.data, null, 2));
    return file;
  }
}

export function newQuestion(id: string, length: string, text: string, slideAtSend: number | null): QuestionResult {
  return {
    id,
    length,
    text,
    sentAt: Date.now(),
    slideAtSend,
    entryId: null,
    status: 'pending',
    error: null,
    echoMs: null,
    fwrtMs: null,
    fsrtMs: null,
    overallMs: null,
    spokenFwrtMs: null,
    spokenFsrtMs: null,
    spokenOverallMs: null,
    appSpeakingMs: null,
    appFillerMs: null,
    firstSentence: null,
    answerChars: null,
    grounding: null,
  };
}
