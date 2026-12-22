import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { receiveBookings } from "@/lib/channels/inbound/receive";
import type { ChannelProvider } from "@/lib/channels/provider";
import { pushPropertyNow } from "@/lib/channels/push";
import { redactForLog } from "@/lib/channels/redact";

/** Everything a booking webhook does once its caller has been authenticated, whichever way. */
export async function handleBookingWebhook(opts: {
  connection: { id: string; enterpriseId: string; name: string; propertyId: string };
  provider: ChannelProvider;
  body: unknown;
  startedAt: number;
}): Promise<NextResponse> {
  const { connection, provider, body, startedAt } = opts;
  const results = await receiveBookings({ connection, provider, payload: body, source: "WEBHOOK" });

  // Redacted like everything else in that table. A booking payload carries guest details
  // rather than credentials, but the redactor is deny-by-default and this keeps one rule
  // rather than two.
  await prisma.channelSyncLog
    .create({
      data: {
        enterpriseId: connection.enterpriseId,
        // The Hub's Logs screen lists by property.
        propertyId: connection.propertyId,
        connectionId: connection.id,
        connectionName: connection.name,
        direction: "INBOUND",
        operation: "booking.webhook",
        endpoint: "/api/channels/webhook",
        ok: true,
        httpStatus: 200,
        latencyMs: Date.now() - startedAt,
        requestSummary: redactForLog(body),
        responseSummary: redactForLog({
          received: results.length,
          created: results.filter((r) => r.status === "CREATED").length,
          updated: results.filter((r) => r.status === "UPDATED").length,
          rejected: results.filter((r) => r.status === "REJECTED").length,
          overbookings: results.filter((r) => r.isOverbooking).length,
        }),
        errorMessage: null,
      },
    })
    .catch((e) => console.error("could not log inbound webhook", e));

  // A new or changed booking changes what the property has left to sell. Publish now rather
  // than waiting for the scheduled sweep, so the room it took is not left on sale at the other
  // channels in between. Fire-and-forget: pushPropertyNow never throws, refuses unshared
  // properties, and anything it skips is picked up by the next sweep.
  if (results.some((r) => r.inventoryChanged)) {
    void pushPropertyNow(connection.propertyId);
  }

  // Always 200 once authenticated, even when a booking could not be understood.
  //
  // A channel manager retries on a non-2xx, and retrying will not fix an unmapped room or a
  // malformed payload — it would just redeliver the same thing forever while the real
  // problem sits unseen. The booking IS stored with its problem noted, so nothing is lost;
  // the operator resolves it in the Hub rather than the channel hammering the endpoint.
  return NextResponse.json({
    ok: true,
    received: results.length,
    stored: results.filter((r) => r.status !== "REJECTED").length,
  });
}
