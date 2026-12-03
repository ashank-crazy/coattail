import { copyFile, mkdir } from "node:fs/promises";

const output = new URL("../dashboard/dist/", import.meta.url);
await mkdir(output, { recursive: true });
const assets = [
  ["../dashboard/index.html", "index.html"],
  ["../dashboard/style.css", "style.css"],
  ["../dashboard/app.mjs", "app.mjs"],
  ["../dashboard/loops.mjs", "loops.mjs"],
  ["../dashboard/quote.mjs", "quote.mjs"],
  ["../evidence/loops.csv", "loops.csv"],
  ["../evidence/delay-replay.json", "delay-replay.json"],
  ["../deployments/testnet.json", "deployment.json"],
];
await Promise.all(assets.map(([from, to]) => copyFile(new URL(from, import.meta.url), new URL(to, output))));
console.log(`Explorer built at ${output.pathname}`);
