import * as fs from "node:fs";
import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");

const { version } = JSON.parse(fs.readFileSync("package.json", "utf8"));
const define = { __PI_BUILD__: String(Date.now()), __PI_VERSION__: JSON.stringify(version) };

const configs = [
  {
    entryPoints: ["src/extension.ts"],
    bundle: true,
    outfile: "dist/extension.js",
    define,
    platform: "node",
    format: "cjs",
    target: "node18",
    external: ["vscode"],
    sourcemap: true,
  },
  {
    entryPoints: ["webview/main.ts"],
    bundle: true,
    outfile: "dist/webview.js",
    platform: "browser",
    format: "iife",
    target: "es2020",
    sourcemap: true,
    // Integrations (integrations/*) import their styles as text and add them to the page.
    loader: { ".css": "text" },
  },
  {
    // The daemon runs apart from VS Code. Bundle the shared ACP client SDK for plain Node.
    entryPoints: ["src/daemon/piDaemon.ts"],
    bundle: true,
    packages: "bundle",
    outfile: "dist/pi-daemon.js",
    define,
    platform: "node",
    format: "cjs",
    target: "node18",
  },
  {
    // pi-side bridge loaded via `pi -e` (adds tree navigation to RPC mode)
    entryPoints: ["src/bridge/piBridge.ts"],
    bundle: true,
    outfile: "dist/pi-bridge.mjs",
    platform: "node",
    format: "esm",
    target: "node18",
  },
];

// Pi sides of integrations and workarounds: <dir>/<name>/pi.ts → dist/<dir>/<name>.mjs, loaded via `pi -e`.
for (const dir of ["integrations", "workarounds"]) for (const name of fs.readdirSync(dir)) {
  if (!fs.existsSync(`${dir}/${name}/pi.ts`)) continue;
  configs.push({
    entryPoints: [`${dir}/${name}/pi.ts`],
    bundle: true,
    outfile: `dist/${dir}/${name}.mjs`,
    platform: "node",
    format: "esm",
    target: "node18",
  });
}

if (watch) {
  for (const c of configs) (await esbuild.context(c)).watch();
  console.log("watching…");
} else {
  await Promise.all(configs.map((c) => esbuild.build(c)));
  console.log("built");
}
