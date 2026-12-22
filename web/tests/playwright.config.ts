import { defineConfig, devices } from "@playwright/test";

// Bug tests for the Boston 3D page. The page is served by ../../serve.py (the same as `python3 serve.py`
// in the project folder) on http://localhost:8000; an already running server is reused.
export default defineConfig({
  testDir: "./bugs",
  timeout: 180_000,                  // the page downloads ~38 MB of tiles before the checks can run
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:8000",
    viewport: { width: 1280, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        // WebGL without a graphics card (headless): Chrome's software renderer.
        launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
      },
    },
  ],
  webServer: {
    command: "python3 ../../serve.py 8000",
    url: "http://localhost:8000",
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
