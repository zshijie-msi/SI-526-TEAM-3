import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";

const origin="http://127.0.0.1:5173";
// Start Vite directly instead of spawning npm (which would leave a child
// process with open inherited pipes and hang the CI browser test indefinitely).
const server=spawn(process.execPath,["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port","5173"],{
  stdio:"ignore",env:{...process.env,PORT:"5173",VITE_AI_PAID_REVIEW_ENABLED:"true",VITE_AI_LIVE_FEEDBACK_ENABLED:"true"},
});
let browser;
try{
  let ready=false;
  for(let i=0;i<45;i++){
    try {const r=await fetch(origin);if(r.ok){ready=true;break}}catch{}
    await sleep(500);
  }
  assert.ok(ready,"Vite development server did not start");
  browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
  const context=await browser.newContext({viewport:{width:390,height:844},permissions:["microphone"]});
  await context.addInitScript(()=>{
    let recognitionCount = 0;
    window.originalAudioContext = window.AudioContext;
    window.AudioContext = undefined;
    class MockSpeechRecognition {
      constructor(){
        this.lang = "en-US";
        this.transcript = ++recognitionCount % 2
          ? "Um, we want shorter group meetings. Um, meetings should end with a decision."
          : "We split every assignment into smaller chunks.";
      }
      start(){
        window.startedRehearsalSections = (window.startedRehearsalSections ?? 0) + 1;
        if (window.denyMicrophone) {
          this.denied = true;
          setTimeout(() => this.onerror?.({ error: "not-allowed" }), 30);
          return;
        }
        this.onaudiostart?.();
        if (document.querySelector(".present-screen h1")?.textContent === "Main idea") {
          setTimeout(() => this.onresult?.({ resultIndex: 0, results: [{ isFinal: false,
            0: { transcript: "We break every large assignment into small chunks, one deadline at a time." },
          }] }), 100);
        }
      }
      stop(){
        setTimeout(() => {
          if (!this.denied) this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: this.transcript } }] });
          this.onend?.();
        }, 180);
      }
    }
    window.SpeechRecognition=MockSpeechRecognition;
    window.webkitSpeechRecognition=MockSpeechRecognition;
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  console.log("E2E: Vite ready, Chromium launched");
  const speechScript = "Our group meetings should be shorter. Start each meeting with one decision to make.";
  const errors=[];
  const modelCalls=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",req=>{if(req.url().includes("/api/"))modelCalls.push(req.url())});
  await page.route("**/api/section-plan", async (route) => {
    assert.equal(route.request().headers()["x-ai-demo-code"], undefined);
    const input = route.request().postDataJSON();
    assert.equal(input.targetSeconds, 300);
    assert.ok(input.script === "" || input.script === speechScript);
    await route.fulfill({ json: {
      sections: [
        { name: "Intro", seconds: 60, purpose: "", existingIndex: input.script ? null : 0 },
        { name: "Main idea", seconds: 240, purpose: "Explain the main idea.", existingIndex: null },
      ],
      replacesExisting: Boolean(input.script),
    } });
  });
  let feedbackRequests = 0;
  await page.route("**/api/ai-feedback", async (route) => {
    assert.equal(route.request().headers()["x-ai-demo-code"], undefined);
    const input = route.request().postDataJSON();
    assert.equal(input.mode, "content");
    assert.equal(input.script, speechScript, "The planner's script should reach the rehearsal feedback request");
    assert.deepEqual(input.sections.map(({ name, transcript }) => [name, transcript]), [
      ["Intro", "Um, we want shorter group meetings. Um, meetings should end with a decision."],
      ["Main idea", "We split every assignment into smaller chunks."],
    ]);
    if (++feedbackRequests === 2) {
      await route.fulfill({ status: 502, json: { error: "Model unavailable." } });
      return;
    }
    await route.fulfill({ json: { suggestions: [{
      sectionName: "Intro", quote: "shorter group meetings",
      suggestion: "Name the decision each meeting should end with.",
    }] } });
  });
  await page.goto(origin);
  await page.getByRole("main", { name: "Tick-Tock welcome" }).getByText("Practice your pace.").waitFor();
  console.log("E2E: Welcome loaded");
  await page.getByRole("button",{name:/Individual/i}).first().click();
  console.log("E2E: individual library");
  await page.getByRole("button",{name:/New presentation/i}).click();
  await page.getByRole("textbox", { name: "Presentation title" }).fill("Sprint 4 AI Smoke Test");
  const save = page.locator(".setup-heading").getByRole("button", { name: "Save", exact: true });
  assert.equal(await save.innerText(), "Save");
  assert.equal(await save.evaluate((button) => getComputedStyle(button).whiteSpace), "nowrap");
  await page.getByLabel(/overall.*minutes/i).fill("5");
  await page.getByText("4:00 left to assign", { exact: true }).waitFor();
  await page.getByText("Allocate time with AI", { exact: true }).click();
  const generate = page.getByRole("button", { name: "Generate section times" });
  assert.equal(await page.getByRole("link", { name: "Open Vercel settings" }).count(), 0);
  assert.equal(await page.getByLabel("Private preview access code", { exact: true }).count(), 0);
  assert.equal(await generate.isEnabled(), true);
  assert.equal(await page.locator("#section-plan-estimate").count(), 0);
  await generate.click();
  const plan = page.getByRole("heading", { name: "Section times · 5:00" });
  await plan.waitFor();
  const scriptField = page.getByRole("textbox", { name: "Script (optional)" });
  await scriptField.fill(speechScript);
  await plan.waitFor({ state: "hidden" });
  await generate.click();
  await plan.waitFor();
  const apply = page.getByRole("button", { name: "Replace sections" });
  await page.getByLabel("Section 2 name").fill("Main idea revised");
  await page.getByLabel("Section 2 time (m:ss)", { exact: true }).fill("3:59");
  assert.equal(await apply.isEnabled(), false);
  await page.getByLabel("Section 2 time (m:ss)", { exact: true }).fill("4:00");
  assert.equal(await apply.isEnabled(), true);
  await page.getByLabel("Section 2 name").fill("Main idea");
  await apply.click();
  assert.equal(await page.getByText(/left to assign|over target/).count(), 0);
  assert.doesNotMatch(await page.locator("main").innerText(), /Fully allocated|Sections \(min:sec\)|Save setup/);
  const storedScript = await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem("tick-tock-autosave") ?? "{}")["guest|individual"]?.speechScript);
  assert.equal(await storedScript.jsonValue(), speechScript);
  await page.getByRole("button",{name:/Review/i}).click();
  console.log("E2E: Ready loaded");
  assert.ok((await page.locator(".history-panel").innerText()).includes("No rehearsals yet"));

  assert.equal(await page.getByText("Speaking outline", { exact: true }).count(), 0);
  await page.getByRole("button", { name: "Rehearse", exact: true }).click();
  await page.getByRole("button", { name: "Back to setup" }).click();
  assert.equal(await page.getByRole("textbox", { name: "Presentation title" }).inputValue(), "Sprint 4 AI Smoke Test");
  await page.getByRole("button", { name: "Review" }).click();
  let capturedSpeech = "Cloud transcript test";
  await page.route("**/api/transcribe", async (route) => {
    const input = route.request().postDataJSON();
    assert.equal(Buffer.from(input.audio, "base64").toString("ascii", 0, 4), "RIFF");
    assert.equal(route.request().headers()["x-ai-demo-code"], undefined);
    await route.fulfill({ json: { text: capturedSpeech } });
  });
  await page.evaluate(() => {
    const originalGetUserMedia = navigator.mediaDevices.getUserMedia;
    window.enableCloudAudio = () => {
      window.AudioContext = window.originalAudioContext;
      window.cloudMicStopped = false;
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        const destination = audio.createMediaStreamDestination();
        oscillator.connect(destination);
        oscillator.start();
        const track = destination.stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); void audio.close(); window.cloudMicStopped = true; };
        await audio.resume();
        return destination.stream;
      };
    };
    window.resetCloudAudio = () => {
      window.AudioContext = undefined;
      navigator.mediaDevices.getUserMedia = originalGetUserMedia;
    };
    window.enableCloudAudio();
  });
  await page.getByRole("button", { name: "Rehearse", exact: true }).click();
  await page.getByRole("button", { name: "Microphone", exact: true }).click();
  await page.getByText("Cloud transcript test", { exact: true }).waitFor({ timeout: 15000 });
  const titleBox = await page.getByRole("heading", { name: "Intro", exact: true }).boundingBox();
  const micBox = await page.getByRole("button", { name: "Microphone", exact: true }).boundingBox();
  assert.ok(micBox.y >= titleBox.y + titleBox.height, "The microphone must not cover the section heading");
  await page.getByRole("button", { name: "Back to setup" }).click();
  await page.waitForFunction(() => window.cloudMicStopped);
  await page.evaluate(() => window.resetCloudAudio());
  await page.getByRole("button", { name: "Review" }).click();

  const run=async(i)=>{
    console.log("E2E: rehearsal "+i+" starting");
    await page.getByRole("button",{name:/Rehearse/i}).first().click();
    if (i === 1) {
      await page.getByRole("button", { name: "Microphone", exact: true }).click();
      assert.equal(await page.getByRole("heading", { name: "Intro", exact: true }).isVisible(), true);
      assert.doesNotMatch(await page.locator("main").innerText(), /Presentation remaining|words recognized|WPM|Speech Coach/);
      await page.getByText("Listening…", { exact: true }).waitFor();
    }
    if (i === 2) {
      await page.evaluate(() => { window.denyMicrophone = true; });
      await page.getByRole("button", { name: "Microphone", exact: true }).click();
      await page.getByText("Allow microphone access in your browser.", { exact: true }).waitFor();
      await page.evaluate(() => { window.denyMicrophone = false; });
      await page.waitForTimeout(1100);
      await page.getByRole("button", { name: "Pause", exact: true }).click();
      await page.getByRole("button", { name: "Resume", exact: true }).click();
    }
    await page.getByRole("button",{name:"Next section",exact:true}).click();
    if (i === 1) await page.waitForFunction(() => window.startedRehearsalSections === 2);
    await page.getByRole("button",{name:"Finish",exact:true}).click();
    console.log("E2E: rehearsal "+i+" finished");
    const copy = await page.locator("body").innerText();
    assert.doesNotMatch(copy, /Sends section timing|This is a local-only record|Your saved runs are used|Save setup only stores|Save setup keeps/);
    if (i === 1) {
      const fillerFeedback = page.getByText("This filler appeared 2 times.", { exact: false });
      await fillerFeedback.waitFor();
      assert.equal(feedbackRequests, 0, "Local feedback should not require a model request");
      assert.equal(await page.locator(".rehearsal-transcript").getAttribute("open"), null);
      await page.getByRole("button", { name: "Get AI feedback" }).click();
      await page.getByText("Name the decision each meeting should end with.", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Get AI feedback" }).click();
      await page.getByText("AI feedback unavailable.", { exact: true }).waitFor();
      await fillerFeedback.waitFor();
      await page.getByText("Review transcript", { exact: true }).click();
      const intro = page.getByRole("textbox", { name: "Intro", exact: true });
      assert.equal(await intro.inputValue(), "Um, we want shorter group meetings. Um, meetings should end with a decision.");
      const mainIdea = page.getByRole("textbox", { name: "Main idea", exact: true });
      await mainIdea.waitFor();
      await page.waitForFunction(() => document.querySelectorAll(".rehearsal-transcript textarea")[1]?.value
        === "We split every assignment into smaller chunks.");
      await page.getByText("shorter group meetings", { exact: true }).waitFor();
    } else {
      assert.equal(await page.getByRole("button", { name: "Get AI feedback" }).isEnabled(), false);
      await page.getByText("No speech captured.", { exact: true }).waitFor();
    }
    await page.getByRole("button",{name:/Save rehearsal/i}).click();
    const records=await page.evaluate(()=>JSON.parse(localStorage.getItem("tick-tock-ai-rehearsal-history-v1")||"[]"));
    assert.equal(records.length,i,"Wrong saved rehearsal count");
    assert.ok(records.every(r=>!r.transcriptSaved),"Transcript must be opt-in");
    if (i === 1) {
      assert.deepEqual(records[0].feedback.suggestions, [{
        sectionName: "Intro", suggestion: "This filler appeared 2 times. Try replacing it with a short pause before the next idea.",
      }, {
        sectionName: "Intro", suggestion: "Name the decision each meeting should end with.",
      }]);
      await page.getByRole("button", { name: "View history" }).click();
      const savedSession = page.locator(".history-runs > details > summary").first();
      await savedSession.click();
      await page.locator(".history-saved-feedback").getByText("Name the decision each meeting should end with.").waitFor();
    } else {
      assert.match(records[0].feedback.suggestions[0].suggestion, /Try adding one example/);
      assert.ok(!records[0].feedback.suggestions.some(({ suggestion }) => suggestion.includes("end with")));
    }
    await page.getByRole("button",{name:"Setup",exact:true}).click();
    await page.getByRole("button",{name:/Review/i}).click();
  };
  await run(1);await run(2);
  console.log("E2E: two history saves completed");
  assert.ok((await page.locator(".history-panel").innerText()).includes("2 runs"));
  const checkTimerControls = async () => {
    const setup = page.locator("main > header").getByRole("button", { name: "Back to setup" });
    const actions = page.locator(".run-actions");
    assert.equal(await setup.count(), 1);
    assert.equal(await actions.getByRole("button").count(), 2);
    assert.equal(await actions.getByRole("button", { name: "Restart current section" }).isVisible(), true);
    assert.equal(await actions.getByRole("button", { name: "Pause" }).isVisible(), true);
    return setup;
  };

  const checkExitDialog = async () => {
    const dialog = page.getByRole("dialog", { name: "Exit presentation?" });
    await dialog.waitFor();
    assert.deepEqual(await dialog.getByRole("button").allTextContents(), ["Cancel", "Exit"]);
    const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
    const exit = dialog.getByRole("button", { name: "Exit", exact: true });
    const [left, right] = await Promise.all([cancel.boundingBox(), exit.boundingBox()]);
    assert.ok(left && right && left.x < right.x && left.y === right.y && left.height === right.height);
    assert.equal(await cancel.evaluate((button) => getComputedStyle(button).whiteSpace), "nowrap");
    assert.equal(await exit.evaluate((button) => getComputedStyle(button).whiteSpace), "nowrap");
    return { cancel, exit };
  };

  const liveInputs = [];
  await page.route("**/api/live-coach", async (route) => {
    const input = route.request().postDataJSON();
    liveInputs.push(input);
    assert.equal(route.request().headers()["x-ai-demo-code"], undefined);
    assert.equal(input.script, speechScript);
    await route.fulfill({ json: {
      cue: input.latestSpeech.includes("twenty minutes") ? "Explain the late bus wait" :
        input.latestSpeech.includes("arrived together") ? "Define bus bunching" : "Explain the five-minute gaps",
      confidence: "high",
    } });
  });
  await page.getByRole("button", { name: "Present", exact: true }).click();
  assert.doesNotMatch(await page.locator("main").innerText(), /Quiet view|Display settings|Screen color|Speaking outline/);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const individualSetup = await checkTimerControls();
  await individualSetup.click();
  await (await checkExitDialog()).cancel.click();
  const toggle = page.getByRole("button", { name: "AI Sync Cues" });
  const cue = page.locator(".present-cue");
  const timer = page.getByRole("timer", { name: "Section remaining" });
  await timer.waitFor();
  assert.match(await timer.innerText(), /^(1:00|0:5[0-9])$/);
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert.equal(await cue.innerText(), "");
  await page.waitForTimeout(1200);
  assert.equal(liveInputs.length, 0);
  capturedSpeech = "Students wait twenty minutes for the bus after class.";
  await page.evaluate(() => window.enableCloudAudio());
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await page.getByText("Listening…", { exact: true }).waitFor();
  assert.equal(liveInputs.length, 0, "A script alone must not trigger a live cue");
  await page.getByText("Explain the late bus wait", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(liveInputs[0].section, "Intro");
  assert.equal(liveInputs[0].latestSpeech, capturedSpeech);
  assert.equal(liveInputs[0].rehearsal.attempts.length, 2);
  assert.ok(liveInputs[0].rehearsal.suggestions.includes("Name the decision each meeting should end with."));
  assert.ok(liveInputs[0].rehearsal.attempts.every((attempt) => attempt.transcript === undefined));

  capturedSpeech = "We measured how often the buses arrived together.";
  await page.getByText("Define bus bunching", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(liveInputs[1].section, "Intro");
  assert.ok(liveInputs[1].transcript.includes("twenty minutes"));
  assert.ok(liveInputs[1].latestSpeech.startsWith(capturedSpeech));
  assert.equal(liveInputs[1].previousCue, "Explain the late bus wait");

  await page.getByRole("button", { name: "Next section", exact: true }).click();
  capturedSpeech = "We then spaced arrivals five minutes apart.";
  await page.getByText("Explain the five-minute gaps", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(liveInputs[2].section, "Main idea");
  assert.match(liveInputs[2].transcript, /^We then spaced arrivals/);
  assert.doesNotMatch(liveInputs[2].transcript, /twenty minutes/);
  await toggle.click();
  assert.equal(await cue.innerText(), "");
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  const extra=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  assert.ok(extra<=1,"Horizontal overflow: "+extra);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const paused = await timer.innerText();
  await page.waitForTimeout(1100);
  assert.equal(await timer.innerText(), paused);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("button", { name: "Finish presentation", exact: true }).click();
  await page.getByRole("heading", { name: "Presentation complete", exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(origin);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "language", { configurable: true, value: "zh-CN" });
  });
  await page.getByRole("button", { name: /^Group/i }).first().click();
  await page.getByRole("button", { name: "New presentation" }).click();
  await page.getByRole("textbox", { name: "Presentation title" }).fill("Group rehearsal");
  const continueToReady = () => page.getByRole("button", { name: "Review" }).click();
  await continueToReady();
  await page.getByRole("button", { name: "Rehearse", exact: true }).click();
  const groupRehearseSetup = await checkTimerControls();
  await groupRehearseSetup.click();
  await page.getByRole("heading", { name: "Group setup" }).waitFor();
  assert.equal(await save.innerText(), "Save");
  await continueToReady();

  await page.getByRole("button", { name: "Present", exact: true }).click();
  await page.clock.install();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  const groupPresentSetup = await checkTimerControls();
  await page.getByRole("button", { name: "AI Sync Cues" }).click();
  await page.clock.fastForward(59_000);
  await page.getByText("Listening…", { exact: true }).waitFor();
  assert.equal(await page.getByText("Wrap up", { exact: true }).count(), 0);
  assert.equal(liveInputs.length, 3, "Silence near the time target should not trigger advice");
  await groupPresentSetup.click();
  await (await checkExitDialog()).exit.click();
  await page.getByRole("heading", { name: "Group setup" }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Presentation title" }).inputValue(), "Group rehearsal");
  assert.deepEqual(errors,[],"React/browser page errors");
  assert.deepEqual(modelCalls.map(url => new URL(url).pathname).filter(path => path !== "/api/transcribe"),
    ["/api/section-plan", "/api/section-plan", "/api/ai-feedback", "/api/ai-feedback",
      "/api/live-coach", "/api/live-coach", "/api/live-coach"]);
  console.log("SPRINT4 BROWSER SMOKE PASSED: script planning, saved rehearsals, and opt-in Present cues");

}catch(err){
  console.error("E2E FAILURE:",err);
  throw err;
}finally{
  await browser?.close();
  server.kill("SIGTERM");
}
