// Dawnline dialer: a Cloudflare Worker that places the daily wake call and
// one-off alarms by asking the voice agent on LiveKit Cloud to phone you.
//
// It reads config.toml and alarm.toml from the repo, so changing those files
// (by hand, from chat, or by the agent during a call) changes the schedule within a minute.
// Each call's result comes from calls/<room>.json, which the agent writes.
// What it did shows up in ops/dialer.json.
import { DurableObject } from "cloudflare:workers";
import { AgentDispatchClient, RoomServiceClient, SipClient } from "livekit-server-sdk";
import { readConfig, readAlarms } from "./config.js";
import { plan } from "./plan.js";
import { localParts, MINUTE } from "./time.js";

const CALLER_IDENTITY = "phone"; // the phone line's identity in the call room (agent.py)
const POLL_MS = 15_000; // how often to check on a call in progress
const IDLE_MS = 60_000;
const CONFIG_EVERY_MS = 45_000;
const KEEP_DAYS = 3;

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(dialer(env).tick("cron"));
  },
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (pathname === "/health") return Response.json(await dialer(env).health());
    return new Response("Dawnline dialer.\n");
  },
};

const dialer = (env) => env.DIALER.get(env.DIALER.idFromName("main"));

export class Dialer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.chain = Promise.resolve();
  }

  async alarm() {
    await this.tick("alarm");
  }

  async health() {
    const [lastTick, inflight] = await Promise.all([this.ctx.storage.get("lastTick"), this.ctx.storage.get("inflight")]);
    return { ok: true, lastTick: lastTick ? new Date(lastTick).toISOString() : null, callInProgress: Boolean(inflight) };
  }

  /** One pass at a time, whether the cron or the object's own alarm woke it. */
  tick(source) {
    this.chain = this.chain.then(() => this.tickOnce(source)).catch((e) => console.error("tick failed", e));
    return this.chain;
  }

  async tickOnce(source) {
    const st = this.ctx.storage;
    const now = Date.now();
    const events = [];
    let calls = ((await st.get("calls")) ?? []).filter((c) => now - c.placedAt < KEEP_DAYS * 24 * 60 * MINUTE);
    let inflight = (await st.get("inflight")) ?? null;
    const { cfg, alarms, changed } = await this.schedule(now, events);
    let next = now + IDLE_MS;
    let why = "";

    if (inflight) {
      const done = await this.checkCall(inflight, now);
      if (done) {
        calls.push({ ...inflight, ...done });
        events.push(`${inflight.room}: ${done.outcome}`);
        inflight = null;
        await st.put({ calls, inflight: null });
      }
    }

    if (!inflight && cfg) {
      const p = plan({ now, cfg, alarms, calls });
      why = p.why;
      if (p.call) {
        try {
          inflight = await this.placeCall(p.call, cfg, now);
          await st.put("inflight", inflight);
          events.push(`placed ${inflight.room} (${p.why})`);
        } catch (e) {
          // Record it as a failed call so the usual retry spacing applies.
          calls.push({ ...p.call, room: null, placedAt: now, endedAt: now, outcome: "failed" });
          await st.put("calls", calls);
          events.push(`couldn't place a call: ${String(e?.message ?? e).slice(0, 200)}`);
        }
      } else if (p.nextAt) {
        next = Math.min(next, p.nextAt);
      }
    }
    if (inflight) next = now + POLL_MS;

    await st.put("lastTick", now);
    await st.setAlarm(Math.max(next, Date.now() + 1000));
    if (events.length || changed || now - ((await st.get("statusWrittenAt")) ?? 0) > 6 * 60 * MINUTE) {
      await this.writeStatus(now, events, inflight, why, next, alarms, cfg).catch((e) => console.error("status", e));
    }
  }

  // ------------------------------------------------------------ schedule
  /** config.toml and alarm.toml from the repo, re-read at most every 45 s (cheap: ETags). */
  async schedule(now, events) {
    const st = this.ctx.storage;
    let cache = (await st.get("files")) ?? {};
    let changed = false;
    if (!cache.at || now - cache.at > CONFIG_EVERY_MS) {
      const fresh = { ...cache, at: now };
      for (const path of ["config.toml", "alarm.toml"]) {
        try {
          const r = await gh(this.env, "GET", path, { etag: cache[path]?.etag });
          if (r.status === 200) {
            if (r.text !== cache[path]?.text) changed = true;
            fresh[path] = { text: r.text, etag: r.etag };
          } else if (r.status === 404) {
            if (cache[path]) changed = true;
            fresh[path] = null;
          } else if (r.status !== 304) {
            events.push(`reading ${path} failed: HTTP ${r.status}`);
          }
        } catch (e) {
          events.push(`reading ${path} failed: ${e.message}`);
        }
      }
      cache = fresh;
      await st.put("files", cache);
    }
    try {
      const cfg = readConfig(cache["config.toml"]?.text);
      const alarms = readAlarms(cache["alarm.toml"]?.text, cfg.timezone);
      if (changed) events.push("schedule updated");
      return { cfg, alarms, changed };
    } catch (e) {
      if (changed) events.push(`can't read the schedule: ${e.message}`);
      return { cfg: null, alarms: [], changed };
    }
  }

  // ------------------------------------------------------------ calls
  async placeCall(call, cfg, now) {
    const env = this.env;
    const room = `wake-${localParts(now, cfg.timezone).compact}`;
    const trunk = await this.trunkId();
    const metadata = JSON.stringify({
      mode: "wake",
      trunk,
      test: false,
      attempt: call.attempt,
      max_calls: call.maxCalls,
      retry_minutes: call.retryMinutes,
      style: call.style,
      callback_cap: call.callbackCap,
    });
    await new AgentDispatchClient(livekitHost(env), env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).createDispatch(
      room,
      env.AGENT_NAME || "dawnline",
      { metadata },
    );
    return { ...call, room, placedAt: now };
  }

  async trunkId() {
    const cached = await this.ctx.storage.get("trunk");
    if (cached) return cached;
    const env = this.env;
    const name = env.TRUNK_NAME || "telnyx-out";
    const trunks = await new SipClient(livekitHost(env), env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).listSipOutboundTrunk();
    const t = trunks.find((x) => x.name === name);
    if (!t) throw new Error(`no LiveKit outbound trunk named ${name}`);
    await this.ctx.storage.put("trunk", t.sipTrunkId);
    return t.sipTrunkId;
  }

  /** The call's result once it's really over, else null. */
  async checkCall(c, now) {
    let data = null;
    try {
      const r = await gh(this.env, "GET", `calls/${c.room}.json`);
      if (r.status === 200) data = JSON.parse(r.text);
    } catch (e) {
      console.error("reading the call result failed", e);
    }
    const phoneHere = await this.phoneInRoom(c.room);
    const age = now - c.placedAt;
    if (data?.ended && !phoneHere) {
      return {
        outcome: data.outcome || "unknown",
        callbackMinutes: data.callback_minutes ?? null,
        endedAt: Date.parse(data.ended) || now,
      };
    }
    if (!data && !phoneHere && age > 4 * MINUTE) return { outcome: "failed", callbackMinutes: null, endedAt: now };
    if (age > 16 * MINUTE) return { outcome: data?.outcome || "timeout", callbackMinutes: null, endedAt: now };
    return null;
  }

  async phoneInRoom(room) {
    const env = this.env;
    try {
      const people = await new RoomServiceClient(livekitHost(env), env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET).listParticipants(room);
      return people.some((p) => p.identity === CALLER_IDENTITY);
    } catch {
      return false; // the room is gone
    }
  }

  // ------------------------------------------------------------ status
  async writeStatus(now, events, inflight, why, next, alarms, cfg) {
    const st = this.ctx.storage;
    const tz = cfg?.timezone || "America/Los_Angeles";
    const stamp = (ms) => {
      const p = localParts(ms, tz);
      return `${p.date} ${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}:${String(p.ss).padStart(2, "0")}`;
    };
    const log = [...[...events].reverse().map((e) => `${stamp(now)}  ${e}`), ...((await st.get("log")) ?? [])].slice(0, 40);
    await st.put("log", log);
    const calls = ((await st.get("calls")) ?? []).slice(-12).map((c) => `${stamp(c.placedAt)}  ${c.kind} ${c.room ?? "-"}  ${c.outcome}`);
    const status = {
      updated: stamp(now),
      call_in_progress: inflight ? inflight.room : null,
      next_check: stamp(next),
      plan: why || null,
      alarms: alarms.filter((a) => a.until > now).map((a) => a.key),
      recent_calls: calls,
      log,
    };
    await gh(this.env, "PUT", "ops/dialer.json", {
      body: JSON.stringify(status, null, 2) + "\n",
      message: events.length ? `Dialer: ${events[0]}`.slice(0, 120) : "Dialer: still running",
    });
    await st.put("statusWrittenAt", now);
  }
}

// ------------------------------------------------------------ helpers
function livekitHost(env) {
  return String(env.LIVEKIT_URL || "").replace(/^ws/, "http");
}

/** GitHub contents API: GET a file's text, or PUT (create/replace) one. */
async function gh(env, method, path, { etag, body, message } = {}) {
  const api = env.GITHUB_API || "https://api.github.com"; // overridable for local tests
  const url = `${api}/repos/${env.GITHUB_REPO}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "dawnline-dialer",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (method === "GET") {
    const r = await fetch(`${url}?ref=main`, {
      headers: { ...headers, Accept: "application/vnd.github.raw+json", ...(etag ? { "If-None-Match": etag } : {}) },
      signal: AbortSignal.timeout(8000),
    });
    return { status: r.status, text: r.status === 200 ? await r.text() : null, etag: r.headers.get("etag") };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await fetch(`${url}?ref=main`, { headers: { ...headers, Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(8000) });
    const sha = cur.status === 200 ? (await cur.json()).sha : undefined;
    const r = await fetch(url, {
      method: "PUT",
      headers: { ...headers, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
      body: JSON.stringify({ message, content: toBase64(body), sha, branch: "main" }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) return { status: r.status };
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub PUT ${path}: HTTP ${r.status}`);
  }
  throw new Error(`GitHub PUT ${path}: kept conflicting`);
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
