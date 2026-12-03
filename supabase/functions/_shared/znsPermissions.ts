import { jsonResponse } from "./zalo.ts";

export async function requireZnsPermission(request: Request, manageConnection = false): Promise<Response | null> {
  const sessionToken = request.headers.get("x-app-session");
  if (!sessionToken) return jsonResponse({ error: "Cần đăng nhập để sử dụng chức năng ZNS." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return jsonResponse({ error: "Không xác minh được quyền ZNS." }, 503);

  try {
    const headers = new Headers({
      apikey: anonKey,
      "Content-Type": "application/json",
      "x-app-session": sessionToken,
    });
    if (anonKey.startsWith("eyJ")) headers.set("Authorization", "Bearer " + anonKey);
    const response = await fetch(new URL("/rest/v1/rpc/app_can_use_zns", supabaseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ p_manage_connection: manageConnection }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return jsonResponse({ error: "Không xác minh được quyền ZNS." }, 503);
    if (await response.json() !== true) return jsonResponse({ error: "Bạn không có quyền sử dụng chức năng này." }, 403);
    return null;
  } catch {
    return jsonResponse({ error: "Không xác minh được quyền ZNS." }, 503);
  }
}
