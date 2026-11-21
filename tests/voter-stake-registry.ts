import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { VoterStakeRegistry } from "@helium/idls/lib/types/voter_stake_registry";
import { NftProxy } from "@helium/modular-governance-idls/lib/types/nft_proxy";
import { Proposal } from "@helium/modular-governance-idls/lib/types/proposal";
import {
  PROGRAM_ID as DEL_PID,
  init as initNftProxy,
  proxyAssignmentKey,
} from "@helium/nft-proxy-sdk";
import { init as initProposal, proposalKey } from "@helium/proposal-sdk";
import {
  createAtaAndMint,
  createMint,
  createMintInstructions,
  sendInstructions,
  toBN,
  truthy,
} from "@helium/spl-utils";
import {
  createAssociatedTokenAccountInstruction,
  createTransferInstruction,
  getAssociatedTokenAddress,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import chai, { expect } from "chai";
import chaiAsPromised from "chai-as-promised";
import {
  PROGRAM_ID,
  init,
  positionKey,
  voteMarkerKey,
} from "../packages/voter-stake-registry-sdk/src";
import { expectBnAccuracy } from "./utils/expectBnAccuracy";
import { ensureVSRIdl } from "./utils/fixtures";
import { getUnixTimestamp, loadKeypair } from "./utils/solana";
import { random } from "./utils/string";
import { SPL_GOVERNANCE_PID } from "./utils/vsr";

chai.use(chaiAsPromised);

const SECS_PER_DAY = 86400;
const SECS_PER_YEAR = 365 * SECS_PER_DAY;
const MAX_LOCKUP = 4 * SECS_PER_YEAR;
const BASELINE = 0;
const SCALE = 100;
const GENESIS_MULTIPLIER = 3;
type VotingMintConfig =
  anchor.IdlTypes<VoterStakeRegistry>["votingMintConfigV0"];

describe("voter-stake-registry", () => {
  anchor.setProvider(anchor.AnchorProvider.local("http://127.0.0.1:8899"));

  let program: Program<VoterStakeRegistry>;
  let proxyProgram: Program<NftProxy>;
  let proposalProgram: Program<Proposal>;
  let registrar: PublicKey;
  let collection: PublicKey;
  let hntMint: PublicKey;
  let realm: PublicKey;
  let proxyConfig: PublicKey | undefined;
  let oneWeekFromNow: number;
  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const me = provider.wallet.publicKey;

  before(async () => {
    await ensureVSRIdl();
  });

  beforeEach(async () => {
    program = await init(
      provider,
      PROGRAM_ID,
      anchor.workspace.VoterStakeRegistry.idl
    );
    // @ts-ignore
    proposalProgram = await initProposal(provider as any);
    proxyProgram = await initNftProxy(provider, DEL_PID);
    hntMint = await createMint(provider, 8, me, me);
    await createAtaAndMint(provider, hntMint, toBN(223_000_000, 8));

    // Create Realm
    const name = `Realm-${new Keypair().publicKey.toBase58().slice(0, 6)}`;
    let instructions: TransactionInstruction[] = [];
    realm = await PublicKey.findProgramAddressSync(
      [Buffer.from("governance", "utf-8"), Buffer.from(name, "utf-8")],
      new PublicKey("hgovkRU6Ghe1Qoyb54HdSLdqN7VtxaifBzRmh9jtd3S")
    )[0];
    ({
      pubkeys: { proxyConfig },
    } = await proxyProgram.methods
      .initializeProxyConfigV0({
        maxProxyTime: new anchor.BN(1000000000000),
        name: random(10),
        seasons: [
          {
            start: new anchor.BN(0),
            end: new anchor.BN(new Date().valueOf() / 1000 + 100000),
          },
        ],
      })
      .accountsPartial({
        authority: me,
      })
      .rpcAndKeys());

    const {
      instruction: createRegistrar,
      pubkeys: { registrar: rkey, collection: ckey },
    } = await program.methods
      .initializeRegistrarV0({
        positionUpdateAuthority: null,
      })
      .accountsPartial({
        realm: realm,
        realmGoverningTokenMint: hntMint,
        proxyConfig,
      })
      .prepare();
    registrar = rkey!;
    collection = ckey!;
    instructions.push(
      createRegistrar,
      SystemProgram.transfer({
        fromPubkey: me,
        toPubkey: rkey!,
        lamports: LAMPORTS_PER_SOL,
      })
    );

    // Configure voting mint
    oneWeekFromNow =
      Number(await getUnixTimestamp(provider)) + 60 * 60 * 24 * 7;
    instructions.push(
      await program.methods
        .configureVotingMintV0({
          idx: 0, // idx
          baselineVoteWeightScaledFactor: new anchor.BN(BASELINE * 1e9),
          maxExtraLockupVoteWeightScaledFactor: new anchor.BN(SCALE * 1e9),
          genesisVotePowerMultiplier: GENESIS_MULTIPLIER,
          genesisVotePowerMultiplierExpirationTs: new anchor.BN(oneWeekFromNow),
          lockupSaturationSecs: new anchor.BN(MAX_LOCKUP),
        })
        .accountsPartial({
          registrar,
          mint: hntMint,
        })
        .remainingAccounts([
          {
            pubkey: hntMint,
            isSigner: false,
            isWritable: false,
          },
        ])
        .instruction()
    );

    await sendInstructions(provider, instructions, []);
  });

  async function createAndDeposit(
    lockupAmount: number,
    periods: number,
    kind: any = { cliff: {} },
    owner?: Keypair
  ): Promise<{ mint: PublicKey; position: PublicKey }> {
    const mintKeypair = Keypair.generate();
    const position = positionKey(mintKeypair.publicKey)[0];
    const instructions: TransactionInstruction[] = [];
    instructions.push(
      ...(await createMintInstructions(
        provider,
        0,
        position,
        position,
        mintKeypair
      ))
    );
    instructions.push(
      await program.methods
        .initializePositionV0({
          kind,
          periods,
        })
        .accountsPartial({
          // lock for 6 months
          collection,
          registrar,
          mint: mintKeypair.publicKey,
          depositMint: hntMint,
          recipient: owner?.publicKey,
        })
        .instruction()
    );

    // deposit some hnt
    instructions.push(
      await program.methods
        .depositV0({ amount: toBN(lockupAmount, 8) })
        .accountsPartial({
          registrar,
          position,
          mint: hntMint,
        })
        .instruction()
    );
    await sendInstructions(
      provider,
      instructions,
      [mintKeypair].filter(truthy)
    );

    return { position, mint: mintKeypair.publicKey };
  }

  it("should configure a votingMint correctly", async () => {
    const registrarAcc = await program.account.registrar.fetch(registrar);
    console.log(registrarAcc.collection.toBase58());
    const votingMint0 = (
      registrarAcc.votingMints as VotingMintConfig[]
    )[0] as VotingMintConfig;

    expect(
      votingMint0.baselineVoteWeightScaledFactor.eq(
        new anchor.BN(BASELINE * 1e9)
      )
    ).to.eq(true);
    expect(
      votingMint0.maxExtraLockupVoteWeightScaledFactor.eq(
        new anchor.BN(SCALE * 1e9)
      )
    ).to.eq(true);
    expect(votingMint0.genesisVotePowerMultiplier).to.eq(GENESIS_MULTIPLIER);
    expect(
      votingMint0.genesisVotePowerMultiplierExpirationTs.eq(
        new anchor.BN(oneWeekFromNow)
      )
    ).to.eq(true);
    expect(
      votingMint0.lockupSaturationSecs.eq(new anchor.BN(MAX_LOCKUP))
    ).to.eq(true);
  });

  it("should allow me to create a position and deposit tokens", async () => {
    const { mint, position } = await createAndDeposit(10, 183);
    const positionAccount = await program.account.positionV0.fetch(position);

    expect(positionAccount.amountDepositedNative.toNumber()).to.eq(
      toBN(10, 8).toNumber()
    );
    expect(positionAccount.mint.toBase58()).to.eq(mint.toBase58());
    expect(positionAccount.registrar.toBase58()).to.eq(registrar.toBase58());
    expect(positionAccount.numActiveVotes).to.eq(0);

    const bal = await provider.connection.getTokenAccountBalance(
      await getAssociatedTokenAddress(mint, me)
    );
    expect(bal.value.uiAmount).to.eq(1);
  });

  describe("with proposal", async () => {
    let proposalConfig: PublicKey | undefined;
    let proposal: PublicKey | undefined;
    let name: string;
    beforeEach(async () => {
      name = random();
      const {
        pubkeys: { proposalConfig: proposalConfigK },
      } = await proposalProgram.methods
        .initializeProposalConfigV0({
          name,
          voteController: registrar,
          stateController: me,
          onVoteHook: PublicKey.default,
          authority: me,
        })
        .rpcAndKeys();
      proposalConfig = proposalConfigK as PublicKey;
      const proposalK = proposalKey(me, Buffer.from(name, "utf-8"))[0];
      await proposalProgram.methods
        .initializeProposalV0({
          seed: Buffer.from(name, "utf-8"),
          maxChoicesPerVoter: 1,
          name,
          uri: "https://example.com",
          choices: [
            {
              name: "Yes",
              uri: null,
            },
            {
              name: "No",
              uri: null,
            },
          ],
          tags: ["test", "tags"],
        })
        .accountsPartial({
          proposal: proposalK,
          proposalConfig,
        })
        .rpcAndKeys();
      proposal = proposalK as PublicKey;

      await proposalProgram.methods
        .updateStateV0({
          newState: {
            voting: {
              startTs: new anchor.BN(new Date().valueOf() / 1000),
            } as any,
          },
        })
        .accountsPartial({ proposal, proposalConfig })
        .rpc({ skipPreflight: true });
    });

    let voteTestCases = [
      {
        name: "genesis constant 1 position (within genesis)",
        delay: 0, // days
        fastForward: 60, // days
        positions: [
          {
            lockupAmount: 10000,
            periods: 200,
            kind: { constant: {} },
          },
        ],
        expectedVeHnt:
          10000 *
          (GENESIS_MULTIPLIER || 1) *
          (BASELINE + Math.min((SECS_PER_DAY * 200) / MAX_LOCKUP, 1) * SCALE),
      },
      {
        name: "genesis cliff 1 position (within genesis)",
        delay: 0, // days
        fastForward: 60, // days
        positions: [
          {
            lockupAmount: 10000,
            periods: 200,
            kind: { cliff: {} },
          },
        ],
        expectedVeHnt:
          10000 *
          (GENESIS_MULTIPLIER || 1) *
          (BASELINE +
            Math.min((SECS_PER_DAY * (200 - 60)) / MAX_LOCKUP, 1) * SCALE),
      },
      {
        name: "constant 1 positon (outside of genesis)",
        delay: 0, // days
        fastForward: 201, // days
        positions: [
          {
            lockupAmount: 10000,
            periods: 200,
            kind: { constant: {} },
          },
        ],
        expectedVeHnt:
          10000 *
          (BASELINE + Math.min((SECS_PER_DAY * 200) / MAX_LOCKUP, 1) * SCALE),
      },
      {
        name: "cliff 1 position (outside genesis)",
        delay: 7, // days
        fastForward: 60, // days
        positions: [
          {
            lockupAmount: 10000,
            periods: 200,
            kind: { cliff: {} },
          },
        ],
        expectedVeHnt:
          10000 *
          (BASELINE +
            Math.min((SECS_PER_DAY * (200 - 60)) / MAX_LOCKUP, 1) * SCALE),
      },
    ];
    voteTestCases.forEach((testCase) => {
      const depositor = Keypair.generate();
      it("should allow me to vote with " + testCase.name, async () => {
        await program.methods
          .setTimeOffsetV0(new anchor.BN(testCase.delay * SECS_PER_DAY))
          .accountsPartial({ registrar })
          .rpc();

        const instructions: TransactionInstruction[] = [];
        const positions: { position: PublicKey; mint: PublicKey }[] =
          await Promise.all(
            testCase.positions.map((position) =>
              createAndDeposit(
                position.lockupAmount,
                position.periods,
                position.kind,
                depositor
              )
            )
          );

        await program.methods
          .setTimeOffsetV0(
            new anchor.BN(
              (testCase.delay + testCase.fastForward) * SECS_PER_DAY
            )
          )
          .accountsPartial({ registrar })
          .rpc();

        const voteIxs = await Promise.all(
          positions.map(
            async (position) =>
              await program.methods
                .voteV0({
                  choice: 0,
                })
                .accountsPartial({
                  registrar,
                  proposal,
                  proposalConfig,
                  voter: depositor.publicKey,
                  position: position.position,
                  stateController: me,
                  onVoteHook: PublicKey.default,
                })
                .instruction()
          )
        );
        instructions.push(...voteIxs);

        await sendInstructions(provider, instructions, [depositor]);
        const acc = await proposalProgram.account.proposalV0.fetch(proposal!);
        expectBnAccuracy(
          toBN(testCase.expectedVeHnt, 8),
          acc.choices[0].weight,
          0.00001
        );
      });
    });

    describe("with proxy", async () => {
      let delegatee = Keypair.generate();
      let position: PublicKey;
      let mint: PublicKey;
      let proxyAssignment: PublicKey;

      beforeEach(async () => {
        ({ position, mint } = await createAndDeposit(10000, 200));
        const {
          pubkeys: { nextProxyAssignment: proxyAssignmentK },
        } = await proxyProgram.methods
          .assignProxyV0({
            expirationTime: new anchor.BN(new Date().valueOf() / 1000 + 10000),
          })
          .accountsPartial({
            proxyConfig,
            asset: mint,
            recipient: delegatee.publicKey,
          })
          .rpcAndKeys({ skipPreflight: true });

        proxyAssignment = proxyAssignmentK!;
      });

      it("(v0) allows voting on and relinquishing votes on the proposal", async () => {
        const {
          pubkeys: { marker },
        } = await program.methods
          .proxiedVoteV0({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .signers([delegatee])
          .rpcAndKeys({ skipPreflight: true });

        let acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.be.gt(0);
        let markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.deep.eq([0]);

        await program.methods
          .proxiedRelinquishVoteV0({
            choice: 0,
          })
          .accountsPartial({
            mint,
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });

        acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.eq(0);
        markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.be.empty;
        expect(markerA?.weight.toNumber()).to.eq(0);
      });

      it("(v0) allows pays the rent for the marker from registrar if possible", async () => {
        await sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: registrar,
            lamports: LAMPORTS_PER_SOL,
          }),
        ]);
        const registrarBalance = await provider.connection.getBalance(
          registrar
        );
        const positionLamports =
          (await provider.connection.getAccountInfo(position))?.lamports || 0;
        const {
          pubkeys: { marker },
        } = await program.methods
          .proxiedVoteV0({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .signers([delegatee])
          .rpcAndKeys({ skipPreflight: true });

        let acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.be.gt(0);
        let markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.rentRefund?.toBase58()).to.eq(registrar.toBase58());
        const registrarBalance2 = await provider.connection.getBalance(
          registrar
        );
        const positionLamportsNew =
          (await provider.connection.getAccountInfo(position))?.lamports || 0;
        const spentLamports =
          ((await provider.connection.getAccountInfo(marker! as PublicKey))
            ?.lamports || 0) +
          (positionLamportsNew - positionLamports);
        expect(registrarBalance2).to.eq(registrarBalance - spentLamports);
      });

      it("(v1) allows voting on and relinquishing votes on the proposal", async () => {
        await program.methods
          .proxiedVoteV1({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            voter: delegatee.publicKey,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });

        const {
          pubkeys: { marker },
        } = await program.methods
          .countProxyVoteV0()
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpcAndKeys({ skipPreflight: true });

        let acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.be.gt(0);
        let markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.deep.eq([0]);

        await program.methods
          .proxiedRelinquishVoteV1({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            voter: delegatee.publicKey,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });

        await program.methods
          .countProxyVoteV0()
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpcAndKeys({ skipPreflight: true });

        acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.eq(0);
        markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.be.empty;
        expect(markerA?.weight.toNumber()).to.eq(0);
      });

      it("(v1) clears the marker weight when the recount leaves no choices", async () => {
        await program.methods
          .setTimeOffsetV0(new anchor.BN(0))
          .accountsPartial({ registrar })
          .rpc();

        const vote = async (choice: number) => {
          await program.methods
            .proxiedVoteV1({ choice })
            .accountsPartial({
              proposal,
              voter: delegatee.publicKey,
            })
            .signers([delegatee])
            .rpc({ skipPreflight: true });
          return count();
        };
        const relinquish = async (choice: number) => {
          await program.methods
            .proxiedRelinquishVoteV1({ choice })
            .accountsPartial({
              proposal,
              voter: delegatee.publicKey,
            })
            .signers([delegatee])
            .rpc({ skipPreflight: true });
          return count();
        };
        const count = async () => {
          const {
            pubkeys: { marker },
          } = await program.methods
            .countProxyVoteV0()
            .accountsPartial({
              proposal,
              position,
              voter: delegatee.publicKey,
              proxyAssignment,
              proposalConfig,
              stateController: me,
              onVoteHook: PublicKey.default,
            })
            .rpcAndKeys({ skipPreflight: true });
          return program.account.voteMarkerV0.fetch(marker! as PublicKey);
        };

        const voted = await vote(0);
        expect(voted.choices).to.deep.eq([0]);
        expect(voted.weight.gtn(0)).to.be.true;

        const relinquished = await relinquish(0);
        expect(relinquished.choices).to.be.empty;
        expect(relinquished.weight.toNumber()).to.eq(0);

        // The next vote takes a fresh weight from the decayed position.
        await program.methods
          .setTimeOffsetV0(new anchor.BN(100 * SECS_PER_DAY))
          .accountsPartial({ registrar })
          .rpc();

        const revoted = await vote(0);
        expect(revoted.choices).to.deep.eq([0]);
        expect(revoted.weight.gtn(0)).to.be.true;
        expect(revoted.weight.lt(voted.weight)).to.be.true;

        const acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.eq(revoted.weight)).to.be.true;

        await program.methods
          .setTimeOffsetV0(new anchor.BN(0))
          .accountsPartial({ registrar })
          .rpc();
      });

      it("(v1) allows pays the rent for the marker from registrar if possible", async () => {
        await sendInstructions(provider, [
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: registrar,
            lamports: LAMPORTS_PER_SOL,
          }),
        ]);
        const registrarBalance = await provider.connection.getBalance(
          registrar
        );
        const positionBalance = await provider.connection.getBalance(position);
        await program.methods
          .proxiedVoteV1({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            voter: delegatee.publicKey,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });
        const {
          pubkeys: { marker },
        } = await program.methods
          .countProxyVoteV0()
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpcAndKeys({ skipPreflight: true });

        let acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.be.gt(0);
        let markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.rentRefund?.toBase58()).to.eq(registrar.toBase58());
        const registrarBalance2 = await provider.connection.getBalance(
          registrar
        );
        const positionBalance2 = await provider.connection.getBalance(position);
        const spentLamports =
          ((await provider.connection.getAccountInfo(marker! as PublicKey))
            ?.lamports || 0) +
          (positionBalance2 - positionBalance);
        expect(registrarBalance2).to.eq(registrarBalance - spentLamports);
      });

      it("allows earlier proxies to change the vote", async () => {
        await program.methods
          .proxiedVoteV1({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            voter: delegatee.publicKey,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });
        const {
          pubkeys: { marker },
        } = await program.methods
          .countProxyVoteV0()
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpcAndKeys({ skipPreflight: true });

        let acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.be.gt(0);
        let markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.deep.eq([0]);
        expect(markerA?.proxyIndex).to.eq(1);

        await program.methods
          .proxiedRelinquishVoteV1({
            choice: 0,
          })
          .accountsPartial({
            proposal,
            voter: delegatee.publicKey,
          })
          .signers([delegatee])
          .rpc({ skipPreflight: true });
        await program.methods
          .countProxyVoteV0()
          .accountsPartial({
            proposal,
            position,
            voter: delegatee.publicKey,
            proxyAssignment,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpc({ skipPreflight: true });

        acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[0].weight.toNumber()).to.eq(0);
        markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices || []).to.be.empty;

        await program.methods
          .voteV0({
            choice: 1,
          })
          .accountsPartial({
            mint,
            proposal,
            proposalConfig,
            position,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpcAndKeys({ skipPreflight: true });

        acct = await proposalProgram.account.proposalV0.fetch(proposal!);
        expect(acct.choices[1].weight.toNumber()).to.be.gt(0);
        markerA = await program.account.voteMarkerV0.fetchNullable(
          marker! as PublicKey
        );
        expect(markerA?.choices).to.deep.eq([1]);
        expect(markerA?.proxyIndex).to.eq(0);
      });

      it("allows the original owner to undelegate", async () => {
        const toUnProxy = proxyAssignmentKey(
          proxyConfig!,
          mint,
          delegatee.publicKey
        )[0];
        const myProxy = proxyAssignmentKey(
          proxyConfig!,
          mint,
          PublicKey.default
        )[0];
        await proxyProgram.methods
          .unassignProxyV0()
          .accountsPartial({
            proxyAssignment: toUnProxy,
            prevProxyAssignment: myProxy,
            currentProxyAssignment: myProxy,
          })
          .rpc({ skipPreflight: true });

        expect(
          (
            await proxyProgram.account.proxyAssignmentV0.fetch(myProxy)
          ).nextVoter.toBase58()
        ).to.eq(PublicKey.default.toBase58());
        expect(
          await proxyProgram.account.proxyAssignmentV0.fetchNullable(toUnProxy)
        ).to.be.null;
      });
    });

    describe("with an active vote", async () => {
      let position: PublicKey;
      let mint: PublicKey;
      let tokenOwnerRecord: PublicKey;
      let voteRecord: PublicKey;
      let voterWeightRecord: PublicKey;

      beforeEach(async () => {
        ({ position, mint } = await createAndDeposit(10000, 200));

        await program.methods
          .voteV0({
            choice: 0,
          })
          .accountsPartial({
            registrar,
            proposal,
            position,
            proposalConfig,
            stateController: me,
            onVoteHook: PublicKey.default,
          })
          .rpc({ skipPreflight: true });
      });

      it("should not allow me to vote twice", async () => {
        // The refusal is what this test reads, so it runs preflight rather than taking the
        // file's skipPreflight. Simulation returns the program's logs with the response, so
        // Anchor raises an AnchorError naming the code; a sent transaction reports through
        // confirmation instead, whose shape varies and which carries no code when it times
        // out. Matching the message pins the name and the number together.
        await expect(
          program.methods
            .voteV0({
              choice: 0,
            })
            .accountsPartial({
              registrar,
              proposal,
              proposalConfig,
              position,
              stateController: me,
              onVoteHook: PublicKey.default,
            })
            .rpc()
        ).to.eventually.be.rejectedWith(
          /Error Code: NftAlreadyVoted\. Error Number: 6044\./
        );
      });

      it("doesn't allow transferring", async () => {
        const voter = Keypair.generate();
        const instructions: TransactionInstruction[] = [];
        instructions.push(
          createAssociatedTokenAccountInstruction(
            me,
            await getAssociatedTokenAddress(mint, voter.publicKey),
            voter.publicKey,
            mint
          ),
          await createTransferInstruction(
            await getAssociatedTokenAddress(mint, me),
            await getAssociatedTokenAddress(mint, voter.publicKey),
            me,
            1
          )
        );

        try {
          await sendInstructions(provider, instructions);
        } catch (e: any) {
          console.log(e);
          expect(e.InstructionError[1].Custom).to.eq(17);
        }
      });

      it("should allow me to relinquish my vote", async () => {
        const instructions: TransactionInstruction[] = [];
        instructions.push(
          await program.methods
            .relinquishVoteV1({
              choice: 0,
            })
            .accountsPartial({
              proposal,
              position,
              stateController: me,
              onVoteHook: PublicKey.default,
              proposalConfig,
              registrar,
            })
            .instruction()
        );
        await sendInstructions(provider, instructions);
        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(0);
      });

      it("should not allow me to move tokens to another position while vote is active", async () => {
        const { position: newPos } = await createAndDeposit(10, 185);
        await expect(
          program.methods
            .transferV0({ amount: toBN(10, 8) })
            .accountsPartial({
              sourcePosition: position,
              targetPosition: newPos,
              depositMint: hntMint,
            })
            .rpc()
        ).to.eventually.be.rejectedWith(
          "AnchorError caused by account: source_position. Error Code: ActiveVotesExist. Error Number: 6055. Error Message: Cannot change a position while active votes exist."
        );
      });

      it("lets the realm authority repair the active vote count of a position", async () => {
        await program.methods
          .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 1 })
          .accounts({ position })
          .rpc({ skipPreflight: true });

        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(0);
      });

      it("does not repair the active vote count when it changed since the repair was prepared", async () => {
        // This refusal is what the test reads, so it runs preflight. See "should not allow me
        // to vote twice".
        await expect(
          program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 2 })
            .accounts({ position })
            .rpc()
        ).to.eventually.be.rejectedWith(
          /Error Code: NumActiveVotesChanged\. Error Number: 6063\./
        );

        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(1);
      });

      it("does not let a repair raise the active vote count of a position", async () => {
        // This refusal is what the test reads, so it runs preflight. See "should not allow me
        // to vote twice".
        await expect(
          program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 2, expectedNumActiveVotes: 1 })
            .accounts({ position })
            .rpc()
        ).to.eventually.be.rejectedWith(
          /Error Code: NumActiveVotesRaised\. Error Number: 6064\./
        );

        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(1);
      });

      it("does not repair the active vote count of a position in another registrar", async () => {
        // A second registrar under the same realm authority.
        const {
          instruction: createOtherRegistrar,
          pubkeys: { registrar: otherRegistrar },
        } = await program.methods
          .initializeRegistrarV0({
            positionUpdateAuthority: null,
          })
          .accountsPartial({
            realm,
            realmGoverningTokenMint: await createMint(provider, 8, me, me),
            proxyConfig,
          })
          .prepare();
        await sendInstructions(provider, [
          createOtherRegistrar,
          SystemProgram.transfer({
            fromPubkey: me,
            toPubkey: otherRegistrar!,
            lamports: LAMPORTS_PER_SOL,
          }),
        ]);

        // This refusal is what the test reads, so it runs preflight. See "should not allow me
        // to vote twice".
        await expect(
          program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 1 })
            .accountsPartial({ position, registrar: otherRegistrar })
            .rpc()
        ).to.eventually.be.rejectedWith(
          /Error Code: ConstraintHasOne\. Error Number: 2001\./
        );

        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(1);
      });

      it("does not let another signer repair the active vote count of a position", async () => {
        const other = Keypair.generate();
        // This refusal is what the test reads, so it runs preflight. See "should not allow me
        // to vote twice".
        await expect(
          program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 1 })
            // Anchor resolves the realm authority from the registrar, so the test passes it.
            .accountsPartial({ position, realmAuthority: other.publicKey })
            .signers([other])
            .rpc()
        ).to.eventually.be.rejectedWith(
          /Error Code: ConstraintHasOne\. Error Number: 2001\./
        );

        const positionAcc = await program.account.positionV0.fetch(position);
        expect(positionAcc.numActiveVotes).to.equal(1);
      });

      describe("after the proposal ends", () => {
        let marker: PublicKey;

        beforeEach(async () => {
          marker = voteMarkerKey(mint, proposal!)[0];
          await proposalProgram.methods
            .updateStateV0({ newState: { cancelled: {} } })
            .accountsPartial({ proposal, proposalConfig })
            .rpc({ skipPreflight: true });
        });

        it("relinquishes an expired vote on the marker's position", async () => {
          await program.methods
            .relinquishExpiredVoteV0()
            .accounts({ marker, position, proposal: proposal!, rentRefund: me })
            .rpc({ skipPreflight: true });

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to.be
            .null;
          const positionAcc = await program.account.positionV0.fetch(position);
          expect(positionAcc.numActiveVotes).to.equal(0);
        });

        it("relinquishes an expired vote after the position closes", async () => {
          // A position with an active vote does not close, so the realm authority clears the
          // count first.
          await program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 1 })
            .accounts({ position })
            .rpc({ skipPreflight: true });
          await program.methods
            .setTimeOffsetV0(new anchor.BN(201 * SECS_PER_DAY))
            .accountsPartial({ registrar })
            .rpc({ skipPreflight: true });
          await program.methods
            .withdrawV0({ amount: toBN(10000, 8) })
            .accountsPartial({ position, depositMint: hntMint })
            .rpc({ skipPreflight: true });
          await program.methods
            .closePositionV0()
            .accountsPartial({ position })
            .rpc({ skipPreflight: true });
          expect(await program.account.positionV0.fetchNullable(position)).to.be
            .null;

          await program.methods
            .relinquishExpiredVoteV0()
            .accounts({ marker, position, proposal: proposal!, rentRefund: me })
            .rpc({ skipPreflight: true });

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to.be
            .null;
        });

        it("lets me withdraw after an expired vote is relinquished", async () => {
          await program.methods
            .setTimeOffsetV0(new anchor.BN(201 * SECS_PER_DAY))
            .accountsPartial({ registrar })
            .rpc({ skipPreflight: true });
          // The lockup is over, so only the expired vote holds the tokens. This refusal is
          // what the test reads, so it runs preflight. See "should not allow me to vote twice".
          await expect(
            program.methods
              .withdrawV0({ amount: toBN(10000, 8) })
              .accountsPartial({ position, depositMint: hntMint })
              .rpc()
          ).to.eventually.be.rejectedWith(
            /caused by account: position\. Error Code: ConstraintRaw\. Error Number: 2003\./
          );

          await program.methods
            .relinquishExpiredVoteV0()
            .accounts({ marker, position, proposal: proposal!, rentRefund: me })
            .rpc({ skipPreflight: true });
          await program.methods
            .withdrawV0({ amount: toBN(10000, 8) })
            .accountsPartial({ position, depositMint: hntMint })
            .rpc({ skipPreflight: true });

          const positionAcc = await program.account.positionV0.fetch(position);
          expect(positionAcc.amountDepositedNative.toNumber()).to.equal(0);
        });

        // These refusals are what the tests read, so they run preflight. See "should not allow
        // me to vote twice".
        it("does not relinquish an expired vote on a position whose count is already 0", async () => {
          await program.methods
            .repairNumActiveVotesV0({ numActiveVotes: 0, expectedNumActiveVotes: 1 })
            .accounts({ position })
            .rpc({ skipPreflight: true });

          await expect(
            program.methods
              .relinquishExpiredVoteV0()
              .accounts({ marker, position, proposal: proposal!, rentRefund: me })
              .rpc()
          ).to.eventually.be.rejectedWith(
            /Error Code: ArithmeticError\. Error Number: 6062\./
          );

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to
            .not.be.null;
        });

        it("does not relinquish an expired vote without the marker's position", async () => {
          await expect(
            program.methods
              .relinquishExpiredVoteV0()
              .accounts({
                marker,
                position: Keypair.generate().publicKey,
                proposal: proposal!,
                rentRefund: me,
              })
              .rpc()
          ).to.eventually.be.rejectedWith(
            /Error Code: InvalidPosition\. Error Number: 6061\./
          );

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to
            .not.be.null;
          const positionAcc = await program.account.positionV0.fetch(position);
          expect(positionAcc.numActiveVotes).to.equal(1);
        });

        it("does not relinquish an expired vote on another position", async () => {
          const { position: otherPosition } = await createAndDeposit(10, 200);
          await expect(
            program.methods
              .relinquishExpiredVoteV0()
              .accounts({
                marker,
                position: otherPosition,
                proposal: proposal!,
                rentRefund: me,
              })
              .rpc()
          ).to.eventually.be.rejectedWith(
            /Error Code: InvalidPosition\. Error Number: 6061\./
          );

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to
            .not.be.null;
        });

        it("does not relinquish an expired vote on an account that another program owns", async () => {
          await expect(
            program.methods
              .relinquishExpiredVoteV0()
              .accounts({
                marker,
                // The token program owns the mint, and the mint holds data.
                position: mint,
                proposal: proposal!,
                rentRefund: me,
              })
              .rpc()
          ).to.eventually.be.rejectedWith(
            /Error Code: InvalidPosition\. Error Number: 6061\./
          );

          expect(await program.account.voteMarkerV0.fetchNullable(marker)).to
            .not.be.null;
          const positionAcc = await program.account.positionV0.fetch(position);
          expect(positionAcc.numActiveVotes).to.equal(1);
        });
      });
    });
  });

  describe("with position", async () => {
    let position: PublicKey;

    beforeEach(async () => {
      ({ position } = await createAndDeposit(100, 184));
    });

    it("should allow me to withdraw and close a position after lockup", async () => {
      await program.methods
        .setTimeOffsetV0(new anchor.BN(185 * SECS_PER_DAY))
        .accountsPartial({ registrar })
        .rpc({ skipPreflight: true });

      await program.methods
        .withdrawV0({ amount: toBN(100, 8) })
        .accountsPartial({ position, depositMint: hntMint })
        .rpc({ skipPreflight: true });

      const positionAccount = await program.account.positionV0.fetch(position);
      expect(positionAccount.amountDepositedNative.toNumber()).to.equal(0);

      await program.methods
        .closePositionV0()
        .accountsPartial({ position })
        .rpc();
      expect(await program.account.positionV0.fetchNullable(position)).to.be
        .null;
    });

    it("allows transfers for ledger users", async () => {
      const approver = loadKeypair(__dirname + "/keypairs/approver-test.json");
      const to = Keypair.generate();

      const positionAccount = await program.account.positionV0.fetch(position);
      const mint = positionAccount.mint;

      await program.methods
        .ledgerTransferPositionV0()
        .accountsPartial({
          to: to.publicKey,
          position,
          mint,
          approver: approver.publicKey,
        })
        .signers([approver, to])
        .rpc({ skipPreflight: true });

      const toBalance = await provider.connection.getTokenAccountBalance(
        getAssociatedTokenAddressSync(mint, to.publicKey)
      );
      expect(toBalance.value.uiAmount).to.equal(1);
    });

    it("allows position transfers", async () => {
      const to = Keypair.generate();

      const positionAccount = await program.account.positionV0.fetch(position);
      const mint = positionAccount.mint;

      await program.methods
        .transferPositionV0()
        .accountsPartial({
          to: to.publicKey,
          position,
          mint,
        })
        .rpc({ skipPreflight: true });

      const toBalance = await provider.connection.getTokenAccountBalance(
        getAssociatedTokenAddressSync(mint, to.publicKey)
      );
      expect(toBalance.value.uiAmount).to.equal(1);
    });

    it("should not allow me to withdraw a position before lockup", async () => {
      await expect(
        program.methods
          .withdrawV0({ amount: toBN(100, 8) })
          .accountsPartial({ position, depositMint: hntMint })
          .rpc()
      ).to.be.rejected;
    });

    it("should not allow me to withdraw a constant position after its periods pass", async () => {
      const { position: constantPosition } = await createAndDeposit(100, 184, {
        constant: {},
      });
      await program.methods
        .setTimeOffsetV0(new anchor.BN(185 * SECS_PER_DAY))
        .accountsPartial({ registrar })
        .rpc({ skipPreflight: true });

      await expect(
        program.methods
          .withdrawV0({ amount: toBN(100, 8) })
          .accountsPartial({ position: constantPosition, depositMint: hntMint })
          .rpc()
      ).to.be.rejectedWith("InsufficientUnlockedTokens");
    });

    it("should allow me to extend my lockup", async () => {
      await program.methods
        .resetLockupV0({
          kind: { constant: {} },
          periods: 185,
        })
        .accountsPartial({
          position,
        })
        .rpc({ skipPreflight: true });

      const positionAcc = await program.account.positionV0.fetch(position);
      expect(Boolean(positionAcc.lockup.kind.constant)).to.be.true;
      expect(
        positionAcc.lockup.endTs.sub(positionAcc.lockup.startTs).toNumber()
      ).to.equal(185 * SECS_PER_DAY);
    });

    it("should allow me to move tokens to a position with a greater or equal lockup", async () => {
      const { position: newPos } = await createAndDeposit(10, 185);
      await program.methods
        .transferV0({ amount: toBN(10, 8) })
        .accountsPartial({
          sourcePosition: position,
          targetPosition: newPos,
          depositMint: hntMint,
        })
        .rpc({ skipPreflight: true });

      const newPosAcc = await program.account.positionV0.fetch(newPos);
      const oldPosAcc = await program.account.positionV0.fetch(position);
      expect(newPosAcc.amountDepositedNative.toNumber()).to.equal(
        toBN(20, 8).toNumber()
      );
      expect(oldPosAcc.amountDepositedNative.toNumber()).to.equal(
        toBN(90, 8).toNumber()
      );
    });
  });
});
