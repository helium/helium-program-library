import { expect } from "chai";
import {
  DESTINATION_ACCOUNT_MISSING_MEMO,
  DESTINATION_ACCOUNT_MISSING_MEMO_MAX_BYTES,
} from "../src/constants";

describe("DESTINATION_ACCOUNT_MISSING_MEMO", () => {
  it("fits the byte budget of a full wallet claim crank transaction", () => {
    expect(
      Buffer.byteLength(DESTINATION_ACCOUNT_MISSING_MEMO, "utf8")
    ).to.be.at.most(DESTINATION_ACCOUNT_MISSING_MEMO_MAX_BYTES);
  });
});
