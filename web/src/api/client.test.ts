import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, getIssue, getJson, postJson } from "./client";

function respond(status: number, body: string, contentType = "application/json") {
  return vi.fn(async () => new Response(body, { status, headers: { "Content-Type": contentType } }));
}

function headersOf(call: unknown[]): Headers {
  return new Headers((call[1] as RequestInit).headers);
}

afterEach(() => vi.unstubAllGlobals());

describe("client", () => {
  test("sends X-Iss on get and post", async () => {
    const fetchMock = respond(200, "{}");
    vi.stubGlobal("fetch", fetchMock);
    await getJson("/api/state");
    await postJson("/api/todo/add", { address: "me:api#1" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [get, post] = fetchMock.mock.calls as unknown[][];
    expect(headersOf(get).get("X-Iss")).toBe("1");
    expect(headersOf(get).get("Accept")).toBe("application/json");
    expect(headersOf(post).get("X-Iss")).toBe("1");
    expect(headersOf(post).get("Content-Type")).toBe("application/json");
    const init = post[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ address: "me:api#1" });
  });

  test("address goes in the query string", async () => {
    const fetchMock = respond(200, "{}");
    vi.stubGlobal("fetch", fetchMock);
    await getIssue("me:api#1");
    expect((fetchMock.mock.calls as unknown[][])[0][0]).toBe("/api/issue?address=me%3Aapi%231");
  });

  test("409 body becomes ApiError with issue and candidates", async () => {
    const body = { error: "issue changed", issue: { address: "me:api#1", title: "x" }, candidates: ["a", "b"] };
    vi.stubGlobal("fetch", respond(409, JSON.stringify(body)));
    const err = await postJson("/api/issue/edit", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const api = err as ApiError;
    expect(api.status).toBe(409);
    expect(api.message).toBe("issue changed");
    expect(api.body && "issue" in api.body && api.body.issue).toEqual(body.issue);
    expect(api.body && "candidates" in api.body && api.body.candidates).toEqual(["a", "b"]);
  });

  test("non-json 403 still an ApiError", async () => {
    vi.stubGlobal("fetch", respond(403, "Forbidden", "text/plain"));
    const err = await getJson("/api/state").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(403);
    expect((err as ApiError).body).toBeNull();
    expect((err as ApiError).message).toBe("HTTP 403");
  });

  test("network failure is status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const err = await getJson("/api/state").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(0);
    expect((err as ApiError).message).toBe("server not reachable");
  });
});
