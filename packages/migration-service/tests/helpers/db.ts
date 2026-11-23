import EmbeddedPostgres from "embedded-postgres";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { Pool } from "pg";

/** Reserve an OS-assigned free port so parallel suites can't collide. */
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
 * Boots a throwaway Postgres (via embedded-postgres, no Docker and no external
 * server). Returns a pool on it and a teardown function.
 */
export const startTestDb = async (): Promise<{
  pool: Pool;
  stop: () => Promise<void>;
}> => {
  const port = await getFreePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "migration-pg-"));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("migrationtest");
  const pool = new Pool({
    host: "localhost",
    port,
    user: "postgres",
    password: "postgres",
    database: "migrationtest",
  });
  return {
    pool,
    stop: async () => {
      await pool.end();
      await pg.stop();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
};
