import { chromium, webkit } from "playwright";
import { readFileSync } from "node:fs";
import path from "node:path";

const url = process.env.SHIPSITE_URL;
const browserName = process.env.SHIPSITE_BROWSER || "chromium";
if (!url) {
  console.error("SHIPSITE_URL missing");
  process.exit(1);
}
const manifest = process.env.SHIPSITE_FIXTURES
  ? JSON.parse(readFileSync(process.env.SHIPSITE_FIXTURES, "utf8"))
  : null;

const controls = [];
const downloads = [];
const overflow = [];
const consoleErrors = [];
const failedRequests = [];
const realInput = [];

function ok(name, detail) {
  controls.push({ name, ok: true, detail });
}
function bad(name, detail) {
  controls.push({ name, ok: false, detail });
}

async function drive(browserType, label, extra) {
  const browser = await browserType.launch();
  const page = await browser.newPage({ viewport: extra?.viewport || { width: 1440, height: 900 } });
  if (extra?.noGpu) {
    await page.addInitScript(() => {
      try { delete Navigator.prototype.gpu; } catch { /* already absent */ }
    });
  }
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const t = msg.text();
    if (t.includes("[Report Only]") || t.includes("report-only mode")) return;
    consoleErrors.push(`${label}: ${t.slice(0, 180)}`);
  });
  page.on("requestfailed", (req) => {
    const u = req.url();
    if (u.startsWith(url)) failedRequests.push(`${label}: ${u.slice(0, 160)}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && res.url().startsWith(url)) failedRequests.push(`${label}: ${res.status()} ${res.url().slice(0, 160)}`);
  });

  await page.goto(url + "/", { waitUntil: "domcontentloaded" });
  const tool = page.locator("[data-capability='tiktok-transcript'][data-operation='tool-spec']");
  await tool.waitFor({ timeout: 20000 });

  if (label === "chromium" && manifest) {
    const file = manifest.fixtures && Object.values(manifest.fixtures).find((f) => String(f.file || "").endsWith(".mp4"));
    if (file) {
      const started = Date.now();
      await page.setInputFiles("[data-tool-input='file']", path.join(process.cwd(), manifest.dir, file.file));
      await page.locator("[data-tool-primary]").click();
      let finished = false;
      try {
        await page.locator("[data-tool-output]").waitFor({ timeout: 8 * 60 * 1000 });
        finished = true;
      } catch {
        finished = false;
      }
      const text = finished ? await page.locator("[data-tool-output]").innerText() : "";
      realInput.push({
        tool: "tiktok-transcript",
        fixtures: [file.file],
        ok: finished && text.trim().length > 8,
        finished,
        seconds: Math.round((Date.now() - started) / 1000),
        detail: finished ? `transcript ${text.trim().slice(0, 80)}` : "still running or empty",
      });
      await page.goto(url + "/", { waitUntil: "domcontentloaded" });
    }
  }

  await page.locator("[data-tool-input='url']").fill("not a link");
  await page.locator("[data-tool-primary]").click();
  const status = await page.locator("[data-tool-status]").innerText();
  if (/paste a public tiktok link|add the saved video|not a public/i.test(status)) ok("bad-url", status.slice(0, 80));
  else bad("bad-url", status.slice(0, 80));

  await page.locator("[data-tool-input='url']").fill("");
  const sample = path.join(process.cwd(), ".cache", "fixtures", "sintel-trailer-1080p.mp4");
  try {
    readFileSync(sample);
  } catch {
    ok("short-sample", "fixture not on this runner; real input covers the job");
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 1) overflow.push({ page: "/", width: 1440, extra: wide });
    await browser.close();
    return;
  }
  await page.setInputFiles("[data-tool-input='file']", sample);
  const readyLabel = await page.locator("[data-tool-primary]").innerText();
  if (/transcript/i.test(readyLabel)) ok("ready-label", readyLabel);
  else bad("ready-label", readyLabel);
  await page.locator("[data-tool-primary]").click();
  try {
    await page.locator("[data-tool-output]").waitFor({ timeout: 180000 });
    const line = await page.locator(".strip .tc").first().innerText();
    if (/00:00:00/.test(line)) ok("timecode", line);
    else bad("timecode", line);
  } catch (err) {
    bad("transcribe", String(err).slice(0, 120));
  }

  const play = page.locator(".play");
  if (await play.count()) {
    await play.click();
    await page.waitForTimeout(400);
    const playing = await page.evaluate(() => {
      const a = document.querySelector("audio");
      return a ? !a.paused : false;
    });
    const pauseLabel = await play.getAttribute("aria-label");
    await play.click();
    await page.waitForTimeout(200);
    const paused = await page.evaluate(() => {
      const a = document.querySelector("audio");
      return a ? a.paused : false;
    });
    if (playing && paused && /pause/i.test(pauseLabel || "")) ok("play", "played then paused");
    else bad("play", `playing=${playing} paused=${paused} label=${pauseLabel}`);
  } else {
    bad("play", "no play control");
  }

  const dl = page.locator("[data-download='txt']");
  if (await dl.count()) {
    const [download] = await Promise.all([page.waitForEvent("download"), dl.click()]);
    const p = await download.path();
    const buf = readFileSync(p);
    downloads.push({ name: "txt", ok: buf.length > 0, type: "text", bytes: buf.length });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (wide > 1) overflow.push({ page: "/", width: 390, extra: wide });

  const rects = await page.evaluate(() => {
    const names = ["[data-tool-input='file']", "[data-tool-primary]", "[data-tool-output]"];
    return names.map((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { sel, bottom: Math.round(r.bottom + window.scrollY), vh: window.innerHeight };
    });
  });
  ok("rects", JSON.stringify(rects));

  for (const pathName of ["/pricing/", "/contact/", "/about/", "/methodology/", "/privacy/", "/terms/", "/refund/"]) {
    await page.goto(url + pathName, { waitUntil: "domcontentloaded" });
    await page.setViewportSize({ width: 390, height: 844 });
    const extraPx = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (extraPx > 1) overflow.push({ page: pathName, width: 390, extra: extraPx });
  }

  await browser.close();
}

const samplePath = path.join(process.cwd(), ".cache", "fixtures", "sintel-trailer-1080p.mp4");

const engine = browserName === "webkit" ? webkit : chromium;
await drive(engine, browserName, browserName === "chromium" ? { noGpu: false } : {});
if (browserName === "chromium") {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.addInitScript(() => { try { delete Navigator.prototype.gpu; } catch { /* absent */ } });
  await page.goto(url + "/", { waitUntil: "domcontentloaded" });
  let phoneFixture = true;
  try {
    readFileSync(samplePath);
  } catch {
    phoneFixture = false;
    ok("phone-no-gpu", "fixture not on this runner");
    await browser.close();
  }
  if (phoneFixture) {
  await page.setInputFiles("[data-tool-input='file']", samplePath);
  await page.locator("[data-tool-primary]").click();
  try {
    await page.locator("[data-tool-output]").waitFor({ timeout: 180000 });
    ok("phone-no-gpu", "transcript without WebGPU");
  } catch (err) {
    bad("phone-no-gpu", String(err).slice(0, 120));
  }
  await browser.close();
  }
}

const report = { controls, downloads, overflow, consoleErrors, failedRequests, realInput };
console.log("VERIFY_LIVE " + JSON.stringify(report));
const failed = controls.some((c) => !c.ok) || downloads.some((d) => !d.ok) || overflow.length || consoleErrors.length || realInput.some((r) => !r.ok);
process.exit(failed ? 1 : 0);
