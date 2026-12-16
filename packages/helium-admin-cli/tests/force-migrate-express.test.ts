import { expect } from "chai";
import crypto from "crypto";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import {
  ExpressClient,
  HeaderHttp,
  decodeSignature,
  vetTx,
} from "../src/force-migrate/express";
import { ExpressCredentials } from "../src/force-migrate/credentials";
import { HttpResponse } from "../src/force-migrate/calibrate";

const { privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});

const creds: ExpressCredentials = {
  serviceAccount: {
    projectId: "proj",
    clientEmail: "sa@proj.iam.gserviceaccount.com",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  },
  firebaseApiKey: "fb-key",
  magicApiKey: "magic-key",
  magicProviderId: "provider",
  referrer: "https://world.helium.com",
};

const feePayer = Keypair.generate();
const source = Keypair.generate();
const blockhash = bs58.encode(Buffer.alloc(32, 7));

const txWith = (payer: PublicKey, signers: PublicKey[]) => {
  const ixs = signers.map((s) =>
    SystemProgram.transfer({ fromPubkey: s, toPubkey: payer, lamports: 1 })
  );
  const message = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: ixs,
  }).compileToV0Message();
  return new VersionedTransaction(message);
};

/** A migrate tx as the endpoint returns it: fee payer signed, source not. */
const endpointTx = () => {
  const tx = txWith(feePayer.publicKey, [source.publicKey]);
  tx.sign([feePayer]);
  return tx;
};

const sourceSignature = (tx: VersionedTransaction) => {
  const copy = VersionedTransaction.deserialize(tx.serialize());
  copy.sign([source]);
  const i = copy.message.staticAccountKeys.findIndex((k) =>
    k.equals(source.publicKey)
  );
  return Buffer.from(copy.signatures[i]);
};

type Route = (body: unknown, headers: Record<string, string>) => HttpResponse;

class FakeHttp implements HeaderHttp {
  calls: { url: string; body: unknown; headers: Record<string, string> }[] = [];
  private routes: Record<string, Route>;
  constructor(routes: Record<string, Route>) {
    this.routes = routes;
  }
  async post(url: string, body: unknown, headers: Record<string, string>) {
    this.calls.push({ url, body, headers });
    const key = Object.keys(this.routes).find((k) => url.includes(k));
    if (!key) return { status: 404, data: {} };
    return this.routes[key](body, headers);
  }
  count(part: string) {
    return this.calls.filter((c) => c.url.includes(part)).length;
  }
}

const happyRoutes = (
  address: string,
  sign: Route = () => ({ status: 500, data: {} })
): Record<string, Route> => ({
  "oauth2.googleapis.com/token": () => ({
    status: 200,
    data: { access_token: "access", expires_in: 3600 },
  }),
  "accounts:lookup": () => ({
    status: 200,
    data: { users: [{ localId: "uid-1" }] },
  }),
  signInWithCustomToken: () => ({
    status: 200,
    data: { idToken: "id-token", expiresIn: "3600" },
  }),
  "/v2/wallet/sign/message": sign,
  "/v2/wallet": () => ({ status: 200, data: { public_address: address } }),
});

describe("decodeSignature", () => {
  const sig = Buffer.alloc(64, 9);

  it("reads hex, 0x hex, base64 and base58", () => {
    for (const s of [
      sig.toString("hex"),
      `0x${sig.toString("hex")}`,
      sig.toString("base64"),
      bs58.encode(sig),
    ])
      expect(
        decodeSignature(s).some((c) => Buffer.from(c).equals(sig))
      ).to.equal(true);
  });

  it("returns no 64-byte candidate for junk", () => {
    expect(decodeSignature("not a signature")).to.deep.equal([]);
  });
});

describe("vetTx", () => {
  it("passes a tx the fee payer signed that needs only the source", () => {
    expect(vetTx(endpointTx(), feePayer.publicKey, source.publicKey)).to.equal(
      null
    );
  });

  it("refuses a different fee payer", () => {
    const other = Keypair.generate();
    const tx = txWith(other.publicKey, [source.publicKey]);
    tx.sign([other]);
    expect(vetTx(tx, feePayer.publicKey, source.publicKey)).to.equal(
      "fee-payer"
    );
  });

  it("refuses a tx that needs a third signer", () => {
    const dest = Keypair.generate();
    const tx = txWith(feePayer.publicKey, [source.publicKey, dest.publicKey]);
    tx.sign([feePayer]);
    expect(vetTx(tx, feePayer.publicKey, source.publicKey)).to.equal("signers");
  });

  it("refuses a tx that does not need the source", () => {
    const tx = txWith(feePayer.publicKey, []);
    tx.sign([feePayer]);
    expect(vetTx(tx, feePayer.publicKey, source.publicKey)).to.equal("signers");
  });

  it("refuses a tx without a valid fee payer signature", () => {
    const tx = txWith(feePayer.publicKey, [source.publicKey]);
    expect(vetTx(tx, feePayer.publicKey, source.publicKey)).to.equal(
      "fee-payer-signature"
    );
  });

  it("refuses a tx that already carries a source signature", () => {
    const tx = endpointTx();
    tx.sign([source]);
    expect(vetTx(tx, feePayer.publicKey, source.publicKey)).to.equal(
      "source-signed"
    );
  });
});

describe("ExpressClient", () => {
  it("opens a session for the expected wallet with World's headers", async () => {
    const http = new FakeHttp(happyRoutes(source.publicKey.toBase58()));
    const client = new ExpressClient(creds, http);
    const s = await client.session("a@x", source.publicKey);
    expect(s.kind).to.equal("ok");
    const wallet = http.calls.find((c) => c.url.endsWith("/v2/wallet"))!;
    expect(wallet.headers.Authorization).to.equal("Bearer id-token");
    expect(wallet.headers["X-Magic-Chain"]).to.equal("SOL");
    expect(wallet.headers.Referer).to.equal(creds.referrer);
    expect(wallet.headers.Origin).to.equal(creds.referrer);
    const exch = http.calls.find((c) =>
      c.url.includes("signInWithCustomToken")
    )!;
    expect(exch.url).to.include("key=fb-key");
  });

  it("reuses the OAuth token across sessions until it expires", async () => {
    let now = 1_000_000;
    const http = new FakeHttp(happyRoutes(source.publicKey.toBase58()));
    const client = new ExpressClient(creds, http, () => now);
    await client.session("a@x", source.publicKey);
    await client.session("b@x", source.publicKey);
    expect(http.count("oauth2.googleapis.com")).to.equal(1);
    now += 3600_000;
    await client.session("c@x", source.publicKey);
    expect(http.count("oauth2.googleapis.com")).to.equal(2);
  });

  it("reports a wallet mismatch without signing anything", async () => {
    const http = new FakeHttp(
      happyRoutes(Keypair.generate().publicKey.toBase58())
    );
    const s = await new ExpressClient(creds, http).session(
      "a@x",
      source.publicKey
    );
    expect(s.kind).to.equal("wallet-mismatch");
    expect(http.count("sign/message")).to.equal(0);
  });

  it("reports a missing Firebase user", async () => {
    const routes = happyRoutes(source.publicKey.toBase58());
    routes["accounts:lookup"] = () => ({ status: 200, data: {} });
    const s = await new ExpressClient(creds, new FakeHttp(routes)).session(
      "a@x",
      source.publicKey
    );
    expect(s.kind).to.equal("no-user");
  });

  it("reports 401 and 403 on our own credentials as auth failures that stop the run", async () => {
    const steps = [
      ["oauth2.googleapis.com/token", "oauth"],
      ["accounts:lookup", "lookup"],
      ["signInWithCustomToken", "id-token"],
    ];
    for (const [route, step] of steps)
      for (const status of [401, 403]) {
        const routes = happyRoutes(source.publicKey.toBase58());
        routes[route] = () => ({ status, data: { error: "secret" } });
        const s = await new ExpressClient(creds, new FakeHttp(routes)).session(
          "a@x",
          source.publicKey
        );
        expect(s).to.deep.equal({ kind: "auth", step, status });
      }
  });

  it("reports 401 and 403 at the owner's wallet step as an error of that wallet", async () => {
    for (const status of [401, 403]) {
      const routes = happyRoutes(source.publicKey.toBase58());
      routes["/v2/wallet"] = () => ({ status, data: { error: "secret" } });
      const s = await new ExpressClient(creds, new FakeHttp(routes)).session(
        "a@x",
        source.publicKey
      );
      expect(s).to.deep.equal({ kind: "error", step: "wallet", status });
    }
  });

  it("stops the run at the fifth 401 or 403 in a row at the wallet step", async () => {
    let status = 401;
    const routes = happyRoutes(source.publicKey.toBase58());
    routes["/v2/wallet"] = () =>
      status === 200
        ? { status, data: { public_address: source.publicKey.toBase58() } }
        : { status, data: { error: "secret" } };
    const client = new ExpressClient(creds, new FakeHttp(routes));
    const session = () => client.session("a@x", source.publicKey);
    for (const s of [401, 403, 401, 403]) {
      status = s;
      expect(await session()).to.deep.equal({
        kind: "error",
        step: "wallet",
        status: s,
      });
    }
    // Any other result starts the count again.
    status = 200;
    expect((await session()).kind).to.equal("ok");
    status = 403;
    for (let i = 0; i < 4; i++)
      expect((await session()).kind).to.equal("error");
    expect(await session()).to.deep.equal({
      kind: "auth",
      step: "wallet",
      status: 403,
    });
  });

  it("keeps response bodies out of other failures", async () => {
    const routes = happyRoutes(source.publicKey.toBase58());
    routes.signInWithCustomToken = () => ({
      status: 500,
      data: { message: "a@x leaked" },
    });
    const s = await new ExpressClient(creds, new FakeHttp(routes)).session(
      "a@x",
      source.publicKey
    );
    expect(s).to.deep.equal({ kind: "error", step: "id-token", status: 500 });
    expect(JSON.stringify(s)).not.to.include("@");
  });

  it("signs a vetted tx with a signature that verifies", async () => {
    const tx = endpointTx();
    const sig = sourceSignature(tx);
    const http = new FakeHttp(
      happyRoutes(source.publicKey.toBase58(), (body) => {
        const msg = Buffer.from(
          (body as { message_base64: string }).message_base64,
          "base64"
        );
        expect(msg.equals(Buffer.from(tx.message.serialize()))).to.equal(true);
        return { status: 200, data: { signature: sig.toString("hex") } };
      })
    );
    const client = new ExpressClient(creds, http);
    const s = await client.session("a@x", source.publicKey);
    if (s.kind !== "ok") throw new Error(s.kind);
    expect(await client.signTx(s.session, tx)).to.equal(null);
    expect(() => tx.serialize()).not.to.throw();
    const i = tx.message.staticAccountKeys.findIndex((k) =>
      k.equals(source.publicKey)
    );
    expect(Buffer.from(tx.signatures[i]).equals(sig)).to.equal(true);
  });

  it("refuses a signature that does not verify", async () => {
    const tx = endpointTx();
    const http = new FakeHttp(
      happyRoutes(source.publicKey.toBase58(), () => ({
        status: 200,
        data: { signature: Buffer.alloc(64, 1).toString("base64") },
      }))
    );
    const client = new ExpressClient(creds, http);
    const s = await client.session("a@x", source.publicKey);
    if (s.kind !== "ok") throw new Error(s.kind);
    expect(await client.signTx(s.session, tx)).to.deep.equal({
      kind: "bad-signature",
    });
  });
});
