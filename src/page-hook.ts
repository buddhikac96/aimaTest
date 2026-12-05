export function pageHook(): void {
  const w = window as any;
  if (w.__aima) return;

  const SENTENCE_END = /[.!?]["')\]]?\s/;
  const state = {
    pcs: [] as RTCPeerConnection[],
    events: [] as { t: number; m: any }[],
    msgCounts: {} as Record<string, number>,
    answers: new Map<string, { sentence: boolean }>(),
    captions: [] as { t: number; text: string }[],
    lastCaption: '',
  };
  w.__aima = state;
  const push = (m: any) => state.events.push({ t: Date.now(), m });

  const dec = new TextDecoder();
  const parse = (s: string): any => {
    const start = s.indexOf('{"type"');
    if (start < 0) return null;
    let end = s.lastIndexOf('}');
    while (end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {
        end = s.lastIndexOf('}', end - 1);
      }
    }
    return null;
  };

  const onAgentMessage = (m: any) => {
    state.msgCounts[m.type] = (state.msgCounts[m.type] ?? 0) + 1;
    if (m.type === 'slide-state') {
      const { slideImage, ...rest } = m;
      push(rest);
      return;
    }
    if (m.type === 'transcript-history') return;
    if (m.type === 'transcript-entry' && m.entry?.role === 'assistant') {
      const text = String(m.entry?.text ?? '');
      let a = state.answers.get(m.entryId);
      if (!a) {
        a = { sentence: false };
        state.answers.set(m.entryId, a);
        push({ type: 'answer-progress', kind: 'first', entryId: m.entryId, inReplyTo: m.inReplyTo, text: text.slice(0, 200) });
      }
      if (!a.sentence && (SENTENCE_END.test(text) || m.entry?.streaming === false)) {
        a.sentence = true;
        const idx = text.search(SENTENCE_END);
        push({ type: 'answer-progress', kind: 'sentence', entryId: m.entryId, inReplyTo: m.inReplyTo, text: idx >= 0 ? text.slice(0, idx + 1) : text });
      }
      if (m.entry?.streaming === false) {
        push({ type: 'answer-progress', kind: 'final', entryId: m.entryId, inReplyTo: m.inReplyTo, text, grounding: m.entry?.grounding?.label ?? null });
      }
      return;
    }
    push(m);
  };

  const tap = (ch: RTCDataChannel) => {
    ch.addEventListener('message', (e: MessageEvent) => {
      try {
        const data = e.data;
        const bytes =
          data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer) : null;
        if (!bytes) return;
        const m = parse(dec.decode(bytes));
        if (m && m.type) onAgentMessage(m);
      } catch {}
    });
  };

  const OrigPC = w.RTCPeerConnection;
  if (OrigPC) {
    const Wrapped = function (this: any, ...args: any[]) {
      const pc: RTCPeerConnection = new OrigPC(...args);
      state.pcs.push(pc);
      pc.addEventListener('datachannel', (e: RTCDataChannelEvent) => tap(e.channel));
      const create = pc.createDataChannel.bind(pc);
      pc.createDataChannel = (label: string, opts?: RTCDataChannelInit) => {
        const ch = create(label, opts);
        tap(ch);
        return ch;
      };
      return pc;
    } as any;
    Wrapped.prototype = OrigPC.prototype;
    Object.setPrototypeOf(Wrapped, OrigPC);
    w.RTCPeerConnection = Wrapped;
  }

  const trackStream = (query: string, body: ReadableStream<Uint8Array> | null, status: number) => {
    const s = { query, status, firstAt: 0, sentenceAt: 0, sentenceText: '', doneAt: 0, text: '', error: '' };
    push({ type: 'mentor-stream', kind: 'start', query, status });
    if (!body) return;
    const reader = body.getReader();
    const d = new TextDecoder();
    let buf = '';
    const handleData = (json: string) => {
      try {
        const o = JSON.parse(json);
        const piece = typeof o.text === 'string' ? o.text : typeof o.delta === 'string' ? o.delta : '';
        if (!piece) return;
        s.text += piece;
        if (!s.firstAt) {
          s.firstAt = Date.now();
          push({ type: 'mentor-stream', kind: 'first', query, text: s.text.slice(0, 200) });
        }
        if (!s.sentenceAt && SENTENCE_END.test(s.text)) {
          s.sentenceAt = Date.now();
          const idx = s.text.search(SENTENCE_END);
          push({ type: 'mentor-stream', kind: 'sentence', query, text: s.text.slice(0, idx + 1) });
        }
      } catch {}
    };
    const pump = (): Promise<void> =>
      reader.read().then(({ done, value }) => {
        if (value) {
          buf += d.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const evt = (block.match(/^event:\s*(.*)$/m) || [])[1] ?? 'message';
            const data = block
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim())
              .join('\n');
            if (evt === 'delta' || evt === 'message') handleData(data);
            else push({ type: 'mentor-stream', kind: 'event', query, event: evt, data: data.slice(0, 300) });
          }
        }
        if (done) {
          s.doneAt = Date.now();
          if (!s.sentenceAt && s.text) push({ type: 'mentor-stream', kind: 'sentence', query, text: s.text });
          push({ type: 'mentor-stream', kind: 'done', query, text: s.text });
          return;
        }
        return pump();
      });
    pump().catch((err) => push({ type: 'mentor-stream', kind: 'error', query, error: String(err).slice(0, 200) }));
  };

  const origFetch = w.fetch?.bind(w);
  if (origFetch) {
    w.fetch = async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url ?? String(input);
      const isMentor = url.includes('/ai-tutor/mentor-chat/stream');
      let query = '';
      if (isMentor) {
        try {
          query = JSON.parse(init?.body ?? '{}').query ?? '';
        } catch {}
      }
      try {
        const resp = await origFetch(input, init);
        if (isMentor) {
          try {
            trackStream(query, resp.clone().body, resp.status);
          } catch {}
        }
        return resp;
      } catch (err) {
        if (isMentor) push({ type: 'mentor-stream', kind: 'error', query, error: String(err).slice(0, 200) });
        throw err;
      }
    };
  }

  const XO = XMLHttpRequest.prototype.open;
  const XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: any, method: string, url: string, ...rest: any[]) {
    this.__aimaUrl = url;
    return (XO as any).call(this, method, url, ...rest);
  } as any;
  XMLHttpRequest.prototype.send = function (this: any, body?: any) {
    if (String(this.__aimaUrl ?? '').includes('/ai-tutor/mentor-chat/stream')) {
      let query = '';
      try {
        query = JSON.parse(body ?? '{}').query ?? '';
      } catch {}
      const enc = new TextEncoder();
      let seen = 0;
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      const stream = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
      this.addEventListener('readystatechange', () => {
        if (this.readyState === 2) trackStream(query, stream, this.status);
      });
      this.addEventListener('progress', () => {
        const t = String(this.responseText ?? '');
        if (t.length > seen) {
          controller?.enqueue(enc.encode(t.slice(seen)));
          seen = t.length;
        }
      });
      this.addEventListener('loadend', () => {
        const t = String(this.responseText ?? '');
        if (t.length > seen) controller?.enqueue(enc.encode(t.slice(seen)));
        try {
          controller?.close();
        } catch {}
      });
    }
    return XS.call(this, body);
  };

  setInterval(() => {
    if (!location.pathname.includes('/room')) return;
    const main = document.querySelector('main') ?? document.body;
    if (!main) return;
    let caption = '';
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) {
      const t = (n.textContent ?? '').trim();
      if (t.startsWith('…') || t.startsWith('...')) {
        caption = t;
        break;
      }
    }
    if (caption && caption !== state.lastCaption) {
      state.lastCaption = caption;
      state.captions.push({ t: Date.now(), text: caption.slice(-400) });
      if (state.captions.length > 5000) state.captions.splice(0, 1000);
    }
  }, 200);

  w.__aimaDrain = () => {
    const out = state.events;
    state.events = [];
    const caps = state.captions;
    state.captions = [];
    return { events: out, captions: caps, counts: { ...state.msgCounts } };
  };

  w.__aimaStats = async () => {
    const agg = {
      pcs: state.pcs.length,
      pcStates: state.pcs.map((p) => p.connectionState),
      video: { tracks: 0, framesDecoded: 0, framesDropped: 0, freezeCount: 0, totalFreezesDuration: 0, packetsLost: 0, packetsReceived: 0, bytesReceived: 0, jitter: 0, fps: 0 },
      audio: { tracks: 0, packetsLost: 0, packetsReceived: 0, bytesReceived: 0, jitter: 0, concealedSamples: 0, totalSamplesReceived: 0, totalAudioEnergy: 0 },
      rttMs: null as number | null,
    };
    for (const pc of state.pcs) {
      if (pc.connectionState === 'closed') continue;
      let report: RTCStatsReport;
      try {
        report = await pc.getStats();
      } catch {
        continue;
      }
      report.forEach((s: any) => {
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          const v = agg.video;
          v.tracks++;
          v.framesDecoded += s.framesDecoded ?? 0;
          v.framesDropped += s.framesDropped ?? 0;
          v.freezeCount += s.freezeCount ?? 0;
          v.totalFreezesDuration += s.totalFreezesDuration ?? 0;
          v.packetsLost += s.packetsLost ?? 0;
          v.packetsReceived += s.packetsReceived ?? 0;
          v.bytesReceived += s.bytesReceived ?? 0;
          v.jitter = Math.max(v.jitter, s.jitter ?? 0);
          v.fps = Math.max(v.fps, s.framesPerSecond ?? 0);
        } else if (s.type === 'inbound-rtp' && s.kind === 'audio') {
          const a = agg.audio;
          a.tracks++;
          a.packetsLost += s.packetsLost ?? 0;
          a.packetsReceived += s.packetsReceived ?? 0;
          a.bytesReceived += s.bytesReceived ?? 0;
          a.jitter = Math.max(a.jitter, s.jitter ?? 0);
          a.concealedSamples += s.concealedSamples ?? 0;
          a.totalSamplesReceived += s.totalSamplesReceived ?? 0;
          a.totalAudioEnergy += s.totalAudioEnergy ?? 0;
        } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && s.currentRoundTripTime != null) {
          const r = s.currentRoundTripTime * 1000;
          agg.rttMs = agg.rttMs == null ? r : Math.max(agg.rttMs, r);
        }
      });
    }
    return agg;
  };
}
