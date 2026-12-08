import { expect } from "chai";
import Fastify from "fastify";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, Page, parsePage } from "../src/page";
import { registerTopWallets } from "../src/topWalletsRoute";

describe("GET /top-wallets", () => {
  const setup = () => {
    const pages: Page[] = [];
    const server = Fastify();
    registerTopWallets(server, {
      topWallets: async (page) => {
        pages.push(page);
        return [{ wallet: "w", count: 1 }];
      },
    });
    return { server, pages };
  };

  it("returns the first default page when no paging is given", async () => {
    const { server, pages } = setup();
    const res = await server.inject({ method: "GET", url: "/top-wallets" });
    expect(res.statusCode).to.equal(200);
    expect(res.json()).to.deep.equal([{ wallet: "w", count: 1 }]);
    expect(pages[0]).to.include({ limit: DEFAULT_PAGE_SIZE, offset: 0 });
  });

  it("caps a huge limit", async () => {
    const { server, pages } = setup();
    await server.inject({
      method: "GET",
      url: "/top-wallets?limit=100000000&offset=5",
    });
    expect(pages[0]).to.include({ limit: MAX_PAGE_SIZE, offset: 5 });
  });
});

describe("parsePage", () => {
  it("uses the defaults when the query is empty", () => {
    expect(parsePage({})).to.include({ limit: DEFAULT_PAGE_SIZE, offset: 0 });
  });

  it("caps the limit", () => {
    expect(parsePage({ limit: "5000" }).limit).to.equal(MAX_PAGE_SIZE);
  });

  it("replaces invalid values with the defaults", () => {
    expect(parsePage({ limit: "abc", offset: "-3" })).to.include({
      limit: DEFAULT_PAGE_SIZE,
      offset: 0,
    });
    expect(parsePage({ limit: "0" }).limit).to.equal(DEFAULT_PAGE_SIZE);
  });

  it("keeps valid values", () => {
    expect(parsePage({ limit: "50", offset: "1000" })).to.include({
      limit: 50,
      offset: 1000,
    });
  });
});
