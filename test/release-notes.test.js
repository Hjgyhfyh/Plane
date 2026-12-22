import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseReleaseNotes } from "../release-notes.js";

/**
 * @typedef {{ type: "heading", level: number, children: any[] }} TestHeadingBlock
 * @typedef {{ type: "paragraph", children: any[] }} TestParagraphBlock
 * @typedef {{ type: "code", language: string, text: string }} TestCodeBlock
 * @typedef {{ type: "list", ordered: boolean, start: number, items: { blocks: any[] }[] }} TestListBlock
 * @typedef {TestHeadingBlock | TestParagraphBlock | TestCodeBlock | TestListBlock} TestBlock
 */

/** @param {any[]} nodes @returns {string} */
function textOf(nodes) {
  return nodes.map((node) => {
    if (node.type === "text" || node.type === "code") return node.value;
    return textOf(node.children);
  }).join("");
}

/** @param {any[]} nodes @param {(node: any) => void} visit */
function walkInline(nodes, visit) {
  for (const node of nodes) {
    visit(node);
    if (node.children) walkInline(node.children, visit);
  }
}

/** @param {TestBlock[]} blocks @returns {string[]} */
function allInlineTypes(blocks) {
  const types = new Set();
  const visitBlock = (block) => {
    if (block.children) walkInline(block.children, (node) => types.add(`inline:${node.type}`));
    if (block.type === "list") {
      for (const item of block.items) for (const child of item.blocks) visitBlock(child);
    }
  };
  for (const block of blocks) {
    types.add(`block:${block.type}`);
    visitBlock(block);
  }
  return [...types].sort();
}

test("parses the explicit Markdown subset into structural blocks and inline spans", () => {
  const blocks = parseReleaseNotes([
    "## What's new",
    "",
    "Plane now **shows** _formatted_ notes and `inline **code**` safely.",
    "",
    "- First item with **bold**",
    "- Second item with `## literal`",
    "  - Nested item",
    "",
    "3. Third item",
    "4. Fourth item",
    "",
    "```js",
    "const value = \"**not bold** ## not heading\";",
    "<img src=\"https://example.invalid/x\">",
    "```",
    "",
    "### Fixes ##",
  ].join("\n"));

  assert.deepEqual(blocks.map((block) => block.type), ["heading", "paragraph", "list", "list", "code", "heading"]);
  const [heading, paragraph, unordered, ordered, code, fixes] =
    /** @type {[TestHeadingBlock, TestParagraphBlock, TestListBlock, TestListBlock, TestCodeBlock, TestHeadingBlock]} */ (blocks);

  assert.equal(heading.level, 2);
  assert.equal(textOf(heading.children), "What's new");

  assert.equal(textOf(paragraph.children), "Plane now shows formatted notes and inline **code** safely.");
  assert.deepEqual(paragraph.children.map((node) => node.type), ["text", "strong", "text", "em", "text", "code", "text"]);
  assert.equal(textOf((/** @type {TestParagraphBlock} */ (parseReleaseNotes("*a **b** c*")[0])).children), "a b c");
  const inlineCode = paragraph.children.find((node) => node.type === "code");
  assert.equal(inlineCode.value, "inline **code**");
  const strong = paragraph.children.find((node) => node.type === "strong");
  assert.equal(textOf(strong.children), "shows");
  const em = paragraph.children.find((node) => node.type === "em");
  assert.equal(textOf(em.children), "formatted");

  assert.equal(unordered.ordered, false);
  assert.equal(unordered.items.length, 2);
  assert.deepEqual(unordered.items[0].blocks.map((block) => block.type), ["paragraph"]);
  assert.equal(textOf(unordered.items[0].blocks[0].children), "First item with bold");
  assert.deepEqual(unordered.items[1].blocks.map((block) => block.type), ["paragraph", "list"]);
  const inlineLiteral = unordered.items[1].blocks[0].children.find((node) => node.type === "code");
  assert.equal(inlineLiteral.value, "## literal");
  const nested = unordered.items[1].blocks[1];
  assert.equal(nested.ordered, false);
  assert.equal(textOf(nested.items[0].blocks[0].children), "Nested item");

  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3);
  assert.deepEqual(ordered.items.map((item) => textOf(item.blocks[0].children)), ["Third item", "Fourth item"]);

  assert.equal(code.type, "code");
  assert.equal(code.language, "js");
  assert.equal(code.text, [
    "const value = \"**not bold** ## not heading\";",
    "<img src=\"https://example.invalid/x\">",
  ].join("\n"));

  assert.equal(fixes.level, 3);
  assert.equal(textOf(fixes.children), "Fixes");
});

test("preserves code symbols in inline and fenced code while formatting elsewhere", () => {
  const blocks = parseReleaseNotes([
    "Use `` `code` **x** ## [a](b) <b> `` and `~~not struck~~` outside.",
    "",
    "~~~md",
    "## heading",
    "**bold** _em_ - item [link](https://example.invalid) ![img](https://example.invalid/a.png)",
    "<script>alert('x')</script> & <b>raw</b>",
    "~~~",
  ].join("\n"));
  assert.equal(blocks.length, 2);
  const paragraph = /** @type {TestParagraphBlock} */ (blocks[0]);
  const codes = [];
  walkInline(paragraph.children, (node) => {
    if (node.type === "code") codes.push(node.value);
  });
  assert.deepEqual(codes, ["`code` **x** ## [a](b) <b>", "~~not struck~~"]);
  assert.equal(blocks[1].type, "code");
  assert.equal(blocks[1].language, "md");
  assert.equal(blocks[1].text, [
    "## heading",
    "**bold** _em_ - item [link](https://example.invalid) ![img](https://example.invalid/a.png)",
    "<script>alert('x')</script> & <b>raw</b>",
  ].join("\n"));
});

test("keeps raw HTML, Markdown links, images and autolinks inert text", () => {
  const source = [
    "<img src=\"https://example.invalid/release\" onerror=\"alert(1)\">",
    "[Link](https://example.invalid/) ![image](https://example.invalid/a.png)",
    "<https://example.invalid/auto> https://example.invalid/bare",
    "<script>alert(1)</script> <iframe src=\"https://example.invalid\"></iframe>",
  ].join("\n");
  const blocks = parseReleaseNotes(source);
  assert.deepEqual(allInlineTypes(blocks), ["block:paragraph", "inline:text"]);
  const paragraph = /** @type {TestParagraphBlock} */ (blocks[0]);
  assert.equal(textOf(paragraph.children), source);
  assert.equal(paragraph.children.length, 1);
  assert.equal(paragraph.children[0].type, "text");
});

test("malformed Markdown stays readable and never throws", () => {
  const samples = [
    "**bold *still",
    "Unclosed `inline code and *em",
    "- item\n  continuation\n* mismatched\n\nplain",
    "```js\nconst value = 1;",
    "2 * 3 = 6; snake_case_name and foo__bar__baz; __init__",
    "---\n#hashtag\n####### seven hashes\n> quote",
    "\n\n   \n",
    "##   \n###\n",
    "Смешанный текст **жирный** 中文段落 _курсив_ 日本語",
    "\u0000\u0001 control",
  ];
  for (const source of samples) {
    const blocks = parseReleaseNotes(source);
    assert.ok(Array.isArray(blocks), source);
    const visible = blocks.map((block) => {
      if (block.type === "code") return block.text;
      if (block.type === "list") return block.items.map((item) => item.blocks.map((child) =>
        child.type === "paragraph" || child.type === "heading" ? textOf(child.children) : "")).join("");
      return textOf(block.children);
    }).join("\n");
    if (source.trim() && /\S/.test(source)) assert.ok(visible.replace(/\s/g, "").length > 0 || blocks.length === 0, source);
  }

  const literal = parseReleaseNotes("2 * 3 = 6; snake_case_name and foo__bar__baz; __init__");
  assert.equal(textOf((/** @type {TestParagraphBlock} */ (literal[0])).children), "2 * 3 = 6; snake_case_name and foo__bar__baz; init");
  assert.deepEqual(allInlineTypes(parseReleaseNotes("Unclosed `inline code and *em")), ["block:paragraph", "inline:text"]);

  const unclosedFence = parseReleaseNotes("```js\nconst value = 1; **not bold**\n## still code");
  assert.equal(unclosedFence[0].type, "code");
  assert.equal(unclosedFence[0].text, "const value = 1; **not bold**\n## still code");

  const rule = parseReleaseNotes("---\n#hashtag");
  assert.deepEqual(rule.map((block) => block.type), ["paragraph"]);
  assert.equal(textOf((/** @type {TestParagraphBlock} */ (rule[0])).children), "---\n#hashtag");
});

test("empty, missing and non-string notes produce no blocks", () => {
  for (const source of ["", "   \n\t\r\n", null, undefined, 42, {}, []]) {
    assert.deepEqual(parseReleaseNotes(source), []);
  }
});

test("supports CRLF, headings, lists and mixed content without breaking limits", () => {
  const crlf = parseReleaseNotes("# Title\r\n\r\n- one\r\n- two\r\n");
  assert.deepEqual(crlf.map((block) => block.type), ["heading", "list"]);
  assert.equal(textOf((/** @type {TestHeadingBlock} */ (crlf[0])).children), "Title");

  const huge = [
    "## Long release",
    "",
    "A".repeat(8000),
    "",
    ...Array.from({ length: 60 }, (_, index) => `- Item ${index} with **bold** and \`code ${index}\``),
    "",
    "```",
    "X".repeat(1000),
    "```",
  ].join("\n");
  assert.ok(huge.length <= 12_000, `fixture ${huge.length}`);
  const started = performance.now();
  const blocks = parseReleaseNotes(huge);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 1000, `took ${elapsed}ms`);
  assert.equal(blocks[0].type, "heading");
  assert.equal(blocks[1].type, "paragraph");
  assert.equal((/** @type {TestParagraphBlock} */ (blocks[1])).children[0].value.length, 8000);
  assert.equal(blocks[2].type, "list");
  assert.equal((/** @type {TestListBlock} */ (blocks[2])).items.length, 60);
  assert.equal(blocks[3].type, "code");
  assert.equal((/** @type {TestCodeBlock} */ (blocks[3])).text.length, 1000);

  const tooManyItems = parseReleaseNotes("- item\n".repeat(2500));
  assert.equal(tooManyItems.length, 1);
  assert.equal(tooManyItems[0].type, "paragraph");
  assert.equal(tooManyItems[0].children.length, 1);
  assert.equal(tooManyItems[0].children[0].type, "text");
  assert.match(tooManyItems[0].children[0].value, /- item/);

  const stars = parseReleaseNotes("*".repeat(12_000));
  assert.ok(stars.length > 0);
  const startedStars = performance.now();
  parseReleaseNotes("*a".repeat(6000));
  parseReleaseNotes("`".repeat(12_000));
  assert.ok(performance.now() - startedStars < 1000);
});

test("release updates renderer uses only the inert renderer and styled accessible dialog", async () => {
  const [component, desktopCss, styleCss] = await Promise.all([
    readFile(new URL("../ReleaseUpdates.jsx", import.meta.url), "utf8"),
    readFile(new URL("../desktop.css", import.meta.url), "utf8"),
    readFile(new URL("../style.css", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(component, /dangerouslySetInnerHTML/);
  assert.doesNotMatch(component, /<a[\s>]/);
  assert.doesNotMatch(component, /<img[\s>]/);
  assert.doesNotMatch(component, /\bhref\s*=/);
  assert.doesNotMatch(component, /window\.open|location\.href/);
  assert.match(component, /import \{ parseReleaseNotes \} from "\.\/release-notes\.js"/);
  assert.match(component, /parseReleaseNotes\(/);
  assert.match(component, /className="release-notes"/);
  assert.match(component, /showModal\(\)/);
  assert.match(component, /closeButton\.current\?\.focus\(\)/);
  assert.match(component, /controls\.openReleases\(\)/);

  const dialogRule = /\.release-dialog\s*\{([^}]*)\}/.exec(desktopCss)?.[1] ?? "";
  assert.match(dialogRule, /overflow:\s*auto/);
  assert.match(dialogRule, /scrollbar-color:\s*var\(--scrollbar-thumb\)\s+transparent/);
  assert.match(dialogRule, /scrollbar-width:\s*thin/);
  assert.match(dialogRule, /overscroll-behavior:\s*contain/);
  assert.match(desktopCss, /\.release-notes pre\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(desktopCss, /\.release-notes pre\s*\{[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+transparent/);
  assert.match(desktopCss, /\.release-notes\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(desktopCss, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(desktopCss, /\.primary:hover/);
  assert.doesNotMatch(styleCss, /\.release-dialog/);
});
