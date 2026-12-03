import { useEffect, useRef, useState } from "react";
import type { SpeechSegment } from "./metrics";
import type { liveRehearsalContext } from "./historyInsights";

const checkInterval = 8_000;

function newWords(transcript: string, lastTranscript: string) {
  if (!lastTranscript) return transcript;
  // Interim results can be corrected as they become final. Compare words so
  // punctuation corrections alone do not trigger another coaching request.
  const tokens = /\p{Script=Han}|[\p{L}\p{N}]+/gu;
  const words = [...transcript.matchAll(tokens)];
  const previous = lastTranscript.toLowerCase().match(tokens) ?? [];
  let shared = 0;
  while (shared < previous.length && words[shared]?.[0].toLowerCase() === previous[shared]) ++shared;
  if (shared === words.length) return "";
  return transcript.slice(words[shared]?.index ?? 0);
}

function hasSpeech(text: string) {
  return (text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 6 ||
    (text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) >= 3;
}

export function useLiveFeedback({
  running, screen, segments, interim, language, sectionId, sectionName,
  sectionElapsed, target, script, rehearsalContext,
}: {
  running: boolean;
  screen: string;
  segments: SpeechSegment[];
  interim: string;
  language: string;
  sectionId: number;
  sectionName: string;
  sectionElapsed: number;
  target: number;
  script: string;
  rehearsalContext?: ReturnType<typeof liveRehearsalContext>;
}) {
  const configured = import.meta.env.VITE_AI_LIVE_FEEDBACK_ENABLED === "true" ||
    import.meta.env.VITE_AI_LIVE_MOCK === "true";
  const [enabled, setEnabled] = useState(false);
  const [cue, setCue] = useState<{ text: string; sectionId: number } | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const latest = useRef({ segments, interim, language, sectionName, sectionElapsed, target, script, rehearsalContext });
  latest.current = { segments, interim, language, sectionName, sectionElapsed, target, script, rehearsalContext };

  const lastChecks = useRef(new Map<number, { transcript: string; cue: string }>());
  const lastRequestAt = useRef(0);

  const restartSection = () => {
    setCue(null);
    setError("");
    lastChecks.current.delete(sectionId);
    setRevision((current) => current + 1);
  };

  const reset = () => {
    setEnabled(false);
    setCue(null);
    setError("");
    lastChecks.current.clear();
    lastRequestAt.current = 0;
  };

  useEffect(() => {
    if (!configured || !enabled || !running || screen !== "present") return;
    const controller = new AbortController();
    let pending = false;

    const tick = async () => {
      if (pending || controller.signal.aborted) return;
      const now = Date.now();
      if (now - lastRequestAt.current < checkInterval) return;

      const input = latest.current;
      const speech = input.segments.filter((part) => part.sectionId === sectionId).map((part) => part.text);
      const transcript = [...speech, input.interim].filter(Boolean).join(" ").trim();
      const last = lastChecks.current.get(sectionId);
      const delta = newWords(transcript, last?.transcript ?? "");
      if (!hasSpeech(delta)) return;

      const check = { transcript, cue: last?.cue ?? "" };
      lastChecks.current.set(sectionId, check);
      lastRequestAt.current = now;
      pending = true;
      try {
        const response = await fetch("/api/live-coach", {
          method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript: transcript.slice(-1800),
            latestSpeech: delta.slice(-650),
            previousCue: check.cue,
            language: input.language,
            script: input.script.trim().slice(0, 12_000),
            section: input.sectionName.slice(0, 100),
            sectionElapsed: input.sectionElapsed,
            target: input.target,
            rehearsal: input.rehearsalContext,
          }),
        });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          if (response.status === 429) {
            lastChecks.current.set(sectionId, last ?? { transcript: "", cue: "" });
            const retryAfter = Number(response.headers.get("Retry-After"));
            lastRequestAt.current = now + Math.max(0, (Number.isFinite(retryAfter) ? retryAfter * 1000 : 0) - checkInterval);
          } else {
            setError("AI cues unavailable");
          }
          return;
        }
        const body = await response.json() as { cue?: string; confidence?: string };
        if (controller.signal.aborted) return;
        const text = typeof body.cue === "string" ? body.cue.trim() : "";
        if (text && text.length <= 58 && body.confidence !== "low" && text !== check.cue) {
          check.cue = text;
          setCue({ sectionId, text });
        }
        setError("");
      } catch {
        if (!controller.signal.aborted) setError("AI cues unavailable");
      } finally {
        pending = false;
      }
    };

    const timer = window.setInterval(() => { void tick(); }, 500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [configured, enabled, running, screen, sectionId, revision]);

  useEffect(() => {
    if (!cue) return;
    const timeout = window.setTimeout(() => setCue(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [cue]);

  return {
    configured, enabled, error, reset, restartSection,
    setEnabled: (next: boolean) => {
      setEnabled(next);
      setError("");
      if (!next) setCue(null);
    },
    cue: enabled && running && cue?.sectionId === sectionId ? cue.text : null,
  };
}
