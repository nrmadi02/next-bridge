import { api } from "@/lib/api.server";
import openapi from "@/openapi.json";

const document = {
  ...openapi,
  components: {
    ...openapi.components,
    securitySchemes: { session: { type: "apiKey", in: "cookie", name: "session" } },
  },
  security: [{ session: [] }],
};

export async function GET() {
  const session = await api.session.current.safe();
  if (!session.ok) {
    const { code, message, status = 500 } = session.error;
    return Response.json({ code, message }, { status });
  }
  return Response.json(document, { headers: { "Cache-Control": "private, no-store" } });
}
