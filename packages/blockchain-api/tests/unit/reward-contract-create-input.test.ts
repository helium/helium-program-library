import { CreateRewardContractTransactionInputSchema } from "@helium/blockchain-api";
import { Keypair } from "@solana/web3.js";
import { expect } from "chai";
import { describe, it } from "mocha";

const wallet = () => Keypair.generate().publicKey.toBase58();
const hntAmount = { amount: "1", mint: wallet() };

const preset = () => ({
  type: "PRESET" as const,
  walletAddress: wallet(),
  receives: { type: "FIXED" as const, tokenAmount: hntAmount },
});
const claimable = {
  type: "CLAIMABLE" as const,
  giftedCurrency: hntAmount,
  receives: { type: "FIXED" as const, tokenAmount: hntAmount },
};

const parse = (input: { recipients?: unknown[]; rewardSchedule?: string }) =>
  CreateRewardContractTransactionInputSchema.safeParse({
    delegateWalletAddress: wallet(),
    recipients: [preset()],
    rewardSchedule: "30 9 * * *",
    ...input,
  });

/** A valid five-field schedule of exactly `length` characters. */
const scheduleOfLength = (length: number): string => {
  const tail = " * * * *";
  const minutes = "0,".repeat(length).slice(0, length - tail.length - 1) + "0";
  return minutes + tail;
};

describe("CreateRewardContractTransactionInputSchema rewardSchedule", () => {
  it("accepts a schedule of 64 characters", () => {
    const rewardSchedule = scheduleOfLength(64);

    expect(rewardSchedule).to.have.length(64);
    expect(parse({ rewardSchedule }).success).to.be.true;
  });

  it("rejects a schedule of 65 characters", () => {
    const rewardSchedule = scheduleOfLength(65);

    expect(rewardSchedule).to.have.length(65);
    expect(parse({ rewardSchedule }).success).to.be.false;
  });
});

describe("CreateRewardContractTransactionInputSchema recipients", () => {
  it("accepts a welcome pack of 5 recipients", () => {
    const recipients = [claimable, ...Array.from({ length: 4 }, preset)];

    expect(parse({ recipients }).success).to.be.true;
  });

  it("rejects a welcome pack of 6 recipients", () => {
    const recipients = [claimable, ...Array.from({ length: 5 }, preset)];

    expect(parse({ recipients }).success).to.be.false;
  });

  it("accepts 6 preset recipients", () => {
    const recipients = Array.from({ length: 6 }, preset);

    expect(parse({ recipients }).success).to.be.true;
  });
});
