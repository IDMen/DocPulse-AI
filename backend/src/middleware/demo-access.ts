import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.js";

const cookieName = "docpulse_demo";
const sessionSeconds = 12 * 60 * 60;
const equal = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const signature = (expires: string) => createHmac("sha256", env.DEMO_ACCESS_KEY).update(expires).digest("hex");
export function validSession(value: unknown) {
  if (!env.DEMO_ACCESS_KEY || typeof value !== "string") return false;
  const [expires, mac] = value.split(".");
  return !!expires && !!mac && /^\d+$/.test(expires) && Number(expires) > Date.now() && equal(mac, signature(expires));
}
export function hasDemoAccess(req: Request) {
  if (!env.DEMO_ACCESS_KEY) return !process.env.RENDER;
  const value = req.headers.cookie?.split("; ").find((item) => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  return validSession(value);
}
export function accessStatus(req: Request, res: Response) {
  const value = req.headers.cookie?.split("; ").find((item) => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  res.json({ authorized: hasDemoAccess(req), ...(validSession(value) ? { token: value } : {}) });
}
export function login(req: Request, res: Response) {
  if (!env.DEMO_ACCESS_KEY || typeof req.body?.key !== "string" || !equal(req.body.key, env.DEMO_ACCESS_KEY)) {
    res.status(401).json({ error: { code: "ACCESS_DENIED", message: "Invalid demo access key." } });
    return;
  }
  const expires = String(Date.now() + sessionSeconds * 1000);
  res.cookie(cookieName, `${expires}.${signature(expires)}`, {
    httpOnly: true, secure: !!process.env.RENDER, sameSite: "lax",
    maxAge: sessionSeconds * 1000, path: "/",
  });
  res.json({ authorized: true, token: `${expires}.${signature(expires)}` });
}
export function requireDemoAccess(req: Request, res: Response, next: NextFunction) {
  if (hasDemoAccess(req)) return next();
  res.status(401).json({ error: { code: "ACCESS_REQUIRED", message: "Demo access required." } });
}
