import { useEffect, useRef, useState } from "react";
import type { ContentFeedback, RehearsalFeedback } from "./history";
import { type SpeechMetrics } from "./metrics";
import type { RehearsalSpeechSection } from "./speechFeedback";
import "./coach.css";

export function MicrophoneControl({
  available, enabled, error, interim, transcript, onToggle,
}: {
  available: boolean;
  enabled: boolean;
  error: string;
  interim: string;
  transcript: string;
  onToggle(enabled: boolean): void;
}) {
  return (
    <section className="rehearsal-microphone" aria-label="Microphone">
      <button type="button" className="rehearsal-microphone-toggle" aria-label="Microphone"
        aria-pressed={enabled} disabled={!available} onClick={() => onToggle(!enabled)}>
        Microphone {enabled ? "on" : "off"}
      </button>
      {error && <p role="alert" className="rehearsal-microphone-error">{error}</p>}
      {enabled && (
        <div className="rehearsal-live-transcript">
          <strong>Live transcript</strong>
          <p>{[transcript, interim].filter(Boolean).join(" ") || "Waiting for speech…"}</p>
        </div>
      )}
    </section>
  );
}

export function FeedbackResults({ feedback }: { feedback: RehearsalFeedback }) {
  if ("suggestions" in feedback) {
    return (
      <ul className="content-feedback">
        {feedback.suggestions.map(({ sectionName, quote, suggestion }, index) => (
          <li key={index}>
            <strong>{sectionName}</strong>
            {quote && <q>{quote}</q>}
            <p>{suggestion}</p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <>
      <p>{feedback.summary.split(/\bnextSteps\s*:/i, 1)[0].trim()}</p>
      <ul>{feedback.nextSteps.map((item, index) => <li key={index}>{item}</li>)}</ul>
    </>
  );
}

export function CoachReport({
  metrics, transcript, script = "", feedback, onFeedback, rehearsal,
}: {
  metrics: SpeechMetrics;
  transcript: string;
  script?: string;
  feedback: RehearsalFeedback | undefined;
  onFeedback(feedback: RehearsalFeedback | undefined): void;
  rehearsal?: {
    sections: RehearsalSpeechSection[];
    speechSuggestions: ContentFeedback["suggestions"];
    transcriptPending: boolean;
    onTranscriptChange(id: number, transcript: string): void;
  };
}) {
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const remoteVisible = import.meta.env.VITE_AI_PAID_REVIEW_ENABLED === "true";
  const hasTranscript = rehearsal?.sections.some(({ transcript }) => /[\p{L}\p{N}]/u.test(transcript));
  const hasReviewInput = rehearsal
    ? hasTranscript && !rehearsal.transcriptPending
    : metrics.sections.some((section) => section.actual > 0);
  const canRequestReview = hasReviewInput && !remoteLoading;

  const requestRemoteReview = async () => {
    if (!canRequestReview || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRemoteLoading(true);
    setRemoteError("");
    try {
      const response = await fetch("/api/ai-feedback", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(rehearsal ? {
          mode: "content",
          script: script.trim(),
          sections: rehearsal.sections.filter(({ transcript }) => transcript.trim()).slice(0, 50)
            .map(({ id, name, transcript, actualSeconds, targetSeconds }) => ({
              id, name, actualSeconds, targetSeconds, transcript: transcript.slice(0, 3000),
            })),
        } : {
          transcript: transcript.slice(0, 8000),
          wordsPerMinute: metrics.wpm,
          sections: metrics.sections,
        }),
      });
      const result = await response.json() as Partial<ContentFeedback> & {
        summary?: string; nextSteps?: string[]; error?: string;
      };
      if (rehearsal && response.ok && !result.suggestions?.length) {
        setRemoteError("No additional AI suggestions. Your speech feedback is ready.");
        return;
      }
      if (!response.ok) throw new Error(result.error || "Feedback request failed.");
      if (controller.signal.aborted) return;
      if (rehearsal && result.suggestions?.length) {
        onFeedback({ suggestions: result.suggestions });
      } else if (!rehearsal && result.summary) {
        onFeedback({ summary: result.summary, nextSteps: result.nextSteps || [] });
      } else {
        throw new Error("No usable feedback was returned.");
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setRemoteError(rehearsal
          ? "AI suggestions are unavailable. Your speech feedback is ready."
          : cause instanceof Error ? cause.message : "Feedback is unavailable.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setRemoteLoading(false);
      }
    }
  };

  if (metrics.words === 0 && !remoteVisible && !rehearsal) return null;
  return (
    <section className="speech-coach-report" aria-label="Speech feedback">
      {(remoteVisible || rehearsal) && (
        <div className="speech-coach-remote">
          <h2>{rehearsal ? "Rehearsal feedback" : "AI rehearsal feedback"}</h2>
          {rehearsal && (
            <>
              {!rehearsal.transcriptPending && rehearsal.speechSuggestions.length > 0 && (
                <FeedbackResults feedback={{ suggestions: rehearsal.speechSuggestions }} />
              )}
              <details className="rehearsal-transcript">
                <summary>{hasTranscript ? "Review transcript" : "Add transcript"}</summary>
                {rehearsal.sections.map(({ id, name, transcript }) => (
                  <label key={id}>
                    {name}
                    <textarea rows={3} maxLength={3000} value={transcript} disabled={rehearsal.transcriptPending}
                      onChange={(event) => {
                        request.current?.abort();
                        request.current = null;
                        setRemoteLoading(false);
                        setRemoteError("");
                        onFeedback(undefined);
                        rehearsal.onTranscriptChange(id, event.target.value);
                      }} />
                  </label>
                ))}
              </details>
              {rehearsal.transcriptPending
                ? <p role="status">Finishing transcript…</p>
                : !hasTranscript && <p>No speech captured. Enable the microphone next time or add what you said.</p>}
            </>
          )}
          {remoteVisible && <>
            <button type="button" onClick={() => { void requestRemoteReview(); }}
              disabled={!canRequestReview}>
              {remoteLoading ? "Generating..." : "Generate AI feedback"}
            </button>
          </>}
          {remoteError && <p role="alert">{remoteError}</p>}
          {feedback && (
            <div className="speech-coach-remote-results">
              {rehearsal && <h3>AI feedback</h3>}
              <FeedbackResults feedback={feedback} />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
