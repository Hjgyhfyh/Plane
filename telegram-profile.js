import { ChatPhoto } from "@mtcute/node";
import { premiumDetails } from "./premium.js";
import { RequestError } from "./request-error.js";
import { inactiveSession } from "./session-health.js";
import { TelegramFailure } from "./telegram-queue.js";

/**
 * @typedef {import("./types/contracts.js").AccountProfile} AccountProfile
 * @typedef {import("./types/contracts.js").SessionHealth} SessionHealth
 * @typedef {import("./types/contracts.js").Freshness} Freshness
 * @typedef {import("./types/contracts.js").QueueContext} QueueContext
 */

const hour = 60 * 60_000;
export const profileFields = { profile: 6 * hour, twoFactor: 24 * hour, stars: hour, premium: 24 * hour };

/**
 * @param {SessionHealth | null | undefined} previous
 * @param {number} now
 * @param {boolean} success
 * @param {any} [failure]
 * @returns {SessionHealth}
 */
export function sessionStatus(previous, now, success, failure) {
  const inactive = inactiveSession(failure);
  return {
    state: inactive ? "inactive" : success ? "active" : "unknown",
    checkedAt: now,
    lastSuccessAt: success ? now : previous?.lastSuccessAt ?? (previous?.state === "active" ? previous.checkedAt : null),
    ...(failure && {
      code: inactive?.code ?? failure.code ?? "CHECK_FAILED",
      retryAt: failure.retryAt ?? null,
      scope: failure.scope ?? null,
      reason: inactive?.reason ?? failure.message,
    }),
  };
}

/**
 * @param {any} client
 * @param {QueueContext} context
 * @param {{
 *   expectedId?: string,
 *   readPrevious: (id: string) => AccountProfile | null | undefined,
 *   fields: string[],
 *   readableError: (error: unknown) => any,
 * }} options
 * @returns {Promise<{ profile: AccountProfile, freshness: Freshness, failures: Array<{ field: string, failure: any }>, health: SessionHealth }>}
 */
export async function getProfile(client, context, { expectedId, readPrevious, fields, readableError }) {
  /** @param {(sdk: any, options: any) => Promise<any>} action @returns {Promise<any>} */
  const read = (action) => context.read((options) => action(client.withParams(options), options));
  const me = await read((sdk) => sdk.getMe());
  const id = String(me.id);
  if (me.isBot) throw new RequestError(400, "Выберите сессию личного аккаунта Telegram.");
  if (!/^\d+$/.test(id) || (expectedId && id !== expectedId)) {
    throw new TelegramFailure(409, "PROFILE_MISMATCH", "Сессия принадлежит другому аккаунту.");
  }
  const previous = readPrevious(id);
  const checkedAt = context.now();
  /** @type {AccountProfile} */
  const profile = {
    id,
    name: [me.firstName, me.lastName].filter(Boolean).join(" "),
    username: me.usernames?.find((/** @type {{ active?: boolean, username?: string }} */ item) => item.active)?.username || "",
    premium: Boolean(me.isPremium),
    phone: me.phoneNumber ? "+" + me.phoneNumber : null,
  };
  /** @type {Freshness} */
  const freshness = { profile: checkedAt };
  /** @type {Array<{ field: string, failure: any }>} */
  const failures = [];

  const photo = me.raw?.photo;
  const photoId = photo?._ === "userProfilePhoto" ? photo.photoId.toString() : null;
  /** @type {Array<[string, () => Promise<void>]>} */
  const steps = [];
  if (fields.includes("twoFactor")) {
    steps.push(["twoFactor", async () => {
      const password = await read((sdk) => sdk.call({ _: "account.getPassword" }));
      profile.twoFactor = Boolean(password.hasPassword);
    }]);
  }
  if (fields.includes("stars")) {
    steps.push(["stars", async () => {
      const { balance } = await read((sdk) => sdk.call({ _: "payments.getStarsStatus", peer: { _: "inputPeerSelf" } }));
      if (balance?._ !== "starsAmount") throw new RequestError(502, "Баланс Stars недоступен.");
      profile.stars = { amount: balance.amount.toString(), nanos: balance.nanos };
    }]);
  }
  if (!profile.premium) {
    profile.premiumDetails = null;
    freshness.premium = checkedAt;
  } else if (fields.includes("premium")) {
    steps.push(["premium", async () => {
      const promo = await read((sdk) => sdk.call({ _: "help.getPremiumPromo" }));
      profile.premiumDetails = premiumDetails(promo, true);
    }]);
  }
  if (photoId === null) {
    profile.photoId = null;
    profile.photo = "";
  } else if (photoId !== previous?.photoId || !previous?.photo) {
    steps.push(["photo", async () => {
      const location = new ChatPhoto({ _: "inputPeerSelf" }, photo).small;
      const bytes = await read((sdk, options) => sdk.downloadChunk({
        ...options, location, offset: 0, limit: 1024 * 1024,
      }));
      if (!bytes.length) throw new RequestError(502, "Не удалось загрузить фото профиля.");
      profile.photoId = photoId;
      profile.photo = "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64");
    }]);
  }
  for (const [field, run] of steps) {
    context.signal.throwIfAborted();
    try {
      await run();
      freshness[field] = context.now();
    } catch (error) {
      context.signal.throwIfAborted();
      const failure = readableError(error);
      failures.push({ field, failure });
      if (failure.status === 429 || inactiveSession(failure)) break;
    }
  }
  const failure = failures.at(-1)?.failure;
  return {
    profile, freshness, failures,
    health: sessionStatus(previous?.sessionHealth, checkedAt, true, failure),
  };
}
