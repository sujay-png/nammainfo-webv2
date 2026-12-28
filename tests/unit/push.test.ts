import { readFileSync } from "node:fs";
import vm from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import { notifyCardTap } from "@/lib/push/card-tap";
import { planExpiryAlert, sendPlanExpiryAlerts } from "@/lib/push/plan-expiry";
import { isPushServiceUrl, subscriptionSchema } from "@/lib/push/subscription";

const NOW = Date.parse("2026-12-28T05:00:00Z");
const DAY = 86_400_000;
const member = (days: number, extra: object = {}) => ({
  id: "u1",
  subscription_plan: "pro",
  is_member: true,
  membership_expires_at: new Date(NOW + days * DAY).toISOString(),
  status: "active",
  ...extra,
});

test("only real browser push services are accepted", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://web.push.apple.com/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-pn1p.notify.windows.com/w/?token=abc",
  ]) assert.equal(isPushServiceUrl(ok), true, ok);
  for (const bad of [
    "http://fcm.googleapis.com/x",
    "https://169.254.169.254/latest",
    "https://localhost/x",
    "https://fcm.googleapis.com.evil.com/x",
    "https://evilpush.apple.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://a@fcm.googleapis.com/x",
    "nonsense",
  ]) assert.equal(isPushServiceUrl(bad), false, bad);
  const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };
  assert.equal(subscriptionSchema.safeParse({ endpoint: "https://fcm.googleapis.com/x", keys, expirationTime: null }).success, true);
  assert.equal(subscriptionSchema.safeParse({ endpoint: "https://evil.com/x", keys }).success, false);
});

test("members are alerted a week before, a day before and when the plan ends", () => {
  assert.equal(planExpiryAlert(member(8), NOW), null);
  assert.match(planExpiryAlert(member(7), NOW)!.message.title, /ends in 7 days/);
  assert.match(planExpiryAlert(member(4), NOW)!.key, /^plan_7_/);
  assert.match(planExpiryAlert(member(0.5), NOW)!.key, /^plan_1_/);
  assert.match(planExpiryAlert(member(-1), NOW)!.key, /^plan_ended_/);
  assert.equal(planExpiryAlert(member(-3), NOW), null);
  assert.match(planExpiryAlert(member(3, { subscription_plan: "trial" }), NOW)!.message.title, /free trial/);
  assert.equal(planExpiryAlert(member(3, { subscription_plan: "lifetime" }), NOW), null);
  assert.equal(planExpiryAlert(member(3, { status: "suspended" }), NOW), null);
});

/** In-memory user_notifications, and just enough of the client around it. */
function fakeAdmin(opts: { profiles?: object[]; employee?: object | null; viewer?: { member?: object; profile?: object }; allowTap?: boolean }) {
  const saved: any[] = [];
  const admin: any = {
    rpc: async () => ({ data: opts.allowTap ?? true, error: null }),
    from(table: string) {
      const cols: string[] = [];
      const q: any = {
        select: () => q, gte: () => q, lte: () => q, order: () => q, limit: () => q,
        eq: (col: string) => (cols.push(col), q),
        range: async () => ({ data: opts.profiles ?? [], error: null }),
        in: async () => ({ data: [], error: null }),
        maybeSingle: async () => {
          if (table === "profiles") return { data: opts.viewer?.profile ?? null };
          return { data: (cols.includes("user_id") ? opts.viewer?.member : opts.employee) ?? null };
        },
        insert: async (row: any) => (saved.push(row), { error: null }),
        upsert: async (row: any) => {
          assert.equal(table, "user_notifications");
          if (!saved.some((s) => s.dedupe_key === row.dedupe_key)) saved.push({ id: String(saved.length + 1), pushed: false, ...row });
          return { error: null };
        },
        delete: () => ({ lt: async () => ({ error: null }) }),
        update: (patch: any) => ({
          match: (m: any) => ({
            select: async () => {
              const hits = saved.filter((s) => s.dedupe_key === m.dedupe_key && s.pushed === m.pushed);
              hits.forEach((s) => Object.assign(s, patch));
              return { data: hits.map((s) => ({ id: s.id })) };
            },
          }),
          eq: async (_: string, id: string) => (Object.assign(saved.find((s) => s.id === id), patch), { error: null }),
        }),
      };
      return q;
    },
  };
  return { admin, saved };
}

test("a plan alert is listed once in the app, and the push is retried until a device gets it", async () => {
  const { admin, saved } = fakeAdmin({ profiles: [member(5)] });
  for (let run = 0; run < 2; run++) {
    assert.deepEqual(await sendPlanExpiryAlerts(admin, NOW), { checked: 1, alerted: 0 });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].pushed, false);
  }
});

test("a card tap tells the owner and the team member, but not about their own visits or too often", async () => {
  const OWNER = "11111111-1111-4111-8111-111111111111";
  const STAFF = "22222222-2222-4222-8222-222222222222";
  const run = async (opts: Parameters<typeof fakeAdmin>[0], employeeId: string | null, viewer: string | null) => {
    const { admin, saved } = fakeAdmin(opts);
    await notifyCardTap(admin, { profileId: OWNER, employeeId }, viewer);
    return saved.map((s) => `${s.user_id === OWNER ? "owner" : "staff"}: ${s.title}`);
  };
  assert.deepEqual(await run({}, null, null), ["owner: Someone viewed your profile"]);
  assert.deepEqual(await run({}, null, STAFF), ["owner: Someone viewed your profile"]);
  assert.deepEqual(await run({}, null, OWNER), []);
  assert.deepEqual(await run({ allowTap: false }, null, null), []);
  const employee = { name: "Ravi", user_id: STAFF, login_enabled: true };
  const ownerAlert = "owner: Someone viewed Ravi's profile";
  assert.deepEqual(await run({ employee }, STAFF, null), [ownerAlert, "staff: Someone viewed your profile"]);
  assert.deepEqual(await run({ employee: { ...employee, login_enabled: false } }, STAFF, null), [ownerAlert]);
  assert.deepEqual(await run({ employee: { ...employee, user_id: null } }, STAFF, null), [ownerAlert]);
  assert.deepEqual(await run({ employee }, STAFF, OWNER), []);
  assert.deepEqual(await run({ employee }, STAFF, STAFF), []);
  assert.deepEqual(await run({ employee: null }, STAFF, null), []);

  // Signed-in visitors are named, except Namma Info's own staff.
  const VISITOR = "33333333-3333-4333-8333-333333333333";
  const by = async (viewer: object) => (await run({ viewer }, null, VISITOR))[0];
  assert.equal(await by({ profile: { owner_name: " Meera  Rao ", business_name: "Rao Foods" } }), "owner: Meera Rao viewed your profile");
  assert.equal(await by({ profile: { owner_name: null, business_name: "Rao Foods" } }), "owner: Rao Foods viewed your profile");
  assert.equal(await by({ member: { name: "Anas", owner_id: OWNER }, profile: { owner_name: "Boss", business_name: "Akshara" } }), "owner: Anas viewed your profile");
  assert.equal(await by({ profile: { owner_name: "Staff", is_admin: true } }), "owner: Someone viewed your profile");
  assert.equal(await by({ profile: {} }), "owner: Someone viewed your profile");
  assert.deepEqual(await run({ employee, viewer: { profile: { owner_name: "Meera" } } }, STAFF, VISITOR), [
    "owner: Meera viewed Ravi's profile",
    "staff: Meera viewed your profile",
  ]);
});

test("the service worker shows the alert and opens the right page", async () => {
  const handlers: Record<string, (event: any) => void> = {};
  const shown: any[] = [];
  const opened: string[] = [];
  let focused = 0;
  let openWindows: any[] = [];
  const self = {
    addEventListener: (name: string, fn: (event: any) => void) => (handlers[name] = fn),
    location: { origin: "https://nammainfo.in" },
    registration: { showNotification: async (title: string, options: object) => shown.push({ title, ...options }) },
    clients: { matchAll: async () => openWindows, openWindow: async (url: string) => opened.push(url) },
  };
  vm.runInNewContext(readFileSync("public/sw.js", "utf8"), { self, URL });
  const run = async (name: string, event: object) => {
    let done: Promise<unknown> | undefined;
    handlers[name]({ ...event, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  };
  const click = (url: string) => run("notificationclick", { notification: { close() {}, data: { url } } });

  await run("push", { data: { json: () => ({ title: "New order", body: "₹999", url: "/admin", tag: "o1" }) } });
  assert.equal(shown[0].title, "New order");
  assert.equal(shown[0].data.url, "/admin");
  await run("push", { data: { json: () => { throw new Error("bad"); } } });
  assert.equal(shown[1].title, "Namma Info");

  await click("/dashboard/settings");
  assert.deepEqual(opened, ["https://nammainfo.in/dashboard/settings"]);
  await click("https://evil.com/");
  assert.equal(opened.length, 1);
  openWindows = [{ url: "https://nammainfo.in/admin", focus: () => focused++ }];
  await click("/admin");
  assert.equal(focused, 1);
  assert.equal(opened.length, 1);
});

test("alerts are encrypted and sent, and dead devices are removed", async () => {
  const { sendPush } = await import("@/lib/push/send");
  const { createECDH, randomBytes } = await import("node:crypto");
  const https = (await import("node:https")).default;
  const { EventEmitter } = await import("node:events");
  const webpush = await import("web-push");
  const vapid = webpush.generateVAPIDKeys();
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;

  const device = (id: string) => {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    return {
      id,
      endpoint: `https://fcm.googleapis.com/${id}`,
      p256dh: ecdh.getPublicKey("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
  };
  const deleted: string[][] = [];
  const admin = {
    from: () => ({
      select: () => ({ in: async () => ({ data: [device("alive"), device("gone")], error: null }) }),
      delete: () => ({ in: async (_: string, ids: string[]) => deleted.push(ids) }),
    }),
  } as any;

  const bodies: string[] = [];
  const realRequest = https.request;
  (https as any).request = (options: any, onResponse: (res: any) => void) => {
    const req: any = new EventEmitter();
    req.write = (chunk: Buffer) => bodies.push(Buffer.from(chunk).toString("latin1"));
    req.setTimeout = () => {};
    req.end = () => {
      const res: any = new EventEmitter();
      res.statusCode = String(options.path).includes("gone") ? 410 : 201;
      res.headers = {};
      onResponse(res);
      res.emit("end");
    };
    return req;
  };
  try {
    assert.equal(await sendPush(admin, ["u1"], { title: "Secret title", body: "b", url: "/" }), 1);
  } finally {
    (https as any).request = realRequest;
  }
  assert.deepEqual(deleted, [["gone"]]);
  assert.ok(bodies.length > 0 && !bodies.join("").includes("Secret title"));
});
