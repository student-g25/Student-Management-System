import { isIP } from "node:net";

const methods = {
  health: ["GET"],
  session: ["GET", "POST", "DELETE"],
  students: ["GET", "POST", "PATCH", "DELETE"],
  import: ["POST"],
  search: ["POST"],
};

export default async function bridge(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const fail = (status, message) => res.status(status).json({ error: message });

  const incoming = new URL(req.url, "http://localhost");
  const route = incoming.searchParams.get("route");
  if (!Object.hasOwn(methods, route)) return fail(404, "Endpoint not found.");
  if (!methods[route].includes(req.method)) return fail(405, "Method not allowed.");

  const origin = req.headers.origin;
  if ((origin && origin !== "https://" + req.headers.host) || req.headers["sec-fetch-site"] === "cross-site") {
    return fail(403, "Origin is not allowed.");
  }
  const renderUrl = process.env.RENDER_API_URL;
  const proxySecret = process.env.CAMPUSDESK_PROXY_SECRET;
  if (!renderUrl || !proxySecret) return fail(503, "The student database is being configured.");

  try {
    const base = new URL(renderUrl);
    if (base.protocol !== "https:" || base.username || base.password) throw new Error("Invalid API base URL.");
    const upstreamUrl = new URL("/api/" + route, base);
    if (route === "students" && req.method === "DELETE") {
      for (const key of ["id", "revision"]) upstreamUrl.searchParams.set(key, incoming.searchParams.get(key) ?? "");
    }

    const headers = new Headers({ "x-campusdesk-proxy": proxySecret });
    if (req.headers.cookie) headers.set("cookie", req.headers.cookie);
    const clientIp = req.headers["x-vercel-forwarded-for"]?.split(",")[0]?.trim();
    if (isIP(clientIp ?? "")) headers.set("x-campusdesk-client", clientIp);
    const hasBody = ["POST", "PATCH"].includes(req.method);
    if (hasBody) {
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") return fail(415, "Send application/json.");
      headers.set("content-type", "application/json");
    }
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: hasBody ? (typeof req.body === "string" ? req.body : JSON.stringify(req.body)) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(50000),
    });
    for (const key of ["set-cookie", "retry-after"]) {
      const value = upstream.headers.get(key);
      if (value) res.setHeader(key, value);
    }
    if (upstream.status === 204) return res.status(204).end();
    if (upstream.status === 413 && !upstream.headers.get("content-type")?.includes("application/json")) {
      return fail(413, "The request is too large.");
    }
    if (!upstream.headers.get("content-type")?.includes("application/json")) {
      return fail(503, "The student server is unavailable. Try again shortly.");
    }
    return res.status(upstream.status).json(await upstream.json());
  } catch (error) {
    console.error("Render request failed", error.name);
    return fail(503, "The student server is unavailable. Try again shortly.");
  }
}
