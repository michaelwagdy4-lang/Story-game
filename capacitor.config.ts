import type { CapacitorConfig } from "@capacitor/cli";

/**
 * The packaged apps are shells around the deployed StoryQuest application.
 *
 * Loading the production origin (instead of the bundled asset origin) keeps the
 * packaged app byte-for-byte identical to the verified web release: same-origin
 * tRPC calls, same Supabase session handling, same `/api/ws/room/:code` realtime
 * channel, and no CORS or cookie differences to maintain. The bundled assets are
 * still copied into the APK so the shell can boot offline and show the app shell
 * before the network answers.
 *
 * Never put Supabase service-role or Worker credentials here: the app only uses
 * the public anon key that the web client already ships.
 */
const PRODUCTION_APP_URL = "https://story-game-ck6.pages.dev";

const config: CapacitorConfig = {
  appId: "com.storyquest.educationalpuzzle",
  appName: "StoryQuest",
  webDir: "dist/public",
  bundledWebRuntime: false,
  server: {
    url: PRODUCTION_APP_URL,
    cleartext: false,
    androidScheme: "https",
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
};

export default config;
