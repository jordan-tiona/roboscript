import { useCallback, useEffect, useRef, useState } from "react";
import { TICKS_PER_SECOND, type ZoneState } from "@roboscript/engine";
import { Inspector } from "./Inspector";
import type { BotCandidate, Workspace } from "../workspace/store";
import { Console } from "./Console";
import { MatchController, type Speed } from "./match";
import { DEFAULT_VIEW_RADIUS, drawArena, MIN_VIEW_RADIUS, type Camera, type DrawnView } from "./renderer";
import { loadSettings, saveSettings, type ArenaSettings } from "./settings";
import { SettingsDialog } from "./SettingsDialog";

interface Props {
  workspace: Workspace;
  candidates: readonly BotCandidate[];
}

const SPEEDS: Speed[] = [0.25, 0.5, 1, 2, 4, 8, "max"];
const SHOT_TRAIL_FRAMES = 3;
/** Pointer travel, in CSS pixels, before a press becomes a drag rather than a click. */
const DRAG_THRESHOLD = 4;

/** A press on the canvas, in device pixels. */
interface Press {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  dragging: boolean;
  /** Pressed on the minimap: the camera jumps to wherever the pointer is on it. */
  readonly minimap: boolean;
}

/** The testing arena (design §8.3): canvas, playback controls, settings, console. */
export function ArenaPane({ workspace, candidates }: Props) {
  const [settings, setSettings] = useState<ArenaSettings>(() => loadSettings(candidates));
  const [editing, setEditing] = useState(false);
  const [fog, setFog] = useState(false);
  const [camera, setCameraState] = useState<Camera>({ kind: "follow", botId: 0 });
  /** The camera, current even between a change and the next render (pointer handlers, the draw loop). */
  const cameraRef = useRef(camera);
  const setCamera = (c: Camera) => {
    cameraRef.current = c;
    setCameraState(c);
  };
  const [speed, setSpeed] = useState<Speed>(1);
  const [paused, setPaused] = useState(false);
  const [, setRefresh] = useState(0);
  const controller = useRef<MatchController | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** Follow and free camera zoom, in tiles. A ref so zooming doesn't restart the animation loop. */
  const viewRadius = useRef(DEFAULT_VIEW_RADIUS);
  /** Where the free camera looks. A ref so dragging doesn't restart the animation loop. */
  const freeAt = useRef({ x: 0, y: 0 });
  /** The last frame drawn, for turning pointer positions into map positions. */
  const view = useRef<DrawnView | null>(null);
  const press = useRef<Press | null>(null);
  const [grabbing, setGrabbing] = useState(false);

  /** Canvas (device) pixels for a pointer event. */
  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const box = canvas.current!.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    return { x: (e.clientX - box.left) * dpr, y: (e.clientY - box.top) * dpr };
  };
  /** The map position under a canvas pixel. */
  const toMap = (v: DrawnView, p: { x: number; y: number }) => {
    const el = canvas.current!;
    return { x: v.cx + (p.x - el.width / 2) / v.scale, y: v.cy + (p.y - el.height / 2) / v.scale };
  };
  const onMinimap = (v: DrawnView, p: { x: number; y: number }) => {
    const m = v.minimap;
    const map = controller.current?.map;
    if (!m || !map) return null;
    const x = (p.x - m.x) / m.k;
    const y = (p.y - m.y) / m.k;
    return x >= 0 && y >= 0 && x <= map.width && y <= map.height ? { x, y } : null;
  };
  /** Point the free camera at `at`, kept on the map. */
  const lookAt = (at: { x: number; y: number }) => {
    const map = controller.current?.map;
    freeAt.current = map
      ? { x: Math.min(map.width, Math.max(0, at.x)), y: Math.min(map.height, Math.max(0, at.y)) }
      : at;
  };
  /** Leave follow or whole-map view for a free camera showing the same thing. */
  const breakAway = () => {
    const v = view.current;
    const el = canvas.current;
    if (!v || !el || cameraRef.current.kind === "free") return;
    lookAt({ x: v.cx, y: v.cy });
    viewRadius.current = Math.min(el.width, el.height) / (2 * v.scale);
    setCamera({ kind: "free", x: 0, y: 0 });
  };

  // Scroll to zoom: around the followed bot, or around the pointer otherwise.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      const map = controller.current?.map;
      if (!v || !map) return;
      const p = toCanvas(e);
      if (cameraRef.current.kind === "map") breakAway();
      const max = Math.max(map.width, map.height) / 2;
      const next = Math.min(max, Math.max(MIN_VIEW_RADIUS, viewRadius.current * Math.pow(1.0015, e.deltaY)));
      if (cameraRef.current.kind !== "follow") {
        // Keep the map position under the pointer where it is.
        const under = toMap(v, p);
        const scale = Math.min(el.width, el.height) / (2 * next);
        lookAt({ x: under.x - (p.x - el.width / 2) / scale, y: under.y - (p.y - el.height / 2) / scale });
      }
      viewRadius.current = next;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || !view.current) return;
    const p = toCanvas(e);
    const mini = onMinimap(view.current, p);
    e.currentTarget.setPointerCapture(e.pointerId);
    press.current = { pointerId: e.pointerId, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, dragging: false, minimap: !!mini };
    if (mini) {
      breakAway();
      lookAt(mini);
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pr = press.current;
    const v = view.current;
    if (!pr || pr.pointerId !== e.pointerId || !v) return;
    const p = toCanvas(e);
    if (pr.minimap) {
      const mini = onMinimap(v, p);
      if (mini) lookAt(mini);
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    if (!pr.dragging && Math.hypot(p.x - pr.startX, p.y - pr.startY) < DRAG_THRESHOLD * dpr) return;
    if (!pr.dragging) {
      pr.dragging = true;
      setGrabbing(true);
      breakAway();
    }
    lookAt({ x: freeAt.current.x - (p.x - pr.lastX) / v.scale, y: freeAt.current.y - (p.y - pr.lastY) / v.scale });
    pr.lastX = p.x;
    pr.lastY = p.y;
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pr = press.current;
    const v = view.current;
    press.current = null;
    setGrabbing(false);
    if (!pr || pr.pointerId !== e.pointerId || pr.dragging || pr.minimap || !v) return;
    // A click: follow the bot under the pointer, if any.
    const dpr = window.devicePixelRatio || 1;
    const p = toCanvas(e);
    const at = toMap(v, p);
    const reach = Math.max(v.botRadius, 10 * dpr) / v.scale;
    let best: { id: number; d: number } | null = null;
    for (const b of v.bots) {
      const d = Math.hypot(b.x - at.x, b.y - at.y);
      if (d <= reach && (!best || d < best.d)) best = { id: b.id, d };
    }
    if (best) {
      if (cameraRef.current.kind === "map") viewRadius.current = DEFAULT_VIEW_RADIUS;
      setCamera({ kind: "follow", botId: best.id });
    }
  };

  const ctl = controller.current;

  const start = useCallback(() => {
    controller.current?.dispose();
    const c = new MatchController();
    c.speed = speed;
    controller.current = c;
    setPaused(false);
    void c.start(settings, workspace).catch((err: unknown) => {
      c.fail(err instanceof Error ? (err.stack ?? err.message) : String(err));
    });
    setRefresh((n) => n + 1);
  }, [settings, speed, workspace]);

  useEffect(() => () => controller.current?.dispose(), []);

  // Keep settings valid as bots are renamed or deleted. A file that only stops looking like
  // a bot while it's being edited stays picked: the build says what's wrong if it's started.
  useEffect(() => {
    setSettings((s) => {
      const exists = (p: string) => workspace.read(p) !== undefined;
      if (exists(s.player) && s.opponents.every(exists)) return s;
      return loadSettings(candidates);
    });
  }, [workspace, candidates]);

  // Animation loop: advance playback, draw, and refresh the UI about 10 times a second.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const c = controller.current;
      const el = canvas.current;
      const host = stage.current;
      if (el && host) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.floor(host.clientWidth * dpr);
        const h = Math.floor(host.clientHeight * dpr);
        if (el.width !== w || el.height !== h) {
          el.width = w;
          el.height = h;
        }
        const ctx = el.getContext("2d")!;
        if (c?.map && c.frames.length > 0) {
          c.advance(dt);
          const i = Math.floor(c.cursor);
          const from = c.frames[i]!;
          const to = c.frames[Math.min(i + 1, c.frames.length - 1)]!;
          const recentShots = c.frames.slice(Math.max(0, i - SHOT_TRAIL_FRAMES + 1), i + 1).map((f) => f.shots);
          const cam = cameraRef.current;
          view.current = drawArena(ctx, {
            map: c.map, from, to, t: c.cursor - i, recentShots, bots: c.bots, playerId: 0,
            camera: cam.kind === "free" ? { kind: "free", ...freeAt.current } : cam,
            viewRadius: viewRadius.current, fog, dpr,
          });
        } else {
          ctx.fillStyle = "#14161a";
          ctx.fillRect(0, 0, el.width, el.height);
        }
      }
      if (now - lastUi > 100) {
        lastUi = now;
        setRefresh((n) => n + 1);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [fog]);

  const togglePause = () => {
    if (!ctl) return;
    ctl.paused = !ctl.paused;
    setPaused(ctl.paused);
  };
  const step = () => {
    ctl?.stepFrame();
    setPaused(true);
  };
  const changeSpeed = (v: Speed) => {
    setSpeed(v);
    if (ctl) ctl.speed = v;
  };

  const frame = ctl?.currentFrame;
  // The inspector shows the bot the camera follows (your bot otherwise).
  const inspectedId = camera.kind === "follow" ? camera.botId : 0;
  const inspected = frame?.bots[inspectedId];
  const inspectedInfo = ctl?.bots[inspectedId];
  const alive = frame?.bots.filter((b) => b.alive).length ?? 0;
  const winner = ctl?.playbackDone && ctl.result ? ctl.result.placements.filter((p) => p.place === 1) : null;

  return (
    <div className="arena-pane">
      <div className="arena-toolbar">
        <button className="primary" onClick={start} disabled={!settings.player || settings.opponents.length === 0}>
          {ctl ? "Restart" : "Start"}
        </button>
        <button onClick={togglePause} disabled={!ctl?.map}>{paused ? "Resume" : "Pause"}</button>
        <button onClick={step} disabled={!ctl?.map} title="Pause and advance one tick">Step</button>
        <select value={String(speed)} onChange={(e) => changeSpeed(e.target.value === "max" ? "max" : Number(e.target.value))} title="Playback speed">
          {SPEEDS.map((v) => <option key={String(v)} value={String(v)}>{v === "max" ? "Max" : `${v}×`}</option>)}
        </select>
        <select
          title="What the camera shows"
          value={camera.kind === "follow" ? String(camera.botId) : camera.kind}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "free") breakAway();
            else setCamera(v === "map" ? { kind: "map" } : { kind: "follow", botId: Number(v) });
          }}
        >
          <option value="0">Follow your bot</option>
          {(ctl?.bots ?? []).slice(1).map((b) => <option key={b.id} value={b.id}>Follow {b.name}</option>)}
          <option value="map">Whole map</option>
          <option value="free">Free camera</option>
        </select>
        <label className="toggle" title="Show only what the followed bot can see (your bot otherwise)">
          <input type="checkbox" checked={fog} onChange={(e) => setFog(e.target.checked)} /> Fog of war
        </label>
        <button onClick={() => setEditing(true)}>Settings</button>
        <span className="arena-status">
          {ctl?.status === "building" && "Building bots…"}
          {ctl?.map && frame && `Tick ${frame.tick} · ${alive} alive · ${zoneStatus(frame.zone)}${ctl.status === "running" ? ` · simulated ${ctl.frames.length - 1}` : ""}`}
          {ctl?.status === "failed" && "Failed: see console"}
        </span>
      </div>

      <div className="arena-stage" ref={stage}>
        <canvas
          ref={canvas}
          className={grabbing ? "grabbing" : undefined}
          title="Drag to move the camera, scroll to zoom, click a bot to follow it"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
        {!ctl && (
          <div className="arena-empty">
            <p>Press <b>Start</b> to run a local test match.</p>
            <p className="muted">{settings.opponents.length + 1} bots on {settings.map}. Change bots and map in Settings.</p>
          </div>
        )}
        {inspected && inspectedInfo && ctl && (
          <Inspector info={inspectedInfo} bot={inspected} sees={frame.seen[inspectedId]?.length ?? 0} bots={ctl.bots} zone={frame.zone} />
        )}
        {winner && ctl && (
          <div className="arena-result">
            {winner.length === 1 ? `${ctl.bots[winner[0]!.id]?.name} wins` : `Draw: ${winner.map((p) => ctl.bots[p.id]?.name).join(", ")}`}
            {` · tick ${ctl.result!.ticks}`}
          </div>
        )}
      </div>

      <Console lines={ctl?.logs ?? []} bots={ctl?.bots ?? []} upToTick={ctl?.status === "failed" ? Infinity : (frame?.tick ?? 0)} />

      {editing && (
        <SettingsDialog
          initial={settings}
          candidates={candidates}
          onCancel={() => setEditing(false)}
          onSave={(s) => {
            setSettings(s);
            saveSettings(s);
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}

/** "Zone 2 shrinks in 14 s", "Zone 2 shrinking, 9 s left", "Zone closed". */
function zoneStatus(zone: ZoneState): string {
  if (zone.stage === 0) return "No zone";
  if (zone.phase === "closed") return "Zone closed";
  const seconds = Math.ceil(zone.ticksLeft / TICKS_PER_SECOND);
  return zone.phase === "waiting" ? `Zone ${zone.stage} shrinks in ${seconds} s` : `Zone ${zone.stage} shrinking, ${seconds} s left`;
}
