import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { findLink, logChannelActivity, requireChannelAdmin } from "@/lib/channels/osta-access";
import { channelErrorResponse } from "@/lib/channels/http";
import { getBookingDefaults, setBookingDefaults } from "@/lib/channels/defaults";

// What fills the gaps when an inbound booking becomes a reservation (src/lib/channels/defaults.ts).
// The property's meal plans come with it: the tenant route that lists them refuses Osta staff.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireChannelAdmin("view");
    const link = await findLink((await params).id);
    const [defaults, mealPlans] = await Promise.all([
      getBookingDefaults(link.connection.enterpriseId, link.id),
      prisma.mealPlan.findMany({ where: { propertyId: link.propertyId }, select: { code: true, name: true }, orderBy: { name: "asc" } }),
    ]);
    return NextResponse.json({ ...defaults, mealPlans });
  } catch (error) {
    return channelErrorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireChannelAdmin("update");
    const link = await findLink((await params).id);
    const { enterpriseId } = link.connection;

    const body = await request.json().catch(() => null);
    const ratePlanId = typeof body?.ratePlanId === "string" && body.ratePlanId.trim() ? body.ratePlanId : null;
    const mealPlanCode = typeof body?.mealPlanCode === "string" ? body.mealPlanCode : "NONE";
    const defaults = await setBookingDefaults({ enterpriseId, linkId: link.id, ratePlanId, mealPlanCode });

    await logChannelActivity(ctx, {
      enterpriseId,
      action: "UPDATE",
      description: `Updated the channel booking defaults for ${link.property.name}`,
      entityType: "ChannelPropertyLink",
      entityId: link.id,
    });
    return NextResponse.json(defaults);
  } catch (error) {
    return channelErrorResponse(error);
  }
}
