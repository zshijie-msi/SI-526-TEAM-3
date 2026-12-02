import "./live.css";

export function LiveCueToggle({ enabled, onToggle }: {
  enabled: boolean;
  onToggle(enabled: boolean): void;
}) {
  return (
    <div className="present-ai">
      <button type="button" className="present-ai-toggle" aria-pressed={enabled}
        onClick={() => onToggle(!enabled)}>
        AI Sync Cues
      </button>
    </div>
  );
}
