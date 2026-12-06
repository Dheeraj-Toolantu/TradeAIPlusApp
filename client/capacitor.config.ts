import type { CapacitorConfig } from "@capacitor/cli";

/** The Android app: the mobile UI plus the PDL-BF engine running on the phone (src/engine). */
const config: CapacitorConfig = {
  appId: "in.tradeaiplus.pdlbf",
  appName: "TradeAI+ PDL-BF",
  webDir: "dist",
  android: { backgroundColor: "#070b14" },
  plugins: {
    // Only Groww calls use native HTTP (src/engine/native-http.ts); Firestore keeps the WebView's own.
    CapacitorHttp: { enabled: false },
  },
};

export default config;
