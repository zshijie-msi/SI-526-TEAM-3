function encodeWav(frames: ArrayBuffer[]) {
  const length = frames.reduce((total, frame) => total + frame.byteLength, 0);
  const wav = new Uint8Array(44 + length);
  const view = new DataView(wav.buffer);
  const text = new TextEncoder();
  wav.set(text.encode("RIFF"), 0);
  view.setUint32(4, wav.length - 8, true);
  wav.set(text.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set(text.encode("data"), 36);
  view.setUint32(40, length, true);
  let offset = 44;
  for (const frame of frames) {
    wav.set(new Uint8Array(frame), offset);
    offset += frame.byteLength;
  }

  let binary = "";
  for (let start = 0; start < wav.length; start += 8192) {
    binary += String.fromCharCode(...wav.subarray(start, start + 8192));
  }
  return btoa(binary);
}

function containsSound(frames: ArrayBuffer[]) {
  return frames.some((frame) => {
    const samples = new Int16Array(frame);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return energy / samples.length > 80 * 80;
  });
}

export function startCloudTranscription({
  onReady, getElapsed, onTranscript, onError, clipSeconds,
}: {
  clipSeconds: number;
  onReady(): void;
  getElapsed(): number;
  onTranscript(text: string, capturedAt: number): void;
  onError(permissionDenied: boolean): void;
}) {
  const controller = new AbortController();
  let context: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let worklet: AudioWorkletNode | undefined;
  let frames: ArrayBuffer[] = [];
  let tail = Promise.resolve();
  let queued = 0;
  let stopped = false;
  let ready = false;
  let startTimeout: number | undefined;

  const submit = () => {
    const clip = frames;
    frames = [];
    if (clip.length < 3 || !containsSound(clip) || controller.signal.aborted) return;
    if (queued >= 3) {
      onError(false);
      return;
    }
    const capturedAt = getElapsed();
    queued++;
    tail = tail.then(async () => {
      if (controller.signal.aborted) return;
      try {
        const response = await fetch("/api/transcribe", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ audio: encodeWav(clip) }),
        });
        if (!response.ok) throw new Error("Transcription unavailable");
        const result = await response.json() as { text?: unknown };
        if (!controller.signal.aborted && typeof result.text === "string" && result.text.trim()) {
          onTranscript(result.text.trim(), capturedAt);
        }
      } catch {
        if (!stopped && !controller.signal.aborted) onError(false);
      }
    }).finally(() => { queued--; });
  };

  const disposeAudio = () => {
    window.clearTimeout(startTimeout);
    if (worklet) worklet.port.onmessage = null;
    stream?.getTracks().forEach((track) => track.stop());
    if (context && context.state !== "closed") void context.close().catch(() => {});
  };

  const start = async () => {
    try {
      context = new AudioContext();
      void context.resume().catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (stopped) { disposeAudio(); return; }
      await context.audioWorklet.addModule("/pcm16-worklet.js");
      if (stopped) { disposeAudio(); return; }

      const source = context.createMediaStreamSource(stream);
      worklet = new AudioWorkletNode(context, "ticktock-pcm16");
      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (stopped || !(data instanceof ArrayBuffer) || data.byteLength !== 3200) return;
        if (!ready) {
          ready = true;
          window.clearTimeout(startTimeout);
          onReady();
        }
        frames.push(data);
        if (frames.length >= clipSeconds * 10) submit();
      };
      source.connect(worklet).connect(context.destination);
      startTimeout = window.setTimeout(() => { if (!ready && !stopped) onError(false); }, 4000);
    } catch (error) {
      if (!stopped) onError(error instanceof DOMException && error.name === "NotAllowedError");
    }
  };
  void start();

  return {
    stop(keepLastWords: boolean) {
      stopped = true;
      disposeAudio();
      if (keepLastWords) {
        submit();
        const abort = window.setTimeout(() => controller.abort(), 6500);
        return tail.finally(() => window.clearTimeout(abort));
      }
      frames = [];
      controller.abort();
      return tail;
    },
  };
}
