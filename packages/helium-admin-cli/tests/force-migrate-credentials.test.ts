import { expect } from "chai";
import fs from "fs";
import os from "os";
import path from "path";
import {
  parseCommitCredentials,
  readPrivyCredentials,
} from "../src/force-migrate/credentials";

const serviceAccount = {
  project_id: "example-project",
  client_email: "sa@example-project.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
};

const writeJson = (value: unknown): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fm-cred-"));
  const file = path.join(dir, "sa.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
};

const fullEnv = () => ({
  GOOGLE_APPLICATION_CREDENTIALS: writeJson(serviceAccount),
  FIREBASE_API_KEY: "fb-key",
  MAGIC_API_KEY: "pk_live_x",
  MAGIC_PROVIDER_ID: "provider",
  PRIVY_APP_ID: "app",
  PRIVY_APP_SECRET: "secret",
});

describe("parseCommitCredentials", () => {
  it("reads every credential the commit run needs", () => {
    const result = parseCommitCredentials(fullEnv());
    expect(result.kind).to.equal("ok");
    if (result.kind !== "ok") return;
    expect(result.credentials.express.serviceAccount).to.deep.equal({
      projectId: "example-project",
      clientEmail: serviceAccount.client_email,
      privateKey: serviceAccount.private_key,
    });
    expect(result.credentials.express.referrer).to.equal(
      "https://world.helium.com"
    );
    expect(result.credentials.privy).to.deep.equal({
      appId: "app",
      appSecret: "secret",
    });
  });

  it("names every missing variable and never a value", () => {
    const env: Record<string, string | undefined> = {
      ...fullEnv(),
      MAGIC_API_KEY: undefined,
      PRIVY_APP_SECRET: "",
    };
    const result = parseCommitCredentials(env);
    expect(result).to.deep.equal({
      kind: "missing",
      problems: ["MAGIC_API_KEY is not set", "PRIVY_APP_SECRET is not set"],
    });
  });

  it("accepts the NEXT_PUBLIC_ names from the World env file", () => {
    const env: Record<string, string | undefined> = {
      ...fullEnv(),
      FIREBASE_API_KEY: undefined,
      MAGIC_API_KEY: undefined,
      MAGIC_PROVIDER_ID: undefined,
      PRIVY_APP_ID: undefined,
      NEXT_PUBLIC_FIREBASE_API_KEY: "fb-key",
      NEXT_PUBLIC_MAGIC_API_KEY: "pk_live_x",
      NEXT_PUBLIC_MAGIC_PROVIDER_ID: "provider",
      NEXT_PUBLIC_PRIVY_APP_ID: "app",
    };
    expect(parseCommitCredentials(env).kind).to.equal("ok");
  });

  it("rejects a service-account file without a private key", () => {
    const { private_key, ...partial } = serviceAccount;
    const result = parseCommitCredentials({
      ...fullEnv(),
      GOOGLE_APPLICATION_CREDENTIALS: writeJson(partial),
    });
    expect(result).to.deep.equal({
      kind: "missing",
      problems: [
        "GOOGLE_APPLICATION_CREDENTIALS has no project_id, client_email and private_key",
      ],
    });
  });

  it("reports an unreadable service-account file without its contents", () => {
    const result = parseCommitCredentials({
      ...fullEnv(),
      GOOGLE_APPLICATION_CREDENTIALS: "/nonexistent/sa.json",
    });
    expect(result).to.deep.equal({
      kind: "missing",
      problems: ["GOOGLE_APPLICATION_CREDENTIALS cannot be read as JSON"],
    });
  });
});

describe("readPrivyCredentials", () => {
  it("accepts the NEXT_PUBLIC_ names", () => {
    expect(
      readPrivyCredentials({
        NEXT_PUBLIC_PRIVY_APP_ID: "app",
        NEXT_PUBLIC_PRIVY_APP_SECRET: "secret",
      })
    ).to.deep.equal({ appId: "app", appSecret: "secret" });
  });

  it("is undefined when one value is missing", () => {
    expect(readPrivyCredentials({ PRIVY_APP_ID: "app" })).to.equal(undefined);
  });

  it("lets the commit run read the NEXT_PUBLIC_ names", () => {
    const { PRIVY_APP_ID, PRIVY_APP_SECRET, ...env } = fullEnv();
    const result = parseCommitCredentials({
      ...env,
      NEXT_PUBLIC_PRIVY_APP_ID: PRIVY_APP_ID,
      NEXT_PUBLIC_PRIVY_APP_SECRET: PRIVY_APP_SECRET,
    });
    expect(result.kind).to.equal("ok");
  });
});
