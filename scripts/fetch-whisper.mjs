import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";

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
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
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
