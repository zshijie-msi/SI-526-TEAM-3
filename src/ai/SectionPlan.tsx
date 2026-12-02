import { useEffect, useRef, useState } from "react";

type ExistingSection = { name: string; target: number };
export type PlannedSection = { name: string; purpose: string; seconds: number; existingIndex: number | null };
type Preview = { sections: PlannedSection[]; replacesExisting: boolean };

function readTime(value: string) {
  const parts = /^(\d{1,3}):([0-5]\d)$/.exec(value.trim());
  return parts ? Number(parts[1]) * 60 + Number(parts[2]) : 0;
}

export function SectionPlan({
  target, title, sections, script, onScriptChange, onApply, formatTime,
}: {
  target: number;
  title: string;
  sections: ExistingSection[];
  script: string;
  onScriptChange(script: string): void;
  onApply(sections: PlannedSection[]): void;
  formatTime(seconds: number): string;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [draft, setDraft] = useState<Array<{ name: string; time: string }>>([]);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState("");

  useEffect(() => () => pending.current?.abort(), []);

  const parsedDraft = draft.map(({ name, time }) => ({ name: name.trim(), seconds: readTime(time) }));
  const proposedTotal = parsedDraft.reduce((sum, section) => sum + section.seconds, 0);
  const validPlan = parsedDraft.length > 0 && proposedTotal === target &&
    parsedDraft.every(({ name, seconds }) => name && seconds > 0);

  const updateDraft = (index: number, update: Partial<(typeof draft)[number]>) => {
    setDraft((current) => current.map((section, position) => position === index ? { ...section, ...update } : section));
  };

  const generate = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setPreview(null);
    setError("");
    try {
      const response = await fetch("/api/section-plan", {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetSeconds: target, title: title.trim().slice(0, 160), script: script.trim(),
          sections: sections.map(({ name, target }) => ({ name: name.slice(0, 100), seconds: target })),
        }),
      });
      const result = await response.json() as Preview & { error?: string };
      if (!response.ok) throw new Error(result.error || "Couldn't generate a plan.");
      if (!Array.isArray(result.sections) ||
          result.sections.reduce((sum, section) => sum + section.seconds, 0) !== target) {
        throw new Error("The suggested times did not add up. Try again.");
      }
      if (!controller.signal.aborted) {
        setDraft(result.sections.map(({ name, seconds }) => ({ name, time: formatTime(seconds) })));
        setPreview(result);
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Couldn't generate a plan.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  return (
    <details className="speech-coach-remote" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Suggest sections with AI</summary>
      <label htmlFor="section-plan-script">Speech script (optional)</label>
      <textarea id="section-plan-script" className="section-plan-script" rows={4}
        maxLength={12_000} value={script} disabled={loading}
        aria-describedby={script.trim() ? undefined : "section-plan-estimate"}
        onChange={(event) => {
          onScriptChange(event.target.value);
          setPreview(null);
          setError("");
        }} />
      {!script.trim() && <p id="section-plan-estimate">The plan is an estimate without a script.</p>}
      <button type="button" onClick={() => { void generate(); }} disabled={loading}>
        {loading ? "Generating…" : "Generate section plan"}
      </button>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <div className="speech-coach-remote-results" aria-label="AI section plan">
          <h3>Suggested plan · {formatTime(target)}</h3>
          <ol>
            {preview.sections.map((section, index) => (
              <li key={index}>
                <div className="section-plan-row">
                  <input aria-label={`Section ${index + 1} name`} maxLength={100}
                    value={draft[index].name} onChange={(event) => updateDraft(index, { name: event.target.value })} />
                  <input aria-label={`Section ${index + 1} time (m:ss)`} placeholder="m:ss" maxLength={6}
                    value={draft[index].time} onChange={(event) => updateDraft(index, { time: event.target.value })} />
                </div>
                {section.purpose && <p>{section.purpose}</p>}
              </li>
            ))}
          </ol>
          {!validPlan && <p role="status">Total {formatTime(proposedTotal)} / {formatTime(target)}</p>}
          <button type="button" disabled={!validPlan} onClick={() => {
            onApply(preview.sections.map((section, index) => ({ ...section, ...parsedDraft[index] })));
            setPreview(null);
            setOpen(false);
          }}>
            {preview.replacesExisting ? "Replace sections" : "Apply section plan"}
          </button>
          <button type="button" onClick={() => setPreview(null)}>Dismiss</button>
        </div>
      )}
    </details>
  );
}
