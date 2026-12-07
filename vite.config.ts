import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

// GitHub Pages serves this project from https://<user>.github.io/<repo>/,
// so every asset URL needs the repo name as its prefix.
const REPO_NAME = 'hollow-purple-ar';

/** Short commit hash shown in the corner, to confirm the phone loaded the latest deploy. */
function commitHash(): string {
  // GitHub Actions provides the commit being built as GITHUB_SHA.
  const fromCi = process.env.GITHUB_SHA;
  if (fromCi) return fromCi.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'dev';
  }
}

// The MediaPipe WASM runtime is loaded from a CDN. Its URL must use exactly the
// installed package version, so read it from node_modules instead of using @latest.
const tasksVisionVersion: string = JSON.parse(
  readFileSync(
    new URL('./node_modules/@mediapipe/tasks-vision/package.json', import.meta.url),
    'utf8',
  ),
).version;

export default defineConfig({
  base: `/${REPO_NAME}/`,
  build: {
    // Three.js and MediaPipe make one ~720 kB bundle (~190 kB gzipped); splitting
    // it would not make the page usable any sooner, since both are needed to start.
    chunkSizeWarningLimit: 1000,
  },
  define: {
    __COMMIT_HASH__: JSON.stringify(commitHash()),
    __TASKS_VISION_VERSION__: JSON.stringify(tasksVisionVersion),
  },
});
