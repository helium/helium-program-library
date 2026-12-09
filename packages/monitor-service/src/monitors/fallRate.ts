import * as anchor from "@anchor-lang/core";
import { HeliumSubDaos } from "@helium/idls/lib/types/helium_sub_daos";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { fallRateHeadroomGauge, vehntLastCalculatedGauge } from "../metrics";

const EPOCH_LENGTH = 24 * 60 * 60;
// SubDaoEpochInfoV0: discriminator (8) + epoch (8), then sub_dao.
const SUB_DAO_OFFSET = 16;

// Each epoch info at or after the last calculated epoch holds the fall rate that
// leaves the sub DAO when its closing positions expire, so the sub DAO fall rate
// must cover their sum.
export const fallRateHeadroom = (
  fallRate: BN,
  epochInfos: { epoch: BN; fallRatesFromClosingPositions: BN }[],
  lastCalculatedEpoch: number
): BN =>
  epochInfos
    .filter(({ epoch }) => epoch.toNumber() >= lastCalculatedEpoch)
    .reduce(
      (headroom, { fallRatesFromClosingPositions }) =>
        headroom.sub(fallRatesFromClosingPositions),
      fallRate
    );

export const monitorFallRateHeadroom = async (
  program: anchor.Program<HeliumSubDaos>,
  subDao: PublicKey
) => {
  const check = async () => {
    try {
      const { vehntFallRate, vehntLastCalculatedTs, dntMint } =
        await program.account.subDaoV0.fetch(subDao);
      const epochInfos = await program.account.subDaoEpochInfoV0.all([
        { memcmp: { offset: SUB_DAO_OFFSET, bytes: subDao.toBase58() } },
      ]);
      const headroom = fallRateHeadroom(
        vehntFallRate,
        epochInfos.map(({ account }) => account),
        Math.floor(vehntLastCalculatedTs.toNumber() / EPOCH_LENGTH)
      );
      const mint = dntMint.toBase58();
      fallRateHeadroomGauge.labels(mint).set(Number(headroom.toString()));
      vehntLastCalculatedGauge
        .labels(mint)
        .set(vehntLastCalculatedTs.toNumber());
    } catch (e) {
      console.error(
        `Fall rate headroom check failed for ${subDao.toBase58()}`,
        e
      );
    }
  };
  await check();
  // Each check reads every epoch info of the sub DAO, so keep it infrequent.
  setInterval(check, 10 * 60 * 1000);
};
