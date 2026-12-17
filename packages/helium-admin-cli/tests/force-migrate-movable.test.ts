import { HNT_MINT } from "@helium/spl-utils";
import { expect } from "chai";
import { Classification } from "../src/force-migrate/classify";
import { mintsToMove } from "../src/force-migrate/movable";
import { lamports } from "../src/force-migrate/overview";

const classification = (
  status: Classification["status"] = "happy-path"
): Classification => ({
  status,
  usd: { sol: 0, happyPath: 0, other: 0, total: 0 },
  hotspots: 0,
  positions: 0,
  welcomePacks: 0,
  heliumNfts: 0,
  spamNfts: 0,
  destinationsSelf: 0,
  destinationsOther: 0,
  walletCron: false,
  claimPayerStranded: lamports(0),
  claimPayerOrphaned: lamports(0),
  delegationBots: 0,
  signals: [],
  unpricedMints: [],
});

describe("mintsToMove", () => {
  it("lists happy-path mints and valued tokens only", () => {
    const mints = mintsToMove(classification());
    expect(mints.has(HNT_MINT.toBase58())).to.equal(true);
    expect(mints.has("goosB1rE3VAPERQXC5AChjCsQrmYyga42M799xPMPT4")).to.equal(
      false
    );
  });
});
