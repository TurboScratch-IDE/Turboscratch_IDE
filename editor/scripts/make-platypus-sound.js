/**
 * @fileoverview
 * Makes the "Platypus" sound (src/lib/default-project/platypus.wav) from scratch, with maths only:
 * no recorded or copied samples, so we own it and it can always be made again.
 *
 * Real platypuses make a low growl, so the sound is a short, friendly, low grumble
 * ("hrrrrm") followed by a cute little squeak ("eek!"), a bit under one second long.
 *
 * Run it with: node scripts/make-platypus-sound.js
 *
 * The output is always the same bytes (the "random" breath noise uses a fixed seed), so the
 * file's MD5 only changes when this script changes. If it does change, put the new MD5 and
 * sample count it prints into src/lib/libraries/tsc-library.js; `npm run test:unit` checks this.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SAMPLE_RATE = 22050;
// Peak level of the finished sound: -1 dBFS leaves a little room so it never clips after resampling
const PEAK_DBFS = -1;

const GROWL_START = 0;
const GROWL_LENGTH = 0.56;
const SQUEAK_START = 0.62;
const SQUEAK_LENGTH = 0.2;
// Short bit of silence after the squeak so its fade-out is not cut off
const TOTAL_LENGTH = 0.84;

// How much of the plain low rumble and of the breath noise goes into the growl
const CHEST = 0.2;
const BREATH = 0.3;

const OUTPUT = path.join(__dirname, '..', 'src', 'lib', 'default-project', 'platypus.wav');

/**
 * Small seeded random number generator (mulberry32). Math.random() would make a different
 * file (and a different MD5) every run.
 * @param {number} seed Any 32-bit number.
 * @returns {function(): number} Returns numbers from 0 (inclusive) to 1 (exclusive).
 */
const makeRandom = seed => {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

/**
 * Smooth 0 -> 1 curve (half a cosine). Used for fades, so the sound starts and stops without clicks.
 * @param {number} x Position, clamped to 0..1.
 * @returns {number} 0..1
 */
const smoothStep = x => {
    const clamped = Math.min(1, Math.max(0, x));
    return 0.5 - (0.5 * Math.cos(Math.PI * clamped));
};

/**
 * Scales samples so the loudest one is exactly `peak` (in place).
 * @param {Float64Array} samples Sound to scale.
 * @param {number} peak Wanted loudest value.
 * @returns {Float64Array} The same array.
 */
const normalise = (samples, peak) => {
    let max = 0;
    for (const value of samples) max = Math.max(max, Math.abs(value));
    for (let i = 0; i < samples.length; i++) samples[i] = samples[i] / max * peak;
    return samples;
};

/**
 * Band-pass filter (the usual "biquad" from the Audio EQ Cookbook) whose centre can move while it runs.
 * Two of these shape the growl like a throat and mouth would (they are the "formants" of the voice).
 */
class BandPass {
    constructor () {
        this.x1 = 0;
        this.x2 = 0;
        this.y1 = 0;
        this.y2 = 0;
    }
    process (input, frequency, q) {
        const w0 = 2 * Math.PI * frequency / SAMPLE_RATE;
        const alpha = Math.sin(w0) / (2 * q);
        const a0 = 1 + alpha;
        const output = (
            (alpha * input) -
            (alpha * this.x2) +
            (2 * Math.cos(w0) * this.y1) -
            ((1 - alpha) * this.y2)
        ) / a0;
        this.x2 = this.x1;
        this.x1 = input;
        this.y2 = this.y1;
        this.y1 = output;
        return output;
    }
}

/**
 * The low, friendly growl: a buzzing voice around 95-130 Hz whose loudness flutters about 26 times
 * a second. That flutter is what makes it sound like a rolled "grrr" instead of a plain hum.
 * @returns {Float64Array} The growl, loudest point scaled to 1.
 */
const makeGrowl = () => {
    const length = Math.round(GROWL_LENGTH * SAMPLE_RATE);
    const out = new Float64Array(length);
    const random = makeRandom(0x9A7B);
    const formant1 = new BandPass();
    const formant2 = new BandPass();
    const breathFilter = new BandPass();
    let phase = 0;
    let wobble = 0;
    let chest = 0;
    for (let i = 0; i < length; i++) {
        const t = i / SAMPLE_RATE;
        const u = t / GROWL_LENGTH;

        // Pitch goes up a little and back down, like a grumbly "hrrrm", plus a small random
        // wobble so it sounds alive rather than like a machine.
        wobble += ((random() - 0.5) * 0.6) - (wobble * 0.002);
        const pitch = 105 + (30 * Math.sin(Math.PI * Math.pow(u, 0.8))) - (12 * u) + (wobble * 0.5);
        phase += 2 * Math.PI * pitch / SAMPLE_RATE;

        // Buzzy voice: many harmonics, getting quieter higher up. Stopping below 5000 Hz keeps
        // everything under half the sample rate, so nothing folds back as harsh noise.
        let voice = 0;
        const harmonics = Math.floor(5000 / pitch);
        for (let k = 1; k <= harmonics; k++) {
            voice += Math.sin(k * phase) / Math.pow(k, 1.1);
        }
        // A soft tone an octave lower adds to the "growly" feel
        voice += 0.3 * Math.sin(phase / 2);

        // The rolled "rrr" flutter (amplitude dips 26 times a second)
        const flutter = 1 - (0.5 * Math.pow(0.5 + (0.5 * Math.cos(2 * Math.PI * 26 * t)), 2));

        // Throat and mouth: two moving resonances (like saying "oh" then "uh"), plus some of the
        // low rumble straight from the chest (a gentle low-pass filter).
        const mouth = (
            formant1.process(voice, 420 + (100 * u), 3) +
            (0.8 * formant2.process(voice, 1000 + (200 * Math.sin(Math.PI * u)), 5))
        );
        chest += (voice - chest) * (2 * Math.PI * 300 / SAMPLE_RATE);
        // A little breath noise
        const breath = BREATH * breathFilter.process((random() * 2) - 1, 900, 1.2);

        const envelope = (
            smoothStep(t / 0.045) *
            smoothStep((GROWL_LENGTH - t) / 0.13) *
            (0.85 + (0.15 * Math.sin(Math.PI * u)))
        );
        out[i] = (mouth + (CHEST * chest) + breath) * flutter * envelope;
    }

    // Remove any very low "DC" offset (a gentle 25 Hz high-pass filter), so the wave stays centred on 0
    const r = 1 - (2 * Math.PI * 25 / SAMPLE_RATE);
    let lastIn = 0;
    let lastOut = 0;
    for (let i = 0; i < length; i++) {
        const value = out[i] - lastIn + (r * lastOut);
        lastIn = out[i];
        lastOut = value;
        out[i] = value;
    }

    return normalise(out, 1);
};

/**
 * The cute squeak: a quick upward whistle from 1250 Hz to about 2350 Hz with a little vibrato,
 * then falling slightly as it fades.
 * @returns {Float64Array} The squeak, loudest point scaled to 1.
 */
const makeSqueak = () => {
    const length = Math.round(SQUEAK_LENGTH * SAMPLE_RATE);
    const out = new Float64Array(length);
    let phase = 0;
    for (let i = 0; i < length; i++) {
        const t = i / SAMPLE_RATE;
        const rise = 1 - Math.exp(-t / 0.018);
        const vibrato = 1 + (0.025 * Math.sin(2 * Math.PI * 16 * t) * smoothStep((t - 0.04) / 0.03));
        const pitch = ((1250 + (1100 * rise)) - (300 * (t / SQUEAK_LENGTH))) * vibrato;
        phase += 2 * Math.PI * pitch / SAMPLE_RATE;
        const tone = Math.sin(phase) + (0.22 * Math.sin(2 * phase)) + (0.06 * Math.sin(3 * phase));
        const envelope = smoothStep(t / 0.006) * smoothStep((SQUEAK_LENGTH - t) / 0.07);
        out[i] = tone * envelope;
    }
    return normalise(out, 1);
};

/**
 * Builds the whole sound: growl, short pause, squeak.
 * @returns {Float64Array} Samples from -1 to 1, peak at PEAK_DBFS.
 */
const makeSound = () => {
    const out = new Float64Array(Math.round(TOTAL_LENGTH * SAMPLE_RATE));
    const mixIn = (part, start, gain) => {
        const offset = Math.round(start * SAMPLE_RATE);
        for (let i = 0; i < part.length; i++) out[offset + i] += part[i] * gain;
    };
    mixIn(makeGrowl(), GROWL_START, 1);
    // High sounds seem louder to our ears, so the squeak is quieter than the growl
    mixIn(makeSqueak(), SQUEAK_START, 0.3);
    return normalise(out, Math.pow(10, PEAK_DBFS / 20));
};

/**
 * Turns samples into a 16-bit mono PCM WAV file (the plainest kind, which every browser can play).
 * @param {Float64Array} samples Samples from -1 to 1.
 * @returns {Buffer} The WAV file.
 */
const encodeWav = samples => {
    const dataSize = samples.length * 2;
    const wav = Buffer.alloc(44 + dataSize);
    wav.write('RIFF', 0, 'ascii');
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write('WAVE', 8, 'ascii');
    wav.write('fmt ', 12, 'ascii');
    wav.writeUInt32LE(16, 16); // size of the format part
    wav.writeUInt16LE(1, 20); // 1 = plain PCM
    wav.writeUInt16LE(1, 22); // mono
    wav.writeUInt32LE(SAMPLE_RATE, 24);
    wav.writeUInt32LE(SAMPLE_RATE * 2, 28); // bytes per second
    wav.writeUInt16LE(2, 32); // bytes per sample frame
    wav.writeUInt16LE(16, 34); // bits per sample
    wav.write('data', 36, 'ascii');
    wav.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
        wav.writeInt16LE(value, 44 + (i * 2));
    }
    return wav;
};

/**
 * Numbers to check the sound by, since we can't listen to it here.
 * @param {Float64Array} samples Samples from -1 to 1.
 * @returns {object} peak and RMS in dBFS, DC offset, length, biggest jump between samples, etc.
 */
const describe = samples => {
    let peak = 0;
    let sum = 0;
    let squares = 0;
    let biggestJump = 0;
    let bad = 0;
    for (let i = 0; i < samples.length; i++) {
        const value = samples[i];
        if (!Number.isFinite(value)) bad++;
        peak = Math.max(peak, Math.abs(value));
        sum += value;
        squares += value * value;
        if (i > 0) biggestJump = Math.max(biggestJump, Math.abs(value - samples[i - 1]));
    }
    return {
        sampleCount: samples.length,
        seconds: samples.length / SAMPLE_RATE,
        peakDbfs: 20 * Math.log10(peak),
        rmsDbfs: 10 * Math.log10(squares / samples.length),
        dcOffset: sum / samples.length,
        notNumbers: bad,
        first: samples[0],
        last: samples[samples.length - 1],
        biggestJump
    };
};

const run = () => {
    const samples = makeSound();
    const info = describe(samples);
    if (info.notNumbers > 0) throw new Error('The sound has broken (NaN) samples');
    const wav = encodeWav(samples);
    fs.writeFileSync(OUTPUT, wav);
    const md5 = crypto.createHash('md5').update(wav)
        .digest('hex');
    console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)}`);
    console.log(`  md5:          ${md5}`);
    console.log(`  rate:         ${SAMPLE_RATE} Hz, mono, 16-bit`);
    console.log(`  sampleCount:  ${info.sampleCount} (${info.seconds.toFixed(3)} s)`);
    console.log(`  peak:         ${info.peakDbfs.toFixed(2)} dBFS`);
    console.log(`  loudness:     ${info.rmsDbfs.toFixed(2)} dBFS RMS`);
    console.log(`  DC offset:    ${info.dcOffset.toExponential(2)}`);
    console.log(`  first / last: ${info.first} / ${info.last}`);
    console.log(`  biggest jump between two samples: ${info.biggestJump.toFixed(3)}`);
};

run();
