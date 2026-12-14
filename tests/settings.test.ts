import { describe, expect, it } from "vitest";
import { accountActionLabel, accountHint, readUrlDraft, refetchIntervalFor } from "../client/account-view";
import { isLoopback, parsePlaneUrl } from "../shared/settings";

describe("parsePlaneUrl", () => {
  it("keeps the origin of an https address and lower-cases the host", () => {
    expect(parsePlaneUrl("https://Plane.Example.com")).toEqual({ ok: true, origin: "https://plane.example.com" });
    expect(parsePlaneUrl("  https://plane.example.com:8443/ ")).toEqual({ ok: true, origin: "https://plane.example.com:8443" });
  });

  it("allows http only for a loopback host", () => {
    expect(parsePlaneUrl("http://localhost:8000")).toEqual({ ok: true, origin: "http://localhost:8000" });
    expect(parsePlaneUrl("http://127.0.0.1:3000")).toEqual({ ok: true, origin: "http://127.0.0.1:3000" });
    expect(parsePlaneUrl("http://[::1]:8000")).toEqual({ ok: true, origin: "http://[::1]:8000" });
    expect(parsePlaneUrl("http://plane.example.com")).toEqual({ ok: false });
  });

  it("refuses paths, queries, fragments, user info and other schemes", () => {
    for (const value of [
      "https://plane.example.com/app",
      "https://plane.example.com/?a=1",
      "https://plane.example.com/#x",
      "https://user:pw@plane.example.com",
      "javascript:alert(1)",
      "ftp://plane.example.com",
      "plane.example.com",
      "",
    ]) {
      expect(parsePlaneUrl(value)).toEqual({ ok: false });
    }
  });

  it("knows the loopback hosts", () => {
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("[::1]")).toBe(true);
    expect(isLoopback("example.com")).toBe(false);
  });
});

describe("account view", () => {
  it("shows the signed-out, waiting and signed-in rows of the mockup", () => {
    expect(accountHint({ state: "signed_out" })).toBe(
      "Sign in with VTC in your browser. Plane then gives this plugin a personal token.",
    );
    expect(accountActionLabel({ state: "signed_out" })).toBe("Sign in with VTC");
    const waiting = { state: "waiting" as const, userCode: "ABCD-EFGH" };
    expect(accountHint(waiting)).toBe(
      "Waiting for sign-in in the browser…\nABCD-EFGH\nCheck that the Plane page shows the same code",
    );
    expect(accountActionLabel(waiting)).toBe("Cancel");
    const signedIn = { state: "signed_in" as const, userName: "Kevin Le", workspaceNames: ["VTC Studio"] };
    expect(accountHint(signedIn)).toBe("Signed in as Kevin Le · workspace VTC Studio");
    expect(accountActionLabel(signedIn)).toBe("Sign out");
  });

  it("joins several workspaces and leaves the workspace part out when none is known", () => {
    expect(accountHint({ state: "signed_in", userName: "Kevin", workspaceNames: ["A", "B"] })).toBe(
      "Signed in as Kevin · workspace A, B",
    );
    expect(accountHint({ state: "signed_in", userName: "Kevin" })).toBe("Signed in as Kevin");
  });

  it("classifies the typed address and polls while waiting or signed in", () => {
    expect(readUrlDraft("  ")).toEqual({ kind: "empty" });
    expect(readUrlDraft("https://plane.example.com/")).toEqual({ kind: "valid", origin: "https://plane.example.com" });
    expect(readUrlDraft("plane")).toEqual({ kind: "invalid" });
    expect(refetchIntervalFor({ state: "waiting" })).toBe(2_000);
    expect(refetchIntervalFor({ state: "signed_in" })).toBe(30_000);
    expect(refetchIntervalFor({ state: "signed_out" })).toBe(false);
    expect(refetchIntervalFor(undefined)).toBe(false);
  });
});
