// Fake LiveKit + GitHub for a local end-to-end run of the dialer.
// Plays the agent's part: when a call is dispatched, it "rings", then writes
// calls/<room>.json with the next scripted outcome.
import http from "node:http";
import crypto from "node:crypto";

const SECRET = "test-secret-test-secret-test-secret-1234";
const outcomes = (process.env.OUTCOMES || "no_answer,awake").split(",");
const files = new Map(); // repo path -> text
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let callNo = 0;
const inRoom = new Set();

files.set("config.toml", process.env.CONFIG_TOML);
files.set("alarm.toml", process.env.ALARM_TOML);

function verifyJwt(req) {
  const tok = (req.headers.authorization || "").replace(/^Bearer /, "");
  const [h, p, s] = tok.split(".");
  const want = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
  if (want !== s) return null;
  return JSON.parse(Buffer.from(p, "base64url"));
}

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url, "http://x");
  const send = (code, obj, headers = {}) => {
    res.writeHead(code, { "Content-Type": "application/json", ...headers });
    res.end(typeof obj === "string" ? obj : JSON.stringify(obj));
  };

  // ---- LiveKit (Twirp JSON)
  if (url.pathname.startsWith("/twirp/")) {
    const claims = verifyJwt(req);
    if (!claims) return send(401, { code: "unauthenticated", msg: "bad token" });
    const method = url.pathname.split("/").pop();
    const data = body ? JSON.parse(body) : {};
    if (method === "ListSIPOutboundTrunk") {
      if (!claims.sip?.admin) return send(403, { code: "permission_denied", msg: "sip admin" });
      return send(200, { items: [{ sipTrunkId: "ST_test", name: "telnyx-out" }] });
    }
    if (method === "CreateDispatch") {
      if (!claims.video?.roomAdmin) return send(403, { code: "permission_denied", msg: "roomAdmin" });
      const room = data.room;
      const meta = JSON.parse(data.metadata);
      const outcome = outcomes[Math.min(callNo, outcomes.length - 1)];
      callNo++;
      log(`DISPATCH #${callNo} room=${room} agent=${data.agentName} attempt=${meta.attempt} style=${meta.style} trunk=${meta.trunk} -> will be ${outcome}`);
      inRoom.add(room);
      setTimeout(() => {
        files.set(`calls/${room}.json`, JSON.stringify({ room, outcome, ended: new Date().toISOString(), callback_minutes: null }));
        inRoom.delete(room);
        log(`agent saved calls/${room}.json: ${outcome}`);
      }, 8000);
      return send(200, { id: "AD_1", agentName: data.agentName, room });
    }
    if (method === "ListParticipants") {
      return send(200, { participants: inRoom.has(data.room) ? [{ identity: "phone" }] : [] });
    }
    return send(404, { code: "not_found", msg: method });
  }

  // ---- GitHub contents API
  const m = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
  if (m) {
    if ((req.headers.authorization || "") !== "Bearer gh-test-token") return send(401, { message: "Bad credentials" });
    const path = decodeURIComponent(m[1]);
    if (req.method === "GET") {
      if (!files.has(path)) return send(404, { message: "Not Found" });
      const text = files.get(path);
      const etag = `"${crypto.createHash("sha1").update(text).digest("hex")}"`;
      if (req.headers["if-none-match"] === etag) return send(304, "");
      if ((req.headers.accept || "").includes("raw")) {
        res.writeHead(200, { "Content-Type": "text/plain", ETag: etag });
        return res.end(text);
      }
      return send(200, { sha: etag.replaceAll('"', ""), path });
    }
    if (req.method === "PUT") {
      const data = JSON.parse(body);
      files.set(path, Buffer.from(data.content, "base64").toString("utf8"));
      log(`GitHub PUT ${path}: ${data.message}`);
      return send(200, { content: { path } });
    }
  }
  send(404, { message: "nope" });
});

server.listen(8790, () => log("mock LiveKit + GitHub on :8790"));
process.on("SIGTERM", () => {
  console.log("---- ops/dialer.json at the end ----");
  console.log(files.get("ops/dialer.json") ?? "(none)");
  process.exit(0);
});
