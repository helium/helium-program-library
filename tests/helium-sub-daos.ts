import { EPOCH_LENGTH } from "@helium/helium-sub-daos-sdk";
import {
  HNT_PYTH_PRICE_FEED,
  createAtaAndTransfer,
  createMintInstructions,
  roundToDecimals,
  toBN,
  toNumber,
} from "@helium/spl-utils";
import { getMint } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey } from "@solana/web3.js";
import { BN } from "bn.js";
import { expect } from "chai";
import { notEmittedKey, notEmittedCounterKey } from "@helium/no-emit-sdk";
import {
  currentEpoch,
  delegatedPositionKey,
  subDaoEpochInfoKey,
} from "../packages/helium-sub-daos-sdk/src";
import { initTestDao, initTestSubdao } from "./utils/daos";
import { burnDataCredits } from "./utils/data-credits";
import {
  EPOCH_REWARDS,
  EPOCH_REWARDS_PLUS_NET_EMISSIONS,
  NOT_EMITTED_AMOUNT,
  SubDaoTestContext,
  describeVehntCases,
  me,
  provider,
  useDaoAndSubDaoWorld,
  useSubDaoPrograms,
} from "./utils/helium-sub-daos";
import { createPosition } from "./utils/vsr";
import { getUnixTimestamp } from "./utils/solana";

describe("helium-sub-daos", () => {
  const ctx: SubDaoTestContext = useSubDaoPrograms();

  it("initializes a dao", async () => {
    const { dao, mint } = await initTestDao(
      ctx.program,
      provider,
      EPOCH_REWARDS,
      provider.wallet.publicKey,
    );
    const account = await ctx.program.account.daoV0.fetch(dao!);
    expect(account.authority.toBase58()).eq(me.toBase58());
    expect(account.hntMint.toBase58()).eq(mint.toBase58());
  });

  it("initializes a subdao", async () => {
    const { dao } = await initTestDao(
      ctx.program,
      provider,
      EPOCH_REWARDS,
      provider.wallet.publicKey,
    );
    const { subDao, treasury, mint, treasuryCircuitBreaker } =
      await initTestSubdao({
        hsdProgram: ctx.program,
        provider,
        authority: provider.wallet.publicKey,
        dao,
      });

    const account = await ctx.program.account.subDaoV0.fetch(subDao!);
    const breaker =
      await ctx.cbProgram.account.accountWindowedCircuitBreakerV0.fetch(
        treasuryCircuitBreaker,
      );

    // @ts-ignore
    expect(Boolean(breaker.config.thresholdType.percent)).to.be.true;

    expect(account.authority.toBase58()).eq(me.toBase58());
    expect(account.treasury.toBase58()).eq(treasury.toBase58());
    expect(account.dntMint.toBase58()).eq(mint.toBase58());
  });

  describe("with dao and subdao", () => {
    useDaoAndSubDaoWorld(ctx);

    it("updates the dao", async () => {
      const newAuth = Keypair.generate().publicKey;
      await ctx.program.methods
        .updateDaoV0({
          authority: newAuth,
          emissionSchedule: null,
          hstEmissionSchedule: null,
          hstPool: null,
          netEmissionsCap: null,
          proposalNamespace: null,
          delegatorRewardsPercent: null,
          rewardsEscrow: null,
        })
        .accountsPartial({
          dao: ctx.dao,
        })
        .rpc({ skipPreflight: true });

      const daoAcc = await ctx.program.account.daoV0.fetch(ctx.dao);
      expect(daoAcc.authority.toString()).to.eq(newAuth.toString());
    });

    it("updates the subdao", async () => {
      const newAuth = Keypair.generate().publicKey;
      await ctx.program.methods
        .updateSubDaoV0({
          authority: newAuth,
          dcBurnAuthority: null,
          emissionSchedule: null,
          onboardingDcFee: null,
          onboardingDataOnlyDcFee: null,
          registrar: null,
          activeDeviceAuthority: null,
        })
        .accountsPartial({
          subDao: ctx.subDao,
        })
        .rpc({ skipPreflight: true });

      const subDaoAcc = await ctx.program.account.subDaoV0.fetch(ctx.subDao);
      expect(subDaoAcc.authority.toString()).to.eq(newAuth.toString());
    });

    it("allows tracking dc spend", async () => {
      const { subDaoEpochInfo } = await ctx.burnDc(10);

      const epochInfo =
        await ctx.program.account.subDaoEpochInfoV0.fetch(subDaoEpochInfo);

      expect(epochInfo.dcBurned.toNumber()).eq(toBN(10, 0).toNumber());
    });

    it("accounts for not emitted HNT when calculating utility scores", async () => {
      const mint = Keypair.generate();
      await ctx.hemProgram.methods
        .issueNotEmittedEntityV0()
        .preInstructions(
          await createMintInstructions(provider, 0, me, me, mint),
        )
        .accountsPartial({
          dao: ctx.dao,
          mint: mint.publicKey,
        })
        .signers([mint])
        .rpc({ skipPreflight: true });

      const notEmittedAmount = new BN(NOT_EMITTED_AMOUNT);
      const [noEmitWallet] = notEmittedKey();
      const [noEmitCounterKey] = notEmittedCounterKey(ctx.hntMint);

      async function emitAndVerifyEpoch() {
        await createAtaAndTransfer(
          provider,
          ctx.hntMint,
          notEmittedAmount,
          me,
          noEmitWallet,
        );

        await ctx.noEmitProgram.methods
          .noEmitV0()
          .accounts({ mint: ctx.hntMint })
          .rpc({ skipPreflight: true });

        const { subDaoEpochInfo } = await ctx.burnDc(10);
        const epoch = (
          await ctx.program.account.subDaoEpochInfoV0.fetch(subDaoEpochInfo)
        ).epoch;

        const method = ctx.program.methods
          .calculateUtilityScoreV0({ epoch })
          .accountsPartial({
            subDao: ctx.subDao,
            dao: ctx.dao,
            hntPriceOracle: null,
          });

        const { daoEpochInfo } = await method.pubkeys();
        await method.rpc({ skipPreflight: true });

        const noEmitCounter =
          await ctx.noEmitProgram.account.notEmittedCounterV0.fetch(
            noEmitCounterKey,
          );
        const daoEpochInfoAcc = await ctx.program.account.daoEpochInfoV0.fetch(
          daoEpochInfo!,
        );

        return { noEmitCounter, daoEpochInfoAcc };
      }

      const firstEpoch = await emitAndVerifyEpoch();
      expect(firstEpoch.daoEpochInfoAcc.cumulativeNotEmitted.toString()).to.eq(
        firstEpoch.noEmitCounter.amountNotEmitted.toString(),
      );
      expect(firstEpoch.daoEpochInfoAcc.notEmitted.toString()).to.eq(
        notEmittedAmount.toString(),
      );

      let expectedRewards = EPOCH_REWARDS_PLUS_NET_EMISSIONS;
      expect(firstEpoch.daoEpochInfoAcc.totalRewards.toString()).to.eq(
        expectedRewards.toString(),
      );

      const supply = (await getMint(provider.connection, ctx.hntMint)).supply;
      expect(firstEpoch.daoEpochInfoAcc.currentHntSupply.toString()).to.eq(
        new BN(supply.toString()).add(new BN(expectedRewards)).toString(),
      );
    });

    it("issues rewards for an epoch with no delegated veHNT", async () => {
      const { subDao: otherSubDao } = await initTestSubdao({
        hsdProgram: ctx.program,
        provider,
        authority: me,
        dao: ctx.dao,
      });
      const subDaos = [ctx.subDao, otherSubDao];
      const epoch = currentEpoch(
        new BN(Number(await getUnixTimestamp(provider))),
      );

      for (const subDao of subDaos) {
        await ctx.program.methods
          .calculateUtilityScoreV0({ epoch })
          .preInstructions([
            ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ])
          .accountsPartial({ subDao, dao: ctx.dao, hntPriceOracle: null })
          .rpc({ skipPreflight: true });
      }

      for (const subDao of subDaos) {
        const method = ctx.program.methods
          .issueRewardsV0({ epoch })
          .accountsPartial({
            subDao,
            supplementVault: null,
            councilVault: null,
          });
        const { subDaoEpochInfo, prevSubDaoEpochInfo } = await method.pubkeys();
        await method.rpc({ skipPreflight: true });

        const { previousPercentage } =
          await ctx.program.account.subDaoEpochInfoV0.fetch(subDaoEpochInfo!);
        const prev = await ctx.program.account.subDaoEpochInfoV0.fetch(
          prevSubDaoEpochInfo!,
        );
        // Each of the two sub-DAOs starts with half of u32::MAX.
        expect(prev.previousPercentage).to.eq(2147483647);
        expect(previousPercentage).to.eq(prev.previousPercentage);
      }
    });

    it("claims an epoch with no delegation rewards, then changes the delegation", async () => {
      const { position } = await createPosition(
        ctx.vsrProgram,
        provider,
        ctx.registrar,
        ctx.hntMint,
        { lockupPeriods: 183, lockupAmount: 100 },
        ctx.positionAuthorityKp,
      );
      await ctx.program.methods
        .delegateV0()
        .accountsPartial({
          position,
          subDao: ctx.subDao,
          positionAuthority: ctx.positionAuthorityKp.publicKey,
        })
        .signers([ctx.positionAuthorityKp])
        .rpc({ skipPreflight: true });
      await ctx.program.methods
        .updateDaoV0({
          authority: null,
          emissionSchedule: null,
          hstEmissionSchedule: null,
          hstPool: null,
          netEmissionsCap: null,
          proposalNamespace: null,
          delegatorRewardsPercent: new BN(0),
          rewardsEscrow: null,
        })
        .accountsPartial({ dao: ctx.dao })
        .rpc({ skipPreflight: true });

      // The epoch after the delegation is scored and issued with no delegation rewards.
      const epoch = currentEpoch(
        new BN(Number(await getUnixTimestamp(provider))),
      ).add(new BN(1));
      await ctx.vsrProgram.methods
        .setTimeOffsetV0(new BN(EPOCH_LENGTH))
        .accountsPartial({ registrar: ctx.registrar })
        .rpc({ skipPreflight: true });
      await ctx.program.methods
        .calculateUtilityScoreV0({ epoch })
        .preInstructions([
          ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
        ])
        .accountsPartial({
          subDao: ctx.subDao,
          dao: ctx.dao,
          hntPriceOracle: null,
        })
        .rpc({ skipPreflight: true });
      await ctx.program.methods
        .issueRewardsV0({ epoch })
        .accountsPartial({
          subDao: ctx.subDao,
          supplementVault: null,
          councilVault: null,
        })
        .rpc({ skipPreflight: true });

      // Once that epoch is over, the position must claim it to change its delegation.
      await ctx.vsrProgram.methods
        .setTimeOffsetV0(new BN(EPOCH_LENGTH * 2))
        .accountsPartial({ registrar: ctx.registrar })
        .rpc({ skipPreflight: true });
      const { subDao: newSubDao } = await initTestSubdao({
        hsdProgram: ctx.program,
        provider,
        authority: me,
        dao: ctx.dao,
        epochRewards: 100,
        numTokens: new BN(0),
      });
      const changeDelegation = () =>
        ctx.program.methods
          .changeDelegationV0()
          .accountsPartial({
            position,
            oldSubDao: ctx.subDao,
            subDao: newSubDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc();
      await expect(changeDelegation()).to.eventually.be.rejectedWith(
        "Error Code: ClaimBeforeChangeDelegation",
      );

      const claim = ctx.program.methods
        .claimRewardsV1({ epoch })
        .accountsPartial({
          position,
          subDao: ctx.subDao,
          payer: ctx.positionAuthorityKp.publicKey,
          positionAuthority: ctx.positionAuthorityKp.publicKey,
        })
        .signers([ctx.positionAuthorityKp]);
      const { daoEpochInfo, delegatorAta, delegatedPosition } =
        await claim.pubkeys();
      const daoEpochInfoAcc = await ctx.program.account.daoEpochInfoV0.fetch(
        daoEpochInfo!,
      );
      expect(daoEpochInfoAcc.delegationRewardsIssued.toNumber()).to.eq(0);
      expect(daoEpochInfoAcc.doneIssuingRewards).to.be.true;
      const { value: before } =
        await provider.connection.getTokenAccountBalance(delegatorAta!);
      await claim.rpc({ skipPreflight: true });

      const { value: after } = await provider.connection.getTokenAccountBalance(
        delegatorAta!,
      );
      expect(after.amount).to.eq(before.amount);
      const delegatedPositionAcc =
        await ctx.program.account.delegatedPositionV0.fetch(delegatedPosition!);
      expect(delegatedPositionAcc.lastClaimedEpoch.toString()).to.eq(
        epoch.toString(),
      );

      await changeDelegation();
      expect(
        (
          await ctx.program.account.delegatedPositionV0.fetch(
            delegatedPosition!,
          )
        ).subDao.toBase58(),
      ).to.eq(newSubDao.toBase58());
    });

    describe("backstop ceiling", () => {
      it("computes the deployer cap when an oracle is supplied", async () => {
        await ctx.vsrProgram.methods
          .setTimeOffsetV0(new BN(1 * 60 * 60 * 24))
          .accountsPartial({ registrar: ctx.registrar })
          .rpc({ skipPreflight: true });

        // Carrier-paid DC burn for the epoch; drives the 3x earnings-cap ceiling.
        const { subDaoEpochInfo } = await ctx.burnDc(50000);
        const epoch = (
          await ctx.program.account.subDaoEpochInfoV0.fetch(subDaoEpochInfo)
        ).epoch;

        const method = ctx.program.methods
          .calculateUtilityScoreV0({ epoch })
          .preInstructions([
            ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ])
          .accountsPartial({
            subDao: ctx.subDao,
            dao: ctx.dao,
            // HNT/USD Pyth push account, cloned from mainnet by the test validator.
            hntPriceOracle: HNT_PYTH_PRICE_FEED,
          });
        const { daoEpochInfo } = await method.pubkeys();
        await method.rpc({ skipPreflight: true });

        const acc = await ctx.program.account.daoEpochInfoV0.fetch(
          daoEpochInfo!,
        );
        // 3x-carrier-paid earnings ceiling computed from dc_burned + price.
        expect(acc.deployerCapHnt.toNumber()).to.be.greaterThan(0);
      });

      it("stays dormant (no cap) when no oracle is supplied", async () => {
        await ctx.vsrProgram.methods
          .setTimeOffsetV0(new BN(1 * 60 * 60 * 24))
          .accountsPartial({ registrar: ctx.registrar })
          .rpc({ skipPreflight: true });

        const { subDaoEpochInfo } = await ctx.burnDc(50000);
        const epoch = (
          await ctx.program.account.subDaoEpochInfoV0.fetch(subDaoEpochInfo)
        ).epoch;

        const method = ctx.program.methods
          .calculateUtilityScoreV0({ epoch })
          .preInstructions([
            ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ])
          .accountsPartial({
            subDao: ctx.subDao,
            dao: ctx.dao,
            hntPriceOracle: null,
          });
        const { daoEpochInfo } = await method.pubkeys();
        await method.rpc({ skipPreflight: true });

        const acc = await ctx.program.account.daoEpochInfoV0.fetch(
          daoEpochInfo!,
        );
        // No oracle => backstop dormant: no ceiling.
        expect(acc.deployerCapHnt.toNumber()).to.eq(0);
      });
    });

    describe("with position", () => {
      before(() => {
        ctx.genesisVotePowerMultiplierExpirationTs = 1;
      });

      beforeEach(async () => {
        ({ position: ctx.position, vault: ctx.vault } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          { lockupPeriods: 1, lockupAmount: 100 },
          ctx.positionAuthorityKp,
        ));
      });

      it("updates the subdao vehnt to 0 when the final epoch passes", async () => {
        const epoch = currentEpoch(
          new BN(Number(await getUnixTimestamp(provider))),
        );

        await ctx.vsrProgram.methods
          .setTimeOffsetV0(new BN(1 * 60 * 60 * 24))
          .accountsPartial({ registrar: ctx.registrar })
          .rpc({ skipPreflight: true });
        await ctx.program.methods
          .calculateUtilityScoreV0({
            epoch,
          })
          .preInstructions([
            ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }),
          ])
          .accountsPartial({
            subDao: ctx.subDao,
            dao: ctx.dao,
            hntPriceOracle: null,
          })
          .rpc({ skipPreflight: true });

        const subDaoAccount = await ctx.program.account.subDaoV0.fetch(
          ctx.subDao,
        );
        expect(subDaoAccount.vehntDelegated.toNumber()).eq(0);
      });
    });

    describeVehntCases(ctx, "main");

    describe("with genesis config", () => {
      before(async () => {
        const currTs = Number(await getUnixTimestamp(provider));
        ctx.genesisVotePowerMultiplierExpirationTs = currTs + 60 * 60 * 24 * 7; // 7 days from now
      });

      it("correctly adjusts total vehnt at epoch start with changing genesis positions", async () => {
        ({ position: ctx.position, vault: ctx.vault } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          // max lockup
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { constant: {} },
          },
          ctx.positionAuthorityKp,
        ));
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        // Burn dc to cause an update to subdao epoch info
        await ctx.burnDc(1);

        let offset = 0;
        async function getCurrEpochInfo() {
          const unixTime = Number(await getUnixTimestamp(provider)) + offset;
          return await ctx.program.account.subDaoEpochInfoV0.fetch(
            subDaoEpochInfoKey(ctx.subDao, unixTime)[0],
          );
        }

        async function ffwd(amount: number) {
          offset = amount;
          await ctx.vsrProgram.methods
            .setTimeOffsetV0(new BN(offset))
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
        }

        // Start off the epoch with 0 vehnt since we staked at the start of the epoch
        let subDaoEpochInfo = await getCurrEpochInfo();
        expect(subDaoEpochInfo.vehntAtEpochStart.toNumber()).to.eq(0);

        // Fast forward to a later epoch before genesis end
        await ffwd(EPOCH_LENGTH * 10);
        // Burn dc to cause an update to subdao epoch info
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.eq(300 * 100);

        // Switch to a cliff vest (start cooldown)
        const {
          pubkeys: { genesisEndSubDaoEpochInfo },
        } = await ctx.program.methods
          .closeDelegationV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpcAndKeys({ skipPreflight: true });
        await ctx.program.methods
          .resetLockupV0({
            kind: { cliff: {} },
            periods: 1460,
          })
          .accountsPartial({
            dao: ctx.dao,
            position: ctx.position,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });
        let subDaoAcc = await ctx.program.account.subDaoV0.fetch(ctx.subDao);
        expect(subDaoAcc.vehntDelegated.eq(new BN(0))).to.be.true;
        expect(subDaoAcc.vehntFallRate.eq(new BN(0))).to.be.true;
        const genesisEndEpoch =
          await ctx.program.account.subDaoEpochInfoV0.fetch(
            genesisEndSubDaoEpochInfo!,
          );
        expect(genesisEndEpoch.vehntInClosingPositions.eq(new BN(0))).to.be
          .true;
        expect(genesisEndEpoch.fallRatesFromClosingPositions.eq(new BN(0))).to
          .be.true;

        const {
          pubkeys: {
            genesisEndSubDaoEpochInfo: finalGenesisEndSubDaoEpochInfo,
          },
        } = await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpcAndKeys({ skipPreflight: true });
        console.log(
          "Final end epoch subdao epoch info",
          finalGenesisEndSubDaoEpochInfo!.toBase58(),
        );
        let positionAcc = await ctx.vsrProgram.account.positionV0.fetch(
          ctx.position,
        );
        const stakeTime = positionAcc.lockup.startTs;

        console.log("Checking before genesis end");
        await ffwd(EPOCH_LENGTH * 20);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        let currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        let timeStaked = currTime - stakeTime.toNumber();
        let expected = roundToDecimals(
          3 *
            100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          // Fall rates aren't a perfect measurement, we divide the total fall of the position by
          // the total time staked. Imagine the total fall was 1 and the total time was 3. We would have
          // a fall rate of 0.3333333333333333 and could never have enough decimals to represent it
          expected,
          0.0000001,
        );

        console.log("Checking genesis end");
        await ffwd(EPOCH_LENGTH * 1460);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        expected = roundToDecimals(
          3 *
            100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          expected,
          0.0000001,
        );

        console.log("Checking after genesis end");
        await ffwd(EPOCH_LENGTH * 1461);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        expected = roundToDecimals(
          100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          expected,
          0.0000001,
        );

        console.log("Checking at expiry");
        const unixTime = Number(await getUnixTimestamp(provider));
        const expiryOffset =
          stakeTime.toNumber() + EPOCH_LENGTH * 1460 - unixTime;
        await ffwd(expiryOffset);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        expected = roundToDecimals(
          100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          expected,
          0.0000001,
        );

        console.log("Checking after expiry");
        await ffwd(expiryOffset + EPOCH_LENGTH * 2);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        console.log(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8));
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          0,
          0.0000001,
        );
      });

      it("correctly adjusts total vehnt at epoch start with unchanging genesis positions", async () => {
        ({ position: ctx.position, vault: ctx.vault } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          // max lockup
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        ));
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        // Burn dc to cause an update to subdao epoch info
        await ctx.burnDc(1);

        let offset = 0;
        async function getCurrEpochInfo() {
          const unixTime = Number(await getUnixTimestamp(provider)) + offset;
          return await ctx.program.account.subDaoEpochInfoV0.fetch(
            subDaoEpochInfoKey(ctx.subDao, unixTime)[0],
          );
        }

        async function ffwd(amount: number) {
          offset = amount;
          await ctx.vsrProgram.methods
            .setTimeOffsetV0(new BN(offset))
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
        }

        // Start off the epoch with 0 vehnt since we staked at the start of the epoch
        let subDaoEpochInfo = await getCurrEpochInfo();
        expect(subDaoEpochInfo.vehntAtEpochStart.toNumber()).to.eq(0);

        // Fast forward to a later epoch before genesis end
        console.log("Checking before genesis end");
        await ffwd(EPOCH_LENGTH * 10);
        // Burn dc to cause an update to subdao epoch info
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        let positionAcc = await ctx.vsrProgram.account.positionV0.fetch(
          ctx.position,
        );
        const stakeTime = positionAcc.lockup.startTs;
        let currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        let timeStaked = currTime - stakeTime.toNumber();
        let expected = roundToDecimals(
          3 *
            100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          expected,
          0.0000001,
        );

        console.log("Checking genesis end");
        await ffwd(EPOCH_LENGTH * 1460);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        expected = roundToDecimals(
          3 *
            100 *
            100 *
            ((1460 * EPOCH_LENGTH - timeStaked) / (1460 * EPOCH_LENGTH)),
          8,
        );
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
          expected,
          0.0000001,
        );

        console.log("Checking after genesis end");
        await ffwd(EPOCH_LENGTH * 1461);
        await ctx.burnDc(1);
        subDaoEpochInfo = await getCurrEpochInfo();
        currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
        timeStaked = currTime - stakeTime.toNumber();
        expected = 0;
        expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.eq(0);
      });

      it("allows adding expiration ts", async () => {
        const registrarAcc = await ctx.vsrProgram.account.registrar.fetch(
          ctx.registrar,
        );
        const proxyConfig = registrarAcc.proxyConfig;

        ({ position: ctx.position, vault: ctx.vault } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          // max lockup
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        ));
        const {
          pubkeys: { closingTimeSubDaoEpochInfo, genesisEndSubDaoEpochInfo },
        } = await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpcAndKeys({ skipPreflight: true });
        const seasonEnd = new BN(
          new Date().valueOf() / 1000 + EPOCH_LENGTH * 5,
        );
        await ctx.proxyProgram.methods
          .updateProxyConfigV0({
            maxProxyTime: null,
            seasons: [
              {
                start: new BN(0),
                end: seasonEnd,
              },
            ],
          })
          .accountsPartial({
            proxyConfig,
            authority: me,
          })
          .rpc({ skipPreflight: true });
        const subDaoEpochInfo =
          await ctx.program.account.subDaoEpochInfoV0.fetch(
            closingTimeSubDaoEpochInfo!,
          );
        const expectedFallRates =
          subDaoEpochInfo.fallRatesFromClosingPositions.toString();
        const expectedVehntInClosingPositions =
          subDaoEpochInfo.vehntInClosingPositions.toString();
        const newClosingTimeSubDaoEpochInfo = subDaoEpochInfoKey(
          ctx.subDao,
          seasonEnd,
        )[0];

        await ctx.program.methods
          .extendExpirationTsV0()
          .accountsPartial({
            position: ctx.position,
            subDao: ctx.subDao,
            oldClosingTimeSubDaoEpochInfo: closingTimeSubDaoEpochInfo,
            closingTimeSubDaoEpochInfo: newClosingTimeSubDaoEpochInfo,
            authority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        console.log(
          closingTimeSubDaoEpochInfo!.toBase58(),
          newClosingTimeSubDaoEpochInfo!.toBase58(),
        );
        const oldSubDaoEpochInfo =
          await ctx.program.account.subDaoEpochInfoV0.fetch(
            closingTimeSubDaoEpochInfo!,
          );
        expect(
          oldSubDaoEpochInfo.fallRatesFromClosingPositions.toNumber(),
        ).to.eq(0);
        expect(oldSubDaoEpochInfo.vehntInClosingPositions.toNumber()).to.eq(0);

        const newSubDaoEpochInfo =
          await ctx.program.account.subDaoEpochInfoV0.fetch(
            newClosingTimeSubDaoEpochInfo!,
          );
        expect(
          newSubDaoEpochInfo.fallRatesFromClosingPositions.toString(),
        ).to.eq("23782343987823439");

        const genesisEndEpoch =
          await ctx.program.account.subDaoEpochInfoV0.fetch(
            genesisEndSubDaoEpochInfo!,
          );
        expect(genesisEndEpoch.fallRatesFromClosingPositions.toNumber()).to.eq(
          0,
        );
        expect(genesisEndEpoch.vehntInClosingPositions.toNumber()).to.eq(0);
      });

      it("does not extend a delegation in its old closing epoch", async () => {
        const { proxyConfig } = await ctx.vsrProgram.account.registrar.fetch(
          ctx.registrar,
        );
        const setSeasonEnd = async (end: BN) => {
          await ctx.proxyProgram.methods
            .updateProxyConfigV0({
              maxProxyTime: null,
              seasons: [
                {
                  start: new BN(0),
                  end,
                },
              ],
            })
            .accountsPartial({
              proxyConfig,
              authority: me,
            })
            .rpc({ skipPreflight: true });
        };

        // The season ends at the middle of an epoch, so the delegation expires inside its closing epoch.
        const startTs = Number(await getUnixTimestamp(provider));
        const closingEpochStart =
          (Math.floor(startTs / EPOCH_LENGTH) + 3) * EPOCH_LENGTH;
        const seasonEnd = new BN(closingEpochStart + EPOCH_LENGTH / 2);
        await setSeasonEnd(seasonEnd);

        const { position } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          // The lockup ends after the season end
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        );
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        // One hour into the old closing epoch, before the delegation expires.
        await ctx.vsrProgram.methods
          .setTimeOffsetV0(
            new BN(
              closingEpochStart +
                60 * 60 -
                Number(await getUnixTimestamp(provider)),
            ),
          )
          .accountsPartial({ registrar: ctx.registrar })
          .rpc({ skipPreflight: true });
        const laterSeasonEnd = seasonEnd.add(new BN(EPOCH_LENGTH * 5));
        await setSeasonEnd(laterSeasonEnd);

        await expect(
          ctx.program.methods
            .extendExpirationTsV0()
            .accountsPartial({
              position,
              subDao: ctx.subDao,
              oldClosingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                ctx.subDao,
                seasonEnd,
              )[0],
              closingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                ctx.subDao,
                laterSeasonEnd,
              )[0],
              authority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc(),
        ).to.eventually.be.rejectedWith(
          "Error Code: NoDelegateEndingPosition",
        );
      });

      it("does not extend a delegation to a season end inside the current epoch", async () => {
        const { proxyConfig } = await ctx.vsrProgram.account.registrar.fetch(
          ctx.registrar,
        );
        const setSeasonEnd = async (end: BN) => {
          await ctx.proxyProgram.methods
            .updateProxyConfigV0({
              maxProxyTime: null,
              seasons: [
                {
                  start: new BN(0),
                  end,
                },
              ],
            })
            .accountsPartial({
              proxyConfig,
              authority: me,
            })
            .rpc({ skipPreflight: true });
        };

        const startTs = Number(await getUnixTimestamp(provider));
        const closingEpochStart =
          (Math.floor(startTs / EPOCH_LENGTH) + 3) * EPOCH_LENGTH;
        const seasonEnd = new BN(closingEpochStart + EPOCH_LENGTH / 2);
        await setSeasonEnd(seasonEnd);

        const { position } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          // The lockup ends after the season end
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        );
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        // One hour into the next epoch, before the delegation expires.
        const currentEpochStart =
          (Math.floor(startTs / EPOCH_LENGTH) + 1) * EPOCH_LENGTH;
        await ctx.vsrProgram.methods
          .setTimeOffsetV0(
            new BN(
              currentEpochStart +
                60 * 60 -
                Number(await getUnixTimestamp(provider)),
            ),
          )
          .accountsPartial({ registrar: ctx.registrar })
          .rpc({ skipPreflight: true });
        // The new season ends later in the current epoch.
        const currentEpochSeasonEnd = new BN(currentEpochStart + 2 * 60 * 60);
        await setSeasonEnd(currentEpochSeasonEnd);

        await expect(
          ctx.program.methods
            .extendExpirationTsV0()
            .accountsPartial({
              position,
              subDao: ctx.subDao,
              oldClosingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                ctx.subDao,
                seasonEnd,
              )[0],
              closingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                ctx.subDao,
                currentEpochSeasonEnd,
              )[0],
              authority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc(),
        ).to.eventually.be.rejectedWith(
          "Error Code: NoDelegateEndingPosition",
        );
      });

      it("keeps sub dao vehnt and fall rate when a position delegates and closes in its genesis end epoch", async () => {
        const setTimeOffset = async (offset: number) => {
          await ctx.vsrProgram.methods
            .setTimeOffsetV0(new BN(offset))
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
        };

        // Start at the middle of an epoch, so that genesis end falls at the middle of its epoch.
        const startTs = Number(await getUnixTimestamp(provider));
        let offset =
          ((EPOCH_LENGTH * 3) / 2 - (startTs % EPOCH_LENGTH)) % EPOCH_LENGTH;
        await setTimeOffset(offset);

        // A constant position gives the sub dao a vehnt baseline that does not fall.
        const { position: baselinePosition } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { constant: {} },
          },
          ctx.positionAuthorityKp,
        );
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: baselinePosition,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        const { position } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          {
            lockupPeriods: 30,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        );

        // After the genesis window, a longer lockup keeps genesis end and moves the lockup end past it.
        offset += EPOCH_LENGTH * 8;
        await setTimeOffset(offset);
        await ctx.program.methods
          .resetLockupV0({
            kind: { cliff: {} },
            periods: 1460,
          })
          .accountsPartial({
            dao: ctx.dao,
            position,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });
        const positionAcc =
          await ctx.vsrProgram.account.positionV0.fetch(position);
        const genesisEnd = positionAcc.genesisEnd.toNumber();
        expect(genesisEnd).to.be.lt(positionAcc.lockup.endTs.toNumber());

        // One hour into the genesis end epoch, before genesis end.
        const genesisEndEpochStart =
          Math.floor(genesisEnd / EPOCH_LENGTH) * EPOCH_LENGTH;
        const delegateTs = genesisEndEpochStart + 60 * 60;
        expect(delegateTs).to.be.lt(genesisEnd - 60 * 60);
        await setTimeOffset(
          delegateTs - Number(await getUnixTimestamp(provider)),
        );
        // Burn dc to bring the sub dao vehnt forward to this epoch
        await ctx.burnDc(1);
        const subDaoBefore = await ctx.program.account.subDaoV0.fetch(
          ctx.subDao,
        );
        expect(subDaoBefore.vehntDelegated.gt(new BN(0))).to.be.true;

        for (let i = 0; i < 3; i++) {
          await ctx.program.methods
            .delegateV0()
            .accountsPartial({
              position,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });
          await ctx.program.methods
            .closeDelegationV0()
            .accountsPartial({
              position,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });
        }

        const subDaoAfter = await ctx.program.account.subDaoV0.fetch(
          ctx.subDao,
        );
        expect(subDaoAfter.vehntFallRate.toString()).to.eq(
          subDaoBefore.vehntFallRate.toString(),
        );
        // vehnt_delegated has 12 extra decimals. Less than one base unit of vehnt is rounding dust.
        const vehntDifference = subDaoAfter.vehntDelegated
          .sub(subDaoBefore.vehntDelegated)
          .abs();
        expect(vehntDifference.lt(new BN(1_000_000_000_000))).to.be.true;
      });

      // Delegates a landrush cliff position one hour into the epoch before its genesis end epoch,
      // then moves the clock one hour into the genesis end epoch. The lockup of the position ends
      // after its genesis end.
      const delegateAndEnterGenesisEndEpoch = async () => {
        const setClock = async (ts: number) => {
          await ctx.vsrProgram.methods
            .setTimeOffsetV0(
              new BN(ts - Number(await getUnixTimestamp(provider))),
            )
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
        };

        // Start at the middle of an epoch, so that genesis end falls at the middle of its epoch.
        const now = Number(await getUnixTimestamp(provider));
        const startTs =
          now +
          (((EPOCH_LENGTH * 3) / 2 - (now % EPOCH_LENGTH)) % EPOCH_LENGTH);
        await setClock(startTs);

        // A constant position gives the sub dao a vehnt baseline that does not fall.
        const { position: baselinePosition } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { constant: {} },
          },
          ctx.positionAuthorityKp,
        );
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position: baselinePosition,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        const { position } = await createPosition(
          ctx.vsrProgram,
          provider,
          ctx.registrar,
          ctx.hntMint,
          {
            lockupPeriods: 30,
            lockupAmount: 100,
            kind: { cliff: {} },
          },
          ctx.positionAuthorityKp,
        );

        // After the genesis window, a longer lockup keeps genesis end and moves the lockup end past it.
        await setClock(startTs + EPOCH_LENGTH * 8);
        await ctx.program.methods
          .resetLockupV0({
            kind: { cliff: {} },
            periods: 1460,
          })
          .accountsPartial({
            dao: ctx.dao,
            position,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });
        const positionAcc =
          await ctx.vsrProgram.account.positionV0.fetch(position);
        const genesisEnd = positionAcc.genesisEnd.toNumber();
        expect(genesisEnd).to.be.lt(positionAcc.lockup.endTs.toNumber());

        const genesisEndEpochStart =
          Math.floor(genesisEnd / EPOCH_LENGTH) * EPOCH_LENGTH;
        await setClock(genesisEndEpochStart - EPOCH_LENGTH + 60 * 60);
        // Burn dc to bring the sub dao vehnt forward to this epoch
        await ctx.burnDc(1);
        const subDaoBefore = await ctx.program.account.subDaoV0.fetch(
          ctx.subDao,
        );
        expect(subDaoBefore.vehntDelegated.gt(new BN(0))).to.be.true;
        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        // One hour into the genesis end epoch, before genesis end.
        const genesisEndEpochTs = genesisEndEpochStart + 60 * 60;
        expect(genesisEndEpochTs).to.be.lt(genesisEnd - 60 * 60);
        await setClock(genesisEndEpochTs);

        return { position, subDaoBefore };
      };

      const expectSubDaoVehntRestored = async (
        subDao: PublicKey,
        before: { vehntDelegated: BN; vehntFallRate: BN },
      ) => {
        const after = await ctx.program.account.subDaoV0.fetch(subDao);
        expect(after.vehntFallRate.toString()).to.eq(
          before.vehntFallRate.toString(),
        );
        // vehnt_delegated has 12 extra decimals. Less than one base unit of vehnt is rounding dust.
        const vehntDifference = after.vehntDelegated
          .sub(before.vehntDelegated)
          .abs();
        expect(vehntDifference.lt(new BN(1_000_000_000_000))).to.be.true;
      };

      it("keeps sub dao vehnt and fall rate when a position delegated before its genesis end epoch closes in that epoch", async () => {
        const { position, subDaoBefore } =
          await delegateAndEnterGenesisEndEpoch();

        await ctx.program.methods
          .closeDelegationV0()
          .accountsPartial({
            position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        await expectSubDaoVehntRestored(ctx.subDao, subDaoBefore);
      });

      it("keeps the vehnt and fall rate of both sub daos when a position delegated before its genesis end epoch changes delegation and closes in that epoch", async () => {
        const newSubDaoInfo = await initTestSubdao({
          hsdProgram: ctx.program,
          provider,
          authority: provider.wallet.publicKey,
          dao: ctx.dao,
          epochRewards: 100,
          numTokens: new BN(0),
        });
        const { position, subDaoBefore } =
          await delegateAndEnterGenesisEndEpoch();
        // Burn dc in the new sub dao, so that its epoch info of this epoch exists before the change.
        await burnDataCredits({
          program: ctx.dcProgram,
          subDao: newSubDaoInfo.subDao,
          amount: 1,
        });
        const newSubDaoBefore = await ctx.program.account.subDaoV0.fetch(
          newSubDaoInfo.subDao,
        );

        await ctx.program.methods
          .changeDelegationV0()
          .accountsPartial({
            position,
            oldSubDao: ctx.subDao,
            subDao: newSubDaoInfo.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });
        await ctx.program.methods
          .closeDelegationV0()
          .accountsPartial({
            position,
            subDao: newSubDaoInfo.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        await expectSubDaoVehntRestored(ctx.subDao, subDaoBefore);
        await expectSubDaoVehntRestored(newSubDaoInfo.subDao, newSubDaoBefore);
      });

      const initNewSubDao = async () =>
        (
          await initTestSubdao({
            hsdProgram: ctx.program,
            provider,
            authority: provider.wallet.publicKey,
            dao: ctx.dao,
            epochRewards: 100,
            numTokens: new BN(0),
          })
        ).subDao;

      const fetchGenesisEndEpochInfo = async (
        subDao: PublicKey,
        position: PublicKey,
      ) => {
        const { genesisEnd } =
          await ctx.vsrProgram.account.positionV0.fetch(position);
        return provider.connection.getAccountInfo(
          subDaoEpochInfoKey(subDao, genesisEnd)[0],
        );
      };

      // The vehnt and fall rate that the position of delegateAndEnterGenesisEndEpoch adds to a sub dao
      // when it delegates with no genesis boost: 100 HNT, no baseline, 100x at 4 years of lockup.
      const expectedVehntWithoutGenesis = async (position: PublicKey) => {
        const { lockup } =
          await ctx.vsrProgram.account.positionV0.fetch(position);
        const delegatedPosition =
          await ctx.program.account.delegatedPositionV0.fetch(
            delegatedPositionKey(position)[0],
          );
        // The proxy season ends after the lockup, so the delegation ends at the lockup end.
        expect(delegatedPosition.expirationTs.toString()).to.eq(
          lockup.endTs.toString(),
        );
        const secondsLeft = lockup.endTs.sub(delegatedPosition.startTs);
        // vehnt_delegated has 12 extra decimals.
        const vehntDelegated = toBN(100, 8)
          .mul(new BN(100))
          .mul(secondsLeft)
          .mul(new BN(1_000_000_000_000))
          .div(new BN(EPOCH_LENGTH * 365 * 4));
        return {
          vehntDelegated,
          vehntFallRate: vehntDelegated.div(secondsLeft),
        };
      };

      const expectSubDaoVehnt = async (
        subDao: PublicKey,
        expected: { vehntDelegated: BN; vehntFallRate: BN },
      ) => {
        const acc = await ctx.program.account.subDaoV0.fetch(subDao);
        expect(acc.vehntDelegated.toString()).to.eq(
          expected.vehntDelegated.toString(),
        );
        expect(acc.vehntFallRate.toString()).to.eq(
          expected.vehntFallRate.toString(),
        );
      };

      // Closes the delegation of the position in its genesis end epoch, then delegates it into a
      // new sub dao in that epoch.
      const expectDelegateInGenesisEndEpoch = async (
        newSubDaoEpochInfo: "missing" | "existing",
      ) => {
        const newSubDao = await initNewSubDao();
        const { position } = await delegateAndEnterGenesisEndEpoch();
        await ctx.program.methods
          .closeDelegationV0()
          .accountsPartial({
            position,
            subDao: ctx.subDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });
        if (newSubDaoEpochInfo === "existing") {
          await burnDataCredits({
            program: ctx.dcProgram,
            subDao: newSubDao,
            amount: 1,
          });
        }
        expect(
          (await fetchGenesisEndEpochInfo(newSubDao, position)) === null,
        ).to.eq(newSubDaoEpochInfo === "missing");

        await ctx.program.methods
          .delegateV0()
          .accountsPartial({
            position,
            subDao: newSubDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        await expectSubDaoVehnt(
          newSubDao,
          await expectedVehntWithoutGenesis(position),
        );
      };

      it("delegates a position in its genesis end epoch into a sub dao that has no epoch info for that epoch", async () => {
        await expectDelegateInGenesisEndEpoch("missing");
      });

      it("delegates a position in its genesis end epoch into a sub dao that has epoch info for that epoch", async () => {
        await expectDelegateInGenesisEndEpoch("existing");
      });

      it("changes the delegation of a position in its genesis end epoch into a sub dao that has no epoch info for that epoch", async () => {
        const newSubDao = await initNewSubDao();
        const { position, subDaoBefore } =
          await delegateAndEnterGenesisEndEpoch();
        expect(await fetchGenesisEndEpochInfo(newSubDao, position)).to.be.null;

        await ctx.program.methods
          .changeDelegationV0()
          .accountsPartial({
            position,
            oldSubDao: ctx.subDao,
            subDao: newSubDao,
            positionAuthority: ctx.positionAuthorityKp.publicKey,
          })
          .signers([ctx.positionAuthorityKp])
          .rpc({ skipPreflight: true });

        await expectSubDaoVehntRestored(ctx.subDao, subDaoBefore);
        await expectSubDaoVehnt(
          newSubDao,
          await expectedVehntWithoutGenesis(position),
        );
      });

      describe("with proxy season that ends before genesis end", () => {
        before(async () => {
          // 15 days from now
          ctx.proxySeasonEnd = new BN(
            new Date().valueOf() / 1000 + 15 * EPOCH_LENGTH,
          );
        });

        it("correctly adjusts total vehnt at epoch start with changing genesis positions", async () => {
          ({ position: ctx.position, vault: ctx.vault } = await createPosition(
            ctx.vsrProgram,
            provider,
            ctx.registrar,
            ctx.hntMint,
            // max lockup
            {
              lockupPeriods: 1460,
              lockupAmount: 100,
              kind: { constant: {} },
            },
            ctx.positionAuthorityKp,
          ));
          await ctx.program.methods
            .delegateV0()
            .accountsPartial({
              position: ctx.position,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });

          // Burn dc to cause an update to subdao epoch info
          await ctx.burnDc(1);

          let offset = 0;
          async function getCurrEpochInfo() {
            const unixTime = Number(await getUnixTimestamp(provider)) + offset;
            return await ctx.program.account.subDaoEpochInfoV0.fetch(
              subDaoEpochInfoKey(ctx.subDao, unixTime)[0],
            );
          }

          async function ffwd(amount: number) {
            offset = amount;
            await ctx.vsrProgram.methods
              .setTimeOffsetV0(new BN(offset))
              .accountsPartial({ registrar: ctx.registrar })
              .rpc({ skipPreflight: true });
          }

          // Start off the epoch with 0 vehnt since we staked at the start of the epoch
          let subDaoEpochInfo = await getCurrEpochInfo();
          expect(subDaoEpochInfo.vehntAtEpochStart.toNumber()).to.eq(0);

          // Fast forward to a later epoch before genesis end and position expiration
          await ffwd(EPOCH_LENGTH * 10);
          // Burn dc to cause an update to subdao epoch info
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.eq(
            300 * 100,
          );

          // Switch to a cliff vest (start cooldown)
          const {
            pubkeys: { genesisEndSubDaoEpochInfo },
          } = await ctx.program.methods
            .closeDelegationV0()
            .accountsPartial({
              position: ctx.position,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpcAndKeys({ skipPreflight: true });
          await ctx.program.methods
            .resetLockupV0({
              kind: { cliff: {} },
              periods: 1460,
            })
            .accountsPartial({
              dao: ctx.dao,
              position: ctx.position,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });
          let subDaoAcc = await ctx.program.account.subDaoV0.fetch(ctx.subDao);
          console.log(subDaoAcc.vehntDelegated);
          console.log(subDaoAcc.vehntFallRate);
          expect(subDaoAcc.vehntDelegated.eq(new BN(0))).to.be.true;
          expect(subDaoAcc.vehntFallRate.eq(new BN(0))).to.be.true;
          const genesisEndEpoch =
            await ctx.program.account.subDaoEpochInfoV0.fetch(
              genesisEndSubDaoEpochInfo!,
            );
          expect(genesisEndEpoch.vehntInClosingPositions.eq(new BN(0))).to.be
            .true;
          expect(genesisEndEpoch.fallRatesFromClosingPositions.eq(new BN(0))).to
            .be.true;

          const {
            pubkeys: {
              genesisEndSubDaoEpochInfo: finalGenesisEndSubDaoEpochInfo,
            },
          } = await ctx.program.methods
            .delegateV0()
            .accountsPartial({
              position: ctx.position,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpcAndKeys({ skipPreflight: true });
          console.log(
            "Final end epoch subdao epoch info",
            finalGenesisEndSubDaoEpochInfo!.toBase58(),
          );
          let positionAcc = await ctx.vsrProgram.account.positionV0.fetch(
            ctx.position,
          );
          const stakeTime = positionAcc.lockup.startTs;

          // Get to the actual expiration epoch and make sure to get an update
          await ffwd(EPOCH_LENGTH * 15);
          // Burn dc to cause an update to subdao epoch info
          await ctx.burnDc(1);

          console.log("Checking after delegation expiration");
          await ffwd(EPOCH_LENGTH * 20);
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          let currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
          let timeStaked = currTime - stakeTime.toNumber();
          let expected = 0;
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
            // Fall rates aren't a perfect measurement, we divide the total fall of the position by
            // the total time staked. Imagine the total fall was 1 and the total time was 3. We would have
            // a fall rate of 0.3333333333333333 and could never have enough decimals to represent it
            expected,
            0.0000001,
          );

          console.log("Checking genesis end");
          await ffwd(EPOCH_LENGTH * 1460);
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
          timeStaked = currTime - stakeTime.toNumber();
          expected = 0;
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
            expected,
            0.0000001,
          );

          console.log("Checking after genesis end");
          await ffwd(EPOCH_LENGTH * 1461);
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
          timeStaked = currTime - stakeTime.toNumber();
          expected = 0;
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
            expected,
            0.0000001,
          );

          console.log("Checking at expiry");
          const unixTime = Number(await getUnixTimestamp(provider));
          const expiryOffset =
            stakeTime.toNumber() + EPOCH_LENGTH * 1460 - unixTime;
          await ffwd(expiryOffset);
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
          timeStaked = currTime - stakeTime.toNumber();
          expected = 0;
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
            expected,
            0.0000001,
          );

          console.log("Checking after expiry");
          await ffwd(expiryOffset + EPOCH_LENGTH * 2);
          await ctx.burnDc(1);
          subDaoEpochInfo = await getCurrEpochInfo();
          currTime = subDaoEpochInfo.epoch.toNumber() * EPOCH_LENGTH;
          timeStaked = currTime - stakeTime.toNumber();
          console.log(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8));
          expect(toNumber(subDaoEpochInfo.vehntAtEpochStart, 8)).to.be.closeTo(
            0,
            0.0000001,
          );
        });

        it("keeps the epoch snapshot when a delegation closes after its expiration", async () => {
          const options = {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { constant: {} },
          };
          const { position: lapsedPosition } = await createPosition(
            ctx.vsrProgram,
            provider,
            ctx.registrar,
            ctx.hntMint,
            options,
            ctx.positionAuthorityKp,
          );
          const {
            pubkeys: { delegatedPosition },
          } = await ctx.program.methods
            .delegateV0()
            .accountsPartial({
              position: lapsedPosition,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpcAndKeys({ skipPreflight: true });
          const { expirationTs } =
            await ctx.program.account.delegatedPositionV0.fetch(
              delegatedPosition!,
            );

          // A next season, so that a position can delegate after the first season ends.
          const nextSeasonEnd = ctx.proxySeasonEnd.add(
            new BN(EPOCH_LENGTH * 365),
          );
          const { proxyConfig } = await ctx.vsrProgram.account.registrar.fetch(
            ctx.registrar,
          );
          await ctx.proxyProgram.methods
            .updateProxyConfigV0({
              maxProxyTime: null,
              seasons: [
                {
                  start: new BN(0),
                  end: ctx.proxySeasonEnd,
                },
                {
                  start: ctx.proxySeasonEnd,
                  end: nextSeasonEnd,
                },
              ],
            })
            .accountsPartial({
              proxyConfig,
              authority: me,
            })
            .rpc({ skipPreflight: true });

          // Move just past the expiration. This delegate updates the sub dao in the closing epoch,
          // so the lapsed delegation leaves the sub dao total.
          const lapseOffset =
            expirationTs.toNumber() -
            Number(await getUnixTimestamp(provider)) +
            60;
          await ctx.vsrProgram.methods
            .setTimeOffsetV0(new BN(lapseOffset))
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
          const { position: livePosition } = await createPosition(
            ctx.vsrProgram,
            provider,
            ctx.registrar,
            ctx.hntMint,
            options,
            ctx.positionAuthorityKp,
          );
          await ctx.program.methods
            .delegateV0()
            .accountsPartial({
              position: livePosition,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
              // The account resolver does not apply the test time offset to pick the season.
              closingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                ctx.subDao,
                nextSeasonEnd,
              )[0],
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });

          await ctx.vsrProgram.methods
            .setTimeOffsetV0(new BN(lapseOffset + EPOCH_LENGTH * 2))
            .accountsPartial({ registrar: ctx.registrar })
            .rpc({ skipPreflight: true });
          const { subDaoEpochInfo } = await ctx.burnDc(1);
          // Only the live position is in the snapshot.
          expect(
            toNumber(
              (
                await ctx.program.account.subDaoEpochInfoV0.fetch(
                  subDaoEpochInfo,
                )
              ).vehntAtEpochStart,
              8,
            ),
          ).to.eq(100 * 100);

          await ctx.program.methods
            .closeDelegationV0()
            .accountsPartial({
              position: lapsedPosition,
              subDao: ctx.subDao,
              positionAuthority: ctx.positionAuthorityKp.publicKey,
            })
            .signers([ctx.positionAuthorityKp])
            .rpc({ skipPreflight: true });

          expect(
            toNumber(
              (
                await ctx.program.account.subDaoEpochInfoV0.fetch(
                  subDaoEpochInfo,
                )
              ).vehntAtEpochStart,
              8,
            ),
          ).to.eq(100 * 100);
        });

        it("marks the epoch info initialized when a close is the first update of its closing epoch", async () => {
          const options = {
            lockupPeriods: 1460,
            lockupAmount: 100,
            kind: { constant: {} },
          };
          const setClock = async (ts: number) => {
            await ctx.vsrProgram.methods
              .setTimeOffsetV0(
                new BN(ts - Number(await getUnixTimestamp(provider))),
              )
              .accountsPartial({ registrar: ctx.registrar })
              .rpc({ skipPreflight: true });
          };
          const delegateNewPosition = async (seasonEnd: BN) => {
            const { position } = await createPosition(
              ctx.vsrProgram,
              provider,
              ctx.registrar,
              ctx.hntMint,
              options,
              ctx.positionAuthorityKp,
            );
            await ctx.program.methods
              .delegateV0()
              .accountsPartial({
                position,
                subDao: ctx.subDao,
                positionAuthority: ctx.positionAuthorityKp.publicKey,
                // The account resolver does not apply the test time offset to pick the season.
                closingTimeSubDaoEpochInfo: subDaoEpochInfoKey(
                  ctx.subDao,
                  seasonEnd,
                )[0],
              })
              .signers([ctx.positionAuthorityKp])
              .rpc({ skipPreflight: true });
            return position;
          };
          // Closes one of two delegations one minute into the epoch where both end. The other
          // delegation stays in the snapshot of that epoch.
          const closeAsFirstUpdateOfClosingEpoch = async (
            position: PublicKey,
            seasonEnd: BN,
            expectedVehntAtEpochStart: number,
          ) => {
            const closingEpochInfo = subDaoEpochInfoKey(
              ctx.subDao,
              seasonEnd,
            )[0];
            await setClock(
              seasonEnd.toNumber() - (seasonEnd.toNumber() % EPOCH_LENGTH) + 60,
            );
            expect(
              (
                await ctx.program.account.subDaoEpochInfoV0.fetch(
                  closingEpochInfo,
                )
              ).initialized,
            ).to.be.false;

            const {
              pubkeys: { genesisEndSubDaoEpochInfo },
            } = await ctx.program.methods
              .closeDelegationV0()
              .accountsPartial({
                position,
                subDao: ctx.subDao,
                positionAuthority: ctx.positionAuthorityKp.publicKey,
              })
              .signers([ctx.positionAuthorityKp])
              .rpcAndKeys({ skipPreflight: true });

            const afterClose =
              await ctx.program.account.subDaoEpochInfoV0.fetch(
                closingEpochInfo,
              );
            expect(afterClose.initialized).to.be.true;
            expect(toNumber(afterClose.vehntAtEpochStart, 8)).to.eq(
              expectedVehntAtEpochStart,
            );

            // A second update in the same epoch does not take the snapshot again.
            await ctx.burnDc(1);
            expect(
              (
                await ctx.program.account.subDaoEpochInfoV0.fetch(
                  closingEpochInfo,
                )
              ).vehntAtEpochStart.toString(),
            ).to.eq(afterClose.vehntAtEpochStart.toString());

            return genesisEndSubDaoEpochInfo!.equals(closingEpochInfo);
          };

          // A next season, so that a position can delegate after the genesis window.
          const nextSeasonEnd = ctx.proxySeasonEnd.add(
            new BN(EPOCH_LENGTH * 365),
          );
          const { proxyConfig } = await ctx.vsrProgram.account.registrar.fetch(
            ctx.registrar,
          );
          await ctx.proxyProgram.methods
            .updateProxyConfigV0({
              maxProxyTime: null,
              seasons: [
                {
                  start: new BN(0),
                  end: ctx.proxySeasonEnd,
                },
                {
                  start: ctx.proxySeasonEnd,
                  end: nextSeasonEnd,
                },
              ],
            })
            .accountsPartial({
              proxyConfig,
              authority: me,
            })
            .rpc({ skipPreflight: true });

          // Genesis positions: the genesis end epoch info is a separate account from the
          // closing epoch info.
          const genesisPosition = await delegateNewPosition(ctx.proxySeasonEnd);
          await delegateNewPosition(ctx.proxySeasonEnd);
          expect(
            await closeAsFirstUpdateOfClosingEpoch(
              genesisPosition,
              ctx.proxySeasonEnd,
              300 * 100,
            ),
          ).to.be.false;

          // Positions made after the genesis window: the genesis end epoch info is the closing
          // epoch info.
          await setClock(ctx.proxySeasonEnd.toNumber() + 60);
          const plainPosition = await delegateNewPosition(nextSeasonEnd);
          await delegateNewPosition(nextSeasonEnd);
          expect(
            await closeAsFirstUpdateOfClosingEpoch(
              plainPosition,
              nextSeasonEnd,
              100 * 100,
            ),
          ).to.be.true;
        });
      });
    });
  });
});
