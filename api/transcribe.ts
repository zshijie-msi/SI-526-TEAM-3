import { createGateway } from "@ai-sdk/gateway";
import { checkPilot, gatewayToken, readBody, type CoachRequest, type CoachResponse } from "../server/coach-model.js";

const maxPcmBytes = 16_000 * 2 * 6;
const maxWavBytes = 44 + maxPcmBytes;

function wavFrom(value: unknown): Buffer | undefined {
  if (typeof value !== "string" || value.length > Math.ceil(maxWavBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return;
  const wav = Buffer.from(value, "base64");
  if (wav.length < 44 + 3200 || wav.length > maxWavBytes ||
      wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE" ||
      wav.toString("ascii", 12, 16) !== "fmt " || wav.toString("ascii", 36, 40) !== "data" ||
      wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 16_000 || wav.readUInt32LE(28) !== 32_000 ||
      wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
      wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2 !== 0) return;
  return wav;
}

export default async function handler(req: CoachRequest, res: CoachResponse) {
  const key = process.env.QWEN_ASR_API_KEY;
  const workspace = process.env.QWEN_ASR_WORKSPACE_ID ?? "";
  const qwen = Boolean(key && /^[a-z0-9-]+$/i.test(workspace));
  const token = gatewayToken();
  if (!checkPilot(req, res, process.env.AI_CLOUD_TRANSCRIPTION_ENABLED === "true" &&
    Boolean(qwen || token), "audio")) return;

  const input = readBody(req.body);
  const wav = wavFrom(input?.audio);
  if (!wav) return res.status(400).json({ error: "Invalid audio." });

  try {
    let text: string;
    if (qwen) {
      const result = await fetch(`https://${workspace}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(7500),
        body: JSON.stringify({
          model: "qwen3-asr-flash",
          messages: [{ role: "user", content: [{
            type: "input_audio", input_audio: { data: `data:audio/wav;base64,${wav.toString("base64")}` },
          }] }],
          stream: false,
        }),
      });
      if (!result.ok) throw new Error("Qwen transcription unavailable");
      const body = await result.json();
      if (typeof body.choices?.[0]?.message?.content !== "string") throw new Error("Invalid transcript");
      text = body.choices[0].message.content;
    } else {
      const gateway = createGateway({ apiKey: token });
      const result = await gateway.transcriptionModel(process.env.AI_GATEWAY_TRANSCRIPTION_MODEL ??
        "microsoft/mai-transcribe-2").doGenerate({
        audio: wav, mediaType: "audio/wav", abortSignal: AbortSignal.timeout(7500),
      });
      text = result.text;
    }
    return res.status(200).json({ text: text.trim().slice(0, 1600), source: qwen ? "qwen" : "gateway" });
  } catch {
    return res.status(502).json({ error: "Cloud transcription unavailable." });
  }
}
