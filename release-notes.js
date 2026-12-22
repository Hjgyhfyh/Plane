/**
 * Limited Markdown parser for release notes.
 *
 * Security model: the parser only produces inert text and an explicit allowlist of blocks
 * (headings, paragraphs, lists, fenced code) and inline spans (strong, emphasis, code).
 * Raw HTML, Markdown links/images and autolinks are never interpreted: they stay plain text
 * nodes, and the React renderer never injects HTML. Unexpected malformed input falls back to
 * one readable paragraph instead of throwing.
 *
 * @typedef {{ type: "text", value: string }} TextNode
 * @typedef {{ type: "code", value: string }} CodeNode
 * @typedef {{ type: "strong" | "em", children: InlineNode[] }} EmphasisNode
 * @typedef {TextNode | CodeNode | EmphasisNode} InlineNode
 * @typedef {{ type: "heading", level: number, children: InlineNode[] }} HeadingBlock
 * @typedef {{ type: "paragraph", children: InlineNode[] }} ParagraphBlock
 * @typedef {{ type: "code", language: string, text: string }} CodeBlock
 * @typedef {{ type: "list", ordered: boolean, start: number, items: ListItem[] }} ListBlock
 * @typedef {{ blocks: Block[] }} ListItem
 * @typedef {HeadingBlock | ParagraphBlock | CodeBlock | ListBlock} Block
 * @typedef {{ nodes: number, blocks: number, listItems: number }} ParseState
 */

const MAX_INLINE_DEPTH = 12;
const MAX_BLOCK_DEPTH = 8;
const MAX_BLOCKS = 1000;
const MAX_LIST_ITEMS = 1000;
const MAX_NODES = 12000;

class ReleaseFormatLimit extends Error {}

/** @returns {never} */
function fail() {
  throw new ReleaseFormatLimit("Release notes exceed the formatting limit");
}

/** @param {ParseState} state */
function addNode(state) {
  state.nodes += 1;
  if (state.nodes > MAX_NODES) fail();
}

/** @param {ParseState} state */
function addBlock(state) {
  state.blocks += 1;
  if (state.blocks > MAX_BLOCKS) fail();
}

/** @param {ParseState} state */
function addItem(state) {
  state.listItems += 1;
  if (state.listItems > MAX_LIST_ITEMS) fail();
}

/** @param {string} line */
function isBlank(line) {
  return /^[ \t]*$/.test(line);
}

/** @param {string} line */
function leadingIndent(line) {
  let width = 0;
  for (let index = 0; index < line.length; index += 1) {
    if (line[index] === " ") width += 1;
    else if (line[index] === "\t") width += 4 - (width % 4);
    else break;
  }
  return width;
}

/**
 * @param {string} line
 * @param {number} amount
 */
function dedent(line, amount) {
  let width = 0;
  let index = 0;
  while (index < line.length && width < amount) {
    if (line[index] === " ") {
      width += 1;
      index += 1;
    } else if (line[index] === "\t") {
      width += 4 - (width % 4);
      index += 1;
    } else {
      break;
    }
  }
  return line.slice(index);
}

/** @param {string} line */
function fenceStart(line) {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  if (match[2][0] === "`" && match[3].includes("`")) return null;
  return {
    indent: match[1].length,
    char: match[2][0],
    length: match[2].length,
    info: match[3].trim(),
  };
}

/**
 * @param {string} line
 * @param {{ indent: number, char: string, length: number, info: string }} fence
 */
function fenceClose(line, fence) {
  const match = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(match && match[2][0] === fence.char && match[2].length >= fence.length);
}

/**
 * @param {string} line
 * @param {number} indent
 */
function stripFenceIndent(line, indent) {
  let index = 0;
  while (index < indent && line[index] === " ") index += 1;
  return line.slice(index);
}

/** @param {string} line */
function headingStart(line) {
  const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
  if (!match) return null;
  const text = (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
  if (!text) return null;
  return { level: match[1].length, text };
}

/** @param {string} line */
function isThematicBreak(line) {
  return /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(line);
}

/** @param {string} line */
function listMarker(line) {
  if (isThematicBreak(line)) return null;
  const match = /^( {0,3})([-+*]|(\d{1,9})[.)])([ \t]*)(.*)$/.exec(line);
  if (!match) return null;
  const spaces = match[4];
  const rest = match[5];
  if (rest !== "" && spaces === "") return null;
  const marker = match[2];
  const ordered = match[3] !== undefined;
  const start = ordered ? Math.min(999_999_999, Math.max(1, Number(match[3]))) : 1;
  const indent = match[1].length;
  const contentIndent = indent + marker.length + Math.min(Math.max(spaces.length, 1), 4);
  return { indent, ordered, start, marker, contentIndent, rest };
}

/** @param {string} char */
function isWordChar(char) {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

/**
 * @param {string} text
 * @param {number} from
 * @param {number} runLength
 */
function findBacktickClose(text, from, runLength) {
  let index = from;
  while (index < text.length) {
    if (text[index] === "`") {
      let run = 1;
      while (text[index + run] === "`") run += 1;
      if (run === runLength) return index;
      index += run;
      continue;
    }
    index += 1;
  }
  return -1;
}

/**
 * @param {string} text
 * @param {number} index
 * @param {string} marker
 */
function canOpenEmphasis(text, index, marker) {
  const after = text[index + marker.length];
  if (after === undefined || /\s/.test(after)) return false;
  if (marker[0] === "_") {
    const before = text[index - 1];
    if (isWordChar(before)) return false;
  }
  return true;
}

/**
 * @param {string} text
 * @param {number} index
 * @param {string} marker
 */
function canCloseEmphasis(text, index, marker) {
  const before = text[index - 1];
  if (before === undefined || /\s/.test(before)) return false;
  if (marker[0] === "_") {
    const after = text[index + marker.length];
    if (isWordChar(after)) return false;
  }
  return true;
}

/**
 * @param {string} text
 * @param {string} marker
 * @param {number} from
 * @returns {number}
 */
function findEmphasisClose(text, marker, from) {
  const char = marker[0];
  let index = from;
  while (index < text.length) {
    const current = text[index];
    if (current === "`") {
      let run = 1;
      while (text[index + run] === "`") run += 1;
      const close = findBacktickClose(text, index + run, run);
      index = close === -1 ? index + run : close + run;
      continue;
    }
    if (current === char) {
      let run = 1;
      while (text[index + run] === char) run += 1;
      if (marker.length === 1) {
        if (run === 1 && canCloseEmphasis(text, index, marker)) return index;
      } else if (run >= marker.length) {
        const closeAt = index + run - marker.length;
        if (canCloseEmphasis(text, closeAt, marker)) return closeAt;
      }
      index += run;
      continue;
    }
    index += 1;
  }
  return -1;
}

/**
 * @param {InlineNode[]} nodes
 * @param {string} value
 * @param {ParseState} state
 */
function pushText(nodes, value, state) {
  if (!value) return;
  const last = nodes[nodes.length - 1];
  if (last && last.type === "text") {
    last.value += value;
    return;
  }
  addNode(state);
  nodes.push({ type: "text", value });
}

/**
 * @param {InlineNode[]} nodes
 * @param {InlineNode} node
 * @param {ParseState} state
 */
function pushNode(nodes, node, state) {
  addNode(state);
  nodes.push(node);
}

/**
 * @param {string} text
 * @param {number} depth
 * @param {ParseState} state
 * @returns {InlineNode[]}
 */
function parseInline(text, depth, state) {
  if (depth > MAX_INLINE_DEPTH) {
    addNode(state);
    return [{ type: "text", value: text }];
  }
  /** @type {InlineNode[]} */
  const nodes = [];
  let buffer = "";
  let index = 0;
  const flush = () => {
    if (buffer) {
      pushText(nodes, buffer, state);
      buffer = "";
    }
  };
  while (index < text.length) {
    const current = text[index];
    if (current === "`") {
      let run = 1;
      while (text[index + run] === "`") run += 1;
      const close = findBacktickClose(text, index + run, run);
      if (close !== -1) {
        flush();
        let value = text.slice(index + run, close).replace(/\n/g, " ");
        if (value.length >= 2 && value.startsWith(" ") && value.endsWith(" ") && /[^ ]/.test(value)) {
          value = value.slice(1, -1);
        }
        pushNode(nodes, { type: "code", value }, state);
        index = close + run;
        continue;
      }
      buffer += text.slice(index, index + run);
      index += run;
      continue;
    }
    if (current === "*" || current === "_") {
      let run = 1;
      while (text[index + run] === current) run += 1;
      const marker = run >= 2 ? current + current : current;
      if (canOpenEmphasis(text, index, marker)) {
        const close = findEmphasisClose(text, marker, index + marker.length);
        if (close !== -1 && close > index + marker.length) {
          flush();
          const inside = text.slice(index + marker.length, close);
          const children = parseInline(inside, depth + 1, state);
          pushNode(nodes, { type: marker.length === 2 ? "strong" : "em", children }, state);
          index = close + marker.length;
          continue;
        }
      }
      buffer += text.slice(index, index + run);
      index += run;
      continue;
    }
    buffer += current;
    index += 1;
  }
  flush();
  return nodes;
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @param {{ indent: number, char: string, length: number, info: string }} fence
 * @param {ParseState} state
 * @returns {{ block: CodeBlock, next: number }}
 */
function parseFence(lines, start, fence, state) {
  const content = [];
  let index = start + 1;
  while (index < lines.length && !fenceClose(lines[index], fence)) {
    content.push(stripFenceIndent(lines[index], fence.indent));
    index += 1;
  }
  if (index < lines.length) index += 1;
  addBlock(state);
  addNode(state);
  const language = (fence.info.split(/\s+/)[0] ?? "").replace(/[^A-Za-z0-9_+#.-]/g, "").slice(0, 32);
  return { block: { type: "code", language, text: content.join("\n") }, next: index };
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @param {number} depth
 * @param {ParseState} state
 * @returns {{ block: ListBlock, next: number }}
 */
function parseList(lines, start, depth, state) {
  const first = listMarker(lines[start]);
  if (!first) fail();
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const startNumber = first.start;
  /** @type {ListItem[]} */
  const items = [];
  let index = start;
  while (index < lines.length) {
    const marker = listMarker(lines[index]);
    if (!marker || marker.indent !== baseIndent || marker.ordered !== ordered) break;
    addItem(state);
    const itemLines = [marker.rest];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      if (isBlank(line)) {
        let lookahead = cursor + 1;
        while (lookahead < lines.length && isBlank(lines[lookahead])) lookahead += 1;
        if (lookahead >= lines.length) {
          cursor = lookahead;
          break;
        }
        const nextMarker = listMarker(lines[lookahead]);
        if (nextMarker && nextMarker.indent === baseIndent && nextMarker.ordered === ordered) {
          cursor = lookahead;
          break;
        }
        if (leadingIndent(lines[lookahead]) > baseIndent && !isThematicBreak(lines[lookahead])) {
          itemLines.push("");
          cursor = lookahead;
          continue;
        }
        cursor = lookahead;
        break;
      }
      const indent = leadingIndent(line);
      if (indent > baseIndent) {
        itemLines.push(dedent(line, Math.min(marker.contentIndent, indent)));
        cursor += 1;
        continue;
      }
      if (listMarker(line) || fenceStart(line) || headingStart(line) || isThematicBreak(line)) break;
      itemLines.push(line.replace(/^[ \t]+/, ""));
      cursor += 1;
    }
    while (itemLines.length > 0 && isBlank(itemLines[itemLines.length - 1])) itemLines.pop();
    const blocks = parseBlocks(itemLines, depth + 1, state);
    if (blocks.length === 0) {
      addBlock(state);
      blocks.push({ type: "paragraph", children: [] });
    }
    items.push({ blocks });
    index = cursor;
  }
  addBlock(state);
  return { block: { type: "list", ordered, start: ordered ? startNumber : 1, items }, next: index };
}

/**
 * @param {string[]} lines
 * @param {number} depth
 * @param {ParseState} state
 * @returns {Block[]}
 */
function parseBlocks(lines, depth, state) {
  /** @type {Block[]} */
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const fence = fenceStart(line);
    if (fence) {
      const parsed = parseFence(lines, index, fence, state);
      blocks.push(parsed.block);
      index = parsed.next;
      continue;
    }
    const heading = headingStart(line);
    if (heading) {
      addBlock(state);
      blocks.push({ type: "heading", level: heading.level, children: parseInline(heading.text, 0, state) });
      index += 1;
      continue;
    }
    const marker = listMarker(line);
    if (marker && depth < MAX_BLOCK_DEPTH) {
      const parsed = parseList(lines, index, depth, state);
      blocks.push(parsed.block);
      index = parsed.next;
      continue;
    }
    const paragraphLines = [];
    while (index < lines.length) {
      const current = lines[index];
      if (isBlank(current)) break;
      if (paragraphLines.length > 0) {
        if (fenceStart(current) || headingStart(current) || (depth < MAX_BLOCK_DEPTH && listMarker(current))) break;
      }
      paragraphLines.push(current.trim());
      index += 1;
    }
    const text = paragraphLines.join("\n");
    if (text) {
      addBlock(state);
      blocks.push({ type: "paragraph", children: parseInline(text, 0, state) });
    }
  }
  return blocks;
}

/**
 * @param {string} source
 * @returns {Block[]}
 */
function plainFallback(source) {
  if (!source) return [];
  return [{ type: "paragraph", children: [{ type: "text", value: source }] }];
}

/**
 * Parse release notes into a small inert syntax tree.
 * Never throws: unreadable input or limit exhaustion returns the source as plain paragraphs.
 *
 * @param {unknown} source
 * @returns {Block[]}
 */
export function parseReleaseNotes(source) {
  if (typeof source !== "string") return [];
  const normalized = source.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return [];
  /** @type {ParseState} */
  const state = { nodes: 0, blocks: 0, listItems: 0 };
  try {
    const blocks = parseBlocks(normalized.split("\n"), 0, state);
    return blocks.length > 0 ? blocks : plainFallback(normalized);
  } catch (error) {
    if (error instanceof ReleaseFormatLimit || error instanceof RangeError) return plainFallback(normalized);
    return plainFallback(normalized);
  }
}
