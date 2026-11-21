import EmbeddedPostgres from "embedded-postgres";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";

/** A port that the OS gives, so that suites that run together do not collide. */
const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });

/**
 * Starts a Postgres that lives for one suite and points the PG* env values at it. Call this
 * before the import of ../src/model, which builds its connection from those values when it
 * loads. Returns the function that stops the Postgres.
 */
export const startTestDb = async (): Promise<() => Promise<void>> => {
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-pg-"));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("oracletest");

  process.env.PGHOST = "localhost";
  process.env.PGPORT = String(port);
  process.env.PGUSER = "postgres";
  process.env.PGPASSWORD = "postgres";
  process.env.PGDATABASE = "oracletest";

  return async () => {
    await pg.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
};
