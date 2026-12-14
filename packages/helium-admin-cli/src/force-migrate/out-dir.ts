import { execFileSync } from "child_process";

/**
 * The report holds emails and wallet addresses, so it must never land in a
 * git work tree where it could be committed.
 */
export const isInsideGitWorkTree = (dir: string): boolean => {
  try {
    return (
      execFileSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim() === "true"
    );
  } catch {
    return false;
  }
};
