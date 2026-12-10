// createQuery must never suspend: the nearest <Suspense> is the router's root one, and a
// suspension there takes the whole app out of the page (scroll reset, clicks lost).
import { QueryClient, useQuery } from "@tanstack/solid-query";
import { createMemo, createRoot, createSignal, Suspense, type JSX } from "solid-js";
import { describe, expect, it } from "vitest";
import { createQuery } from "./queries";

const tick = () => new Promise((r) => setTimeout(r, 0));

type Shown = { out: () => unknown; dispose: () => void };

/** Renders `body` under a Suspense boundary whose fallback is "SUSPENDED". */
function underSuspense(body: () => JSX.Element): Shown {
  return createRoot((dispose) => {
    const s = Suspense({
      fallback: "SUSPENDED",
      get children() {
        return body();
      },
    });
    const out = createMemo(() => {
      const v = s as unknown;
      return typeof v === "function" ? (v as () => unknown)() : v;
    });
    return { out, dispose };
  });
}

function client() {
  return new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
}

describe("createQuery", () => {
  it("solid-query's useQuery suspends on mount even with cached data (the bug this avoids)", async () => {
    const qc = client();
    qc.setQueryData(["x"], "cached");
    const r = underSuspense(() => {
      const q = useQuery(() => ({ queryKey: ["x"], queryFn: async () => "fetched" }), () => qc);
      return createMemo(() => String(q.data)) as unknown as JSX.Element;
    });
    expect(r.out()).toBe("SUSPENDED");
    r.dispose();
  });

  it("reads cached data on mount without suspending", () => {
    const qc = client();
    qc.setQueryData(["x"], "cached");
    const r = underSuspense(() => {
      const q = createQuery<string>(() => ({ queryKey: ["x"], queryFn: async () => "fetched" }), qc);
      return createMemo(() => String(q.data)) as unknown as JSX.Element;
    });
    expect(r.out()).toBe("cached");
    r.dispose();
  });

  it("follows a key change to an uncached key without suspending, then shows the data", async () => {
    const qc = client();
    qc.setQueryData(["k", "a"], "A");
    let resolveB!: (v: string) => void;
    const [key, setKey] = createSignal("a");
    const r = underSuspense(() => {
      const q = createQuery<string>(
        () => {
          const k = key();
          return {
            queryKey: ["k", k],
            queryFn: () => (k === "b" ? new Promise<string>((res) => (resolveB = res)) : Promise.resolve(k.toUpperCase())),
          };
        },
        qc,
      );
      return createMemo(() => `${q.data ?? "none"}${q.isLoading ? " loading" : ""}`) as unknown as JSX.Element;
    });
    expect(r.out()).toBe("A");
    setKey("b");
    await tick();
    expect(r.out()).toBe("none loading");
    resolveB("B");
    await tick();
    await tick();
    expect(r.out()).toBe("B");
    r.dispose();
  });

  it("disabled queries don't fetch", async () => {
    const qc = client();
    let calls = 0;
    const r = underSuspense(() => {
      const q = createQuery<string>(
        () => ({
          queryKey: ["off"],
          queryFn: async () => {
            calls++;
            return "x";
          },
          enabled: false,
        }),
        qc,
      );
      return createMemo(() => String(q.data)) as unknown as JSX.Element;
    });
    await tick();
    expect(r.out()).toBe("undefined");
    expect(calls).toBe(0);
    r.dispose();
  });
});
