import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { parseMagicWalletCsv } from "../src/force-migrate/input";
import { isInsideGitWorkTree } from "../src/force-migrate/out-dir";

describe("parseMagicWalletCsv", () => {
  const a = Keypair.generate().publicKey.toBase58();
  const b = Keypair.generate().publicKey.toBase58();
  const csv = (...lines: string[]) =>
    ["email,name,magic_wallet_addresses,tier", ...lines].join("\n");

  it("gives one row per Magic wallet and keeps the other columns", () => {
    const { rows, rejected } = parseMagicWalletCsv(
      csv(`One@Example.com,"Doe, Jane",${a};${b},1`)
    );

    expect(rejected).to.deep.equal([]);
    expect(rows.map((r) => r.magicWallet.toBase58())).to.deep.equal([a, b]);
    expect(rows[0].email).to.equal("one@example.com");
    expect(rows[0].columns).to.deep.equal({ name: "Doe, Jane", tier: "1" });
  });

  it("rejects a row with no Magic wallet address", () => {
    const { rows, rejected } = parseMagicWalletCsv(csv("x@example.com,X,,5"));

    expect(rows).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      { line: 2, reason: "no Magic wallet address" },
    ]);
  });

  it("rejects an address that is not a public key and keeps the valid one", () => {
    const { rows, rejected } = parseMagicWalletCsv(
      csv(`x@example.com,X,${a};notakey,1`)
    );

    expect(rows.map((r) => r.magicWallet.toBase58())).to.deep.equal([a]);
    expect(rejected).to.deep.equal([
      { line: 2, reason: "not a public key: notakey" },
    ]);
  });

  it("rejects every row of a Magic wallet listed under several emails", () => {
    const { rows, rejected } = parseMagicWalletCsv(
      csv(
        `x@example.com,X,${a},1`,
        `y@example.com,Y,${a},1`,
        `y@example.com,Y,${b},1`
      )
    );

    expect(rows.map((r) => r.magicWallet.toBase58())).to.deep.equal([b]);
    expect(rejected).to.deep.equal([
      { line: 2, reason: `Magic wallet ${a} is listed under several emails` },
      { line: 3, reason: `Magic wallet ${a} is listed under several emails` },
    ]);
  });

  it("keeps one row when the same email lists a Magic wallet twice", () => {
    const { rows } = parseMagicWalletCsv(
      csv(`x@example.com,X,${a},1`, `x@example.com,X,${a},1`)
    );

    expect(rows).to.have.length(1);
  });

  it("reports the file line when a blank line comes first", () => {
    const { rejected } = parseMagicWalletCsv(
      csv("", "x@example.com,X,notakey,1")
    );

    expect(rejected).to.deep.equal([
      { line: 3, reason: "not a public key: notakey" },
    ]);
  });

  it("rejects a row with no email", () => {
    const { rows, rejected } = parseMagicWalletCsv(csv(`,X,${a},1`));

    expect(rows).to.deep.equal([]);
    expect(rejected).to.deep.equal([{ line: 2, reason: "no email" }]);
  });

  it("rejects a row with too few or too many columns and keeps the rest", () => {
    const { rows, rejected } = parseMagicWalletCsv(
      csv(
        `x@example.com,X,${a}`,
        `y@example.com,Y,${a},1,extra`,
        `z@example.com,Z,${b},1`
      )
    );

    expect(rows.map((r) => r.magicWallet.toBase58())).to.deep.equal([b]);
    expect(rejected).to.deep.equal([
      { line: 2, reason: "column-count" },
      { line: 3, reason: "column-count" },
    ]);
  });

  it("refuses a file without the required columns", () => {
    expect(() => parseMagicWalletCsv("email,tier\nx@example.com,1")).to.throw(
      "magic_wallet_addresses"
    );
  });
});

describe("isInsideGitWorkTree", () => {
  it("is true inside this repository", () => {
    expect(isInsideGitWorkTree(__dirname)).to.equal(true);
  });

  it("is false for a fresh temporary directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "force-migrate-"));

    expect(isInsideGitWorkTree(dir)).to.equal(false);
  });

  it("is true for a directory inside another git repository", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "force-migrate-"));
    execFileSync("git", ["init", "-q", dir]);
    const nested = path.join(dir, "out");
    fs.mkdirSync(nested);

    expect(isInsideGitWorkTree(nested)).to.equal(true);
  });

  it("is true for a path inside this repository that does not exist yet", () => {
    expect(
      isInsideGitWorkTree(path.join(__dirname, "no-such", "dir"))
    ).to.equal(true);
  });

  it("is false for a path under a temporary directory that does not exist yet", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "force-migrate-"));

    expect(isInsideGitWorkTree(path.join(dir, "a", "b"))).to.equal(false);
  });

  it("is true when git cannot check the path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "force-migrate-"));
    const file = path.join(dir, "file");
    fs.writeFileSync(file, "");

    expect(isInsideGitWorkTree(path.join(file, "out"))).to.equal(true);
  });
});
