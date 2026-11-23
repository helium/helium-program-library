import { AnchorProvider, Idl, Program } from "@anchor-lang/core";
import { heliumCommonResolver } from "@helium/anchor-resolvers";
import { HplCrons } from "@helium/idls/lib/types/hpl_crons";
import { fetchBackwardsCompatibleIdl } from "@helium/spl-utils";
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID } from "./constants";

export * from "./constants";
export * from "./pdas";
export * from "./remoteTask";
export * from "./relinquishTask";
export * from "./taskRentRefund";

export { nextAvailableTaskIds } from "@helium/tuktuk-sdk";

export async function init(
  provider: AnchorProvider,
  programId: PublicKey = PROGRAM_ID,
  idl?: Idl | null
): Promise<Program<HplCrons>> {
  if (!idl) {
    idl = await fetchBackwardsCompatibleIdl(programId, provider);
  }

  const program = new Program<HplCrons>(
    idl as HplCrons,
    provider,
    undefined,
    () => {
      return heliumCommonResolver;
    }
  ) as Program<HplCrons>;

  return program;
}
