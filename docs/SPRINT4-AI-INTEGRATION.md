# Sprint 4 AI Coach

## Preview

- In Setup, enter an overall time and open **Suggest sections with AI**. Set a target such as 5:00. Review or edit the suggested sections and durations before applying the plan.
- During Rehearse, turn **Microphone** on to see a live transcript. Select **Setup** to stop the current run and return to editing.
- After Rehearse, select **Generate AI feedback**. AI feedback uses the rehearsal transcript and optional speech script. A run with timing alone gets a short practice tip.
- Use **Save rehearsal to history** to keep timing and generated feedback in this browser. Transcript storage is opt-in. In **Rehearsal history**, open a saved session to see those details.
- In Present, **AI Sync Cues** starts the microphone and checks for new speech as it is transcribed. The model can use the optional script and relevant rehearsal history as context, and shows a short English cue only when it has a specific suggestion grounded in recent speech. Saved transcript excerpts are included if the rehearsal was saved with its transcript.

## Vercel configuration

Set these variables for the `feature/sprint-4` Preview branch.

| Variable | Preview value |
| --- | --- |
| `AI_FEEDBACK_ENABLED` | `true` |
| `VITE_AI_PAID_REVIEW_ENABLED` | `true` |
| `AI_LIVE_FEEDBACK_ENABLED` | `true` |
| `VITE_AI_LIVE_FEEDBACK_ENABLED` | `true` |
| `AI_LIVE_MAX_CALLS_PER_INSTANCE` | `24` requests per minute per function instance |
| `AI_PUBLIC_DEMO_ENABLED` | `true` |
| `AI_CLOUD_TRANSCRIPTION_ENABLED` | `true` |

Redeploy the preview after changing these settings. Vercel's OIDC token authenticates the server to AI Gateway. The default model is `alibaba/qwen3.7-flash`. If using a direct provider, configure a server-only `DASHSCOPE_API_KEY` for Alibaba Model Studio (Singapore) or `DEEPSEEK_API_KEY` for DeepSeek. Direct provider configuration takes precedence. Never use a `VITE_` variable for a credential.

Microphone audio is sent to the server in short clips for transcription. When available, the server uses Qwen3-ASR-Flash with server-side `QWEN_ASR_API_KEY` and `QWEN_ASR_WORKSPACE_ID` configured for an active Singapore Model Studio workspace. Otherwise cloud transcription uses the project's AI Gateway and defaults to `microsoft/mai-transcribe-2`. The browser can use its own speech recognition if cloud transcription fails. The app stores timing and saved text locally, with no raw audio stored by the app.

Set a small project budget in Vercel AI Gateway for a public demo. The server also rate-limits preview requests.

## Checks

Run `npm run build` and `node --experimental-strip-types --test tests/*.test.mjs`. The tests stub model calls. Use a short synthetic presentation to check the live preview after activation.
