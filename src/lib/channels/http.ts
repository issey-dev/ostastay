import { NextResponse } from "next/server";
import { ChannelApiError, ChannelAuthError } from "@/lib/channels/core/errors";
import { toErrorResponse } from "@/lib/scope";

/** A route's answer to an error that may come from a channel manager. Never 401 for the vendor
 *  refusing OUR key: the browser reads that as the user being signed out. */
export function channelErrorResponse(error: unknown): NextResponse {
  if (error instanceof ChannelAuthError) return NextResponse.json({ error: error.message }, { status: 400 });
  if (error instanceof ChannelApiError) return NextResponse.json({ error: error.message }, { status: 502 });
  const { status, body } = toErrorResponse(error);
  return NextResponse.json(body, { status });
}
