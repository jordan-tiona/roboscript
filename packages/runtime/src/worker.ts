// Entry point for a bot's Web Worker. One worker runs one bot.
import type { HostMessage, WorkerMessage } from "./protocol.js";
import { BotSession } from "./session.js";

/** The parts of a dedicated worker's global scope this file uses. */
interface WorkerScope {
  postMessage(msg: unknown): void;
  addEventListener(type: "message", listener: (e: { data: HostMessage }) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const post = scope.postMessage.bind(scope);
const session = new BotSession();

// Bot code gets no network, storage, or messaging. Defense in depth: in M1 every bot is
// the player's own code or a built-in example (design §6).
const BLOCKED = [
  "fetch", "XMLHttpRequest", "WebSocket", "WebTransport", "EventSource", "importScripts", "indexedDB", "caches",
  "BroadcastChannel", "Worker", "SharedWorker", "postMessage", "close", "navigator",
];
for (const name of BLOCKED) {
  try {
    Object.defineProperty(scope, name, { value: undefined, configurable: false, writable: false });
  } catch {
    // Some properties can't be redefined in every browser; ignore.
  }
}

console.log = (...args: unknown[]) => session.log("log", args);
console.info = console.log;
console.debug = console.log;
console.warn = (...args: unknown[]) => session.log("warn", args);
console.error = (...args: unknown[]) => session.log("error", args);
Math.random = () => session.random();

scope.addEventListener("message", (e) => {
  let reply: WorkerMessage;
  try {
    reply = session.handle(e.data);
  } catch (err) {
    reply = { type: "ready", ok: false, error: String(err), logs: [] };
  }
  post(reply);
});
