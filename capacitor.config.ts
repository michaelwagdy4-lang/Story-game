/**
 * Native projects are intentionally not generated in this checkout yet.
 * When Capacitor is introduced, keep the deployed API/auth origin explicit
 * rather than assuming that a packaged WebView can call its asset origin.
 */
const config = {
  appId: "com.storyquest.educationalpuzzle",
  appName: "StoryQuest",
  webDir: "dist/public",
  bundledWebRuntime: false,
};

export default config;
