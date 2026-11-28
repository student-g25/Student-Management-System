import express from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { Database } from "./database.mjs";
import { readBackup, Student } from "../frontend/public/students.mjs";

const production = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || 3000);
const adminPassword = process.env.ADMIN_PASSWORD;
const proxySecret = process.env.CAMPUSDESK_PROXY_SECRET;
const connectionString = process.env.DATABASE_URL;
if (!connectionString || !adminPassword || adminPassword.length < 16 || (production && (!proxySecret || proxySecret.length < 32))) {
  throw new Error("Set DATABASE_URL and an ADMIN_PASSWORD of at least 16 characters. Production also requires a CAMPUSDESK_PROXY_SECRET of at least 32 characters.");
}

const cookieName = production ? "__Host-campusdesk" : "campusdesk";
const sessionSeconds = 12 * 60 * 60;
const cookieOptions = { httpOnly: true, secure: production, sameSite: "strict", path: "/" };
const digest = (value) => createHash("sha256").update(value).digest();
const digestHex = (value) => digest(value).toString("hex");
const same = (first, second) => timingSafeEqual(digest(first), digest(second));
const db = new Database(connectionString);
const app = express();
app.disable("x-powered-by");

function error(res, status, message) {
  return res.status(status).json({ error: message });
}

function tokenHash(req) {
  const value = (req.get("cookie") ?? "").split(";").map((part) => part.trim())
    .find((part) => part.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? digestHex(value) : null;
}

function assertRevision(value) {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

function isStudentId(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 40;
}

function withStudent(handler) {
  return async (req, res) => {
    let student;
    try {
      student = new Student(req.body?.student).toJSON();
    } catch (problem) {
      return error(res, 400, problem.message);
    }
    await handler(req, res, student);
  };
}

async function healthy(_req, res) {
  try {
    await db.health();
    res.json({ status: "ok" });
  } catch {
    error(res, 503, "Database unavailable.");
  }
}

app.get("/healthz", healthy);
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (production && !same(req.get("x-campusdesk-proxy") ?? "", proxySecret)) return error(res, 403, "Access denied.");
  if (!production && req.get("origin") && req.get("origin") !== req.protocol + "://" + req.get("host")) {
    return error(res, 403, "Origin is not allowed.");
  }
  if (["POST", "PATCH"].includes(req.method) && !req.is("application/json")) {
    return error(res, 415, "Send application/json.");
  }
  next();
});

app.get("/api/health", healthy);
app.get("/api/session", async (req, res) => {
  const token = tokenHash(req);
  res.json({ authenticated: Boolean(token && await db.hasSession(token)) });
});
app.post("/api/session", express.json({ limit: "8kb" }), async (req, res) => {
  const password = req.body?.password;
  if (typeof password !== "string" || password.length > 1024) return error(res, 400, "Enter your administrator password.");
  const forwarded = production ? req.get("x-campusdesk-client") : null;
  const client = digestHex(isIP(forwarded ?? "") ? forwarded : req.socket.remoteAddress);
  if (await db.countLoginAttempt(client) > 8) {
    res.set("Retry-After", "900");
    return error(res, 429, "Too many attempts. Try again in 15 minutes.");
  }
  if (!same(password, adminPassword)) return error(res, 401, "The administrator password is incorrect.");
  await db.clearLoginAttempts(client);
  const previous = tokenHash(req);
  if (previous) await db.removeSession(previous);
  const token = randomBytes(32).toString("hex");
  await db.createSession(digestHex(token), new Date(Date.now() + sessionSeconds * 1000));
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionSeconds * 1000 });
  res.json({ authenticated: true });
});
app.delete("/api/session", async (req, res) => {
  const token = tokenHash(req);
  if (token) await db.removeSession(token);
  res.clearCookie(cookieName, cookieOptions);
  res.status(204).end();
});

app.use("/api", async (req, res, next) => {
  const token = tokenHash(req);
  if (!token || !await db.hasSession(token)) return error(res, 401, "Sign in to manage students.");
  next();
});

app.get("/api/students", async (_req, res) => {
  res.json({ students: await db.list() });
});
app.post("/api/students", express.json({ limit: "8kb" }), withStudent(async (_req, res, student) => {
  res.status(201).json({ student: await db.create(student) });
}));
app.patch("/api/students", express.json({ limit: "8kb" }), withStudent(async (req, res, student) => {
  const { id, revision } = req.body;
  if (!isStudentId(id) || !assertRevision(revision)) return error(res, 400, "Student ID and record revision are required.");
  const saved = await db.update(id, revision, student);
  if (!saved) return error(res, 409, "This record changed. Refresh the directory and try again.");
  res.json({ student: saved });
}));
app.delete("/api/students", async (req, res) => {
  const { id, revision } = req.query;
  if (!isStudentId(id) || !assertRevision(revision)) return error(res, 400, "Student ID and record revision are required.");
  if (!await db.remove(id, revision)) return error(res, 409, "This record changed. Refresh the directory and try again.");
  res.status(204).end();
});
app.post("/api/import", express.text({ type: "application/json", limit: "4mb" }), async (req, res) => {
  let students;
  try {
    students = readBackup(req.body).map((student) => student.toJSON());
  } catch (problem) {
    return error(res, 400, problem.message);
  }
  if (students.length > 5000) return error(res, 413, "Split this backup into files of up to 5,000 students.");
  await db.merge(students);
  res.json({ imported: students.length });
});
app.all("/api/{*path}", (_req, res) => error(res, 404, "Endpoint not found."));

if (!production) app.use(express.static(fileURLToPath(new URL("../frontend/public/", import.meta.url))));
app.use((problem, _req, res, next) => {
  if (res.headersSent) return next(problem);
  if (problem.code === "23505") return error(res, 409, "A student with this ID already exists.");
  if (problem.type === "entity.too.large") return error(res, 413, "The request is too large.");
  if (problem.type === "entity.parse.failed") return error(res, 400, "Send valid JSON.");
  console.error("Request failed", problem.code ?? problem.name);
  return error(res, 500, "The server could not complete this request.");
});

await db.migrate();
await db.cleanExpired();
const server = app.listen(port, production ? "0.0.0.0" : "127.0.0.1", () => console.log("CampusDesk API listening on port", port));
const cleanup = setInterval(() => db.cleanExpired().catch((problem) => console.error("Cleanup failed", problem.code)), 60 * 60 * 1000);
cleanup.unref();

function stop() {
  clearInterval(cleanup);
  server.close(async () => { await db.close(); });
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
