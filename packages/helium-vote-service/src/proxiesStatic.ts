import fastifyStatic from "@fastify/static";
import { FastifyInstance } from "fastify";

// Serve the proxies repo clone. The clone holds a .git folder, so never serve
// dotfiles.
export const registerProxiesStatic = (server: FastifyInstance, root: string) =>
  server.register(fastifyStatic, {
    root,
    prefix: "/helium-vote-proxies/",
    dotfiles: "ignore",
  });
