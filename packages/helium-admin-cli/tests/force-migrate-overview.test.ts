import { AccountInfo, Keypair } from "@solana/web3.js";
import axios from "axios";
import { expect } from "chai";
import {
  fetchAssets,
  fetchWalletOverview,
  OverviewContext,
} from "../src/force-migrate/overview";

describe("fetchAssets", () => {
  it("throws on a reply with no result.items", async () => {
    const post = axios.post;
    axios.post = (async () => ({ status: 200, data: {} })) as typeof axios.post;
    try {
      const ctx = {
        dasUrl: "http://das.invalid",
        hotspotCreator: Keypair.generate().publicKey,
      } as OverviewContext;
      let error: unknown;
      try {
        await fetchAssets(ctx, Keypair.generate().publicKey);
      } catch (e) {
        error = e;
      }
      expect((error as Error)?.message).to.equal("DAS: no result.items");
    } finally {
      axios.post = post;
    }
  });
});

describe("fetchWalletOverview", () => {
  /**
   * A wallet that holds nothing else: no tokens, no assets, no welcome
   * packs, no automation. Only getAccountInfo of the wallet varies.
   */
  const overview = async (account: AccountInfo<Buffer> | null) => {
    const post = axios.post;
    axios.post = (async () => ({
      status: 200,
      data: { result: { items: [] } },
    })) as typeof axios.post;
    try {
      const ctx = {
        connection: {
          getAccountInfo: async () => account,
          getParsedTokenAccountsByOwner: async () => ({ value: [] }),
          getMultipleAccountsInfo: async (keys: unknown[]) =>
            keys.map(() => null),
        },
        dasUrl: "http://das.invalid",
        hotspotCreator: Keypair.generate().publicKey,
        welcomePackProgram: {
          account: { userWelcomePacksV0: { fetchNullable: async () => null } },
        },
        cronProgram: {
          account: {
            cronJobNameMappingV0: { fetchNullable: async () => null },
          },
        },
      } as unknown as OverviewContext;
      return await fetchWalletOverview(ctx, Keypair.generate().publicKey);
    } finally {
      axios.post = post;
    }
  };

  it("marks the SOL as locked when the wallet account holds data", async () => {
    const result = await overview({
      owner: Keypair.generate().publicKey,
      lamports: 1_447_680,
      data: Buffer.alloc(80),
      executable: false,
    });
    expect(result.solLocked).to.equal(true);
    expect(result.lamports).to.equal(1_447_680);
  });

  it("reads a missing wallet account as 0 lamports, not locked", async () => {
    const result = await overview(null);
    expect(result.solLocked).to.equal(false);
    expect(result.lamports).to.equal(0);
  });
});
