import { Request, Response, NextFunction } from "express";

/**
 * CORS for browser clients. The native app sends no Origin header and is
 * unaffected; this exists so the Expo *web* build (served from localhost:8081
 * in development) can call the API.
 *
 * - Outside production: http(s) origins on localhost, loopback or a private LAN
 *   address (10/8, 172.16/12, 192.168/16) -- i.e. a dev machine or a phone on
 *   the same Wi-Fi.
 * - In production: only origins listed exactly in CORS_ORIGINS (comma-separated).
 *
 * Auth is a bearer token, never a cookie, so credentials are not allowed.
 */

const PRIVATE_HOST = [
  /^localhost$/,
  /^127(?:\.\d{1,3}){3}$/,
  /^10(?:\.\d{1,3}){3}$/,
  /^192\.168(?:\.\d{1,3}){2}$/,
  /^172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}$/,
];

const listed = () =>
  (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);

export const isAllowedOrigin = (origin: string): boolean => {
  if (listed().includes(origin)) return true;
  if (process.env.NODE_ENV === "production") return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return PRIVATE_HOST.some(re => re.test(url.hostname));
};

export const devCors = (req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || !isAllowedOrigin(origin)) return next();

  res.setHeader("Access-Control-Allow-Origin", origin);
  res.append("Vary", "Origin");

  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization,Content-Type");
    res.setHeader("Access-Control-Max-Age", "600");
    return res.status(204).end();
  }
  next();
};
