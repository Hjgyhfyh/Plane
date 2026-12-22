import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Router, json } from "express";
import Database from "better-sqlite3";
import multer from "multer";
import { convertFromTdata, DC_MAPPING_PROD, Tdata } from "@mtcute/convert";
import { ChatPhoto, MemoryStorage, TelegramClient, proxyTransportFromUrl } from "@mtcute/node";
import { Long } from "@mtcute/core";
import { readStringSession } from "@mtcute/core/utils.js";
import { desktopBackup, openBackups, telethonBackup } from "./backups.js";
import { BackupInputError, collectBackupSources, uploadBackups } from "./backup-import.js";
import { isCalendarDate, premiumDetails } from "./premium.js";
import { inactiveSession, sessionNeedsCheck } from "./session-health.js";

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function telegramError(error) {
  if (error instanceof RequestError || error instanceof BackupInputError) return error;
  const code = error?.text || error?.message || "";
  const inactive = inactiveSession(error);
  if (inactive) return new RequestError(401, `${inactive.reason} (${inactive.code})`);
  if (error?.name === "TimeoutError" || /\b(TIMEOUT|ETIMEDOUT)\b/i.test(code))
    return new RequestError(504, "Сервер Plane не дождался ответа от Telegram. Проверьте подключение и повторите попытку.");
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH/.test(error?.code || code))
    return new RequestError(502, "Сервер Plane не смог подключиться к Telegram. Проверьте доступ к Telegram с этого компьютера.");
  if (/PHONE_NUMBER_BANNED/.test(code))
    return new RequestError(403, "Этот номер заблокирован Telegram.");
  const floodSeconds = code.match(/\bFLOOD_(?:PREMIUM_)?WAIT_(\d+)\b/)?.[1];
  if (floodSeconds) return new RequestError(429, `Telegram ограничил запросы на ${floodSeconds} с.`);
  if (/FLOOD/.test(code)) return new RequestError(429, "Telegram временно ограничил запросы.");
  if (/API_ID_INVALID|API_HASH_INVALID/.test(code))
    return new RequestError(503, "Проверьте API ID и API Hash в настройках Plane.");
  if (/PHONE_CODE_INVALID|PHONE_CODE_EMPTY|EMAIL_VERIFY_EXPIRED|EMAIL_CODE_INVALID/.test(code))
    return new RequestError(400, "Проверьте код и попробуйте ещё раз.");
  if (/PASSWORD_HASH_INVALID/.test(code))
    return new RequestError(400, "Неверный пароль двухэтапной проверки.");
  if (/PHONE_NUMBER_INVALID|PHONE_NUMBER_UNOCCUPIED|sign.?up/i.test(code))
    return new RequestError(400, "Проверьте номер существующего аккаунта Telegram.");
  if (/PHONE_CODE_EXPIRED|PHONE_CODE_HASH_INVALID/.test(code))
    return new RequestError(410, "Срок действия кода истёк. Запросите новый.");
  if (/SESSION_PASSWORD_NEEDED/.test(code))
    return new RequestError(401, "Для этой сессии Telegram требует пароль двухэтапной проверки.");
  if (/AUTH_KEY_PERM_EMPTY/.test(code))
    return new RequestError(401, "В копии нет постоянного ключа сессии Telegram.");
  if (/Payment is required/.test(code))
    return new RequestError(422, "Telegram требует подтвердить вход в официальном приложении.");
  return new RequestError(502, "Не удалось получить ответ от Telegram. Повторите попытку.");
}

function readSession(file) {
  const formatError = new RequestError(400, "Выберите SQLite-файл .session от Telethon или Pyrogram.");
  if (!file?.originalname.toLowerCase().endsWith(".session") ||
      file.buffer.subarray(0, 16).toString() !== "SQLite format 3\0") {
    throw formatError;
  }
  let db;
  try {
    db = new Database(file.buffer, { readonly: true });
    db.pragma("trusted_schema = OFF");
    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'sessions' AND type = 'table'").get();
    if (!table || !/^CREATE TABLE\b/i.test(table.sql)) throw formatError;
    const columns = db.pragma("table_info(sessions)").map((column) => column.name);
    const testMode = columns.includes("test_mode") ? "test_mode" : "0";
    const row = db.prepare(
      "SELECT dc_id, auth_key, " + testMode + " AS test_mode FROM sessions WHERE length(auth_key) = 256 LIMIT 1",
    ).get();
    const primaryDcs = Number.isInteger(row?.dc_id) && DC_MAPPING_PROD[row.dc_id];
    if (!primaryDcs || !Buffer.isBuffer(row.auth_key) || row.test_mode) {
      throw new RequestError(400, "В файле нет активной сессии для основного сервера Telegram.");
    }
    return { version: 3, primaryDcs, authKey: row.auth_key };
  } catch (error) {
    throw error instanceof RequestError ? error : formatError;
  } finally {
    db?.close();
  }
}

async function openTdata(files, passcode) {
  const entries = new Map(files.map((file) => [file.originalname.toLowerCase(), file.buffer]));
  if (!["key_datas", "key_data0", "key_data1"].some((name) => entries.has(name))) {
    throw new RequestError(400, "Выберите папку tdata с файлом key_datas.");
  }
  const lookup = (path) => entries.get(path.split("/").at(-1).toLowerCase());
  try {
    return await Tdata.open({
      path: "/tdata",
      passcode,
      ignoreVersion: true,
      fs: {
        async stat(path) {
          const bytes = lookup(path);
          return bytes && { size: bytes.length, lastModified: 0 };
        },
        async readFile(path) {
          return lookup(path);
        },
      },
    });
  } catch (error) {
    if (/invalid password/.test(error?.message)) {
      throw new RequestError(400, "Укажите верный локальный код-пароль Telegram Desktop.");
    }
    throw new RequestError(400, "Не удалось прочитать папку tdata. Проверьте её содержимое.");
  }
}

async function desktopSessions(files, passcode) {
  const tdata = await openTdata(files, passcode);
  const indices = [...new Set(tdata.keyData.order)];
  if (!indices.length || indices.length > 10 || indices.some((id) => !Number.isInteger(id) || id < 0 || id >= 10)) {
    throw new RequestError(400, "В папке tdata нет корректного списка аккаунтов.");
  }
  return indices.map((index) => async () => {
    try {
      const session = await convertFromTdata(tdata, index);
      if (!session.primaryDcs) throw new Error();
      return session;
    } catch {
      throw new RequestError(400, "Проверьте, что в папке tdata есть файлы всех сессий.");
    }
  });
}

function validCredentials({ apiId, apiHash }) {
  return Number.isInteger(apiId) && apiId > 0 && apiId <= 0x7fffffff && /^[a-f\d]{32}$/i.test(apiHash);
}

async function getProfile(client) {
  const profileClient = client.withParams({
    timeout: 15_000,
    abortSignal: AbortSignal.timeout(15_000),
    floodSleepThreshold: 0,
  });
  const me = await profileClient.getMe();
  if (me.isBot) throw new RequestError(400, "Выберите сессию личного аккаунта Telegram.");
  const [password, stars] = await Promise.allSettled([
    profileClient.call({ _: "account.getPassword" }),
    profileClient.call({ _: "payments.getStarsStatus", peer: { _: "inputPeerSelf" } }),
  ]);
  const balance = stars.status === "fulfilled" ? stars.value.balance : null;
  let photo = "";
  if (me.raw.photo?._ === "userProfilePhoto") {
    const location = new ChatPhoto({ _: "inputPeerSelf" }, me.raw.photo).small;
    const bytes = await client.downloadAsBuffer(location, {
      abortSignal: AbortSignal.timeout(15_000),
    });
    if (!bytes.length) throw new RequestError(502, "Не удалось загрузить фото профиля. Повторите попытку.");
    photo = "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64");
  }
  return {
    id: String(me.id),
    name: [me.firstName, me.lastName].filter(Boolean).join(" "),
    username: me.usernames?.find((item) => item.active)?.username || "",
    photo,
    premium: me.isPremium,
    sessionHealth: { state: "active", checkedAt: Date.now() },
    phone: me.phoneNumber ? "+" + me.phoneNumber : null,
    twoFactor: password.status === "fulfilled" ? Boolean(password.value.hasPassword) : null,
    stars: balance?._ === "starsAmount" ? {
      amount: balance.amount.toString(),
      nanos: balance.nanos,
    } : null,
  };
}

export function telegramRoutes(environmentCredentials) {
  const api = Router();
  const backups = openBackups();
  const proxyUrl = process.env.PLANE_TELEGRAM_PROXY;
  let credentials = backups.credentials() ?? environmentCredentials;
  const flows = new Map();
  const premiumChecks = new Map();
  const lifetime = 5 * 60_000;
  let activeImports = 0;
  let checkingSessions = false;
  const makeClient = () => new TelegramClient({
    ...credentials,
    ...(proxyUrl ? { transport: proxyTransportFromUrl(new URL(proxyUrl)) } : {}),
    storage: new MemoryStorage(),
    disableUpdates: true,
    logLevel: 0,
    initConnectionOptions: { deviceModel: "Plane" },
  });
  const request = (client) => client.withParams({
    timeout: 20_000,
    abortSignal: AbortSignal.timeout(20_000),
    floodSleepThreshold: 0,
  });
  const destroy = (client) => client.destroy().catch(() => {});

  async function withSession(session, operation, skipBusy = false) {
    const data = typeof session === "string" ? readStringSession(session) : session;
    const key = createHash("sha256").update(data.authKey).digest("hex");
    const owner = randomUUID();
    const deadline = Date.now() + 3000;
    while (!backups.acquireConnection(key, owner, Date.now())) {
      if (skipBusy) return null;
      if (Date.now() >= deadline) throw new RequestError(409, "Сессия занята другим запросом Plane. Повторите попытку.");
      await delay(150);
    }

    let client;
    try {
      client = makeClient();
      await client.importSession(session);
      return await operation(client);
    } finally {
      if (client) await destroy(client);
      backups.releaseConnection(key, owner);
    }
  }

  async function checkSession(id) {
    const stored = backups.session(id);
    if (!stored) return;
    let health;
    try {
      const users = await withSession(stored, (client) =>
        request(client).call({ _: "users.getUsers", id: [{ _: "inputUserSelf" }] }), true);
      if (!users) return;
      const self = users.find((item) => item._ === "user" && String(item.id) === id);
      if (self?.deleted) {
        health = inactiveSession({ text: "USER_DEACTIVATED" });
      } else if (self) {
        health = { state: "active" };
      } else {
        health = { state: "unknown", reason: "Telegram не подтвердил профиль для этой сессии." };
      }
    } catch (error) {
      health = inactiveSession(error) || { state: "unknown", reason: telegramError(error).message };
    }
    backups.setHealth(id, stored, { ...health, checkedAt: Date.now() });
  }

  async function checkSessions(rows) {
    if (checkingSessions || !validCredentials(credentials)) return;
    const due = rows.filter(({ health }) => sessionNeedsCheck(health));
    if (!due.length) return;
    checkingSessions = true;
    try {
      for (let offset = 0; offset < due.length; offset += 2) {
        await Promise.allSettled(due.slice(offset, offset + 2).map(({ id }) => checkSession(id)));
        if (offset + 2 < due.length) await delay(350, undefined, { ref: false });
      }
    } finally {
      checkingSessions = false;
    }
  }

  api.get("/config", (_, res) => res.json({
    configured: validCredentials(credentials),
    version: process.env.PLANE_VERSION || null,
  }));
  api.post("/config", json({ limit: "4kb" }), (req, res) => {
    const id = typeof req.body?.apiId === "string" ? req.body.apiId.trim() : "";
    const hash = typeof req.body?.apiHash === "string" ? req.body.apiHash.trim().toLowerCase() : "";
    const next = { apiId: /^\d+$/.test(id) ? Number(id) : NaN, apiHash: hash };
    if (!validCredentials(next)) {
      throw new RequestError(400, "Введите числовой API ID и API Hash из 32 шестнадцатеричных символов.");
    }
    backups.saveCredentials(next.apiId, next.apiHash);
    credentials = next;
    res.json({ configured: true });
  });
  api.get("/accounts", (_, res) => res.json(backups.list()));
  api.get("/accounts/health", (_, res) => {
    const rows = backups.health();
    void checkSessions(rows);
    res.json(rows);
  });
  api.delete("/accounts/inactive", (_, res) => {
    const removed = backups.removeInactive();
    removed.forEach((id) => premiumChecks.delete(id));
    res.json({ removed });
  });
  api.delete("/accounts/:id/inactive", (req, res) => {
    const removed = backups.removeInactive(req.params.id);
    if (!removed.length) throw new RequestError(409, "Сессия уже отсутствует или снова активна.");
    premiumChecks.delete(req.params.id);
    res.json({ removed });
  });
  api.delete("/accounts/:id", (req, res) => {
    backups.remove(req.params.id);
    premiumChecks.delete(req.params.id);
    res.sendStatus(204);
  });
  api.post("/accounts/:id/backup/:format", async (req, res) => {
    const { id, format } = req.params;
    if (!/^\d+$/.test(id) || !["session", "tdata"].includes(format)) {
      throw new RequestError(404, "Формат резервной копии не найден.");
    }
    const session = backups.session(id);
    if (!session) throw new RequestError(404, "Локальная сессия не найдена.");
    const desktop = format === "tdata";
    const bytes = desktop ? await desktopBackup(session) : telethonBackup(session);
    res.attachment(`plane-${id}.${desktop ? "tdata.zip" : "session"}`).send(bytes);
  });
  api.use((_, res, next) => {
    if (!validCredentials(credentials)) {
      return res.status(503).json({ error: "Добавьте API ID и API Hash в настройках Plane." });
    }
    next();
  }, json({ limit: "4kb" }));

  api.get("/accounts/:id/premium", async (req, res) => {
    const id = req.params.id;
    const session = /^\d+$/.test(id) && backups.session(id);
    if (!session) throw new RequestError(404, "Локальная сессия не найдена.");

    let check = premiumChecks.get(id);
    if (!check || Date.now() >= check.expires) {
      const read = () => withSession(session, async (client) => {
          const api = request(client);
          const promo = await api.call({ _: "help.getPremiumPromo" });
          const user = promo.users.find((item) => item._ === "user" && String(item.id) === id);
          return premiumDetails(promo, user ? Boolean(user.premium) : Boolean((await api.getMe()).isPremium));
      });
      check = { expires: Date.now() + 5 * 60_000, result: read() };
      premiumChecks.set(id, check);
    }
    try {
      const details = await check.result;
      if (premiumChecks.get(id) === check) backups.setPremiumActive(id, details.active);
      res.json(details);
    } catch (error) {
      if (premiumChecks.get(id) === check) premiumChecks.delete(id);
      throw error;
    }
  });

  api.post("/accounts/:id/premium-end", (req, res) => {
    const { date } = req.body ?? {};
    if (date !== null && !isCalendarDate(date)) throw new RequestError(400, "Укажите дату окончания Premium.");
    if (!/^\d+$/.test(req.params.id) || !backups.setPremiumEnd(req.params.id, date)) {
      throw new RequestError(404, "Аккаунт не найден.");
    }
    res.json({ date });
  });

  api.get("/accounts/:id/login-messages", async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) throw new RequestError(404, "Аккаунт не найден.");
    const session = backups.session(req.params.id);
    if (!session) throw new RequestError(404, "Локальная сессия не найдена.");
    const messages = await withSession(session, (client) => request(client).getHistory(
      { _: "inputPeerUser", userId: Long.fromNumber(777000), accessHash: Long.ZERO },
      { limit: 10 },
    ));
    res.json(messages.filter((message) => message.text).map((message) => ({
        id: message.id,
        text: message.text,
        date: message.date.toISOString(),
        code: (message.raw.entities || [])
          .filter((entity) => entity._ === "messageEntityBold")
          .map((entity) => message.text.slice(entity.offset, entity.offset + entity.length))
          .find((value) => /^\d{5,6}$/.test(value)) || null,
    })));
  });

  const upload = (files, fileSize, fields) => multer({
    limits: { files, fileSize, fields, fieldSize: 1024 },
    storage: multer.memoryStorage(),
  });
  const importProfile = (session) => withSession(session, async (client) => {
      const profile = await getProfile(client);
      const stored = backups.save(profile, await client.exportSession());
      premiumChecks.delete(profile.id);
      return stored;
  });
  function limitImports(_, res, next) {
    if (activeImports >= 2) throw new RequestError(429, "Дождитесь завершения импорта.");
    activeImports++;
    res.once("finish", () => activeImports--);
    res.once("close", () => {
      if (!res.writableFinished) activeImports--;
    });
    next();
  }
  api.post("/import/session", limitImports, upload(1, 16 * 1024 * 1024, 0).single("session"), async (req, res) => {
    res.json({ profiles: [await importProfile(readSession(req.file))] });
  });
  api.post("/import/tdata", limitImports, upload(32, 128 * 1024, 1).array("files", 32), async (req, res) => {
    const passcode = req.body?.passcode || "";
    if (typeof passcode !== "string") throw new RequestError(400, "Проверьте локальный код-пароль.");
    const jobs = await desktopSessions(req.files || [], passcode);
    const results = await Promise.allSettled(jobs.map(async (read) => importProfile(await read())));
    const profiles = new Map(results.flatMap((result) =>
      result.status === "fulfilled" ? [[result.value.id, result.value]] : [],
    ));
    if (!profiles.size) throw results[0].reason;
    res.json({
      profiles: [...profiles.values()],
      skipped: results.filter((result) => result.status === "rejected").length,
    });
  });

  api.post("/import/backups", limitImports, uploadBackups, async (req, res) => {
    const passcode = req.body?.passcode ?? "";
    if (typeof passcode !== "string" || passcode.length > 256) {
      throw new RequestError(400, "Проверьте локальный код-пароль tdata.");
    }
    const { sources, issues } = await collectBackupSources(req.files || []);
    const jobs = [];
    for (const source of sources) {
      if (source.type === "session") {
        jobs.push(async () => readSession(source.file));
      } else {
        try {
          jobs.push(...await desktopSessions(source.files, passcode));
        } catch (error) {
          issues.push(telegramError(error).message);
        }
      }
    }
    if (jobs.length > 100) {
      throw new RequestError(400, "В одной партии можно добавить до 100 аккаунтов.");
    }

    const profiles = new Map();
    for (let offset = 0; offset < jobs.length && !res.destroyed; offset += 3) {
      const results = await Promise.allSettled(jobs.slice(offset, offset + 3).map(async (read) => importProfile(await read())));
      for (const result of results) {
        if (result.status === "fulfilled") profiles.set(result.value.id, result.value);
        else issues.push(telegramError(result.reason).message);
      }
    }
    if (!profiles.size) throw new RequestError(400, issues[0] || "Добавьте .session, ZIP или папку tdata.");
    res.json({ profiles: [...profiles.values()], skipped: issues.length, issues: [...new Set(issues)].slice(0, 3) });
  });

  async function closeFlow(id) {
    const flow = flows.get(id);
    if (!flow) return;
    flows.delete(id);
    clearTimeout(flow.timer);
    try {
      if (flow.authorized) {
        await flow.client.withParams({ timeout: 3_000, abortSignal: AbortSignal.timeout(3_000) }).logOut();
      }
    } catch {
      // The profile is usable even if Telegram did not confirm logout.
    } finally {
      await destroy(flow.client);
    }
  }
  async function finishPhone(res, id, flow) {
    flow.authorized = true;
    const profile = await getProfile(flow.client);
    const session = await flow.client.exportSession();
    flow.authorized = false;
    await closeFlow(id);
    const stored = backups.save(profile, session);
    premiumChecks.delete(stored.id);
    res.json({ profiles: [stored] });
  }
  api.post("/phone/start", async (req, res) => {
    const phone = req.body?.phone;
    if (typeof phone !== "string" || !/^\+[1-9]\d{6,14}$/.test(phone)) {
      throw new RequestError(400, "Введите номер в международном формате, начиная с +.");
    }
    if (flows.size >= 6 || [...flows.values()].some((flow) => flow.phone === phone)) {
      throw new RequestError(429, "Для этого входа уже запрошен код. Дождитесь завершения попытки.");
    }
    const id = randomUUID();
    const client = makeClient();
    const flow = { client, phone, stage: "code", attempts: 0, busy: true };
    flows.set(id, flow);
    let keep = false;
    try {
      const code = await request(client).sendCode({ phone });
      if (!("phoneCodeHash" in code)) return await finishPhone(res, id, flow);
      if (code.type === "email_required" || code.type === "firebase") {
        throw new RequestError(422, "Завершите настройку входа в официальном приложении Telegram и повторите попытку.");
      }
      flow.hash = code.phoneCodeHash;
      flow.delivery = code.type;
      flow.timer = setTimeout(() => {
        if (flow.busy) flow.expired = true;
        else void closeFlow(id);
      }, lifetime);
      flow.timer.unref();
      keep = true;
      res.json({ id, stage: flow.stage, delivery: code.type });
    } finally {
      flow.busy = false;
      if (!keep) await closeFlow(id);
    }
  });
  api.post("/phone/verify", async (req, res) => {
    const { id, value } = req.body || {};
    const flow = flows.get(id);
    if (!flow || flow.expired) throw new RequestError(410, "Срок действия кода истёк. Запросите новый.");
    if (flow.busy) throw new RequestError(409, "Дождитесь завершения проверки.");
    if (typeof value !== "string" || !value.trim() || value.length > (flow.stage === "password" ? 256 : 80)) {
      throw new RequestError(400, flow.stage === "password" ? "Введите пароль Telegram." : "Введите код Telegram.");
    }
    flow.busy = true;
    flow.attempts++;
    let keep = true;
    try {
      const client = request(flow.client);
      if (flow.stage === "password") {
        await client.checkPassword(value);
      } else if (flow.delivery === "email") {
        const auth = await client.call({
          _: "auth.signIn",
          phoneNumber: flow.phone,
          phoneCodeHash: flow.hash,
          emailVerification: { _: "emailVerificationCode", code: value.trim() },
        });
        await flow.client.notifyLoggedIn(auth);
      } else {
        await client.signIn({ phone: flow.phone, phoneCodeHash: flow.hash, phoneCode: value.trim() });
      }
      keep = false;
      await finishPhone(res, id, flow);
    } catch (error) {
      if (/SESSION_PASSWORD_NEEDED/.test(error?.text || error?.message || "") && flow.stage === "code") {
        flow.stage = "password";
        flow.attempts = 0;
        return res.json({ id, stage: flow.stage });
      }
      const failure = telegramError(error);
      if (!keep) throw new RequestError(410, failure.message + " Для повторного входа запросите новый код.");
      if (failure.status === 410 || flow.attempts >= 5) {
        keep = false;
        if (flow.attempts >= 5) throw new RequestError(410, "Слишком много попыток. Запросите новый код.");
      }
      throw failure;
    } finally {
      flow.busy = false;
      if (!keep || flow.expired) await closeFlow(id);
    }
  });
  api.post("/phone/cancel", async (req, res) => {
    const id = req.body?.id;
    if (!flows.get(id)?.busy) await closeFlow(id);
    res.sendStatus(204);
  });

  api.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    let failure = telegramError(error);
    if (error instanceof multer.MulterError) {
      failure = new RequestError(400, "Не удалось принять файлы. Проверьте формат и размер.");
    } else if (error.type?.startsWith("entity.")) {
      failure = new RequestError(400, "Проверьте данные для входа.");
    }
    res.status(failure.status).json({ error: failure.message });
  });
  return api;
}
