import { ApiReference } from "@scalar/nextjs-api-reference";
import { requireLogin } from "@/lib/require-login";

const reference = ApiReference({
  url: "/openapi.json",
  cdn: "/scalar.js",
  telemetry: false,
  agent: { disabled: true },
  hideClientButton: true,
  showDeveloperTools: "never",
});

export async function GET() {
  await requireLogin();
  return reference();
}
