type CronClaim = { id: number; url: string | null };

const isWalletClaim = ({ url }: CronClaim): boolean =>
  url?.includes("/v1/tuktuk/wallet/") ?? false;

/**
 * The removal order that closes a claim cron, or null when the cron has no
 * claim by wallet. A claim by wallet pays nothing after the move; a claim by
 * hotspot follows the hotspot. A close needs every claim removed. The last
 * claim by wallet goes with the close, so a teardown cut short by the bundle
 * limit still shows a claim by wallet on the next call.
 */
export const walletClaimCronTeardown = (
  claims: CronClaim[]
): { removeFirst: number[]; removeWithClose: number } | null => {
  const removeWithClose = claims.filter(isWalletClaim).at(-1)?.id;
  if (removeWithClose === undefined) return null;
  return {
    removeFirst: claims
      .map(({ id }) => id)
      .filter((id) => id !== removeWithClose),
    removeWithClose,
  };
};
