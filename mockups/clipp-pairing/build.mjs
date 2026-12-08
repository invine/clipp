import { build } from "esbuild";
import { fileURLToPath } from "node:url";
await build({
  absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
  entryPoints: ["workspace.tsx"],
  outfile: "preview.js",
  bundle: true,
  minify: true,
  legalComments: "inline",
  loader: { ".png": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
});
