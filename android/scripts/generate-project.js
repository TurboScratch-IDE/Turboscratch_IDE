#!/usr/bin/env node
// Makes the Android project in android/ again from android/twa-manifest.json
// with Google's Bubblewrap (@bubblewrap/core), then makes the few TurboScratch
// changes (in app/build.gradle: version from desktop/package.json and release
// signing from environment variables; in build.gradle: Maven Central). See android/README.md.
//
// Only needed to change the app's settings or to move to a newer Bubblewrap
// template. It needs Node.js 18 or newer, no Java and no Android SDK:
//
//   mkdir /tmp/bubblewrap && cd /tmp/bubblewrap
//   npm install @bubblewrap/core@1.28.1
//   node "<repo>/android/scripts/generate-project.js" /tmp/bubblewrap/node_modules/@bubblewrap/core /tmp/twa-out
//
// It writes into a NEW, empty folder (the last argument). Compare it with
// android/ (diff -r), then copy over what you want to keep.

'use strict';

const fs = require('fs');
const path = require('path');

const ANDROID_DIR = path.resolve(__dirname, '..');
const MANIFEST_FILE = path.join(ANDROID_DIR, 'twa-manifest.json');

const [bubblewrapDir, outArg] = process.argv.slice(2);
if (!bubblewrapDir || !outArg) {
    console.error('Usage: node generate-project.js <path to node_modules/@bubblewrap/core> <new output folder>');
    process.exit(2);
}
const outDir = path.resolve(outArg);
if (fs.existsSync(outDir) && fs.readdirSync(outDir).length > 0) {
    console.error(`${outDir} is not empty. Give a new or empty folder.`);
    process.exit(2);
}

const core = require(path.resolve(bubblewrapDir));
const Jimp = require(require.resolve('jimp', {paths: [path.resolve(bubblewrapDir)]}));
const {svg2img} = require(path.join(path.resolve(bubblewrapDir), 'dist/lib/wrappers/svg2img'));

// Bubblewrap downloads icons over https. Ours are files in this repo, named
// in twa-manifest.json relative to android/.
const readLocalIcon = async iconUrl => {
    const file = path.resolve(ANDROID_DIR, iconUrl);
    let data = fs.readFileSync(file);
    if (file.endsWith('.svg')) {
        data = await svg2img(data.toString('utf8'));
    }
    return {url: iconUrl, data: await Jimp.read(data)};
};

// Replaces exactly one place in a file, so a changed template stops this
// script instead of being patched in the wrong place.
const replaceOnce = (file, from, to) => {
    const text = fs.readFileSync(file, 'utf8');
    const count = text.split(from).length - 1;
    if (count !== 1) {
        throw new Error(`Expected 1 match in ${file}, found ${count}:\n${from}`);
    }
    fs.writeFileSync(file, text.replace(from, () => to));
};

const VERSION_AND_SIGNING = `
// ---- TurboScratch IDE (added after generating, see android/README.md) ----

// The version comes from desktop/package.json, so the Android app and the
// desktop apps always have the same version number.
def tscVersionName = new groovy.json.JsonSlurper()
        .parse(rootProject.file('../desktop/package.json')).version.toString()

// Android only installs an update when its versionCode is bigger, so it is
// made from the version: major * 1000000 + minor * 10000 + patch * 100, plus
// 99 for a normal version or, for a pre-release, the number it ends in:
// 1.0.0 -> 1000099, 1.1.0-beta -> 1010000, 1.1.0-beta.2 -> 1010002,
// 1.1.0 -> 1010099.
def tscVersionCodeFor = { String version ->
    def match = version =~ /^(\\d+)\\.(\\d+)\\.(\\d+)(-[0-9A-Za-z.-]+)?$/
    if (!match.matches()) {
        throw new GradleException("The version in desktop/package.json (" + version + ") must look " +
                "like 1.2.3, or 1.2.3-beta.4 for a pre-release.")
    }
    int major = match.group(1) as int
    int minor = match.group(2) as int
    int patch = match.group(3) as int
    boolean preRelease = match.group(4) != null
    def number = preRelease ? (match.group(4) =~ /(\\d+)$/) : null
    int last = preRelease ? (number.find() ? (number.group(1) as int) : 0) : 99
    if (major > 2099 || minor > 99 || patch > 99 || (preRelease && last > 98)) {
        throw new GradleException("The version " + version + " is too big for an Android versionCode " +
                "(at most 2099.99.99, and pre-release numbers up to 98).")
    }
    return major * 1000000 + minor * 10000 + patch * 100 + last
}
def tscVersionCode = tscVersionCodeFor(tscVersionName)

// Release signing. The key file and its passwords come ONLY from environment
// variables (or -P Gradle properties) that the GitHub workflow sets from
// secrets. Nothing secret is ever written in this project.
//   ANDROID_KEYSTORE_FILE      path to the .p12 key file
//   ANDROID_KEYSTORE_PASSWORD  its password
//   ANDROID_KEY_ALIAS          the key's name inside the file
//   ANDROID_KEY_PASSWORD       the key's password (the same one for a .p12)
// Without ANDROID_KEYSTORE_FILE the release APK is not signed, unless
// ANDROID_TEST_SIGNING=true: then it is signed with the Android debug key,
// for test builds only (it can't update a real install).
def tscSetting = { String name ->
    def value = project.findProperty(name) ?: System.getenv(name)
    return value ? value.toString() : null
}
def tscKeystoreFile = tscSetting('ANDROID_KEYSTORE_FILE')
def tscTestSigning = tscSetting('ANDROID_TEST_SIGNING') == 'true'
if (tscKeystoreFile) {
    def missing = ['ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'].findAll { !tscSetting(it) }
    if (!missing.isEmpty()) {
        throw new GradleException("ANDROID_KEYSTORE_FILE is set, but these are missing: " + missing.join(', '))
    }
    if (!file(tscKeystoreFile).isFile()) {
        throw new GradleException("ANDROID_KEYSTORE_FILE doesn't point to a file.")
    }
}
// ---- end of TurboScratch IDE additions ----

android {`;

const SIGNING_CONFIG = `    signingConfigs {
        if (tscKeystoreFile) {
            release {
                storeFile file(tscKeystoreFile)
                storeType 'pkcs12'
                storePassword tscSetting('ANDROID_KEYSTORE_PASSWORD')
                keyAlias tscSetting('ANDROID_KEY_ALIAS')
                keyPassword tscSetting('ANDROID_KEY_PASSWORD')
            }
        }
    }
    buildTypes {
        release {
            minifyEnabled true
            if (tscKeystoreFile) {
                signingConfig signingConfigs.release
            } else if (tscTestSigning) {
                signingConfig signingConfigs.debug
            }
        }
    }`;

const main = async () => {
    const twaManifest = await core.TwaManifest.fromFile(MANIFEST_FILE);
    const generator = new core.TwaGenerator();
    generator.imageHelper.fetchIcon = readLocalIcon;
    // Bubblewrap 1.28.1 starts writing these templates without waiting for
    // them to finish. Same code, but waiting, so the patches below always
    // see the finished files.
    generator.applyTemplateList = function (sourceDir, targetDir, fileList, args) {
        return Promise.all(fileList.map(file =>
            this.applyTemplate(path.join(sourceDir, file), path.join(targetDir, file), args)));
    };
    generator.applyJavaTemplates = function (sourceDir, targetDir, packageName, fileList, args) {
        return Promise.all(fileList.map(file =>
            this.applyJavaTemplate(sourceDir, targetDir, packageName, file, args)));
    };

    fs.mkdirSync(outDir, {recursive: true});
    await generator.createTwaProject(outDir, twaManifest, new core.ConsoleLog('bubblewrap'));

    const buildGradle = path.join(outDir, 'app', 'build.gradle');
    replaceOnce(buildGradle, '\nandroid {', VERSION_AND_SIGNING);
    // twa-manifest.json has no version on purpose: it comes from package.json
    replaceOnce(buildGradle,
        'versionCode 1\n        versionName ""',
        'versionCode tscVersionCode\n        versionName tscVersionName');
    replaceOnce(buildGradle,
        '    buildTypes {\n        release {\n            minifyEnabled true\n        }\n    }',
        SIGNING_CONFIG);

    // JCenter is shut down and only forwards to Maven Central for now.
    const topBuildGradle = path.join(outDir, 'build.gradle');
    const topText = fs.readFileSync(topBuildGradle, 'utf8');
    if (topText.split('jcenter()').length !== 3) throw new Error(`Expected jcenter() twice in ${topBuildGradle}`);
    fs.writeFileSync(topBuildGradle, topText.split('jcenter()').join('mavenCentral()'));

    console.log(`Made the Android project in ${outDir}`);
};

main().catch(error => {
    console.error(error);
    process.exit(1);
});
