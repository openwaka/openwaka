import assert from "node:assert/strict";
import { test } from "node:test";

import { deviceKind, deviceName } from "./device-name";

const WEBKIT = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const BLINK = "AppleWebKit/537.36 (KHTML, like Gecko)";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K)";

const AGENTS: [name: string, userAgent: string | null][] = [
  ["Safari on Mac", `${MAC} ${WEBKIT} Version/18.5 Safari/605.1.15`],
  ["Chrome on Mac", `${MAC} ${BLINK} Chrome/143.0.0.0 Safari/537.36`],
  ["Edge on Mac", `${MAC} ${BLINK} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`],
  ["Firefox on Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0"],
  ["Chrome on Windows", `${WINDOWS} ${BLINK} Chrome/143.0.0.0 Safari/537.36`],
  ["Edge on Windows", `${WINDOWS} ${BLINK} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`],
  ["Firefox on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0"],
  ["Opera on Windows", `${WINDOWS} ${BLINK} Chrome/142.0.0.0 Safari/537.36 OPR/126.0.0.0`],
  ["Safari on iPhone", `${IPHONE} ${WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`],
  ["Chrome on iPhone", `${IPHONE} ${WEBKIT} CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1`],
  ["Edge on iPhone", `${IPHONE} ${WEBKIT} Version/18.0 EdgiOS/143.0.3650.75 Mobile/15E148 Safari/604.1`],
  ["Firefox on iPhone", `${IPHONE} ${WEBKIT} FxiOS/146.0 Mobile/15E148 Safari/605.1.15`],
  ["Safari on iPad", `Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) ${WEBKIT} Version/18.5 Mobile/15E148 Safari/604.1`],
  ["Chrome on Android", `${ANDROID} ${BLINK} Chrome/143.0.0.0 Mobile Safari/537.36`],
  ["Edge on Android", `${ANDROID} ${BLINK} Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.0.0`],
  ["Firefox on Android", "Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0"],
  ["Samsung Internet on Android", `${ANDROID} ${BLINK} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`],
  ["Chrome on Linux", `Mozilla/5.0 (X11; Linux x86_64) ${BLINK} Chrome/143.0.0.0 Safari/537.36`],
  ["Chrome on Chromebook", `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${BLINK} Chrome/143.0.0.0 Safari/537.36`],
  // The browser inside another app has cookies of its own, so it must not pass for the phone's browser.
  ["Instagram on iPhone", `${IPHONE} ${WEBKIT} Mobile/15E148 Instagram 410.0.0.29.70 (iPhone16,2; iOS 18_5; en_US; en; scale=3.00; 1290x2796; 780000000)`],
  ["iPhone", `${IPHONE} ${WEBKIT} Mobile/15E148`],
  ["Android", `Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A.250605.031; wv) ${BLINK} Version/4.0 Chrome/143.0.7499.34 Mobile Safari/537.36`],
  // The Setall app, which names its device, and versions from before that.
  ["Setall app on iPhone", "Waka (iPhone)"],
  ["Setall app", "Waka/1 CFNetwork/3860.300.31 Darwin/25.2.0"],
  ["Setall app on iPhone", "Setall (iPhone)"],
  ["Setall app on iPad", "Setall (iPad)"],
  ["Setall app on Mac", "Setall (Mac)"],
  ["Setall app on Windows", "Setall (Windows)"],
  ["Setall app on Android", "Setall (Android)"],
  ["Setall app", "Setall/1 CFNetwork/3860.300.31 Darwin/25.2.0"],
  ["Setall app on Android", "Dalvik/2.1.0 (Linux; U; Android 16; Pixel 9 Build/BP2A.250605.031)"],
  ["Setall app on Windows", "ureq/3.5.2"],
  ["Unknown device", null],
  ["Unknown device", ""],
  ["Unknown device", "curl/8.7.1"],
  ["Unknown device", "Setall (<b>your bank</b>)"],
];

test("names a device by what its user agent really says", () => {
  assert.deepEqual(AGENTS.map(([, userAgent]) => deviceName(deviceKind(userAgent))), AGENTS.map(([name]) => name));
});
