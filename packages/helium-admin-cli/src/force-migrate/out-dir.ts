import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

/**
 * The report holds emails and wallet addresses, so it must never land in a
 * git work tree where it could be committed. Checks the nearest existing
 * directory, so it can run before the report directory is made. Any error
 * other than "not a git repository" counts as inside.
 */
export const isInsideGitWorkTree = (dir: string): boolean => {
  let existing = path.resolve(dir);
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing)
    existing = path.dirname(existing);
  try {
    return (
      execFileSync(
        "git",
        ["-C", existing, "rev-parse", "--is-inside-work-tree"],
        { stdio: ["ignore", "pipe", "pipe"] }
      )
        .toString()
        .trim() === "true"
    );
  } catch (e) {
    const stderr = String((e as { stderr?: Buffer }).stderr ?? "");
    return !stderr.includes("not a git repository");
  }
};
