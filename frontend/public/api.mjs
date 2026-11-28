const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

export async function request(route, { method = "GET", payload, params = {} } = {}) {
  const search = new URLSearchParams(params);
  if (!local) search.set("route", route);
  const path = local ? "/api/" + route : "/api/bridge";
  let response;
  try {
    response = await fetch(path + (search.size ? "?" + search : ""), {
      method,
      body: payload === undefined ? undefined : JSON.stringify(payload),
      headers: payload === undefined ? undefined : { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new Error("The student server could not be reached. Try again shortly.");
  }
  if (response.status === 204) return;
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error ?? "The student server could not be reached. Try again shortly.");
    error.status = response.status;
    throw error;
  }
  return data;
}
