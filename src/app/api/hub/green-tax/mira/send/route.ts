import { NextResponse } from "next/server";
import { z } from "zod";
import { logActivity } from "@/lib/activity-log";
import { MgisError } from "@/lib/mira/api";
import { syncMiraProperty } from "@/lib/mira/sync";
import { greenTaxContext, greenTaxError } from "../../_shared";

const schema = z.object({ propertyId: z.string() });

/** POST /api/hub/green-tax/mira/send — send new and changed registrations to MIRA now. */
export async function POST(request: Request) {
  try {
    const body = schema.parse(await request.json());
    const { ctx, propertyId, propertyName } = await greenTaxContext("update", body.propertyId);
    try {
      const r = await syncMiraProperty(propertyId);
      await logActivity({
        ctx, module: "GREEN_TAX", action: "RUN", entityType: "MiraConnection", entityId: propertyId,
        description: `Sent guest registrations to MIRA from ${propertyName}: ${r.summary}`,
      });
      return NextResponse.json(r);
    } catch (e) {
      if (e instanceof MgisError) return NextResponse.json({ error: e.message }, { status: 400 });
      throw e;
    }
  } catch (error) {
    return greenTaxError(error);
  }
}
