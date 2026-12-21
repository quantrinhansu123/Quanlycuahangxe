import { adminClient, corsHeaders, getValidAccessToken, jsonResponse, sendZnsMessage, toZaloPhone } from "../_shared/zalo.ts";
import { requireZnsPermission } from "../_shared/znsPermissions.ts";

const ORDER_CONFIRMATION_TEMPLATE_ID = "624663";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denial = await requireZnsPermission(req);
  if (denial) return denial;

  try {
    const { queue_ids } = await req.json() as { queue_ids?: string[] };
    const queueIds = [...new Set((queue_ids || []).filter(Boolean))];
    if (!queueIds.length) return jsonResponse({ error: "Chưa chọn tin nhắn cần duyệt" }, 400);
    if (queueIds.length > 30) return jsonResponse({ error: "Mỗi lần duyệt tối đa 30 tin nhắn" }, 400);

    const db = adminClient();
    const { data: rows, error: queueError } = await db
      .from("zns_order_message_queue")
      .select("*")
      .in("id", queueIds);
    if (queueError) return jsonResponse({ error: queueError.message }, 500);

    const tokenResult = await getValidAccessToken(db);
    const results: Array<{ id: string; status: string; error?: string }> = [];
    let sent = 0;
    let failed = 0;

    for (const row of rows || []) {
      try {
        const phone84 = toZaloPhone(row.phone || "");
        let status: string;
        let error: string | undefined;
        let msgId: string | undefined;
        let sentTime: string | undefined;

        if (!phone84) {
          status = "that_bai";
          error = "Số điện thoại khách hàng không hợp lệ";
        } else if ("error" in tokenResult) {
          status = "that_bai";
          error = tokenResult.error;
        } else {
          const response = await sendZnsMessage(
            tokenResult.token,
            phone84,
            ORDER_CONFIRMATION_TEMPLATE_ID,
            row.template_data || {},
            `order${String(row.order_code || row.id).replace(/[^a-zA-Z0-9]/g, "")}`,
          );
          status = response.ok ? "da_gui" : "that_bai";
          error = response.errorMessage;
          msgId = response.msgId;
          sentTime = response.sentTime;
        }

        if (status === "da_gui") sent++; else failed++;
        const { error: updateError } = await db.from("zns_order_message_queue").update({
          status,
          send_count: (row.send_count || 0) + 1,
          last_sent_at: status === "da_gui" ? sentTime || new Date().toISOString() : row.last_sent_at,
          zalo_msg_id: msgId || row.zalo_msg_id,
          last_error: error || null,
          reviewed_at: new Date().toISOString(),
        }).eq("id", row.id);
        if (updateError) {
          console.error("Failed to update ZNS order message result:", row.id, updateError.message);
          results.push({ id: row.id, status, error: error || "Đã gửi nhưng không cập nhật được trạng thái hàng đợi" });
          continue;
        }
        results.push({ id: row.id, status, error });
      } catch (error) {
        failed++;
        const message = error instanceof Error ? error.message : String(error);
        console.error("Failed to process ZNS order message:", row.id, message);
        results.push({ id: row.id, status: "that_bai", error: message });
      }
    }

    return jsonResponse({ sent, failed, results });
  } catch (error) {
    console.error("zns-order-message-approve error:", error);
    return jsonResponse({ error: "Internal server error" }, 500);
  }
});
