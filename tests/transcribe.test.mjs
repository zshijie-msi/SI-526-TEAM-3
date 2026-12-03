import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/transcribe.ts";

function audio() {
  const wav = Buffer.alloc(44 + 3200);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(3200, 40);
  return wav.toString("base64");
}

async function post(value) {
  let status;
  let body;
  const res = {
    setHeader() {},
    status(code) { status = code; return res; },
    json(value) { body = value; },
  };
  await handler({ method: "POST", body: { audio: value } }, res);
  return { status, body };
}

test("the public preview transcribes a bounded WAV without a user code", async (t) => {
  const settings = {
    AI_PUBLIC_DEMO_ENABLED: "true", AI_CLOUD_TRANSCRIPTION_ENABLED: "true",
    QWEN_ASR_WORKSPACE_ID: "example-workspace", QWEN_ASR_API_KEY: "sample-key",
  };
  Object.assign(process.env, settings);
  t.after(() => { for (const key of Object.keys(settings)) delete process.env[key]; });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url, /^https:\/\/example-workspace\.ap-southeast-1\.maas\.aliyuncs\.com\//);
    const input = JSON.parse(options.body);
    assert.equal(input.model, "qwen3-asr-flash");
    assert.equal(input.messages[0].content[0].input_audio.data, `data:audio/wav;base64,${audio()}`);
    return Response.json({ choices: [{ message: { content: "大家好。 Welcome to the talk." } }] });
  });
  assert.equal((await post("not-a-wav")).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  const result = await post(audio());
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { text: "大家好。 Welcome to the talk.", source: "qwen" });
});
