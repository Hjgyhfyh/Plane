import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

export function decodePng(buffer) {
  assert.equal(buffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "Not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      assert.equal(data[8], 8, "Expected an 8-bit PNG");
      colorType = data[9];
      assert.ok(colorType === 2 || colorType === 6, `Unsupported PNG color type ${colorType}`);
      assert.equal(data[12], 0, "Interlaced PNG is not supported");
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  let position = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[position++];
    const row = raw.subarray(position, position + stride);
    position += stride;
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const byte = row[x];
      const left = x >= channels ? out[x - channels] : 0;
      const up = previous ? previous[x] : 0;
      const upLeft = previous && x >= channels ? previous[x - channels] : 0;
      let value;
      if (filter === 0) value = byte;
      else if (filter === 1) value = byte + left;
      else if (filter === 2) value = byte + up;
      else if (filter === 3) value = byte + ((left + up) >> 1);
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const da = Math.abs(estimate - left);
        const db = Math.abs(estimate - up);
        const dc = Math.abs(estimate - upLeft);
        value = byte + (da <= db && da <= dc ? left : db <= dc ? up : upLeft);
      } else {
        throw new Error(`Unsupported PNG filter ${filter}`);
      }
      out[x] = value & 255;
    }
  }
  return { width, height, channels, pixels };
}

function pixelAt(image, x, y) {
  const index = (y * image.width + x) * image.channels;
  return { r: image.pixels[index], g: image.pixels[index + 1], b: image.pixels[index + 2] };
}

function channelLuminance(value) {
  const normalized = value / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

export function luminance({ r, g, b }) {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

export function contrastRatio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

export function parseRgb(text) {
  const match = /^rgba?\(([^)]+)\)$/i.exec(text.trim());
  if (!match) throw new Error(`Unsupported color: ${text}`);
  const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
}

export function composite(foreground, background, alpha = foreground.a ?? 1) {
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
  };
}

async function hideElementContent(page, selector) {
  return await page.evaluate((sel) => {
    const element = document.querySelector(sel);
    const previous = element.getAttribute("style");
    element.style.setProperty("color", "transparent", "important");
    for (const child of element.querySelectorAll("svg")) {
      child.style.setProperty("visibility", "hidden", "important");
    }
    return previous ?? "";
  }, selector);
}

async function restoreElementContent(page, selector, previous) {
  await page.evaluate(([sel, value]) => {
    const element = document.querySelector(sel);
    if (value) element.setAttribute("style", value);
    else element.removeAttribute("style");
    for (const child of element.querySelectorAll("svg")) child.style.removeProperty("visibility");
  }, [selector, previous]);
}

export async function measureButton(page, selector) {
  const locator = page.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  const computed = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      opacity: Number(style.opacity),
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      cursor: style.cursor,
      borderColor: style.borderColor,
      boxShadow: style.boxShadow,
      text: element.textContent.trim(),
      disabled: element.disabled,
      ariaBusy: element.getAttribute("aria-busy"),
    };
  });
  const box = await locator.boundingBox();
  const previousStyle = await hideElementContent(page, selector);
  const backgroundShot = decodePng(await locator.screenshot());
  let backdropShot = null;
  if (computed.opacity < 1) {
    await setVisibility(page, selector, "hidden");
    backdropShot = decodePng(await page.screenshot({
      clip: { x: box.x, y: box.y, width: box.width, height: box.height },
    }));
    await setVisibility(page, selector, "visible");
  }
  await restoreElementContent(page, selector, previousStyle);
  const textColor = parseRgb(computed.color);
  const inset = Math.min(3, Math.floor(Math.min(backgroundShot.width, backgroundShot.height) / 4));
  const xPoints = [0.12, 0.3, 0.5, 0.7, 0.88].map((fraction) =>
    Math.max(0, Math.min(backgroundShot.width - 1, Math.round(inset + (backgroundShot.width - 1 - 2 * inset) * fraction))));
  const yPoints = [0.25, 0.5, 0.75].map((fraction) =>
    Math.max(0, Math.min(backgroundShot.height - 1, Math.round(inset + (backgroundShot.height - 1 - 2 * inset) * fraction))));
  let minimum = Infinity;
  let worst = null;
  for (const x of xPoints) {
    for (const y of yPoints) {
      const background = pixelAt(backgroundShot, x, y);
      let foreground;
      if (computed.opacity < 1) {
        const backdrop = pixelAt(backdropShot, x, y);
        foreground = composite(textColor, backdrop, computed.opacity);
      } else {
        foreground = composite(textColor, background);
      }
      const ratio = contrastRatio(foreground, background);
      if (ratio < minimum) {
        minimum = ratio;
        worst = { x, y, background, foreground };
      }
    }
  }
  return { ...computed, contrast: minimum, worst };
}

async function setVisibility(page, selector, value) {
  await page.evaluate(([sel, visibility]) => {
    const element = document.querySelector(sel);
    if (visibility === "visible") element.style.removeProperty("visibility");
    else element.style.setProperty("visibility", visibility, "important");
  }, [selector, value]);
}
