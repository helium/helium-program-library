import fs from "fs";

/**
 * What --commit needs to act for a Magic wallet owner and to give them a
 * World wallet. These credentials are the gate: without them the run does not
 * start. Values come from env only and never reach a log or an error.
 */
export type ServiceAccount = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
};

export type ExpressCredentials = {
  serviceAccount: ServiceAccount;
  firebaseApiKey: string;
  magicApiKey: string;
  magicProviderId: string;
  /** Express answers 403 without World's origin. */
  referrer: string;
};

export type PrivyCredentials = { appId: string; appSecret: string };

export type CommitCredentials = {
  express: ExpressCredentials;
  privy: PrivyCredentials;
};

export type CredentialsResult =
  | { kind: "ok"; credentials: CommitCredentials }
  | { kind: "missing"; problems: string[] };

type Env = Record<string, string | undefined>;

const SERVICE_ACCOUNT_VAR = "GOOGLE_APPLICATION_CREDENTIALS";

const readServiceAccount = (
  file: string
): ServiceAccount | "unreadable" | "incomplete" => {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return "unreadable";
  }
  const { project_id, client_email, private_key } = raw ?? {};
  if (
    typeof project_id !== "string" ||
    typeof client_email !== "string" ||
    typeof private_key !== "string" ||
    !project_id ||
    !client_email ||
    !private_key
  ) {
    return "incomplete";
  }
  return {
    projectId: project_id,
    clientEmail: client_email,
    privateKey: private_key,
  };
};

/** Parses the commit credentials from env, at the trust boundary. */
export const parseCommitCredentials = (env: Env): CredentialsResult => {
  const problems: string[] = [];
  // World's env file uses NEXT_PUBLIC_ names; accept them as they are.
  const read = (name: string): string => {
    const value = env[name] || env[`NEXT_PUBLIC_${name}`];
    if (!value) problems.push(`${name} is not set`);
    return value ?? "";
  };

  const saFile = read(SERVICE_ACCOUNT_VAR);
  const firebaseApiKey = read("FIREBASE_API_KEY");
  const magicApiKey = read("MAGIC_API_KEY");
  const magicProviderId = read("MAGIC_PROVIDER_ID");
  const appId = read("PRIVY_APP_ID");
  const appSecret = read("PRIVY_APP_SECRET");

  let serviceAccount: ServiceAccount | undefined;
  if (saFile) {
    const sa = readServiceAccount(saFile);
    if (sa === "unreadable")
      problems.push(`${SERVICE_ACCOUNT_VAR} cannot be read as JSON`);
    else if (sa === "incomplete")
      problems.push(
        `${SERVICE_ACCOUNT_VAR} has no project_id, client_email and private_key`
      );
    else serviceAccount = sa;
  }

  if (problems.length > 0 || !serviceAccount)
    return { kind: "missing", problems };
  return {
    kind: "ok",
    credentials: {
      express: {
        serviceAccount,
        firebaseApiKey,
        magicApiKey,
        magicProviderId,
        referrer: env.MAGIC_REFERRER || "https://world.helium.com",
      },
      privy: { appId, appSecret },
    },
  };
};
