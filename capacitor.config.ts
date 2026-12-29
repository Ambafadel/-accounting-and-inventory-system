import type { CapacitorConfig } from "@capacitor/core";

// To produce a real Android app from this PWA, run:
//   npm run build          # emits /dist
//   npx cap add android     # creates the native android/ project (requires Android Studio + SDK)
//   npx cap sync            # copies the web build into android/app/src/main/assets/public
// Then open android/ in Android Studio and build the signed APK / App Bundle.
const config: CapacitorConfig = {
  appId: "com.almahrah.lulua",
  appName: "لؤلؤة المهرة",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
};

export default config;
