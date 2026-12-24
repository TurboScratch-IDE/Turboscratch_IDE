# TurboScratch IDE Android app

The Android app opens the TurboScratch IDE website editor
(<https://turboscratch-ide.github.io/Turboscratch_IDE/editor.html>) in its own
full-screen window, using the phone's **Chrome**. It is a
[Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity)
made with Google's [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap).

Because Chrome runs the editor, everything works like on the website: saving
and loading files, copy and paste, camera and microphone, collaboration and
accounts. It needs internet (there is no offline mode), Android 7.0 or newer,
and Chrome. With a browser that can't do this, the editor opens with an
address bar instead. It works best on a tablet.

Projects and settings are stored by Chrome for the website, so they are the
same as in Chrome on that device. Uninstalling the app doesn't delete them.

## What is in this folder

| File | What it is |
| --- | --- |
| `twa-manifest.json` | The app's settings: name, web address, colours, icons |
| `icons/maskable.svg` | The logo for Android's round (or other shape) app icons |
| `scripts/make-keystore.sh` | Makes the signing key (only once, see below) |
| `scripts/generate-project.js` | Makes this Android project again from `twa-manifest.json` |
| `app/`, `build.gradle`, `settings.gradle`, `gradle.properties`, `gradlew`, `gradlew.bat`, `gradle/` | The Android project, made by Bubblewrap |
| `store_icon.png` | A 512 px icon made by Bubblewrap (for an app store page) |

## Releases

It's released together with the desktop app by
[`.github/workflows/desktop.yml`](../.github/workflows/desktop.yml): change
`version` in `desktop/package.json`, push a tag like `v1.1.0`, and the release
gets **TurboScratch-IDE-android.apk** next to the desktop installers. The
release notes explain how to install it. The newest one is always at
<https://github.com/TurboScratch-IDE/Turboscratch_IDE/releases/latest/download/TurboScratch-IDE-android.apk>.

**The Android app needs the signing key (the 4 secrets below).** Without them
the release has only the Windows and Mac app. Once a release had the Android
app, the secrets must stay: a tag push without them then makes no release at
all, so people with the app don't miss an update.

To test without a release: **Actions → Desktop and Android apps → Run
workflow**. The APK is on the run's page:

- with the 4 secrets: `installers-android` (the real, signed app);
- without them: `TEST-android-debug-signed`, which holds
  `TurboScratch-IDE-android-TEST-debug-signed.apk`. It's signed with a
  throwaway key, so it shows an address bar and the real app can't update it.
  Don't share it, and uninstall it before installing the real app.

## One-time setup (the owner does this)

### 1. Make the signing key

Android only installs an update when it is signed with the **same key** as the
app that is already installed. So the app needs one key, kept forever.

In the Terminal, in the repository folder:

```sh
bash android/scripts/make-keystore.sh
```

It asks for a password (twice; at least 12 characters) and saves the key as
`~/TurboScratch-Android-key/turboscratch-android-release.p12`, outside the
repository so it can never be committed. At the end it shows the key's
**SHA-256 fingerprint** and the next steps. The key's alias (its name inside
the file) is `turboscratch`.

### 2. Make backups, right away

**If the key file or its password is lost, the app can never be updated
again.** Everyone would have to uninstall it and install a new app.

- Copy the `.p12` file to two safe places, for example a USB stick you keep at
  home and a password manager (or an encrypted cloud folder).
- Save the password in a password manager.
- Never put the file or the password in the repository, an email or a chat.
  Anyone who has both can make updates that phones accept as yours.

### 3. Put the key in the GitHub secrets

The workflow reads the key only from these 4 repository secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | The `.p12` file as base64 text |
| `ANDROID_KEYSTORE_PASSWORD` | The password |
| `ANDROID_KEY_ALIAS` | `turboscratch` |
| `ANDROID_KEY_PASSWORD` | The same password again (a `.p12` file has one password) |

With the [GitHub CLI](https://cli.github.com/):

```sh
KEY="$HOME/TurboScratch-Android-key/turboscratch-android-release.p12"
REPO=TurboScratch-IDE/Turboscratch_IDE
base64 < "$KEY" | tr -d '\n' | gh secret set ANDROID_KEYSTORE_BASE64 --repo "$REPO"
gh secret set ANDROID_KEYSTORE_PASSWORD --repo "$REPO"   # asks for the password
gh secret set ANDROID_KEY_ALIAS --repo "$REPO" --body turboscratch
gh secret set ANDROID_KEY_PASSWORD --repo "$REPO"        # asks for it again
gh secret list --repo "$REPO"                            # shows the 4 names, never the values
```

Or on the website: the repository's **Settings → Secrets and variables →
Actions → New repository secret**. For `ANDROID_KEYSTORE_BASE64`, copy the
text with `base64 < "$KEY" | tr -d '\n' | pbcopy` (Mac) and paste it.

The workflow writes the key to a temporary file outside the checkout, builds,
and deletes the file right after. Nothing secret is stored in this folder:
`app/build.gradle` reads the key from environment variables only.

### 4. Find the SHA-256 fingerprint

It looks like `AB:CD:12:...` (32 pairs of letters and numbers, with colons).
You can get it in three ways:

- `make-keystore.sh` showed it at the end.
- From the key file (it asks for the password):
  `openssl pkcs12 -in "$KEY" -nokeys | openssl x509 -noout -fingerprint -sha256`
- Run the workflow by hand (see above). The Android job's summary and its
  **Check the APK** step show it.

### 5. Tell the website about the app (Digital Asset Links)

Chrome only opens the app full screen if the website says the app belongs to
it. **Without this the app still works, but shows a small bar with the web
address at the top.**

The website at `turboscratch-ide.github.io` comes from the `org-site/` folder
(the `turboscratch-ide.github.io` repository). In there:

```sh
cd org-site
cp .well-known/assetlinks.json.template .well-known/assetlinks.json
# Edit .well-known/assetlinks.json: replace
# REPLACE_WITH_THE_SHA-256_FINGERPRINT_OF_THE_ANDROID_RELEASE_KEY
# with the fingerprint (keep the quotes).
touch .nojekyll
git add .nojekyll .well-known/assetlinks.json
git commit -m "Let the Android app open full screen"
git push
```

Why `.nojekyll`: GitHub Pages normally runs a tool called Jekyll, which
leaves out folders whose name starts with a dot, like `.well-known`. An empty
file called `.nojekyll` at the top of the site turns Jekyll off. The landing
page doesn't use Jekyll, so nothing else changes.

After a few minutes, check that
<https://turboscratch-ide.github.io/.well-known/assetlinks.json> shows the
file, and that
[Google's checker](https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://turboscratch-ide.github.io&relation=delegate_permission/common.handle_all_urls)
lists `io.github.turboscratch_ide.app` with your fingerprint. Release runs of
the workflow also check it and warn when the fingerprint isn't there.

## Version numbers

The app's version is `version` in `desktop/package.json`, the same as the
desktop app (`app/build.gradle` reads it). Android also needs a whole number
(versionCode) that goes up with every update. It is made from the version:

- `1.2.3` → 1020399 (major × 1000000 + minor × 10000 + patch × 100 + 99)
- `1.3.0-beta.2` → 1030002 (a pre-release ending in a number N gets + N
  instead of + 99, so it comes before `1.3.0`; without a number, like
  `1.3.0-beta`, it gets + 0)

Minor and patch can be at most 99, and pre-release numbers at most 98. For
pre-releases of one version, keep counting up even when the name changes
(`-beta.1`, `-beta.2`, then `-rc.3`, not `-rc.1`), or Android won't install
the newer one over the older one.

## Build it on your own computer

You need a JDK (17 or newer) and the Android SDK. The easiest way to get both
is to install [Android Studio](https://developer.android.com/studio) and open
this `android` folder with it. Or in the Terminal:

```sh
cd android
export ANDROID_HOME="$HOME/Library/Android/sdk"     # where Android Studio puts it on a Mac
./gradlew assembleDebug                             # app/build/outputs/apk/debug/app-debug.apk
ANDROID_TEST_SIGNING=true ./gradlew assembleRelease # release build, signed with your debug key
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

`./gradlew assembleRelease` without `ANDROID_TEST_SIGNING` or the key makes
an unsigned `app-release-unsigned.apk`, which phones can't install.

These builds show the address bar, because their key isn't in
`assetlinks.json`. To test full screen anyway on a test phone: in Chrome open
`chrome://flags`, turn on **Enable command line on non-rooted devices**, then
run
`adb shell "echo '_ --disable-digital-asset-link-verification-for-url=\"https://turboscratch-ide.github.io\"' > /data/local/tmp/chrome-command-line"`
and restart Chrome.

A build rewrites `app/src/main/res/xml/shortcuts.xml` (Bubblewrap does that).
If git shows it as changed, that's harmless: undo it with
`git checkout android/app/src/main/res/xml/shortcuts.xml`.

## Changing the app's settings

Edit `twa-manifest.json`, then make the project again with Bubblewrap. It
needs Node.js, but no Java:

```sh
mkdir -p /tmp/bubblewrap && cd /tmp/bubblewrap && npm install @bubblewrap/core@1.28.1
node "<repository>/android/scripts/generate-project.js" /tmp/bubblewrap/node_modules/@bubblewrap/core /tmp/twa-out
diff -r "<repository>/android" /tmp/twa-out
```

Copy the changed files into `android/`. Never change `packageId` (a new one
makes a different app, and phones won't update the old one) or `host`.

## How this folder was made

`scripts/generate-project.js` made it with `@bubblewrap/core` 1.28.1, whose
template uses Android Gradle Plugin 8.9.1, Gradle 8.11.1, compile and target
SDK 36, minimum SDK 24 (Android 7.0) and androidbrowserhelper 2.8.0.
Running the script again gives exactly the same files.

Settings (in `twa-manifest.json`): package `io.github.turboscratch_ide.app`,
name "TurboScratch IDE", launcher name "TurboScratch", start page
`/Turboscratch_IDE/editor.html` on `turboscratch-ide.github.io`, teal
`#0b7f76` status and navigation bars, white `#ffffff` splash screen,
standalone display (no browser bar), any screen orientation, no notification
or location features, a Custom Tab when Chrome can't open it full screen, and
a "Site settings" shortcut on the app icon. Links to
`https://turboscratch-ide.github.io/Turboscratch_IDE/...` (like invite links)
can open in the app; other pages of the site open in the browser.

The only changes after Bubblewrap, all made by the script:

1. Icons come from files in this repository instead of a website:
   `desktop/build/icon.png` (the icon on Android 7, the splash screen and
   `store_icon.png`) and `icons/maskable.svg` (the icon on Android 8 and
   newer, which phones cut into a circle or another shape).
2. `app/build.gradle`: the version comes from `desktop/package.json`, and the
   release signing key comes from the environment variables
   `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`
   and `ANDROID_KEY_PASSWORD` (or `ANDROID_TEST_SIGNING=true` for the debug
   key).
3. Bubblewrap 1.28.1 doesn't wait for some files to be written; the script
   does. The files are the same.

`gradle/wrapper/gradle-wrapper.jar` is the official Gradle wrapper that
Bubblewrap ships. The workflow checks it with `gradle/actions/setup-gradle`
before running it.

## Problems

- **An address bar at the top**: `assetlinks.json` is missing, has the wrong
  fingerprint, or this is a test or debug build. Use the checker link above.
  After fixing it, close the app completely and open it again (Chrome
  remembers the result for a while).
- **"App not installed" when updating**: the new APK is signed with a
  different key (for example a test APK over the real app, or the other way
  round), or it has an older version. Uninstall the app first.
- **A warning that the developer isn't verified**: Google has announced that
  Android phones will, country by country, only install apps from developers
  registered with Google, also outside the Play Store. If people see such a
  message, look up Google's current "Android developer verification" rules;
  the owner may need to register the package name and the signing key there.
