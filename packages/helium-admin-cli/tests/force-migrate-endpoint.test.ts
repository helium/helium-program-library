import { expect } from "chai";
import {
  commitApiUrl,
  DEFAULT_API_URL,
  fetchEntityKeys,
  Http,
  HttpResponse,
  RateLimited,
} from "../src/force-migrate/endpoint";

/** An Http that answers every GET with `res` and records the URLs. */
const fakeHttp = (res: HttpResponse) => {
  const urls: string[] = [];
  const http: Http = {
    get: async (url) => {
      urls.push(url);
      return res;
    },
    post: async () => {
      throw new Error("no POST expected");
    },
  };
  return { http, urls };
};

describe("fetchEntityKeys", () => {
  const api = "https://blockchain-api.web.helium.io/api/v1";

  it("GETs the hotspots route and returns the entity keys", async () => {
    const { http, urls } = fakeHttp({
      status: 200,
      data: { hotspots: [{ entityKey: "a" }, { entityKey: "b" }] },
    });
    expect(await fetchEntityKeys(http, api, "own er")).to.deep.equal([
      "a",
      "b",
    ]);
    expect(urls).to.deep.equal([
      `${api}/migration/hotspots?walletAddress=own%20er`,
    ]);
  });

  it("throws RateLimited on 429 and on a RATE_LIMITED code", async () => {
    for (const res of [
      { status: 429, data: {} },
      { status: 400, data: { code: "RATE_LIMITED" } },
    ]) {
      let err: unknown;
      try {
        await fetchEntityKeys(fakeHttp(res).http, api, "o");
      } catch (e) {
        err = e;
      }
      expect(err).to.be.instanceOf(RateLimited);
    }
  });

  it("returns the endpoint error for any other non-200", async () => {
    expect(
      await fetchEntityKeys(
        fakeHttp({ status: 500, data: { code: "BOOM", message: "x" } }).http,
        api,
        "o"
      )
    ).to.deep.equal({ status: 500, code: "BOOM", message: "x" });
    expect(
      await fetchEntityKeys(
        fakeHttp({ status: 502, data: null }).http,
        api,
        "o"
      )
    ).to.deep.equal({ status: 502, code: "HTTP_502", message: "" });
  });
});

describe("commitApiUrl", () => {
  const base = "https://blockchain-api.web.helium.io/api/v1";

  it("takes the default URL", () => {
    expect(commitApiUrl(DEFAULT_API_URL)).to.equal(base);
  });

  it("takes the same origin written another way", () => {
    for (const raw of [
      `${base}///`,
      "HTTPS://Blockchain-API.Web.Helium.io/api/v1",
      "https://blockchain-api.web.helium.io:443/api/v1",
    ])
      expect(commitApiUrl(raw), raw).to.equal(base);
    expect(
      commitApiUrl("https://blockchain-api.web.helium.io/api/v2")
    ).to.equal("https://blockchain-api.web.helium.io/api/v2");
  });

  it("refuses every other origin", () => {
    for (const raw of [
      "http://blockchain-api.web.helium.io/api/v1",
      "https://blockchain-api.web.helium.io:8443/api/v1",
      "https://blockchain-api.web.helium.io.evil.com/api/v1",
      "https://blockchain-api.web.helium.io@evil.com/api/v1",
      "https://evil.com/blockchain-api.web.helium.io/api/v1",
      "https://evil.com/?https://blockchain-api.web.helium.io/api/v1",
      "http://localhost:3000/api/v1",
      "blockchain-api.web.helium.io/api/v1",
      "",
    ])
      expect(commitApiUrl(raw), raw).to.equal(null);
  });
});
