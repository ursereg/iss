import { afterEach, describe, expect, test, vi } from "vitest";
import * as client from "./client";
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

  test("stage 4 endpoints use their paths and methods", async () => {
    const fetchMock = respond(200, "{}");
    vi.stubGlobal("fetch", fetchMock);
    const table: [() => Promise<unknown>, string, string, unknown?][] = [
      [() => client.newIssue({ where: "w", line: "t", body: "" }), "POST", "/api/issue/new", { where: "w", line: "t", body: "" }],
      [() => client.deleteIssue({ address: "me:api#1" }), "POST", "/api/issue/delete", { address: "me:api#1" }],
      [
        () => client.bulkEdit({ addresses: ["a"], change: {} as never, todo_lines: [2], todo_revision: "t1" }),
        "POST", "/api/issues/bulk", { addresses: ["a"], change: {}, todo_lines: [2], todo_revision: "t1" },
      ],
      [() => client.getLog({ filter: "issue", address: "me:api#1" }), "GET", "/api/log?filter=issue&address=me%3Aapi%231"],
      [() => client.getLog({ filter: "all", before: "e9", limit: 100 }), "GET", "/api/log?filter=all&before=e9&limit=100"],
      [() => client.undo({ entry_id: "e1" }), "POST", "/api/undo", { entry_id: "e1" }],
      [() => client.getConflicts(), "GET", "/api/conflicts"],
      [
        () => client.resolveConflict({ address: "a", field: "title", take: "mine", revision: "r1" }),
        "POST", "/api/issue/resolve", { address: "a", field: "title", take: "mine", revision: "r1" },
      ],
      [() => client.search("a b"), "GET", "/api/search?q=a+b&limit=500"],
      [() => client.getLabels({}), "GET", "/api/labels"],
      [() => client.labelsCreateGroup({ remote: "work" }), "POST", "/api/labels/create-group", { remote: "work" }],
      [() => client.getConfigFiles(), "GET", "/api/config/files"],
      [
        () => client.startSync({ push: true, dry_run: true, all_closed: false, remotes: ["work"] }),
        "POST", "/api/sync", { push: true, dry_run: true, all_closed: false, remotes: ["work"] },
      ],
    ];
    for (const [call, method, path, body] of table) {
      fetchMock.mockClear();
      await call();
      const [u, init] = (fetchMock.mock.calls as unknown[][])[0] as [string, RequestInit];
      expect([u, init.method]).toEqual([path, method]);
      if (body !== undefined) expect(JSON.parse(init.body as string)).toEqual(body);
      else expect(init.body).toBeUndefined();
    }
  });

  test("labels repeats list params and sends X-Iss", async () => {
    const fetchMock = respond(200, "{}");
    vi.stubGlobal("fetch", fetchMock);
    await client.getLabels({ remote: ["work", "oss"] });
    await client.getLabels({ workspace: ["home"], remote: [] });
    const calls = fetchMock.mock.calls as unknown[][];
    expect(calls[0][0]).toBe("/api/labels?remote=work&remote=oss");
    expect(calls[1][0]).toBe("/api/labels?workspace=home");
    expect(headersOf(calls[0]).get("X-Iss")).toBe("1");
  });
});
