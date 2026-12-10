import { useCallback, useEffect, useRef, useState } from "react";
import { TICKS_PER_SECOND, type ZoneState } from "@roboscript/engine";
import { Inspector } from "./Inspector";
import type { BotCandidate, Workspace } from "../workspace/store";
import { Console } from "./Console";
import { MatchController, type Speed } from "./match";
import { DEFAULT_VIEW_RADIUS, drawArena, MIN_VIEW_RADIUS, type Camera } from "./renderer";
import { loadSettings, saveSettings, type ArenaSettings } from "./settings";
import { SettingsDialog } from "./SettingsDialog";

interface Props {
  workspace: Workspace;
  candidates: readonly BotCandidate[];
}

const SPEEDS: Speed[] = [0.25, 0.5, 1, 2, 4, 8, "max"];
const SHOT_TRAIL_FRAMES = 3;

/** The testing arena (design §8.3): canvas, playback controls, settings, console. */
export function ArenaPane({ workspace, candidates }: Props) {
  const [settings, setSettings] = useState<ArenaSettings>(() => loadSettings(candidates));
  const [editing, setEditing] = useState(false);
  const [fog, setFog] = useState(false);
  const [camera, setCamera] = useState<Camera>({ kind: "follow", botId: 0 });
  const [speed, setSpeed] = useState<Speed>(1);
  const [paused, setPaused] = useState(false);
  const [, setRefresh] = useState(0);
  const controller = useRef<MatchController | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  /** Follow-camera zoom, in tiles. A ref so zooming doesn't restart the animation loop. */
  const viewRadius = useRef(DEFAULT_VIEW_RADIUS);

  // Scroll to zoom the follow camera.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const max = Math.max(controller.current?.map?.width ?? 400, controller.current?.map?.height ?? 400) / 2;
      const next = viewRadius.current * Math.pow(1.0015, e.deltaY);
      viewRadius.current = Math.min(max, Math.max(MIN_VIEW_RADIUS, next));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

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
          drawArena(ctx, {
            map: c.map, from, to, t: c.cursor - i, recentShots, bots: c.bots, playerId: 0,
            camera, viewRadius: viewRadius.current, fog, dpr,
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
  }, [fog, camera]);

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
  // The inspector shows the bot the camera follows (your bot in whole-map view).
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
          value={camera.kind === "map" ? "map" : String(camera.botId)}
          onChange={(e) => setCamera(e.target.value === "map" ? { kind: "map" } : { kind: "follow", botId: Number(e.target.value) })}
        >
          <option value="0">Follow your bot</option>
          {(ctl?.bots ?? []).slice(1).map((b) => <option key={b.id} value={b.id}>Follow {b.name}</option>)}
          <option value="map">Whole map</option>
        </select>
        <label className="toggle" title="Show only what the followed bot can see (your bot in map view)">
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
        <canvas ref={canvas} title="Scroll to zoom" />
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
