import React from "react";
import { createRoot } from "react-dom/client";
import { ReleaseUpdates } from "../ReleaseUpdates.jsx";
import "../theme.css";
import "../style.css";
import "../desktop.css";

const longCode = Array.from({ length: 25 }, (_, index) =>
  `line ${index}: ${"x".repeat(180)} **not bold** ## not heading`).join("\n");
const longWord = "W".repeat(400);
const notes = [
  "## What changed",
  "",
  `A long paragraph with **bold**, *italic*, \`inline **code** ##\` and an unbroken ${longWord}.`,
  "",
  "- First item with **bold**",
  "- Second item with `code`",
  "  - Nested item",
  "",
  "1. Ordered one",
  "2. Ordered two",
  "",
  "```js",
  longCode,
  "```",
  "",
  "<img src=\"https://external.invalid/image.png\">",
  "[Link](https://external.invalid/) ![picture](https://external.invalid/p.png)",
  "<https://external.invalid/auto>",
  "",
  ...Array.from({ length: 30 }, (_, index) => `- filler line ${index} to make the dialog scroll at 535 px`),
].join("\n");
const status = {
  currentVersion: "1.1.0",
  availableVersion: "2.0.0",
  lastCheckedAt: Date.parse("2026-01-02T10:00:00Z"),
  releases: [
    { version: "2.0.0", publishedAt: Date.parse("2026-01-02T10:00:00Z"), notes },
    { version: "1.9.0", publishedAt: Date.parse("2026-01-01T10:00:00Z"), notes: "" },
    {
      version: "1.8.0",
      publishedAt: Date.parse("2025-12-31T10:00:00Z"),
      notes: "**broken *markup\n\n- item\n  - nested\n\n```\nunclosed **fence",
    },
  ],
};
/** @type {Pick<PlaneDesktopApi, "releaseStatus" | "checkReleases" | "openReleases">} */
const controls = {
  releaseStatus: async () => status,
  checkReleases: async () => status,
  openReleases: async () => true,
};

createRoot(document.getElementById("root")).render(
  <ReleaseUpdates locale="en" controls={controls} onOpen={() => {}} />,
);
