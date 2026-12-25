import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BRIGHT_BRIGHTNESS_THRESHOLD,
  DARK_BRIGHTNESS_THRESHOLD,
  PRE_EXAM_TOO_DARK_MESSAGE,
  TOO_BRIGHT_MESSAGE,
  classifyLuminance,
  computeWeightedLuminance,
} from "./lighting-check";

function makeRgbaFrame(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number, number?]
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const [r, g, b, a = 255] = fill(x, y);
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  return data;
}

describe("lighting-check pure helpers", () => {
  it("classifies dark, good, and overly bright frames accurately", () => {
    const dark = classifyLuminance(DARK_BRIGHTNESS_THRESHOLD - 1);
    assert.equal(dark.status, "too_dark");
    assert.equal(dark.message, PRE_EXAM_TOO_DARK_MESSAGE);

    const exactGoodLow = classifyLuminance(DARK_BRIGHTNESS_THRESHOLD);
    assert.equal(exactGoodLow.status, "good");

    const exactGoodHigh = classifyLuminance(BRIGHT_BRIGHTNESS_THRESHOLD);
    assert.equal(exactGoodHigh.status, "good");

    const bright = classifyLuminance(BRIGHT_BRIGHTNESS_THRESHOLD + 1);
    assert.equal(bright.status, "too_bright");
    assert.equal(bright.message, TOO_BRIGHT_MESSAGE);
  });

  it("uses perceived luminance formula (0.299*R + 0.587*G + 0.114*B)", () => {
    const pureGreen = makeRgbaFrame(10, 10, () => [0, 200, 0]);
    assert.equal(computeWeightedLuminance(pureGreen, 10, 10), Math.round(0.587 * 200));

    const pureBlue = makeRgbaFrame(10, 10, () => [0, 0, 200]);
    assert.equal(computeWeightedLuminance(pureBlue, 10, 10), Math.round(0.114 * 200));
  });

  it("weights center 60% face area more heavily than outer border", () => {
    // Dark center face against bright white background
    const backlit = makeRgbaFrame(10, 10, (x, y) => {
      const inCenter = x >= 2 && x <= 8 && y >= 2 && y <= 8;
      return inCenter ? [20, 20, 20] : [245, 245, 245];
    });
    // Uniform unweighted average would be much higher than center-weighted result
    const weighted = computeWeightedLuminance(backlit, 10, 10);
    assert.ok(weighted < 110, `Expected center-weighted luminance < 110, got ${weighted}`);
  });

  it("handles empty or zero-dimension buffers safely", () => {
    assert.equal(computeWeightedLuminance(new Uint8ClampedArray(0), 0, 0), 0);
    assert.equal(computeWeightedLuminance([], 64, 48), 0);
  });
});
