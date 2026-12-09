import { BOT_SOURCE_URL } from "@roboscript/runtime";

/** The parts of a version 3 source map this file reads. */
export interface RawSourceMap {
  readonly sources: readonly string[];
  readonly mappings: string;
}

export interface SourcePosition {
  readonly source: string;
  /** 1-based, like stack traces and editors. */
  readonly line: number;
  readonly column: number;
}

/** One mapping: generated column → original position (all 0-based). */
interface Segment {
  readonly column: number;
  readonly source: number;
  readonly line: number;
  readonly sourceColumn: number;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const DIGIT = new Map([...BASE64].map((c, i) => [c, i]));

/** Decode one segment's base64 VLQ fields. */
function decodeVlq(segment: string): number[] {
  const out: number[] = [];
  let value = 0;
  let shift = 0;
  for (const c of segment) {
    const digit = DIGIT.get(c);
    if (digit === undefined) throw new Error(`bad source map character "${c}"`);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

/** Looks up original source positions for positions in a bundle. */
export class SourceMap {
  private readonly lines: Segment[][];
  private readonly sources: string[];

  constructor(raw: RawSourceMap) {
    // esbuild names files from a plugin namespace "ns:path"; the workspace path is the part after it.
    this.sources = raw.sources.map((s) => s.replace(/^[a-z]+:/, ""));
    let source = 0;
    let line = 0;
    let sourceColumn = 0;
    this.lines = raw.mappings.split(";").map((text) => {
      const segments: Segment[] = [];
      let column = 0;
      for (const part of text.split(",")) {
        if (!part) continue;
        const f = decodeVlq(part);
        column += f[0]!;
        if (f.length < 4) continue; // a generated span with no original
        source += f[1]!;
        line += f[2]!;
        sourceColumn += f[3]!;
        segments.push({ column, source, line, sourceColumn });
      }
      return segments;
    });
  }

  /** The original position of a 1-based bundle line and column, or null if it has none. */
  find(line: number, column: number): SourcePosition | null {
    const segments = this.lines[line - 1];
    if (!segments?.length) return null;
    let best: Segment | undefined;
    for (const s of segments) {
      if (s.column > column - 1) break;
      best = s;
    }
    best ??= segments[0]!;
    const source = this.sources[best.source];
    return source === undefined ? null : { source, line: best.line + 1, column: best.sourceColumn + 1 };
  }
}

const BOT_POSITION = new RegExp(`${BOT_SOURCE_URL.replace(/\./g, "\\.")}:(\\d+):(\\d+)`, "g");
/** A stack frame line: V8 ("    at f (file:1:2)") or Firefox/Safari ("f@file:1:2"). */
const FRAME = /^\s+at\s|^[^\s@]*@\S*:\d+:\d+$/;

/**
 * Rewrite a log line's stack frames from the bundle to the player's files, and drop frames
 * from the runtime itself, which only say how the bot was called. Text that isn't a stack
 * frame is kept as it is.
 */
export function remapStack(text: string, map: SourceMap): string {
  if (!text.includes(BOT_SOURCE_URL)) return text;
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.includes(BOT_SOURCE_URL)) {
        return [
          line.replace(BOT_POSITION, (whole, l: string, c: string) => {
            const pos = map.find(Number(l), Number(c));
            return pos ? `${pos.source}:${pos.line}:${pos.column}` : whole;
          }),
        ];
      }
      return FRAME.test(line) ? [] : [line];
    })
    .join("\n");
}
