import { spawn } from "node:child_process";

const OPENSCAD_BIN = process.env.OPENSCAD_BIN || "openscad";
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Runs the openscad binary with the given args and returns its exit code,
 * stdout, and stderr. OpenSCAD reports both warnings and errors on stderr,
 * so callers must inspect exitCode (not just stderr contents) for success.
 */
export function runOpenscad(args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(OPENSCAD_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (err.code === "ENOENT") {
        reject(
          new Error(
            `Could not find the "${OPENSCAD_BIN}" executable. Set OPENSCAD_BIN to its full path or install OpenSCAD.`
          )
        );
      } else {
        reject(err);
      }
    });

    child.on("close", (exitCode) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`openscad timed out after ${timeoutMs}ms (args: ${args.join(" ")})`));
        return;
      }
      resolve({ exitCode, stdout, stderr });
    });
  });
}

export async function getOpenscadVersion() {
  const { stdout, stderr, exitCode } = await runOpenscad(["--version"]);
  if (exitCode !== 0) {
    throw new Error(`openscad --version failed: ${stderr || stdout}`);
  }
  return (stdout || stderr).trim();
}
