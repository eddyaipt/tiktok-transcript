import { Agent, fetch as undiciFetch } from "undici";

// Build runners hit undici's 10s connect timeout on huggingface.co. Hold the
// socket open, retry, and fall back to hf-mirror.com. Callers check sha256.
const HOSTS = ["https://huggingface.co/", "https://hf-mirror.com/"];

const agent = new Agent({
  connectTimeout: 60_000,
  headersTimeout: 180_000,
  bodyTimeout: 300_000,
  connect: { timeout: 60_000 },
});

export function hostUrls(url) {
  const text = String(url);
  const rewritten = [];
  for (const host of HOSTS) {
    const next = text.replace(/^https:\/\/(?:huggingface\.co|hf-mirror\.com)\//, host);
    if (!rewritten.includes(next)) rewritten.push(next);
  }
  if (!rewritten.includes(text)) rewritten.push(text);
  return rewritten;
}

async function once(url, signal) {
  const response = await undiciFetch(url, {
    dispatcher: agent,
    redirect: "follow",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${url} ${response.status}`);
  }
  return response;
}

export async function resilientFetch(url, init = {}) {
  const candidates = hostUrls(url);
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (init.signal?.aborted) throw init.signal.reason ?? Error("aborted");
    for (const candidate of candidates) {
      try {
        return await once(candidate, init.signal);
      } catch (err) {
        last = err;
        if (init.signal?.aborted) throw err;
      }
    }
    if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
  }
  throw last;
}

export async function resilientGet(url) {
  const response = await resilientFetch(url);
  return Buffer.from(await response.arrayBuffer());
}
