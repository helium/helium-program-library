import * as anchor from "@anchor-lang/core";
import { VoterStakeRegistry } from "@helium/idls/lib/types/voter_stake_registry";
import { organizationKey } from "@helium/organization-sdk";
import { init as initProposal } from "@helium/proposal-sdk";
import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { getAccount } from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import b58 from "bs58";
import os from "os";
import yargs from "yargs/yargs";
import { HELIUM_REGISTRAR_NAMESPACES } from "./update-registrar-namespace";
import { loadKeypair } from "./utils";

type VoteMarkerV0 = anchor.IdlAccounts<VoterStakeRegistry>["voteMarkerV0"] & {
  address: PublicKey;
};

const HELIUM_RPC_URL = "https://solana-rpc.web.helium.io";
const LOCAL_RPC_URL = "http://127.0.0.1:8899";

// Prints each position whose active vote count does not equal the number of choices on its
// live vote markers. A position with a count above that number cannot withdraw, close or
// transfer.
async function checkActiveVotes(url: string) {
  // This mode sends no transactions, so it needs no funded wallet.
  const provider = new anchor.AnchorProvider(
    new Connection(url),
    new anchor.Wallet(Keypair.generate()),
    {}
  );
  const hvsrProgram = await initVsr(provider);
  const allPositions = await hvsrProgram.account.positionV0.all();
  const positions = allPositions.filter((p) => p.account.numActiveVotes > 0);
  const markerChoicesByMint = new Map<string, number>();
  for (const { account } of await hvsrProgram.account.voteMarkerV0.all()) {
    if (account.deprecatedRelinquished) continue;
    const mint = account.mint.toBase58();
    markerChoicesByMint.set(
      mint,
      (markerChoicesByMint.get(mint) ?? 0) + account.choices.length
    );
  }

  const mismatches: Record<string, string | number>[] = [];
  for (const { publicKey, account } of allPositions) {
    const markerChoices = markerChoicesByMint.get(account.mint.toBase58()) ?? 0;
    if (account.numActiveVotes === markerChoices) continue;

    const holder = (
      await provider.connection.getTokenLargestAccounts(account.mint)
    ).value.find((h) => h.amount === "1");
    const owner = holder
      ? (await getAccount(provider.connection, holder.address)).owner.toBase58()
      : "unknown";
    mismatches.push({
      position: publicKey.toBase58(),
      mint: account.mint.toBase58(),
      registrar: account.registrar.toBase58(),
      owner,
      numActiveVotes: account.numActiveVotes,
      markerChoices,
    });
  }
  console.table(mismatches);

  const stuck = mismatches.filter((m) => m.numActiveVotes > m.markerChoices);
  console.log(
    `${allPositions.length} positions, ${positions.length} with active votes, ` +
      `${mismatches.length} with a count that does not equal their vote marker choices`
  );
  console.log(
    `Count above the vote marker choices (stuck position): ${stuck.length}\n` +
      `Count below the vote marker choices: ${mismatches.length - stuck.length}`
  );
}

// Returns the vote markers on `registrar` whose proposal is not in `proposalNamespace`. A
// proposal with no account is in no namespace.
export const foreignVoteMarkers = <
  M extends { registrar: PublicKey; proposal: PublicKey },
>({
  markers,
  registrar,
  proposalNamespace,
  namespaceByProposal,
}: {
  markers: M[];
  registrar: PublicKey;
  proposalNamespace: PublicKey;
  namespaceByProposal: Map<string, PublicKey | null>;
}): M[] =>
  markers.filter(
    (marker) =>
      marker.registrar.equals(registrar) &&
      !namespaceByProposal
        .get(marker.proposal.toBase58())
        ?.equals(proposalNamespace)
  );

// Prints each vote marker on a Helium registrar whose proposal is outside the proposal
// namespace of that registrar, and the lamports of each registrar with its rent floor.
const detectForeignMarkers = async (url: string) => {
  // This mode sends no transactions, so it needs no funded wallet.
  const provider = new anchor.AnchorProvider(
    new Connection(url),
    new anchor.Wallet(Keypair.generate()),
    {}
  );
  const hvsrProgram = await initVsr(provider);
  const proposalProgram = await initProposal(provider);
  const markers = (await hvsrProgram.account.voteMarkerV0.all()).map(
    ({ publicKey, account }) => ({ ...account, address: publicKey })
  );
  const proposalKeys = Array.from(
    new Set(markers.map((marker) => marker.proposal.toBase58()))
  );
  const proposals =
    await proposalProgram.account.proposalV0.fetchMultiple(proposalKeys);
  const proposalByKey = new Map(
    proposalKeys.map((key, index) => [key, proposals[index]])
  );
  const namespaceByProposal = new Map(
    proposalKeys.map((key, index) => [key, proposals[index]?.namespace ?? null])
  );

  for (const {
    name,
    registrar,
    proposalNamespace,
  } of HELIUM_REGISTRAR_NAMESPACES) {
    const foreign = foreignVoteMarkers({
      markers,
      registrar,
      proposalNamespace,
      namespaceByProposal,
    });
    console.table(
      foreign.map((marker) => {
        const proposal = proposalByKey.get(marker.proposal.toBase58());
        return {
          marker: marker.address.toBase58(),
          mint: marker.mint.toBase58(),
          proposal: marker.proposal.toBase58(),
          proposalNamespace: proposal
            ? proposal.namespace.toBase58()
            : "no account",
          proposalState: proposal
            ? Object.keys(proposal.state)[0]
            : "no account",
          rentRefund: marker.rentRefund.toBase58(),
          rentRefundIsRegistrar: marker.rentRefund.equals(registrar),
        };
      })
    );
    const registrarInfo = await provider.connection.getAccountInfo(registrar);
    const balance = registrarInfo
      ? `${
          registrarInfo.lamports
        } lamports, rent floor ${await provider.connection.getMinimumBalanceForRentExemption(
          registrarInfo.data.length
        )}`
      : "no account";
    console.log(
      `${name} registrar ${registrar.toBase58()} (${balance}): ` +
        `${
          markers.filter((marker) => marker.registrar.equals(registrar)).length
        } vote markers, ` +
        `${
          foreign.length
        } on a proposal outside the namespace ${proposalNamespace.toBase58()}`
    );
  }
};

export async function run(args: any = process.argv) {
  const yarg = yargs(args).options({
    wallet: {
      alias: "k",
      describe: "Anchor wallet keypair",
      default: `${os.homedir()}/.config/solana/id.json`,
    },
    url: {
      alias: "u",
      type: "string",
      describe: `The solana url. Defaults to ${LOCAL_RPC_URL}, or to ${HELIUM_RPC_URL} with --checkActiveVotes or --detectForeignMarkers`,
    },
    outputPath: {
      type: "string",
      describe: "The path to the output file",
      default: "vote-markers.json",
    },
    checkActiveVotes: {
      type: "boolean",
      describe:
        "Read only. Print each position whose active vote count does not equal the choices on its live vote markers",
      default: false,
    },
    detectForeignMarkers: {
      type: "boolean",
      describe:
        "Read only. Print each vote marker on a Helium registrar whose proposal is outside the proposal namespace of that registrar",
      default: false,
    },
  });

  const argv = await yarg.argv;
  if (argv.checkActiveVotes && argv.detectForeignMarkers) {
    throw new Error(
      "Pass only one of --checkActiveVotes and --detectForeignMarkers"
    );
  }
  if (argv.checkActiveVotes) {
    return checkActiveVotes(argv.url ?? HELIUM_RPC_URL);
  }
  if (argv.detectForeignMarkers) {
    return detectForeignMarkers(argv.url ?? HELIUM_RPC_URL);
  }

  const url = argv.url ?? LOCAL_RPC_URL;
  process.env.ANCHOR_WALLET = argv.wallet;
  process.env.ANCHOR_PROVIDER_URL = url;
  anchor.setProvider(anchor.AnchorProvider.local(url));

  const provider = anchor.getProvider() as anchor.AnchorProvider;
  const wallet = new anchor.Wallet(loadKeypair(argv.wallet));
  const hvsrProgram = await initVsr(provider);
  const proposalProgram = await initProposal(provider);
  let myOrgs = new Set(
    [
      organizationKey("Helium")[0],
      organizationKey("Helium MOBILE")[0],
      organizationKey("Helium IOT")[0],
    ].map((k) => k.toBase58())
  );
  const proposals = (await proposalProgram.account.proposalV0.all()).filter(
    (p) => myOrgs.has(p.account.namespace.toBase58())
  );

  // Track votes in a map: proposalKey -> voter marker id --> VoteMarkerV0
  const votesByProposal = new Map<string, Map<string, VoteMarkerV0>>();
  for (const proposal of proposals) {
    votesByProposal.set(proposal.publicKey.toBase58(), new Map());
  }

  // Add position cache
  const positionCache = new Map<string, { mint: PublicKey }>();

  for (const proposal of proposals) {
    console.log(`Getting vote markers for ${proposal.publicKey.toBase58()}`);

    let signatures: anchor.web3.ConfirmedSignatureInfo[] = [];
    let lastSig: string | undefined = undefined;

    // // Keep fetching until we get all signatures
    while (true) {
      const sigs = await provider.connection.getSignaturesForAddress(
        proposal.publicKey,
        { before: lastSig, limit: 1000 },
        "finalized"
      );

      if (sigs.length === 0) break;

      signatures.push(...sigs);
      lastSig = sigs[sigs.length - 1].signature;

      // If we got less than 1000, we've hit the end
      if (sigs.length < 1000) break;
    }

    console.log("signatures", signatures.length);

    const hvsrCoder = new anchor.BorshInstructionCoder(hvsrProgram.idl);
    const proposalCoder = new anchor.BorshInstructionCoder(proposalProgram.idl);

    // Process signatures in chunks of 100
    const chunkSize = 100;
    signatures = signatures.reverse();
    for (let i = 0; i < signatures.length; i += chunkSize) {
      const chunk = signatures.slice(i, i + chunkSize);
      const txs = await provider.connection.getTransactions(
        chunk.map((sig) => sig.signature),
        { maxSupportedTransactionVersion: 1, commitment: "finalized" }
      );

      for (const tx of txs) {
        if (!tx?.meta || tx.meta.err) continue;

        let message = tx.transaction.message;
        let index = -1;
        for (const ix of message.compiledInstructions) {
          index++;
          try {
            // Check if instruction is from VSR program
            if (
              message.staticAccountKeys[ix.programIdIndex].toBase58() !==
              hvsrProgram.programId.toBase58()
            )
              continue;

            let decoded = hvsrCoder.decode(Buffer.from(ix.data));

            if (!decoded) continue;

            let formatted = hvsrCoder.format(
              decoded,
              ix.accountKeyIndexes.map((i) => {
                return {
                  pubkey: message.staticAccountKeys[i] || PublicKey.default,
                  isSigner: false,
                  isWritable: false,
                };
              })
            );

            if (!formatted) continue;

            // Handle vote instruction
            if (decoded.name === "voteV0") {
              const voter = formatted.accounts.find(
                (acc) => acc.name === "Voter"
              )?.pubkey;
              const registrar = formatted.accounts.find(
                (acc) => acc.name === "Registrar"
              )?.pubkey;
              const mint = formatted.accounts.find(
                (acc) => acc.name === "Mint"
              )?.pubkey;
              const proposal = formatted.accounts.find(
                (acc) => acc.name === "Proposal"
              )?.pubkey;
              const marker = formatted.accounts.find(
                (acc) => acc.name === "Marker"
              )?.pubkey;
              const innerIxs = tx.meta.innerInstructions?.find(
                (ix) => ix.index === index
              );
              const innerVoteIx = innerIxs?.instructions.find(
                (ix) =>
                  message.staticAccountKeys[ix.programIdIndex]?.toBase58() ===
                  proposalProgram.programId.toBase58()
              );
              const innerVoteDecoded = proposalCoder.decode(
                Buffer.from(b58.decode(innerVoteIx?.data || ""))
              );
              if (!innerVoteDecoded) {
                console.log(
                  "innerVoteDecoded missing",
                  index,
                  tx.meta.innerInstructions,
                  innerVoteIx,
                  innerIxs,
                  chunk
                );
              }
              // @ts-ignore
              let { weight, choice } = innerVoteDecoded!.data.args;
              let propMap = votesByProposal.get(proposal!.toBase58());

              let voteMarker = propMap!.get(marker!.toBase58());
              if (!voteMarker) {
                voteMarker = {
                  address: marker,
                  voter,
                  registrar,
                  proposal,
                  mint,
                  // @ts-ignore
                  choices: [choice],
                  weight: weight,
                  bumpSeed: 0,
                  deprecatedRelinquished: false,
                  proxyIndex: 0,
                  rentRefund: PublicKey.default,
                } as VoteMarkerV0;
              }
              if (!voteMarker.choices.some((c) => c === choice)) {
                voteMarker.choices.push(choice);
              }
              if (!voteMarker.weight.eq(weight)) {
                voteMarker.weight = weight;
              }
              propMap!.set(marker!.toBase58(), voteMarker);
            } else if (decoded.name === "proxiedVoteV0") {
              const voter = formatted.accounts.find(
                (acc) => acc.name === "Voter"
              )?.pubkey;
              const position = formatted.accounts.find(
                (acc) => acc.name === "Position"
              )?.pubkey;
              const registrar = formatted.accounts.find(
                (acc) => acc.name === "Registrar"
              )?.pubkey;
              const proposal = formatted.accounts.find(
                (acc) => acc.name === "Proposal"
              )?.pubkey;
              const marker = formatted.accounts.find(
                (acc) => acc.name === "Marker"
              )?.pubkey;

              // Use cache for position lookup
              let mint: PublicKey;
              if (position) {
                const positionKey = position.toBase58();
                if (!positionCache.has(positionKey)) {
                  const posData =
                    await hvsrProgram.account.positionV0.fetchNullable(
                      position
                    );
                  positionCache.set(positionKey, {
                    mint: posData?.mint || PublicKey.default,
                  });
                }
                mint = positionCache.get(positionKey)!.mint;
              } else {
                mint = PublicKey.default;
              }

              const innerIxs = tx.meta.innerInstructions?.find(
                (ix) => ix.index === index
              );
              const innerVoteIx = innerIxs?.instructions.find(
                (ix) =>
                  message.staticAccountKeys[ix.programIdIndex]?.toBase58() ===
                  proposalProgram.programId.toBase58()
              );
              const innerVoteDecoded = proposalCoder.decode(
                Buffer.from(b58.decode(innerVoteIx?.data || ""))
              );
              if (!innerVoteDecoded) {
                console.log(
                  "innerVoteDecoded missing",
                  index,
                  tx.meta.innerInstructions,
                  innerVoteIx,
                  innerIxs,
                  chunk
                );
              }
              // @ts-ignore
              let { weight, choice } = innerVoteDecoded!.data.args;
              let propMap = votesByProposal.get(proposal!.toBase58());
              let voteMarker = propMap!.get(marker!.toBase58());
              if (!voteMarker) {
                voteMarker = {
                  address: marker,
                  voter,
                  registrar,
                  proposal,
                  mint,
                  // @ts-ignore
                  choices: [choice],
                  weight,
                  bumpSeed: 0,
                  deprecatedRelinquished: false,
                  proxyIndex: 0,
                  rentRefund: PublicKey.default,
                } as VoteMarkerV0;
              }
              if (!voteMarker.choices.some((c) => c === choice)) {
                voteMarker.choices.push(choice);
              }
              if (!voteMarker.weight.eq(weight)) {
                voteMarker.weight = weight;
              }
              propMap!.set(marker!.toBase58(), voteMarker);
            } else if (decoded.name === "countProxyVoteV0") {
              const voter = formatted.accounts.find(
                (acc) => acc.name === "Voter"
              )?.pubkey;
              const position = formatted.accounts.find(
                (acc) => acc.name === "Position"
              )?.pubkey;
              const registrar = formatted.accounts.find(
                (acc) => acc.name === "Registrar"
              )?.pubkey;
              const proposal = formatted.accounts.find(
                (acc) => acc.name === "Proposal"
              )?.pubkey;
              const marker = formatted.accounts.find(
                (acc) => acc.name === "Marker"
              )?.pubkey;

              // Use cache for position lookup
              let mint: PublicKey;
              if (position) {
                const positionKey = position.toBase58();
                if (!positionCache.has(positionKey)) {
                  const posData =
                    await hvsrProgram.account.positionV0.fetchNullable(
                      position
                    );
                  positionCache.set(positionKey, {
                    mint: posData?.mint || PublicKey.default,
                  });
                }
                mint = positionCache.get(positionKey)!.mint;
              } else {
                mint = PublicKey.default;
              }

              const innerIxs = tx.meta.innerInstructions?.find(
                (ix) => ix.index === index
              );
              const innerVoteIxs = innerIxs?.instructions.filter(
                (ix) =>
                  message.staticAccountKeys[ix.programIdIndex]?.toBase58() ===
                  proposalProgram.programId.toBase58()
              );
              if (!innerVoteIxs) continue;
              for (const innerVoteIx of innerVoteIxs) {
                const innerVoteDecoded = proposalCoder.decode(
                  Buffer.from(b58.decode(innerVoteIx?.data || ""))
                );
                if (!innerVoteDecoded) {
                  console.log(
                    "innerVoteDecoded missing",
                    index,
                    tx.meta.innerInstructions,
                    innerVoteIx,
                    innerIxs,
                    chunk
                  );
                }
                // @ts-ignore
                let { weight, choice } = innerVoteDecoded!.data.args;
                let propMap = votesByProposal.get(proposal!.toBase58());
                let voteMarker = propMap!.get(marker!.toBase58());

                if (!voteMarker) {
                  voteMarker = {
                    address: marker,
                    voter,
                    registrar,
                    proposal,
                    mint,
                    // @ts-ignore
                    choices: [choice],
                    weight,
                    bumpSeed: 0,
                    deprecatedRelinquished: false,
                    proxyIndex: 0,
                    rentRefund: PublicKey.default,
                  } as VoteMarkerV0;
                }
                if (!voteMarker.choices.some((c) => c === choice)) {
                  voteMarker.choices.push(choice);
                }
                if (!voteMarker.weight.eq(weight)) {
                  voteMarker.weight = weight;
                }
                propMap!.set(marker!.toBase58(), voteMarker);
              }
            } else if (
              decoded.name === "relinquishVoteV1" ||
              decoded.name === "proxiedRelinquishVoteV0"
            ) {
              const firstIsSigner = message.isAccountSigner(
                ix.accountKeyIndexes[0]
              );
              // HACK: At some point we removed rent refund as first account and made it the last account.
              if (firstIsSigner && decoded.name === "relinquishVoteV1") {
                const len = ix.accountKeyIndexes.length;
                let refund = ix.accountKeyIndexes.shift();
                if (len != 12) {
                  // super legacy
                  ix.accountKeyIndexes.push(refund!);
                }
                decoded = hvsrCoder.decode(Buffer.from(ix.data))!;
                formatted = hvsrCoder.format(
                  decoded!,
                  ix.accountKeyIndexes.map((i) => {
                    return {
                      pubkey: message.staticAccountKeys[i] || PublicKey.default,
                      isSigner: false,
                      isWritable: false,
                    };
                  })
                )!;
              }

              const marker = formatted.accounts.find(
                (acc) => acc.name === "Marker"
              )?.pubkey;
              const proposal = formatted.accounts.find(
                (acc) => acc.name === "Proposal"
              )?.pubkey;
              const propMap = votesByProposal.get(proposal!.toBase58());
              let voteMarker = propMap!.get(marker!.toBase58());
              if (voteMarker) {
                voteMarker.choices = voteMarker.choices.filter(
                  // @ts-ignore
                  (c) => c !== decoded?.data?.args?.choice
                );
                if (voteMarker.choices.length === 0) {
                  propMap!.delete(marker!.toBase58());
                } else {
                  propMap!.set(marker!.toBase58(), voteMarker);
                }
              }
            }
          } catch (e) {
            console.log("error", index, tx.transaction.signatures[0]);
            throw e;
            // Skip instructions that can't be decoded
            continue;
          }
        }
      }
    }
  }

  let flattened = Array.from(votesByProposal.values()).flatMap((markers) => {
    return Array.from(markers.values()).map((marker) => ({
      address: marker.address.toBase58(),
      voter: marker.voter.toBase58(),
      registrar: marker.registrar.toBase58(),
      proposal: marker.proposal.toBase58(),
      mint: marker.mint.toBase58(),
      choices: marker.choices,
      weight: marker.weight.toString(),
      bumpSeed: marker.bumpSeed,
      deprecatedRelinquished: marker.deprecatedRelinquished,
      proxyIndex: marker.proxyIndex,
      rentRefund: marker.rentRefund.toBase58(),
    }));
  });
  // Write results to file
  const fs = require("fs");
  fs.writeFileSync(argv.outputPath, JSON.stringify(flattened, null, 2));
}
