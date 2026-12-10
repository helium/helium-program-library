import { PublicKey } from "@solana/web3.js";
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import {
  init as initProposal,
  PROGRAM_ID as PROPOSAL_PROGRAM_ID,
} from "@helium/proposal-sdk";
import {
  init as initStateController,
  resolutionSettingsKey,
  settings,
} from "@helium/state-controller-sdk";
import {
  init as initOrg,
  organizationKey,
  proposalKey as orgProposalKey,
} from "@helium/organization-sdk";
import { init as initHsd, daoKey } from "@helium/helium-sub-daos-sdk";
import { HNT_MINT } from "@helium/spl-utils";
import { TestCtx } from "./context";
import { sendAndConfirmInstructions } from "./tx";
import { setSurfnetAccount } from "./surfpool";
import BN from "bn.js";

interface CreateProposalOptions {
  name: string;
  choices?: Array<{ name: string; uri: string | null }>;
  maxChoicesPerVoter?: number;
  /** Voting duration in seconds (default: 3600 = 1 hour) */
  votingDurationSecs?: number;
}

export interface ProposalSetup {
  proposalConfig: PublicKey;
  proposal: PublicKey;
  registrar: PublicKey;
  resolutionSettings: PublicKey;
  organization?: PublicKey;
}


/**
 * OrganizationV0 layout (after 8-byte anchor discriminator):
 *   num_proposals: u32          (offset 8)
 *   authority: pubkey           (offset 12)
 *   default_proposal_config: pubkey (offset 44)
 */
const ORG_AUTHORITY_OFFSET = 12;
const ORG_DEFAULT_PROPOSAL_CONFIG_OFFSET = 44;

/**
 * Creates a voting proposal under the real "Helium" organization so it is
 * discoverable by the assignProxies procedure (which scans
 * organizationKey("Helium")'s last 10 proposals).
 *
 * Seizes the forked Helium org by overwriting its `authority` and
 * `default_proposal_config` fields via surfnet_setAccount, then creates the
 * proposal through the organization program using a freshly created config.
 * `startedSecsAgo` lets the caller backdate `startTs` so the voting window
 * (startTs + offsetFromStartTs) can already be in the past while the proposal
 * stays in the Voting state (surfpool does not auto-resolve).
 */
export async function createHeliumOrgVotingProposal(
  ctx: TestCtx,
  options: CreateProposalOptions & { startedSecsAgo?: number }
): Promise<ProposalSetup & { index: number }> {
  const wallet = new Wallet(ctx.payer);
  const provider = new AnchorProvider(
    ctx.connection,
    wallet,
    AnchorProvider.defaultOptions()
  );

  const hsdProgram = await initHsd(provider);
  const proposalProgram = await initProposal(provider);
  const stateControllerProgram = await initStateController(provider);
  const orgProgram = await initOrg(provider);

  const [hntOrg] = organizationKey("Helium");
  const orgAcc = await orgProgram.account.organizationV0.fetch(hntOrg);
  const index = orgAcc.numProposals;

  const [daoK] = daoKey(HNT_MINT);
  const dao = await hsdProgram.account.daoV0.fetch(daoK);
  const registrar = dao.registrar;

  const shortId = Math.random().toString(36).substring(2, 8);
  const configName = `tc-${shortId}`;
  const resolutionName = `rs-${shortId}`;
  const votingDuration = new BN(options.votingDurationSecs ?? 3600);

  const [resolutionSettingsPda] = resolutionSettingsKey(resolutionName);
  const resolutionSettingsNodes = settings()
    .offsetFromStartTs(votingDuration)
    .build();
  const [proposalConfig] = PublicKey.findProgramAddressSync(
    [Buffer.from("proposal_config"), Buffer.from(configName, "utf-8")],
    PROPOSAL_PROGRAM_ID
  );
  const [proposalPubkey] = orgProposalKey(hntOrg, index);

  const initResolutionIx = await stateControllerProgram.methods
    .initializeResolutionSettingsV0({
      name: resolutionName,
      settings: { nodes: resolutionSettingsNodes },
    })
    .accounts({
      payer: ctx.payer.publicKey,
      resolutionSettings: resolutionSettingsPda,
    })
    .instruction();

  const initConfigIx = await proposalProgram.methods
    .initializeProposalConfigV0({
      name: configName,
      voteController: registrar,
      stateController: resolutionSettingsPda,
      onVoteHook: PublicKey.default,
      authority: ctx.payer.publicKey,
    })
    .accounts({
      payer: ctx.payer.publicKey,
      owner: ctx.payer.publicKey,
      proposalConfig,
    })
    .instruction();

  await sendAndConfirmInstructions(ctx.connection, ctx.payer, [
    initResolutionIx,
    initConfigIx,
  ]);

  // Seize the Helium org: authority -> payer so we can create proposals, and
  // default_proposal_config -> our config so the org accepts it.
  const accountInfo = await ctx.connection.getAccountInfo(hntOrg);
  if (!accountInfo) {
    throw new Error("Helium organization account not found on fork");
  }
  const newData = Buffer.from(accountInfo.data);
  ctx.payer.publicKey.toBuffer().copy(newData, ORG_AUTHORITY_OFFSET);
  proposalConfig.toBuffer().copy(newData, ORG_DEFAULT_PROPOSAL_CONFIG_OFFSET);
  await setSurfnetAccount(hntOrg, { ...accountInfo, data: newData });

  const initProposalIx = await orgProgram.methods
    .initializeProposalV0({
      name: options.name,
      uri: "https://test.example.com",
      maxChoicesPerVoter: options.maxChoicesPerVoter ?? 1,
      choices: options.choices ?? [
        { name: "Yes", uri: null },
        { name: "No", uri: null },
      ],
      tags: ["test"],
    })
    .accounts({
      payer: ctx.payer.publicKey,
      authority: ctx.payer.publicKey,
      owner: ctx.payer.publicKey,
      proposal: proposalPubkey,
      proposalConfig,
      organization: hntOrg,
      proposalProgram: PROPOSAL_PROGRAM_ID,
    })
    .instruction();

  await sendAndConfirmInstructions(ctx.connection, ctx.payer, [initProposalIx]);

  const startTs = Math.floor(Date.now() / 1000) - (options.startedSecsAgo ?? 0);
  const updateStateIx = await stateControllerProgram.methods
    .updateStateV0({
      newState: {
        voting: { startTs: new BN(startTs) },
      },
    })
    .accounts({
      proposal: proposalPubkey,
      proposalConfig,
      resolutionSettings: resolutionSettingsPda,
    })
    .instruction();

  await sendAndConfirmInstructions(ctx.connection, ctx.payer, [updateStateIx]);

  return {
    proposalConfig,
    proposal: proposalPubkey,
    registrar,
    resolutionSettings: resolutionSettingsPda,
    organization: hntOrg,
    index,
  };
}
