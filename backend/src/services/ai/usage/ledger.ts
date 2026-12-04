import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { backendRoot, env } from "../../../config/env.js";
import { AppError } from "../../../utils/errors.js";
import type { ServiceId, ServiceHealth } from "../../../types/ai.js";
import { mongoose } from "../../../config/database.js";
interface Counter {
  requests: number;
  tokens: number;
  successes: number;
  failures: number;
}
interface State {
  days: Record<string, Record<string, Counter>>;
  months: Record<string, number>;
  lastAttempts: Record<string, number>;
  health: Record<string, ServiceHealth>;
  providerCooldowns?: Record<string, number>;
}
export class UsageLedger {
  private state: State;
  private file: string;
  private persistentReady = !process.env.RENDER;
  private pending: Promise<unknown> = Promise.resolve();
  constructor(directory = join(backendRoot, ".data")) {
    mkdirSync(directory, { recursive: true });
    this.file = join(directory, "usage.json");
    this.state = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, "utf8"))
      : { days: {}, months: {}, lastAttempts: {}, health: {} };
    if (
      !this.state.days ||
      !this.state.months ||
      !this.state.lastAttempts ||
      !this.state.health
    )
      throw new Error(
        "Usage ledger invalid. Restore it before making requests.",
      );
  }
  private persist() {
    const file = this.file + ".tmp";
    writeFileSync(file, JSON.stringify(this.state), { mode: 0o600 });
    renameSync(file, this.file);
    if (process.env.RENDER && this.persistentReady) {
      const snapshot = structuredClone(this.state);
      this.pending = this.pending.then(() => mongoose.connection.db!.collection("usage_ledger").replaceOne(
        { _id: "main" as never }, { _id: "main" as never, ...snapshot }, { upsert: true },
      )).catch(() => { this.persistentReady = false; });
    }
  }
  async loadPersistent() {
    if (!process.env.RENDER || !mongoose.connection.db) return;
    const saved = await mongoose.connection.db.collection("usage_ledger").findOne({ _id: "main" as never });
    if (saved) {
      const { _id: _unused, ...state } = saved;
      this.state = state as unknown as State;
    }
    this.persistentReady = true;
  }
  async flush() { await this.pending; }
  private requirePersistent() {
    if (!this.persistentReady || (process.env.RENDER && mongoose.connection.readyState !== 1))
      throw new AppError("USAGE_LEDGER_UNAVAILABLE", "AI usage protection is unavailable.", 503);
  }
  private day() {
    return new Date().toISOString().slice(0, 10);
  }
  private month() {
    return this.day().slice(0, 7);
  }
  counter(service: ServiceId) {
    return (
      this.state.days[this.day()]?.[service] ?? {
        requests: 0,
        tokens: 0,
        successes: 0,
        failures: 0,
      }
    );
  }
  limits(service: ServiceId) {
    if (service === "gemini") return { requests: env.GEMINI_DAILY_REQUEST_LIMIT, tokens: env.GEMINI_DAILY_TOKEN_LIMIT, source: "local safety budget; check AI Studio for project quota" };
    if (service === "groq") return { requests: env.GROQ_DAILY_REQUEST_LIMIT, tokens: env.GROQ_DAILY_TOKEN_LIMIT, source: "Groq free model allowance" };
    if (service === "openrouter") return { requests: env.OPENROUTER_DAILY_REQUEST_LIMIT, tokens: env.OPENROUTER_DAILY_TOKEN_LIMIT, source: "OpenRouter free model allowance" };
    return { requests: env.AI_DAILY_REQUEST_LIMIT, tokens: 0, source: "local research budget" };
  }
  providerCooldown(service: ServiceId) { return Math.max(0, (this.state.providerCooldowns?.[service] ?? 0) - Date.now()); }
  pauseProvider(service: ServiceId, until: number) {
    (this.state.providerCooldowns ??= {})[service] = Math.max(until, this.state.providerCooldowns?.[service] ?? 0);
    this.persist();
  }
  cooldown(service: ServiceId) {
    this.requirePersistent();
    const remaining =
      env.TEST_COOLDOWN_MS -
      (Date.now() - (this.state.lastAttempts[service] ?? 0));
    if (remaining > 0)
      throw new AppError(
        "TEST_COOLDOWN",
        `Please wait ${Math.ceil(remaining / 1000)} seconds before another connection test.`,
        429,
        "rate_limited",
      );
    this.state.lastAttempts[service] = Date.now();
    this.persist();
  }
  reserve(service: ServiceId, estimatedTokens = 0) {
    this.requirePersistent();
    const count = this.counter(service);
    const limits = this.limits(service);
    const remaining = this.providerCooldown(service);
    if (remaining > 0) throw new AppError("PROVIDER_COOLDOWN", `Provider requested a cooldown; retry in ${Math.ceil(remaining / 1000)} seconds.`, 429, "rate_limited");
    if (count.requests >= limits.requests)
      throw new AppError(
        "LOCAL_DAILY_LIMIT",
        `Local ${service} daily request budget reached; this is an application limit, not a provider response.`,
        429,
        "quota_exceeded",
      );
    if (limits.tokens > 0 && count.tokens + estimatedTokens > limits.tokens)
      throw new AppError("LOCAL_TOKEN_LIMIT", `Local ${service} daily token budget reached; this is an application limit, not a provider response.`, 429, "quota_exceeded");
    if (
      service === "tavily" &&
      this.credits() >= env.TAVILY_MONTHLY_CREDIT_LIMIT
    )
      throw new AppError(
        "LOCAL_CREDIT_LIMIT",
        "Local monthly research credit budget reached.",
        429,
        "quota_exceeded",
      );
    const days = Object.keys(this.state.days).sort();
    while (days.length > 365) delete this.state.days[days.shift()!];
    (this.state.days[this.day()] ??= {})[service] = {
      ...count,
      requests: count.requests + 1,
    };
    if (service === "tavily")
      this.state.months[this.month()] = this.credits() + 1;
    this.persist();
  }
  finish(service: ServiceId, success: boolean, tokens = 0) {
    const c = this.counter(service);
    c.tokens += tokens;
    if (success) c.successes++;
    else c.failures++;
    this.persist();
  }
  health(service: ServiceId, value: ServiceHealth) {
    this.state.health[service] = value;
    this.persist();
  }
  previousHealth(service: ServiceId) {
    return this.state.health[service];
  }
  credits() {
    return this.state.months[this.month()] ?? 0;
  }
  summary() {
    const services = Object.fromEntries(
      (["gemini", "groq", "openrouter", "tavily"] as ServiceId[]).map((s) => [
        s,
        this.counter(s),
      ]),
    );
    return {
      date: this.day(),
      dailyLimit: env.AI_DAILY_REQUEST_LIMIT,
      limits: Object.fromEntries((["gemini", "groq", "openrouter"] as ServiceId[]).map((s) => [s, { ...this.limits(s), cooldownUntil: this.state.providerCooldowns?.[s] ?? null }])),
      services,
      totalRequests: Object.values(this.state.days).reduce(
        (sum, day) =>
          sum +
          Object.entries(day)
            .filter(([s]) => s !== "tavily")
            .reduce((n, [, c]) => n + c.requests, 0),
        0,
      ),
      research: {
        credits: this.credits(),
        monthlyLimit: env.TAVILY_MONTHLY_CREDIT_LIMIT,
        month: this.month(),
      },
      storage: process.env.RENDER ? "MongoDB persistent ledger" : "local durable ledger; single backend process",
    };
  }
}
