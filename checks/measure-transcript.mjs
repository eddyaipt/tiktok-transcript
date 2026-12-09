const base = process.env.SHIPSITE_URL;
if (!base) {
  console.error("SHIPSITE_URL missing");
  process.exit(1);
}
const res = await fetch(base + "/");
const html = await res.text();
const hasTool = html.includes('data-capability="tiktok-transcript"') && html.includes('data-operation="tool-spec"');
const hasPrimary = html.includes("data-tool-primary");
console.log(JSON.stringify({ name: "home tool surface", ok: hasTool && hasPrimary, value: hasTool ? 1 : 0, unit: "present", detail: "capability and primary in exported html" }));
process.exit(hasTool && hasPrimary ? 0 : 1);
