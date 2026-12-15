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

/** World's env file uses NEXT_PUBLIC_ names; accept them as they are. */
const fromEnv = (env: Env, name: string): string | undefined =>
  env[name] || env[`NEXT_PUBLIC_${name}`];

/** The Privy pair from env, or undefined when either value is missing. */
export const readPrivyCredentials = (
  env: Env
): PrivyCredentials | undefined => {
  const appId = fromEnv(env, "PRIVY_APP_ID");
  const appSecret = fromEnv(env, "PRIVY_APP_SECRET");
  return appId && appSecret ? { appId, appSecret } : undefined;
};

/** Parses the commit credentials from env, at the trust boundary. */
export const parseCommitCredentials = (env: Env): CredentialsResult => {
  const problems: string[] = [];
  const read = (name: string): string => {
    const value = fromEnv(env, name);
    if (!value) problems.push(`${name} is not set`);
    return value ?? "";
  };

  const saFile = read(SERVICE_ACCOUNT_VAR);
  const firebaseApiKey = read("FIREBASE_API_KEY");
  const magicApiKey = read("MAGIC_API_KEY");
  const magicProviderId = read("MAGIC_PROVIDER_ID");
  const privy = readPrivyCredentials(env);
  if (!fromEnv(env, "PRIVY_APP_ID")) problems.push("PRIVY_APP_ID is not set");
  if (!fromEnv(env, "PRIVY_APP_SECRET"))
    problems.push("PRIVY_APP_SECRET is not set");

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

  if (problems.length > 0 || !serviceAccount || !privy)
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
      privy,
    },
  };
};
