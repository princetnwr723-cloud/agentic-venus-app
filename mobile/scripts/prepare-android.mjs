// Run once after `npx cap add android` (the workflow does it). Adds what the plugins and Firebase need to the Android project,
// and installs the native scheduler (mobile/native/android/*.java): exact alarms that run your routines on the phone, on time,
// The computer itself always runs in the cloud (E2B): there is no computer on the phone.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const main = path.join(root, "android", "app", "src", "main");
const manifestPath = path.join(main, "AndroidManifest.xml");
const PKG = "com.agenticvenus.app";

if (!fs.existsSync(manifestPath)) {
  console.error("android/ folder not found. Run `npx cap add android` first.");
  process.exit(1);
}

let xml = fs.readFileSync(manifestPath, "utf8");

// 1. permissions
const PERMS = [
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
  "android.permission.WAKE_LOCK",
  // scheduler: exact alarms, come back after a reboot, and ask to be exempt from battery saving
  "android.permission.SCHEDULE_EXACT_ALARM",
  // NOTE: USE_EXACT_ALARM is deliberately NOT requested: Google Play only allows it for
  // alarm/calendar apps. SCHEDULE_EXACT_ALARM + the in-app reliability screen is the
  // Play-safe route (the user grants it once).
  "android.permission.RECEIVE_BOOT_COMPLETED",
  "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
  // voice chat + dictation inside the app (speech recognition)
  "android.permission.RECORD_AUDIO",
];
for (const p of PERMS) {
  if (!xml.includes(p)) xml = xml.replace("</manifest>", `    <uses-permission android:name="${p}" />\n</manifest>`);
}

// 2. runner service + push defaults + scheduler receivers
const APP_BLOCK = `
        <service android:name="io.capawesome.capacitorjs.plugins.foregroundservice.AndroidForegroundService" android:foregroundServiceType="dataSync" android:exported="false" />
        <receiver android:name="io.capawesome.capacitorjs.plugins.foregroundservice.NotificationActionBroadcastReceiver" android:exported="false" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_venus" />
        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="venus_alerts" />
`;
if (!xml.includes("AndroidForegroundService")) xml = xml.replace("</application>", APP_BLOCK + "    </application>");

const SCHED_BLOCK = `
        <receiver android:name=".VenusAlarmReceiver" android:exported="false" />
        <service android:name=".VenusSyncJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />
        <receiver android:name=".VenusBootReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
                <action android:name="android.intent.action.TIMEZONE_CHANGED" />
                <action android:name="android.intent.action.TIME_SET" />
                <action android:name="android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" />
            </intent-filter>
        </receiver>
`;
if (!xml.includes(".VenusAlarmReceiver")) xml = xml.replace("</application>", SCHED_BLOCK + "    </application>");


// 2b. rich buddy notifications: our messaging service replaces the plugin's plain one
// (data-only pushes -> MessagingStyle with round buddy avatar). tools:node remove stops
// the Capacitor plugin service from also claiming MESSAGING_EVENT.
if (!xml.includes("VenusMessagingService")) {
  if (!xml.includes("xmlns:tools")) xml = xml.replace("<manifest", '<manifest xmlns:tools="http://schemas.android.com/tools"');
  const MSG_BLOCK = `
        <service android:name=".VenusMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>
        <service android:name="com.capacitorjs.plugins.pushnotifications.MessagingService" tools:node="remove" />
`;
  xml = xml.replace("</application>", MSG_BLOCK + "    </application>");
  fs.writeFileSync(manifestPath, xml);
}

// 3. direct native login: Google/Apple/GitHub sign-in sheets run inside the
// app (@capacitor-firebase/authentication, skipNativeAuth) and hand the token
// to the Firebase JS SDK. No browser, no deep link, no postman in login.
{
  const varsPath = path.join(root, "android", "variables.gradle");
  if (fs.existsSync(varsPath)) {
    let vars = fs.readFileSync(varsPath, "utf8");
    if (!vars.includes("rgcfaIncludeGoogle")) {
      vars = vars.replace(/ext\s*\{/, "ext {\n    rgcfaIncludeGoogle = true");
      fs.writeFileSync(varsPath, vars);
    }
  }
}

// 3b. keyboard: resize the WebView when the keyboard opens, so the message
// box rides just above it instead of hiding behind it (adjustPan would
// only slide the page and can leave the composer covered).
if (/android:windowSoftInputMode="[^"]*"/.test(xml)) {
  xml = xml.replace(/android:windowSoftInputMode="[^"]*"/, 'android:windowSoftInputMode="adjustResize"');
} else {
  xml = xml.replace(/(<activity[^>]*android:name="\.MainActivity")/, '$1 android:windowSoftInputMode="adjustResize"');
}

fs.writeFileSync(manifestPath, xml);

// 4. the small white notification icon
const drawable = path.join(main, "res", "drawable");
fs.mkdirSync(drawable, { recursive: true });
fs.writeFileSync(
  path.join(drawable, "ic_stat_venus.xml"),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="M12,2 C7.6,2 4,5.6 4,10 L4,22 L6.7,20 L9.3,22 L12,20 L14.7,22 L17.3,20 L20,22 L20,10 C20,5.6 16.4,2 12,2 Z M9,8 L10.6,8 L10.6,12 L9,12 Z M13.4,8 L15,8 L15,12 L13.4,12 Z" />
</vector>
`
);

// 5. the native scheduler: copy the Java files next to MainActivity and register the plugins
const javaDir = path.join(main, "java", ...PKG.split("."));
fs.mkdirSync(javaDir, { recursive: true });
const srcDir = path.join(root, "native", "android");
for (const f of fs.readdirSync(srcDir).filter((n) => n.endsWith(".java"))) {
  fs.copyFileSync(path.join(srcDir, f), path.join(javaDir, f));
}
fs.writeFileSync(
  path.join(javaDir, "MainActivity.java"),
  `package ${PKG};

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VenusSchedulerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`
);

// 5b. Google sign-in config must be REAL in this build, or the build stops
// here with the exact reason. Before this check, an APK built before the
// GOOGLE_SERVICES_JSON secret was added (adding a secret does not start a
// new build) installed fine and Google sign-in failed on the phone with a
// generic "Something went wrong". A passing build now proves: the file is
// present, it is for this app, it has the web client (type 3, becomes
// default_web_client_id) and the Android client (type 1) carrying THIS
// app's signing SHA-1. The Android client only appears in the file when it
// is downloaded AFTER the SHA-1 fingerprint is added in Firebase console.
{
  const gsPath = path.join(root, "android", "app", "google-services.json");
  const SHA1 = "b53fe3baef1e98f5afeb5e1e0e6ff1189e90e836"; // fixed debug keystore, not a secret
  const fail = (why) => {
    console.error(`::error::Google sign-in config: ${why}`);
    console.error("Fix: Firebase console -> Project settings -> Your apps -> Android app com.agenticvenus.app -> Add fingerprint SHA-1 B5:3F:E3:BA:EF:1E:98:F5:AF:EB:5E:1E:0E:6F:F1:18:9E:90:E8:36, THEN download google-services.json again and put its full text in the GitHub secret GOOGLE_SERVICES_JSON, then run this build again.");
    process.exit(1);
  };
  if (!fs.existsSync(gsPath)) fail("google-services.json is missing in this build (GOOGLE_SERVICES_JSON secret not set when the build ran).");
  let gs;
  try { gs = JSON.parse(fs.readFileSync(gsPath, "utf8")); }
  catch { fail("google-services.json is not valid JSON (the secret text was copied incompletely)."); }
  const clients = Array.isArray(gs?.client) ? gs.client : [];
  const mine = clients.filter((c) => c?.client_info?.android_client_info?.package_name === PKG);
  if (!mine.length) fail(`google-services.json has no Android app ${PKG} (wrong file or wrong Firebase app).`);
  const oauth = mine.flatMap((c) => (Array.isArray(c?.oauth_client) ? c.oauth_client : []));
  if (!oauth.some((o) => o?.client_type === 3 && o?.client_id))
    fail("google-services.json has no web client (client_type 3). Enable Google in Firebase Authentication -> Sign-in method, then download the file again.");
  const androidClient = oauth.find((o) => o?.client_type === 1 && o?.android_info?.package_name === PKG);
  if (!androidClient)
    fail("google-services.json has no Android OAuth client. It was downloaded before the SHA-1 fingerprint was added; download it again now.");
  const hash = String(androidClient.android_info.certificate_hash || "").replace(/[^0-9a-f]/gi, "").toLowerCase();
  if (hash !== SHA1)
    fail("google-services.json Android client carries a different signing SHA-1 than this app. Add this app's SHA-1 in Firebase console and download the file again.");
  console.log("Google sign-in config OK: google-services.json matches this app and its SHA-1.");

  // The google-services Gradle plugin turns the file into resources
  // (default_web_client_id) the native Google sheet needs. Capacitor's
  // template applies it only conditionally; make it unconditional here.
  const rootGradlePath = path.join(root, "android", "build.gradle");
  let rootGradle = fs.readFileSync(rootGradlePath, "utf8");
  if (!rootGradle.includes("com.google.gms:google-services")) {
    rootGradle = rootGradle.replace(
      /(classpath\s+['"]com\.android\.tools\.build:gradle:[^'"]+['"])/,
      "$1\n        classpath 'com.google.gms:google-services:4.4.2'"
    );
    fs.writeFileSync(rootGradlePath, rootGradle);
  }
  const appGradlePath = path.join(root, "android", "app", "build.gradle");
  let appGradle = fs.readFileSync(appGradlePath, "utf8");
  if (!appGradle.includes("com.google.gms.google-services")) {
    appGradle = appGradle.replace(
      /apply plugin: ['"]com\.android\.application['"]/,
      "apply plugin: 'com.android.application'\napply plugin: 'com.google.gms.google-services'"
    );
    fs.writeFileSync(appGradlePath, appGradle);
  }
}
// 6. app icon and splash screen (ready-made files in mobile/assets)
const res = path.join(main, "res");
for (const d of fs.readdirSync(res)) {
  if (d.startsWith("drawable")) fs.rmSync(path.join(res, d, "splash.png"), { force: true });
}
fs.cpSync(path.join(root, "assets", "android"), res, { recursive: true });

// 7. version: the name comes from package.json, the number goes up with every workflow run (Play Store needs that)
const gradlePath = path.join(root, "android", "app", "build.gradle");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
// versionCode = minutes since 1970: always bigger than any earlier build (even from another repo or run counter),
// so Android never says "downgrade" (INSTALL_FAILED_VERSION_DOWNGRADE shows up only as "App not installed").
const versionCode = Math.floor(Date.now() / 60000);
const gradle = fs.readFileSync(gradlePath, "utf8")
  .replace(/versionCode \d+/, `versionCode ${versionCode}`)
  .replace(/versionName "[^"]*"/, `versionName "${version}"`);
fs.writeFileSync(gradlePath, gradle);


// 8a. The keystore binary does not travel through text-only pushes, so restore the exact
// same public debug keystore (password "android", NOT a secret) from base64 if it is missing.
// Without this, Gradle fails: validateSigningDebug - Keystore file ... not found.
{
  const ksPath = path.join(root, "signing", "venus-debug.keystore");
  if (!fs.existsSync(ksPath) || fs.statSync(ksPath).size < 1000) {
    fs.mkdirSync(path.dirname(ksPath), { recursive: true });
    const b64 =
  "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" ;
    fs.writeFileSync(ksPath, Buffer.from(b64, "base64"));
    console.log("Restored fixed debug keystore:", ksPath);
  }
}

// 8. fixed signing key: every build gets the SAME signature, so a new APK installs over the old app.
// (A random key per run is the usual reason for "App not installed".)
{
  let g = fs.readFileSync(gradlePath, "utf8");
  if (!g.includes("venus-debug.keystore")) {
    const block = `    signingConfigs {
        debug {
            storeFile file("../../signing/venus-debug.keystore")
            storePassword "android"
            keyAlias "androiddebugkey"
            keyPassword "android"
        }
    }
`;
    if (/^\s*buildTypes\s*\{/m.test(g)) g = g.replace(/^(\s*)buildTypes\s*\{/m, (m) => block + m);
    else throw new Error("buildTypes not found in app/build.gradle, cannot set the signing key");
    fs.writeFileSync(gradlePath, g);
  }
}

// 9. build-tools 35 (matches compileSdk/targetSdk 35). Without this AGP asks for
// build-tools 34 and a machine with only 35 installed fails with a licence error.
{
  const rootGradle = path.join(root, "android", "build.gradle");
  let g = fs.readFileSync(rootGradle, "utf8");
  if (!g.includes("buildToolsVersion")) {
    g += `\nallprojects {\n    afterEvaluate { project ->\n        if (project.hasProperty("android")) project.android.buildToolsVersion = "35.0.0"\n    }\n}\n`;
    fs.writeFileSync(rootGradle, g);
  }
}

// 10. VenusMessagingService extends FirebaseMessagingService, but the push plugin
// only brings firebase-messaging as its own implementation dependency, so the app
// module cannot compile against it. Add it to the app too (same version as plugin).
{
  let g = fs.readFileSync(gradlePath, "utf8");
  if (!g.includes("firebase-messaging")) {
    g = g.replace(
      "dependencies {",
      "dependencies {\n    implementation \"com.google.firebase:firebase-messaging:24.1.0\""
    );
    fs.writeFileSync(gradlePath, g);
  }
}

// the offline screen needs the website address for its "Try again" button
const offline = path.join(root, "www", "index.html");
const appUrl = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
if (appUrl) fs.writeFileSync(offline, fs.readFileSync(offline, "utf8").replace("__APP_URL__", appUrl + "/app-login"));

console.log("Android project prepared (scheduler installed).");
