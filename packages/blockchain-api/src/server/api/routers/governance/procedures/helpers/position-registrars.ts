import { init as initVsr } from "@helium/voter-stake-registry-sdk";
import { fetchRegistrarsByKey } from "./list-positions";

type VsrProgram = Awaited<ReturnType<typeof initVsr>>;
type Position = Awaited<
  ReturnType<VsrProgram["account"]["positionV0"]["fetch"]>
>;
type Registrar = Awaited<
  ReturnType<VsrProgram["account"]["registrar"]["fetch"]>
>;

/**
 * Each position with its registrar, aligned by index with `positionMints`. The
 * unique registrars come from one batched fetch. A missing position or
 * registrar fails the request with NOT_FOUND.
 */
export const requirePositionRegistrars = async (
  vsrProgram: VsrProgram,
  positionMints: string[],
  positionAccounts: (Position | null)[],
  errors: { NOT_FOUND: (opts: { message: string }) => unknown },
): Promise<{ position: Position; registrar: Registrar }[]> => {
  const positions = positionAccounts.map((position, i) => {
    if (!position) {
      throw errors.NOT_FOUND({
        message: `Position ${positionMints[i]} not found`,
      });
    }
    return position;
  });
  const registrarByKey = await fetchRegistrarsByKey(
    vsrProgram,
    positions.map((account) => ({ account })),
  );
  return positions.map((position, i) => {
    const registrar = registrarByKey.get(position.registrar.toBase58());
    if (!registrar) {
      throw errors.NOT_FOUND({
        message: `Registrar ${position.registrar.toBase58()} of position ${positionMints[i]} not found`,
      });
    }
    return { position, registrar };
  });
};
