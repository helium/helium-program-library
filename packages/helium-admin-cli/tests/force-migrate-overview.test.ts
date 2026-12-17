import { Keypair } from "@solana/web3.js";
import axios from "axios";
import { expect } from "chai";
import { fetchAssets, OverviewContext } from "../src/force-migrate/overview";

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
