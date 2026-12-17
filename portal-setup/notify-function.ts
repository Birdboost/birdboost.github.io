// =====================================================================
//  BIRDBOOST · "notify" Edge Function (lock-screen notifications)
//
//  Paste this whole file into Supabase > Edge Functions > Deploy a new
//  function > Via Editor. Name the function:  notify
//  Then, in the function's Details, switch OFF "Verify JWT"
//  (the steps are in portal-setup/SETUP.md).
//
//  What it does: the database pokes it whenever something changes (a new
//  task, event or piece, an invitation, a campaign) and every 5 minutes.
//  Each time, it asks the database what each ambassador hasn't been told
//  yet, and sends it to their phone. The database remembers what was sent,
//  so nobody gets the same notification twice, however often it runs.
//
//  You don't need to change anything in this file.
// =====================================================================

const URL_ = Deno.env.get("SUPABASE_URL");
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => {
  try { return Object.values(JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}"))[0] || ""; } catch (_) { return ""; }
})();
const SUBJECT = "https://birdboostinc.com";
// Only the Birdboost website may call this from a browser.
const CORS = {
  "Access-Control-Allow-Origin": "https://birdboostinc.com",
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// ---------------------------------------------------------------------
// Web Push encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292).
// Uses only the built-in WebCrypto, so nothing needs installing.
// ---------------------------------------------------------------------
const te = new TextEncoder();
export function b64u(buf) {
  const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s) {
  s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function cat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
async function hkdf(salt, ikm, info, bytes) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}

// Encrypts one message for one browser subscription.
export async function encrypt(payload, p256dh, auth) {
  const uaPublic = unb64u(p256dh), authSecret = unb64u(auth);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, cat(te.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plain = cat(te.encode(payload), new Uint8Array([2]));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, sealed);
}

// The signed "who is sending this" header that push services require.
export async function vapidHeader(endpoint, publicKey, privateJwk) {
  const aud = new URL(endpoint).origin;
  const head = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(te.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const key = await crypto.subtle.importKey("jwk", { ...privateJwk, key_ops: ["sign"], ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(head + "." + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
}

// Notifications only ever go to the real phone push services (never to other addresses).
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|web\.push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)$/;
export function endpointOk(e) {
  try { const u = new URL(e); return u.protocol === "https:" && !u.port && PUSH_HOSTS.test(u.hostname); } catch (_) { return false; }
}

// Sends one notification. Returns the push service's HTTP status.
export async function sendPush(sub, message, keys) {
  if (!endpointOk(sub.endpoint)) return 410;
  const body = await encrypt(JSON.stringify(message), sub.p256dh, sub.auth);
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidHeader(sub.endpoint, keys.public, keys.private),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(message.ttl || 86400),
      Urgency: "high",
    },
    body,
    redirect: "manual",
  });
  await r.arrayBuffer().catch(() => {});
  return r.status;
}

// ---------------------------------------------------------------------
// Talking to the database
// ---------------------------------------------------------------------
async function rpc(fn, args, token) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${token || SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify(args || {}),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// jobs: [{ endpoint, p256dh, auth, title, body, url, tag, image }]
async function deliver(jobs, keys) {
  let sent = 0, gone = 0, failed = 0;
  const dead = [];
  await Promise.all(jobs.map(async (j) => {
    try {
      const st = await sendPush(j, { title: j.title, body: j.body, url: j.url, tag: j.tag, image: j.image || undefined }, keys);
      if (st >= 200 && st < 300) sent++;
      else if (st === 404 || st === 410) { gone++; dead.push(j.endpoint); }
      else failed++;
    } catch (_) { failed++; }
  }));
  if (dead.length) await rpc("push_gone", { p_endpoints: dead }).catch(() => {});
  return { sent, gone, failed };
}

export async function handle(req) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
  let input = {};
  try { input = await req.json(); } catch (_) {}
  try {
    const keys = await rpc("push_keys");
    if (!keys || !keys.public || !keys.private) return json({ error: "not_set_up" });

    // A test from the admin page. The database checks the person is an admin.
    if (input.type === "test") {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      if (!token || token === SERVICE) return json({ error: "not_admin" }, 401);
      const jobs = await rpc("admin_push_test", { p_ambassador: input.ambassador_id || null }, token);
      if (!jobs || !jobs.length) return json({ sent: 0, devices: 0 });
      return json({ devices: jobs.length, ...(await deliver(jobs, keys)) });
    }

    // Everything else: send whatever is due. Safe to run any number of times.
    const jobs = await rpc("push_claim");
    return json(await deliver(jobs || [], keys));
  } catch (e) {
    console.error(e);   // the details stay in Supabase's function logs
    return json({ error: "server_error" }, 500);
  }
}

if (typeof Deno !== "undefined" && Deno.serve) Deno.serve(handle);
