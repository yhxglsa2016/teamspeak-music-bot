import express from "express";
import pino from "pino";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotManager } from "../../bot/manager.js";
import type { AvatarStore } from "../../data/avatars.js";
import { getDefaultConfig } from "../../data/config.js";
import { createDatabase, type BotDatabase } from "../../data/database.js";
import { createPermissionStore } from "../../data/permissions.js";
import type { MusicProvider } from "../../music/provider.js";
import { TS3Client } from "../../ts-protocol/client.js";
import { createBotRouter } from "./bot.js";

const connection = {
  name: "Demo", nickname: "Bot", serverAddress: "ts.invalid", serverPort: 9987,
  defaultChannel: "Room", channelId: "", autoStart: false,
};
const passwords = { serverPassword: "demo-server-secret", channelPassword: "demo-channel-secret" };
const admin = { id: "a", username: "admin", role: "admin" } as const;
let user: express.Request["user"];
let db: BotDatabase;
let manager: BotManager;
let app: express.Express;
let id: string;

beforeEach(async () => {
  vi.spyOn(TS3Client.prototype, "connect").mockResolvedValue(undefined);
  db = createDatabase(":memory:");
  const config = getDefaultConfig();
  const logger = pino({ level: "silent" });
  const provider = {} as MusicProvider;
  const avatars = {} as AvatarStore;
  manager = new BotManager(provider, provider, provider, db, config, logger, avatars, createPermissionStore(db.db), "");
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use("/api/bot", createBotRouter(manager, config, "", logger, db, avatars));
  user = admin;
  const bot = await manager.createBot({ ...connection, ...passwords, ts6ApiKey: "demo-query-secret" });
  id = bot.id;
  db.saveBotInstance({ ...manager.getBotConfig(id)!, identity: bot.getIdentityExport() });
});

afterEach(() => {
  manager.shutdown();
  db.close();
  vi.restoreAllMocks();
});

function expectNoSecrets(body: unknown) {
  const json = JSON.stringify(body);
  const { ts6ApiKey, identity } = manager.getBotConfig(id)!;
  for (const secret of [...Object.values(passwords), ts6ApiKey, identity!, "new-secret"]) {
    expect(json).not.toContain(secret);
  }
  for (const field of ["identity", "ts6ApiKey", "serverPassword", "channelPassword"]) {
    expect(body).not.toHaveProperty(field);
  }
}

describe("TeamSpeak connection credentials", () => {
  it.each(["admin", "member"] as const)("returns only public connection fields to an authorized %s", async role => {
    if (role === "member") {
      user = { ...admin, role, capabilities: new Set(["bot.manage"]), bots: new Set([id]) };
    }
    const res = await request(app).get(`/api/bot/${id}/config`).expect(200);
    expectNoSecrets(res.body);
    expect(res.body).toEqual({
      id, ...connection, serverProtocol: "", hasServerPassword: true, hasChannelPassword: true,
    });
    await request(app).put(`/api/bot/${id}`).send({ nickname: "Updated" }).expect(200);
    expect(manager.getBotConfig(id)).toMatchObject({ ...passwords, nickname: "Updated" });
  });

  it.each(["anonymous", "guest", "no permission", "out of scope"])("rejects %s reads and writes", async kind => {
    user = kind === "anonymous" ? undefined : {
      ...admin, role: kind === "guest" ? "guest" : "member",
      capabilities: new Set(kind === "out of scope" ? ["bot.manage"] : []),
      bots: new Set(kind === "out of scope" ? [] : [id]),
    };
    const status = user ? 403 : 401;
    const read = await request(app).get(`/api/bot/${id}/config`).expect(status);
    const write = await request(app).put(`/api/bot/${id}`).send({ serverPassword: "" }).expect(status);
    expectNoSecrets(read.body);
    expectNoSecrets(write.body);
    expect(manager.getBotConfig(id)).toMatchObject(passwords);
  });

  it("accepts passwords on creation without echoing them in status, lists or settings", async () => {
    const created = await request(app).post("/api/bot").send({ ...connection, ...passwords }).expect(201);
    expect(manager.getBotConfig(created.body.id)).toMatchObject(passwords);
    expectNoSecrets(created.body);
    for (const path of ["/api/bot", `/api/bot/${id}`, "/api/bot/settings"]) {
      expectNoSecrets((await request(app).get(path).expect(200)).body);
    }
    await request(app).get("/api/bot/missing/config").expect(404);
  });

  it("keeps omitted passwords, replaces nonempty values and clears only explicit empty strings", async () => {
    const { identity, ts6ApiKey } = manager.getBotConfig(id)!;
    const path = `/api/bot/${id}`;
    const update = async (patch: Record<string, string>, expected: typeof passwords) => {
      const res = await request(app).put(path).send(patch).expect(200);
      expect(res.body).toEqual({ success: true });
      expect(manager.getBotConfig(id)).toMatchObject({ ...expected, identity, ts6ApiKey, name: "Renamed" });
    };
    await update({ name: "Renamed" }, passwords);
    await update({ serverPassword: "new-secret" }, { ...passwords, serverPassword: "new-secret" });
    await update({ channelPassword: "" }, { serverPassword: "new-secret", channelPassword: "" });
    await request(app).post(`${path}/start`).expect(200);
    const client = vi.mocked(TS3Client.prototype.connect).mock.contexts[0];
    expect(client).toMatchObject({ options: { serverPassword: "new-secret", channelPassword: undefined, identity, ts6ApiKey } });
    await request(app).post(`${path}/stop`).expect(200);
    await update({ serverPassword: "", channelPassword: "new-secret" }, { serverPassword: "", channelPassword: "new-secret" });
    await request(app).post(`${path}/start`).expect(200);
    expect(vi.mocked(TS3Client.prototype.connect).mock.contexts[1]).toMatchObject({
      options: { serverPassword: undefined, channelPassword: "new-secret", identity, ts6ApiKey },
    });
    const config = await request(app).get(`${path}/config`).expect(200);
    expectNoSecrets(config.body);
    expect(config.body).toMatchObject({ hasServerPassword: false, hasChannelPassword: true });
    await update({ channelPassword: "" }, { serverPassword: "", channelPassword: "" });
    const empty = await request(app).get(`${path}/config`).expect(200);
    expectNoSecrets(empty.body);
    expect(empty.body).toMatchObject({ hasServerPassword: false, hasChannelPassword: false });
  });
});
