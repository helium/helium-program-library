import { expect } from "chai";
import Fastify, { FastifyInstance } from "fastify";
import fs from "fs";
import os from "os";
import path from "path";
import { registerProxiesStatic } from "../src/proxiesStatic";

describe("GET /helium-vote-proxies/*", () => {
  let root: string;
  let server: FastifyInstance;

  before(async () => {
    // A stand-in for the proxies repo clone: served files next to a .git folder.
    root = fs.mkdtempSync(path.join(os.tmpdir(), "hvs-proxies-"));
    fs.writeFileSync(path.join(root, "proxies.json"), "[]");
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git", "config"), "[core]\n");

    server = Fastify();
    registerProxiesStatic(server, root);
    await server.ready();
  });

  after(async () => {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const get = (url: string) => server.inject({ method: "GET", url });

  it("serves the proxies list", async () => {
    const res = await get("/helium-vote-proxies/proxies.json");
    expect(res.statusCode).to.equal(200);
  });

  it("does not serve the clone's .git folder", async () => {
    const res = await get("/helium-vote-proxies/.git/config");
    expect(res.statusCode).to.equal(404);
  });
});
