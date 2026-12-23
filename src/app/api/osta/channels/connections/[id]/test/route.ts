import { NextResponse } from "next/server";
import { testConnection } from "@/lib/channels/connection";
import { channelErrorResponse } from "@/lib/channels/http";
import { findConnection, requireChannelAdmin } from "@/lib/channels/osta-access";

// Check a connection now. Needs "update" because it makes a real call and records the result.
// Always 200 when the check ran, even if the connection is failing: the answer says so.
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("update");
    const { id } = await findConnection((await params).id);
    return NextResponse.json({ connection: await testConnection(id) });
  } catch (error) {
    return channelErrorResponse(error);
  }
}
