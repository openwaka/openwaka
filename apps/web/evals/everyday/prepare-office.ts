// Run once from apps/web with pnpm exec tsx evals/everyday/prepare-office.ts.
// Only this provisioning step needs network access. Never give the build Gateway credentials.
import { execFileSync } from "node:child_process";
import { prepareWorkspaceSandbox } from "../../agent/sandbox";

async function provision() {
  const base = "ghcr.io/vercel/eve:dockerfile-ab54608e02d2";
  const id = execFileSync("docker", ["run", "--pull=never", "-d", base, "sleep", "infinity"], { encoding: "utf8" }).trim();
  try {
    await prepareWorkspaceSandbox({
      async run({ command }) {
        execFileSync("docker", ["exec", id, "bash", "-ec", command], { stdio: "inherit" });
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    execFileSync("docker", ["commit", "--change", 'CMD ["/bin/bash"]', id, "waka-everyday-office:ab54608e02d2"], { stdio: "inherit" });
  } finally {
    execFileSync("docker", ["rm", "-f", id]);
  }
}
void provision();
