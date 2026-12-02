import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function isAllowedPagesDeployment(environment, sourceRef) {
  if (environment === "preview") {
    return sourceRef === "refs/heads/main" || sourceRef.startsWith("refs/heads/security/");
  }
  return environment === "production" && sourceRef === "refs/heads/main";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const environment = process.env.DEPLOYMENT_ENVIRONMENT ?? "";
  const sourceRef = process.env.SOURCE_REF ?? "";
  if (!isAllowedPagesDeployment(environment, sourceRef)) {
    console.error(
      `::error::Rejected Cloudflare Pages target: ${environment || "(empty)"} from ${sourceRef || "(empty)"}. Production is permitted only from refs/heads/main.`
    );
    process.exit(1);
  }
  console.log(`Cloudflare Pages target allowed: ${environment} from ${sourceRef}.`);
}
