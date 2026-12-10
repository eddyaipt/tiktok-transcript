import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync } from "node:fs";
import { Agent, fetch as undiciFetch } from "undici";

const BASE = "https://huggingface.co/Xenova/whisper-tiny.en/resolve/main";
const MODEL = "dist/runtime/whisper/Xenova/whisper-tiny.en";
const ORT = "dist/runtime/ort";

const FILES = [
  { url: `${BASE}/config.json`, dest: `${MODEL}/config.json`, sha256: "37a1073be00d19118c06557896c7c148598f4d8277edc0f5bc07c9f5554839f1" },
  { url: `${BASE}/tokenizer.json`, dest: `${MODEL}/tokenizer.json`, sha256: "c6ee8f089220a5b1188f6426456772572671c6141ae007eecb83c6a8349f5deb" },
  { url: `${BASE}/preprocessor_config.json`, dest: `${MODEL}/preprocessor_config.json`, sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d" },
  { url: `${BASE}/tokenizer_config.json`, dest: `${MODEL}/tokenizer_config.json`, sha256: "e082c1ad251541bf277967a703252cddd4bb37a71a43737e03d050c22ec08238" },
  { url: `${BASE}/generation_config.json`, dest: `${MODEL}/generation_config.json`, sha256: "132c95ba9db45f4498f2eab3fea7c1d6a174005010f8f6b7d20cfd5e9795996b" },
  { url: `${BASE}/onnx/encoder_model_quantized.onnx`, dest: `${MODEL}/onnx/encoder_model_quantized.onnx`, sha256: "8cc3c6f8563d1b3fbd2c5af9f64c2bed8b020bc593c402d1ef53b9f08fbf1b90" },
  { url: `${BASE}/onnx/decoder_model_merged_quantized.onnx`, dest: `${MODEL}/onnx/decoder_model_merged_quantized.onnx`, sha256: "dbb2e063b7fbc41d9803b9698f93ecb035c50cbb3fb87b56cb131e4a5eb99059", split: true },
];

const WASM = [
  { src: "node_modules/onnxruntime-web/dist/ort-wasm.wasm", dest: `${ORT}/ort-wasm.wasm` },
  { src: "node_modules/onnxruntime-web/dist/ort-wasm-simd.wasm", dest: `${ORT}/ort-wasm-simd.wasm` },
];

async function get(url) {
  // Build runners hit undici's 10s connect timeout on huggingface.co. Hold the
  // socket open longer, retry transient failures, then fall back to the mirror.
  const agent = new Agent({
    connectTimeout: 60_000,
    headersTimeout: 120_000,
    bodyTimeout: 300_000,
    connect: {
      timeout: 60_000,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 300,
    },
  });
  const mirror = url.replace(/^https:\/\/huggingface\.co\//, "https://hf-mirror.com/");
  const urls = mirror === url ? [url] : [url, mirror];
  let last;
  try {
    for (const candidate of urls) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await undiciFetch(candidate, { dispatcher: agent, redirect: "follow" });
          if (!res.ok) throw new Error(`${candidate} ${res.status}`);
          return Buffer.from(await res.arrayBuffer());
        } catch (err) {
          last = err;
          const code = err?.cause?.code || err?.code || "";
          const timedOut = code === "UND_ERR_CONNECT_TIMEOUT" || /Connect Timeout/i.test(String(err?.cause?.message || err?.message || ""));
          if (timedOut) break;
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        }
      }
    }
    throw last;
  } finally {
    await agent.close();
  }
}

const PART = 20 * 1024 * 1024;

for (const file of FILES) {
  const buf = await get(file.url);
  const hash = createHash("sha256").update(buf).digest("hex");
  if (hash !== file.sha256) throw new Error(`${file.dest} sha256 ${hash}`);
  mkdirSync(file.dest.replace(/\/[^/]+$/, ""), { recursive: true });
  if (file.split && buf.length > 25 * 1024 * 1024) {
    const parts = [];
    for (let i = 0, n = 0; i < buf.length; i += PART, n++) {
      const name = `decoder.part${n}`;
      writeFileSync(`${MODEL}/onnx/${name}`, buf.subarray(i, i + PART));
      parts.push(name);
    }
    writeFileSync(`${MODEL}/onnx/decoder.json`, JSON.stringify({ bytes: buf.length, parts }));
    console.log("decoder split", buf.length, parts.length);
  } else {
    writeFileSync(file.dest, buf);
    console.log(file.dest, buf.length);
  }
}

mkdirSync(ORT, { recursive: true });
for (const w of WASM) {
  copyFileSync(w.src, w.dest);
  console.log(w.dest);
}

// ffmpeg-core.wasm is ~32 MB, over the 25 MB static-file limit. Split it and
// serve the pieces from this origin so a workers.dev Referer cannot block the load.
const FF = "dist/runtime/ffmpeg";
const FF_JS = "node_modules/@ffmpeg/core/dist/umd/ffmpeg-core.js";
const FF_WASM = "node_modules/@ffmpeg/core/dist/umd/ffmpeg-core.wasm";
if (!existsSync(FF_WASM)) throw new Error("missing @ffmpeg/core");
const coreJs = readFileSync(FF_JS);
const coreWasm = readFileSync(FF_WASM);
mkdirSync(FF, { recursive: true });
writeFileSync(`${FF}/ffmpeg-core.js`, coreJs);
const ffParts = [];
for (let i = 0, n = 0; i < coreWasm.length; i += PART, n++) {
  const name = `ffmpeg-core.part${n}`;
  writeFileSync(`${FF}/${name}`, coreWasm.subarray(i, i + PART));
  ffParts.push(name);
}
const rewrite = (text) => text.replaceAll('from "./', 'from "/runtime/ffmpeg/');
	// A blob worker cannot import sibling modules, and importScripts fails on
	// an ESM core. Inline the two imports and eval the core from our origin.
	const workerDir = "node_modules/@ffmpeg/ffmpeg/dist/esm/";
	let worker = readFileSync(`${workerDir}worker.js`, "utf8");
	for (const name of ["const.js", "errors.js"]) {
	  const body = readFileSync(`${workerDir}${name}`, "utf8").replaceAll("export ", "");
	  const next = worker.replace(new RegExp(`import \\{[^}]+\\} from "\\./${name}";\\n`), `${body}\n`);
	  if (next === worker) throw new Error(`worker import ${name} not rewritten`);
	  worker = next;
	}
	const coreLoad = `if (!_coreURL) _coreURL = CORE_URL;
    const coreCode = await (await fetch(_coreURL)).text();
    (0, eval)(coreCode + "\\n//# sourceURL=ffmpeg-core.js");
    if (typeof createFFmpegCore !== "function") throw ERROR_IMPORT_FAILURE;
    self.createFFmpegCore = createFFmpegCore;`;
	if (!worker.includes("importScripts(_coreURL);")) throw new Error("worker core load not found");
	worker = worker.replace(
	  /try \{\s*if \(!_coreURL\)\s*_coreURL = CORE_URL;[\s\S]*?throw ERROR_IMPORT_FAILURE;\s*\}\s*\}/,
	  coreLoad,
	);
	if (worker.includes("importScripts(")) throw new Error("importScripts still present");
	writeFileSync(`${FF}/ffmpeg-worker.js`, worker);
	for (const name of ["const.js", "errors.js", "classes.js", "types.js", "utils.js"]) {
  writeFileSync(`${FF}/${name}`, rewrite(readFileSync(`node_modules/@ffmpeg/ffmpeg/dist/esm/${name}`, "utf8")));
}
writeFileSync(`${FF}/ffmpeg.mjs`, rewrite(readFileSync("node_modules/@ffmpeg/ffmpeg/dist/esm/index.js", "utf8")));
writeFileSync(`${FF}/util.mjs`, rewrite(readFileSync("node_modules/@ffmpeg/util/dist/esm/index.js", "utf8")));
for (const name of ["const.js", "errors.js"]) {
  writeFileSync(`${FF}/util-${name}`, readFileSync(`node_modules/@ffmpeg/util/dist/esm/${name}`));
}
let utilIndex = readFileSync(`${FF}/util.mjs`, "utf8");
utilIndex = utilIndex.replaceAll('from "/runtime/ffmpeg/errors.js"', 'from "/runtime/ffmpeg/util-errors.js"');
utilIndex = utilIndex.replaceAll('from "/runtime/ffmpeg/const.js"', 'from "/runtime/ffmpeg/util-const.js"');
writeFileSync(`${FF}/util.mjs`, utilIndex);
writeFileSync(
  `${FF}/manifest.json`,
  JSON.stringify({
    js: "ffmpeg-core.js",
    wasmBytes: coreWasm.length,
    wasmSha256: createHash("sha256").update(coreWasm).digest("hex"),
    parts: ffParts,
  }),
);
console.log("ffmpeg split", coreWasm.length, ffParts.length);
