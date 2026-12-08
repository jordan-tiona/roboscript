import type { MatchInfo, Observation, Request } from "@roboscript/engine";
import type { LogLine, MatchEnd } from "./robot.js";

/** Messages from the match host to a bot worker. */
export type HostMessage =
  | { readonly type: "init"; readonly code: string; readonly info: MatchInfo; readonly obs: Observation }
  | { readonly type: "tick"; readonly obs: Observation; readonly bucket: number }
  | { readonly type: "end"; readonly result: MatchEnd };

/** Messages from a bot worker to the match host. */
export type WorkerMessage =
  | { readonly type: "ready"; readonly ok: true; readonly cpu: number; readonly logs: LogLine[] }
  | { readonly type: "ready"; readonly ok: false; readonly error: string; readonly logs: LogLine[] }
  | { readonly type: "result"; readonly tick: number; readonly request: Request; readonly cpu: number; readonly logs: LogLine[] }
  | { readonly type: "ended"; readonly logs: LogLine[] };
