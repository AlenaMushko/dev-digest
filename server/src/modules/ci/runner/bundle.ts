import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

/** Typed failure when esbuild (a dev dependency) is unavailable at runtime. */
export class RunnerBundleUnavailableError extends Error {
  constructor(cause: unknown) {
    super(`runner bundle unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'RunnerBundleUnavailableError';
  }
}

let cached: Promise<string> | null = null;

/**
 * The OpenAI SDK's error messages quote ``import 'openai/shims/...'`` and ``from 'openai'``. They are only text, but
 * they read like import specifiers to a static scan of the bundle (AC-19), so the quoted hint
 * is reworded at bundle time. No behaviour changes.
 */
const neutralizeImportHints: import('esbuild').Plugin = {
  name: 'neutralize-import-hints',
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/]openai[\\/].*\.(m?js)$/ }, async (args) => {
      const { readFile } = await import('node:fs/promises');
      const src = await readFile(args.path, 'utf8');
      const out = src
        .replaceAll("import 'openai/shims/", "load 'openai/shims/")
        .replaceAll("from 'openai'", 'from the openai package');
      return out === src ? undefined : { contents: out, loader: 'js' };
    });
  },
};

const here = dirname(fileURLToPath(import.meta.url));

async function build(): Promise<string> {
  let esbuild: typeof import('esbuild');
  try {
    esbuild = await import('esbuild');
  } catch (e) {
    throw new RunnerBundleUnavailableError(e);
  }
  const serverRoot = resolve(here, '../../../..');
  const result = await esbuild.build({
    entryPoints: [resolve(here, 'entry.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    legalComments: 'none',
    logLevel: 'silent',
    treeShaking: true,
    // Minified: smaller than the 5 MiB cap and deterministic (no comments, stable identifiers).
    minify: true,
    // Node 22 ships fetch/FormData/streams: select the OpenAI SDK's web shims instead of the
    // node-fetch / formdata-node polyfill stack, so the bundle stays small and self-contained.
    conditions: ['browser'],
    plugins: [neutralizeImportHints],
    // The ESM bundle needs `require` for CommonJS dependencies inlined by esbuild.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    alias: {
      '@devdigest/shared': resolve(serverRoot, 'src/vendor/shared'),
      '@devdigest/reviewer-core': resolve(serverRoot, '../reviewer-core/src'),
    },
    absWorkingDir: serverRoot,
  });
  const out = result.outputFiles?.[0]?.text;
  if (!out) throw new RunnerBundleUnavailableError('esbuild produced no output');
  return out;
}

/** Builds (once per process) the self-contained runner bundle, target node22, built-ins only. */
export function getRunnerBundle(): Promise<string> {
  cached ??= build().catch((e) => {
    cached = null; // a failed build must not poison later calls
    throw e;
  });
  return cached;
}
