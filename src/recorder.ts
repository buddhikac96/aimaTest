import fs from 'node:fs';
import path from 'node:path';
import { runDir, runId } from './config';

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
  text: string;
  sentAt: number;
  slideAtSend: number | null;
  entryId: string | null;
  echoMs: number | null;
  firstTokenMs: number | null;
  finalMs: number | null;
  grounding: string | null;
  answerPreview: string | null;
}

export interface Sample {
  t: number;
  slide: number | null;
  watching: number | null;
  stats: any;
}

export class Recorder {
  readonly data = {
    runId,
    index: 0,
    email: '',
    userId: null as string | null,
    status: 'running' as 'running' | 'ok' | 'failed',
    error: null as string | null,
    failedStep: null as string | null,
    startedAt: Date.now(),
    endedAt: null as number | null,
    timings: {
      loginMs: null as number | null,
      courseLoadMs: null as number | null,
      clickToRoomUrlMs: null as number | null,
      clickToWsOpenMs: null as number | null,
      clickToAvatarMs: null as number | null,
      clickToFirstSlideMs: null as number | null,
      inRoomSeconds: null as number | null,
    },
    api: [] as ApiCall[],
    questions: [] as QuestionResult[],
    samples: [] as Sample[],
    wsEvents: [] as { t: number; type: string; detail?: string }[],
    consoleErrors: [] as { t: number; text: string }[],
    pageErrors: [] as { t: number; text: string }[],
    msgCounts: {} as Record<string, number>,
    lecturePauses: 0,
    noLecture: 0,
  };
  step = 'init';

  constructor(index: number, email: string) {
    this.data.index = index;
    this.data.email = email;
  }

  fail(err: unknown) {
    this.data.status = 'failed';
    this.data.failedStep = this.step;
    this.data.error = err instanceof Error ? err.message.split('\n')[0] : String(err);
  }

  save() {
    if (this.data.status === 'running') this.data.status = 'ok';
    this.data.endedAt = Date.now();
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, `student-${String(this.data.index + 1).padStart(2, '0')}.json`);
    fs.writeFileSync(file, JSON.stringify(this.data, null, 2));
    return file;
  }
}
