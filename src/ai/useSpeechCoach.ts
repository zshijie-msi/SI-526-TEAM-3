import { useEffect, useRef, useState } from "react";
import type { SpeechSegment } from "./metrics";
import { startCloudTranscription } from "./cloudTranscription";

interface SpeechAlternative { transcript: string }
interface SpeechResult { isFinal: boolean; 0: SpeechAlternative }
interface SpeechEvent {
  resultIndex: number;
  results: ArrayLike<SpeechResult>;
}
interface SpeechErrorEvent { error: string }
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  onaudiostart: (() => void) | null;
  onaudioend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

function recognitionConstructor(): (new () => Recognition) | undefined {
  if (typeof window === "undefined") return undefined;
  const speechWindow = window as SpeechWindow;
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
}

export function useSpeechCoach({
  active,
  sectionId,
  totalElapsed,
  script,
  live,
}: {
  active: boolean;
  sectionId: number;
  totalElapsed: number;
  script: string;
  live: boolean;
}) {
  const [enabled, setEnabled] = useState(false);
  const [listening, setListening] = useState(false);
  const [browserFallback, setBrowserFallback] = useState(false);
  const cloudConfigured = import.meta.env.VITE_AI_PAID_REVIEW_ENABLED === "true" &&
    Boolean(window.AudioContext && navigator.mediaDevices?.getUserMedia);
  const useCloud = cloudConfigured && !browserFallback;
  const browserLanguage = /\p{Script=Han}/u.test(script) ? "zh-CN" : navigator.language || "en-US";
  const [segments, setSegments] = useState<SpeechSegment[]>([]);
  const [interim, setInterim] = useState<{ text: string; sectionId: number } | null>(null);
  const [error, setError] = useState("");
  const [pendingTranscripts, setPendingTranscripts] = useState(0);
  const [captureSecondsBySection, setCaptureSecondsBySection] = useState<Record<number, number>>({});
  const [restartRevision, setRestartRevision] = useState(0);
  const captureRevision = useRef(0);
  const runRevision = useRef(0);
  const draining = useRef<Promise<void> | null>(null);
  const elapsed = useRef(totalElapsed);
  elapsed.current = totalElapsed;

  const available = cloudConfigured || Boolean(recognitionConstructor());
  const language = segments[segments.length - 1]?.language ?? browserLanguage;
  const reset = () => {
    runRevision.current++;
    setEnabled(false);
    setListening(false);
    setSegments([]);
    setInterim(null);
    setError("");
    setPendingTranscripts(0);
    setBrowserFallback(false);
    setCaptureSecondsBySection({});
  };
  const restartSection = () => {
    captureRevision.current++;
    setRestartRevision(captureRevision.current);
    setSegments((current) => current.filter((segment) => segment.sectionId !== sectionId));
    setCaptureSecondsBySection((current) => ({ ...current, [sectionId]: 0 }));
    setInterim(null);
  };

  useEffect(() => {
    if (!enabled || !active || useCloud) {
      setInterim(null);
      return;
    }
    const Constructor = recognitionConstructor();
    if (!Constructor) {
      setError("For transcription, use Chrome or Edge.");
      setEnabled(false);
      return;
    }

    let disposed = false;
    let restartTimer: number | null = null;
    let stopForError = false;
    let started = false;
    let finishCapture: (() => void) | undefined;
    const captureRun = runRevision.current;
    const sameRun = () => captureRun === runRevision.current;
    const recognition = new Constructor();
    recognition.lang = browserLanguage;
    recognition.continuous = true;
    recognition.interimResults = true;
    let audioStartedAt: number | null = null;
    const endAudioCapture = () => {
      if (audioStartedAt === null) return;
      const seconds = (performance.now() - audioStartedAt) / 1000;
      audioStartedAt = null;
      if (sameRun() && captureRevision.current === restartRevision) {
        setCaptureSecondsBySection((current) => ({
          ...current, [sectionId]: (current[sectionId] ?? 0) + seconds,
        }));
      }
    };
    recognition.onaudiostart = () => {
      if (!disposed && !finishCapture && audioStartedAt === null) {
        audioStartedAt = performance.now();
        setListening(true);
      }
    };
    recognition.onaudioend = () => {
      endAudioCapture();
      if (sameRun()) setListening(false);
    };

    recognition.onresult = (event) => {
      if (disposed || !sameRun() || captureRevision.current !== restartRevision) return;
      const finalParts: SpeechSegment[] = [];
      let interimPart = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const words = result[0]?.transcript?.trim() ?? "";
        if (!words) continue;
        if (result.isFinal) {
          finalParts.push({
            text: words,
            sectionId,
            atSecond: elapsed.current,
            language: browserLanguage,
          });
        } else {
          interimPart = words;
        }
      }
      if (finalParts.length > 0) setSegments((current) => [...current, ...finalParts]);
      setInterim(interimPart ? { text: interimPart, sectionId } : null);
    };

    recognition.onerror = (event) => {
      if (disposed || finishCapture || !sameRun()) return;
      if (event.error === "no-speech" || event.error === "aborted") return;
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        stopForError = true;
        setError("Allow microphone access in your browser.");
        setEnabled(false);
      } else {
        stopForError = true;
        setError("Transcription stopped. Try again.");
        setEnabled(false);
      }
    };

    const start = () => {
      if (disposed || stopForError || !sameRun()) return;
      try {
        recognition.start();
        started = true;
        setError("");
      } catch {
        setError("Transcription unavailable.");
        setEnabled(false);
      }
    };

    recognition.onend = () => {
      endAudioCapture();
      setListening(false);
      started = false;
      if (finishCapture) {
        finishCapture();
        return;
      }
      setInterim(null);
      if (!disposed && !stopForError) restartTimer = window.setTimeout(start, 700);
    };

    if (draining.current) {
      void draining.current.then(start);
    } else {
      start();
    }
    const detach = () => {
      disposed = true;
      recognition.onend = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onaudiostart = null;
      recognition.onaudioend = null;
    };
    return () => {
      endAudioCapture();
      setListening(false);
      if (restartTimer !== null) window.clearTimeout(restartTimer);
      if (!started) {
        detach();
        return;
      }

      // Await the final result for this section before opening another recognizer.
      // The timer stays responsive even if the browser never reports an end event.
      if (sameRun()) {
        setPendingTranscripts((count) => count + 1);
        setInterim(null);
      }
      let resolveDrain: () => void = () => {};
      draining.current = new Promise<void>((resolve) => { resolveDrain = resolve; });
      const timeout = window.setTimeout(() => finishCapture?.(), 1500);
      finishCapture = () => {
        window.clearTimeout(timeout);
        detach();
        draining.current = null;
        if (sameRun()) setPendingTranscripts((count) => Math.max(0, count - 1));
        resolveDrain();
      };
      try { recognition.stop(); } catch { finishCapture(); }
    };
  }, [enabled, active, browserLanguage, useCloud, sectionId, restartRevision]);

  useEffect(() => {
    if (!enabled || !active || !useCloud) return;
    const captureRun = runRevision.current;
    const sameRun = () => captureRun === runRevision.current;
    let audioStartedAt: number | null = null;
    let failed = false;

    const capture = startCloudTranscription({
      clipSeconds: live ? 4 : 5,
      onReady: () => {
        audioStartedAt = performance.now();
        setListening(true);
        setError("");
      },
      getElapsed: () => elapsed.current,
      onTranscript: (text, atSecond) => {
        if (!sameRun() || captureRevision.current !== restartRevision) return;
        const locale = /\p{Script=Han}/u.test(text) ? "zh-CN" : "en-US";
        setSegments((current) => [...current, { text, sectionId, atSecond, language: locale }]
          .sort((a, b) => a.atSecond - b.atSecond));
      },
      onError: (permissionDenied) => {
        failed = true;
        if (!sameRun()) return;
        if (!permissionDenied && recognitionConstructor()) {
          setBrowserFallback(true);
        } else {
          setError(permissionDenied ? "Allow microphone access in your browser." : "Transcription unavailable.");
          setEnabled(false);
        }
      },
    });
    return () => {
      setListening(false);
      const keepLastWords = !live && !failed && sameRun() && captureRevision.current === restartRevision;
      if (audioStartedAt !== null && keepLastWords) {
        const seconds = (performance.now() - audioStartedAt) / 1000;
        setCaptureSecondsBySection((current) => ({
          ...current, [sectionId]: (current[sectionId] ?? 0) + seconds,
        }));
        setPendingTranscripts((count) => count + 1);
        void capture.stop(true).finally(() => {
          if (sameRun()) setPendingTranscripts((count) => Math.max(0, count - 1));
        });
      } else {
        void capture.stop(false);
      }
    };
  }, [enabled, active, useCloud, sectionId, restartRevision, live]);

  return {
    available,
    enabled,
    listening: active && enabled && listening,
    setEnabled: (next: boolean) => {
      if (next) {
        setError("");
        setBrowserFallback(false);
      }
      setEnabled(next);
    },
    language,
    error,
    segments,
    transcriptPending: pendingTranscripts > 0,
    captureSecondsBySection,
    restartSection,
    interim: interim?.sectionId === sectionId ? interim.text : "",
    reset,
    transcript: segments.map((segment) => segment.text).join(" "),
  };
}
