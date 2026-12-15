import { expect } from "chai";
import { ensureDestination } from "../src/force-migrate/destination";
import { HeaderHttp } from "../src/force-migrate/express";
import { HttpResponse } from "../src/force-migrate/calibrate";

const creds = { appId: "app", appSecret: "secret" };

const wallet = (address: string, chain_type = "solana") => ({
  type: "wallet",
  chain_type,
  address,
  wallet_client_type: "privy",
});
const user = (id: string, ...wallets: object[]) => ({
  id,
  linked_accounts: [{ type: "email", address: "a@x.com" }, ...wallets],
});

type Route = (body: unknown) => HttpResponse;

class FakeHttp implements HeaderHttp {
  calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  private routes: [string, Route[]][];
  constructor(routes: [string, Route[]][]) {
    this.routes = routes;
  }
  async post(url: string, body: unknown, headers: Record<string, string>) {
    this.calls.push({ url, body, headers });
    const route = this.routes.find(([suffix]) => url.endsWith(suffix));
    if (!route) return { status: 404, data: {} };
    const next = route[1].length > 1 ? route[1].shift()! : route[1][0];
    return next(body);
  }
  urls() {
    return this.calls.map((c) => c.url.replace("https://api.privy.io/v1", ""));
  }
}

const ok = (data: unknown) => () => ({ status: 200, data });
const status = (s: number) => () => ({ status: s, data: { error: "a@x" } });

describe("ensureDestination", () => {
  it("uses the existing wallet and creates nothing", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [ok(user("u1", wallet("W1")))]],
    ]);
    expect(await ensureDestination(http, creds, " A@X.com ")).to.deep.equal({
      kind: "ok",
      wallet: "W1",
      created: null,
    });
    expect(http.urls()).to.deep.equal(["/users/email/address"]);
    expect(http.calls[0].body).to.deep.equal({ address: "a@x.com" });
    expect(http.calls[0].headers["privy-app-id"]).to.equal("app");
    expect(http.calls[0].headers.Authorization).to.equal(
      `Basic ${Buffer.from("app:secret").toString("base64")}`
    );
  });

  it("sends a user with more than one Solana wallet to the manual list", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [ok(user("u1", wallet("W1"), wallet("W2")))]],
    ]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "manual",
      reason: "multiple-solana-wallets",
    });
  });

  it("creates a user with a Solana wallet when Privy has none", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [status(404)]],
      ["/users", [ok(user("u2", wallet("W2")))]],
    ]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "ok",
      wallet: "W2",
      created: "user",
    });
    expect(http.calls[1].body).to.deep.equal({
      linked_accounts: [{ type: "email", address: "a@x.com" }],
      wallets: [{ chain_type: "solana" }],
    });
  });

  it("adds a Solana wallet to a user without one", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [ok(user("u3", wallet("0xE", "ethereum")))]],
      ["/users/u3/wallets", [ok(user("u3", wallet("W3")))]],
    ]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "ok",
      wallet: "W3",
      created: "wallet",
    });
    expect(http.calls[1].body).to.deep.equal({
      wallets: [{ chain_type: "solana" }],
    });
  });

  it("looks up again when the create loses a race", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [status(404), ok(user("u4", wallet("W4")))]],
      ["/users", [status(422)]],
    ]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "ok",
      wallet: "W4",
      created: null,
    });
    expect(http.urls()).to.deep.equal([
      "/users/email/address",
      "/users",
      "/users/email/address",
    ]);
  });

  it("stops the run on refused credentials", async () => {
    for (const s of [401, 403]) {
      const http = new FakeHttp([["/users/email/address", [status(s)]]]);
      expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
        kind: "auth",
        status: s,
      });
    }
  });

  it("stops the run on a rate limit", async () => {
    const http = new FakeHttp([["/users/email/address", [status(429)]]]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "rate-limited",
    });
  });

  it("reports other failures by step and status, without the body", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [status(404)]],
      ["/users", [status(500)]],
    ]);
    const r = await ensureDestination(http, creds, "a@x.com");
    expect(r).to.deep.equal({
      kind: "error",
      step: "create-user",
      status: 500,
    });
    expect(JSON.stringify(r)).not.to.include("@");
  });

  it("reports a create that returns no Solana wallet", async () => {
    const http = new FakeHttp([
      ["/users/email/address", [status(404)]],
      ["/users", [ok(user("u5"))]],
    ]);
    expect(await ensureDestination(http, creds, "a@x.com")).to.deep.equal({
      kind: "error",
      step: "create-user",
      status: 200,
    });
  });
});
