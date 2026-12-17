import { expect } from "chai";
import {
  Connection,
  Keypair,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import axios from "axios";
import bs58 from "bs58";
import {
  Chain,
  SigStatus,
  feePayerFunded,
  rpcChain,
  sendAndConfirm,
} from "../src/force-migrate/send";

const payer = Keypair.generate();
const blockhash = bs58.encode(Buffer.alloc(32, 3));

const signedTx = (lamports: number) => {
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: payer.publicKey,
      recentBlockhash: blockhash,
      instructions: [
        SystemProgram.transfer({
          fromPubkey: payer.publicKey,
          toPubkey: payer.publicKey,
          lamports,
        }),
      ],
    }).compileToV0Message()
  );
  tx.sign([payer]);
  return tx;
};

const sigOf = (tx: VersionedTransaction) => bs58.encode(tx.signatures[0]);

/** A chain that lands txs after `landAfter` polls, unless told otherwise. */
class FakeChain implements Chain {
  bundles: string[][] = [];
  sent: string[] = [];
  polls = 0;
  validPolls = Infinity;
  landAfter = 1;
  status: (sig: string) => SigStatus = () => ({
    err: null,
    confirmationStatus: "confirmed",
  });
  bundleError: string | null = null;
  balance = 10e9;

  async sendBundle(txs: string[]) {
    if (this.bundleError) throw new Error(this.bundleError);
    this.bundles.push(txs);
    return `bundle-${this.bundles.length}`;
  }
  async sendTransaction(tx: string) {
    this.sent.push(tx);
  }
  async signatureStatuses(sigs: string[]) {
    this.polls += 1;
    return sigs.map((s) =>
      this.polls > this.landAfter ? this.status(s) : null
    );
  }
  async blockhashValid() {
    return this.polls < this.validPolls;
  }
  async lamports() {
    return this.balance;
  }
  async tipAccounts(): Promise<string[]> {
    return [];
  }
}

const opts = {
  pollMs: 0,
  resendEvery: 2,
  maxPollErrors: 3,
  sleep: async () => {},
};

describe("sendAndConfirm", () => {
  it("sends a single tx through RPC and waits for confirmation", async () => {
    const chain = new FakeChain();
    const tx = signedTx(1);
    const r = await sendAndConfirm(chain, [tx], "rpc", opts);
    expect(r).to.deep.equal({ kind: "landed", signatures: [sigOf(tx)] });
    expect(chain.bundles).to.deep.equal([]);
    expect(chain.sent[0]).to.equal(
      Buffer.from(tx.serialize()).toString("base64")
    );
  });

  it("sends several txs as one Jito bundle in order", async () => {
    const chain = new FakeChain();
    const txs = [signedTx(1), signedTx(2), signedTx(3)];
    const r = await sendAndConfirm(chain, txs, "bundle", opts);
    expect(r).to.deep.equal({
      kind: "landed",
      signatures: txs.map(sigOf),
      bundleId: "bundle-1",
    });
    expect(chain.sent).to.deep.equal([]);
    expect(chain.bundles[0]).to.deep.equal(
      txs.map((t) => Buffer.from(t.serialize()).toString("base64"))
    );
  });

  it("resends while the blockhash is valid and nothing landed", async () => {
    const chain = new FakeChain();
    chain.landAfter = 5;
    await sendAndConfirm(chain, [signedTx(1), signedTx(2)], "bundle", opts);
    expect(chain.bundles.length).to.be.greaterThan(1);
  });

  it("reports an expired blockhash after one last status check", async () => {
    const chain = new FakeChain();
    chain.landAfter = Infinity;
    chain.validPolls = 3;
    const r = await sendAndConfirm(chain, [signedTx(1)], "rpc", opts);
    expect(r.kind).to.equal("expired");
  });

  it("reports the first tx that failed on chain", async () => {
    const chain = new FakeChain();
    const txs = [signedTx(1), signedTx(2)];
    const bad = sigOf(txs[1]);
    chain.status = (s) =>
      s === bad
        ? {
            err: { InstructionError: [0, "Custom"] },
            confirmationStatus: "confirmed",
          }
        : { err: null, confirmationStatus: "confirmed" };
    const r = await sendAndConfirm(chain, txs, "bundle", opts);
    expect(r).to.deep.equal({
      kind: "failed",
      signatures: txs.map(sigOf),
      index: 1,
      error: JSON.stringify({ InstructionError: [0, "Custom"] }),
      bundleId: "bundle-1",
    });
  });

  it("waits while a tx is only processed", async () => {
    const chain = new FakeChain();
    let calls = 0;
    chain.status = () =>
      ++calls < 3
        ? { err: null, confirmationStatus: "processed" }
        : { err: null, confirmationStatus: "finalized" };
    const r = await sendAndConfirm(chain, [signedTx(1)], "rpc", opts);
    expect(r.kind).to.equal("landed");
    expect(calls).to.equal(3);
  });

  it("reports a send the block engine refused", async () => {
    const chain = new FakeChain();
    chain.bundleError = "bundle rejected: x".repeat(50);
    const txs = [signedTx(1), signedTx(2)];
    const r = await sendAndConfirm(chain, txs, "bundle", opts);
    expect(r.kind).to.equal("send-error");
    expect(r.signatures).to.deep.equal(txs.map(sigOf));
    if (r.kind === "send-error") expect(r.message.length).to.be.at.most(200);
  });

  it("refuses txs with different blockhashes", async () => {
    const other = new VersionedTransaction(
      new TransactionMessage({
        payerKey: payer.publicKey,
        recentBlockhash: bs58.encode(Buffer.alloc(32, 4)),
        instructions: [],
      }).compileToV0Message()
    );
    const txs = [signedTx(1), other];
    const r = await sendAndConfirm(new FakeChain(), txs, "bundle", opts);
    expect(r).to.deep.equal({
      kind: "send-error",
      signatures: txs.map(sigOf),
      message: "transactions use different blockhashes",
    });
  });
});

describe("sendAndConfirm routing and errors", () => {
  it("refuses several txs routed through RPC", async () => {
    const chain = new FakeChain();
    const txs = [signedTx(1), signedTx(2)];
    const r = await sendAndConfirm(chain, txs, "rpc", opts);
    expect(r).to.deep.equal({
      kind: "send-error",
      signatures: txs.map(sigOf),
      message: "several transactions without a Jito tip",
    });
    expect(chain.sent).to.deep.equal([]);
  });

  it("refuses an empty response", async () => {
    const r = await sendAndConfirm(new FakeChain(), [], "bundle", opts);
    expect(r).to.deep.equal({
      kind: "send-error",
      signatures: [],
      message: "no transactions",
    });
  });

  it("keeps the signatures when status reads keep failing", async () => {
    const chain = new FakeChain();
    const tx = signedTx(1);
    chain.signatureStatuses = async () => {
      throw new Error("fetch failed https://rpc.example/?api-key=SECRET");
    };
    const r = await sendAndConfirm(chain, [tx], "rpc", opts);
    expect(r).to.deep.equal({
      kind: "unknown",
      signatures: [sigOf(tx)],
      error: "fetch failed https://rpc.example/?api-key=REDACTED",
    });
  });

  it("rides out one failed status read", async () => {
    const chain = new FakeChain();
    let calls = 0;
    const real = chain.signatureStatuses.bind(chain);
    chain.signatureStatuses = async (sigs) => {
      if (++calls === 1) throw new Error("blip");
      return real(sigs);
    };
    const r = await sendAndConfirm(chain, [signedTx(1)], "rpc", opts);
    expect(r.kind).to.equal("landed");
  });
});

describe("feePayerFunded", () => {
  it("compares the fee payer balance with the floor", async () => {
    const chain = new FakeChain();
    chain.balance = 5e8;
    expect(await feePayerFunded(chain, payer.publicKey, 5e8)).to.equal(true);
    expect(await feePayerFunded(chain, payer.publicKey, 5e8 + 1)).to.equal(
      false
    );
  });
});

describe("rpcChain.sendBundle", () => {
  it("returns the bundle id Jito answers with", async () => {
    const post = axios.post;
    axios.post = (async () => ({
      status: 200,
      data: { result: "bundle-id" },
    })) as typeof axios.post;
    try {
      const chain = rpcChain({} as Connection, "http://jito.invalid");
      expect(await chain.sendBundle(["tx"])).to.equal("bundle-id");
    } finally {
      axios.post = post;
    }
  });
});

describe("rpcChain.tipAccounts", () => {
  const withPost = async <T>(
    reply: (url: string, body: any) => unknown,
    run: () => Promise<T>
  ): Promise<T> => {
    const post = axios.post;
    axios.post = (async (url: string, body: any) =>
      reply(url, body)) as typeof axios.post;
    try {
      return await run();
    } finally {
      axios.post = post;
    }
  };
  const tipAccounts = () =>
    rpcChain({} as Connection, "http://jito.invalid").tipAccounts();

  it("asks the block engine for getTipAccounts and returns the list", async () => {
    const calls: { url: string; method: string }[] = [];
    const live = await withPost((url, body) => {
      calls.push({ url, method: body.method });
      return { status: 200, data: { result: ["tip-1", "tip-2"] } };
    }, tipAccounts);
    expect(live).to.deep.equal(["tip-1", "tip-2"]);
    expect(calls).to.deep.equal([
      { url: "http://jito.invalid/api/v1/bundles", method: "getTipAccounts" },
    ]);
  });

  it("throws when the answer is not a list of accounts", async () => {
    for (const reply of [
      { status: 200, data: { result: "tip-1" } },
      { status: 200, data: { result: ["tip-1", 2] } },
      { status: 200, data: { error: { message: "busy" } } },
      { status: 503, data: { result: ["tip-1"] } },
      { status: 502, data: "Bad Gateway" },
    ]) {
      const thrown = await withPost(
        () => reply,
        () =>
          tipAccounts().then(
            () => null,
            (e: Error) => e.message
          )
      );
      expect(thrown, JSON.stringify(reply)).to.match(/^Jito HTTP \d+: /);
    }
  });
});
