export function pageHook(): void {
  const w = window as any;
  if (w.__aima) return;
  const state = {
    pcs: [] as RTCPeerConnection[],
    msgs: [] as { t: number; m: any }[],
    msgCounts: {} as Record<string, number>,
  };
  w.__aima = state;

  const seenStreaming = new Set<string>();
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

  const tap = (ch: RTCDataChannel) => {
    ch.addEventListener('message', (e: MessageEvent) => {
      try {
        const data = e.data;
        const bytes =
          data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer) : null;
        if (!bytes) return;
        const m = parse(dec.decode(bytes));
        if (!m || !m.type) return;
        state.msgCounts[m.type] = (state.msgCounts[m.type] ?? 0) + 1;
        if (m.type === 'slide-state') {
          const { slideImage, ...rest } = m;
          state.msgs.push({ t: Date.now(), m: rest });
        } else if (m.type === 'transcript-entry') {
          if (m.entry?.role === 'assistant' && m.entry?.streaming) {
            if (seenStreaming.has(m.entryId)) return;
            seenStreaming.add(m.entryId);
          }
          state.msgs.push({ t: Date.now(), m });
        } else if (m.type !== 'transcript-history') {
          state.msgs.push({ t: Date.now(), m });
        }
      } catch {}
    });
  };

  const Orig = w.RTCPeerConnection;
  const Wrapped = function (this: any, ...args: any[]) {
    const pc: RTCPeerConnection = new Orig(...args);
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
  Wrapped.prototype = Orig.prototype;
  Object.setPrototypeOf(Wrapped, Orig);
  w.RTCPeerConnection = Wrapped;

  w.__aimaDrain = () => {
    const out = state.msgs;
    state.msgs = [];
    return { msgs: out, counts: { ...state.msgCounts } };
  };

  w.__aimaStats = async () => {
    const agg = {
      pcs: state.pcs.length,
      pcStates: state.pcs.map((p) => p.connectionState),
      video: { tracks: 0, framesDecoded: 0, framesDropped: 0, freezeCount: 0, totalFreezesDuration: 0, packetsLost: 0, packetsReceived: 0, bytesReceived: 0, jitter: 0, fps: 0 },
      audio: { tracks: 0, packetsLost: 0, packetsReceived: 0, bytesReceived: 0, jitter: 0, concealedSamples: 0, totalSamplesReceived: 0 },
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
        } else if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded' && s.currentRoundTripTime != null) {
          const r = s.currentRoundTripTime * 1000;
          agg.rttMs = agg.rttMs == null ? r : Math.max(agg.rttMs, r);
        }
      });
    }
    return agg;
  };
}
