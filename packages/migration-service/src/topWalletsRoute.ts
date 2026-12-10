import { FastifyInstance } from "fastify";
import { Page, parsePage } from "./page";

export type TopWallet = { wallet: string; count: number };

/** Registers GET /top-wallets. Each request returns one page. */
export const registerTopWallets = (
  server: FastifyInstance,
  deps: { topWallets: (page: Page) => Promise<TopWallet[]> }
) => {
  server.get<{ Querystring: { limit?: string; offset?: string } }>(
    "/top-wallets",
    async (request) => deps.topWallets(parsePage(request.query))
  );
};
