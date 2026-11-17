import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import { devCors, isAllowedOrigin } from "../../src/middlewares/cors.middleware";

/**
 * CORS exists only so the Expo web build (localhost:8081) can call the API in
 * development. Production allows nothing unless CORS_ORIGINS lists it exactly.
 */

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

const app = () => {
  const a = express();
  a.use(devCors);
  a.get("/ping", (_req, res) => res.json({ ok: true }));
  return a;
};

describe("isAllowedOrigin", () => {
  it("allows localhost and private-network origins outside production", () => {
    process.env.NODE_ENV = "development";
    for (const o of [
      "http://localhost:8081", "http://127.0.0.1:19006", "http://10.246.73.207:8081",
      "http://192.168.1.20:8081", "http://172.20.0.5:3000",
    ]) {
      expect(isAllowedOrigin(o), o).toBe(true);
    }
  });

  it("refuses public, look-alike and malformed origins", () => {
    process.env.NODE_ENV = "development";
    for (const o of [
      "https://evil.example", "http://localhost.evil.example", "http://10.0.0.1.evil.example",
      "http://172.32.0.1", "http://8.8.8.8", "file://", "null", "not a url", "",
    ]) {
      expect(isAllowedOrigin(o), o).toBe(false);
    }
  });

  it("allows nothing in production unless CORS_ORIGINS lists it exactly", () => {
    process.env.NODE_ENV = "production";
    expect(isAllowedOrigin("http://localhost:8081")).toBe(false);
    process.env.CORS_ORIGINS = "https://app.backline.example, https://admin.backline.example";
    expect(isAllowedOrigin("https://app.backline.example")).toBe(true);
    expect(isAllowedOrigin("https://app.backline.example.evil")).toBe(false);
    expect(isAllowedOrigin("http://localhost:8081")).toBe(false);
  });
});

describe("devCors", () => {
  it("echoes an allowed origin with the headers a bearer-token client needs", async () => {
    process.env.NODE_ENV = "development";
    const res = await request(app()).get("/ping").set("Origin", "http://localhost:8081");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:8081");
    expect(res.headers["vary"]).toMatch(/Origin/);
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("answers an allowed preflight with 204 without reaching the routes", async () => {
    process.env.NODE_ENV = "development";
    const res = await request(app())
      .options("/ping")
      .set("Origin", "http://localhost:8081")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,content-type");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-headers"]).toMatch(/Authorization/i);
    expect(res.headers["access-control-allow-methods"]).toMatch(/PATCH/);
  });

  it("adds no CORS headers for a refused origin or in production", async () => {
    process.env.NODE_ENV = "development";
    const evil = await request(app()).get("/ping").set("Origin", "https://evil.example");
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();

    process.env.NODE_ENV = "production";
    const prod = await request(app()).get("/ping").set("Origin", "http://localhost:8081");
    expect(prod.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("leaves same-origin and native requests (no Origin header) alone", async () => {
    const res = await request(app()).get("/ping");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
