import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [output, mode] = process.argv.slice(2);
if (!output || process.argv.length > 4 || (mode && mode !== "--service")) {
  throw new Error(
    "Usage: node build-service-peer-host.mjs <output-directory> [--service]"
  );
}
const service = mode === "--service";

await build({
  entryPoints: [
    fileURLToPath(
      new URL(
        service
          ? "../peer-engine/service-entry.ts"
          : "../peer-engine/host-probe.ts",
        import.meta.url
      )
    ),
  ],
  outfile: path.join(
    output,
    service ? "service-engine.mjs" : "peer-engine.mjs"
  ),
  platform: "node",
  format: "esm",
  target: "node24",
  bundle: true,
  banner: {
    js: 'import { createRequire as clippCreateRequire } from "node:module"; const require = clippCreateRequire(import.meta.url);',
  },
});
