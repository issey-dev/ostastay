import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { MgisError, referenceLists } from "@/lib/mira/api";
import { miraConnectionFor } from "@/lib/mira/sync";
import { BOOKING_METHOD_IDS } from "@/lib/green-tax-sheet";
import { GREEN_TAX_CATEGORY_LABELS } from "@/lib/green-tax-exemption";
import { greenTaxContext, greenTaxError } from "../../_shared";

const schema = z.object({ propertyId: z.string() });

/**
 * POST /api/hub/green-tax/mira/test — call MIRA with the saved key and read its booking
 * methods and visa categories, so the admin can see the ids we send match MIRA's lists.
 */
export async function POST(request: Request) {
  try {
    const body = schema.parse(await request.json());
    const { propertyId } = await greenTaxContext("update", body.propertyId);
    const found = await miraConnectionFor(propertyId);
    if (!found) return NextResponse.json({ error: "Save the MIRA API key first." }, { status: 400 });

    let ok = false;
    let message: string;
    let lists: Awaited<ReturnType<typeof referenceLists>> | null = null;
    try {
      lists = await referenceLists(found.conn);
      ok = true;
      message = `Connected: ${lists.bookingMethods.length} booking methods and ${lists.visaCategories.length} visa categories received.`;
    } catch (e) {
      message = e instanceof MgisError ? e.message : "Could not reach MIRA.";
    }
    await prisma.miraConnection.update({ where: { propertyId }, data: { lastTestAt: new Date(), lastTestOk: ok, lastTestMessage: message } });
    return NextResponse.json({
      ok,
      message,
      // What MIRA says next to what we send, for the admin to compare.
      bookingMethods: lists?.bookingMethods ?? [],
      visaCategories: lists?.visaCategories ?? [],
      ours: {
        bookingMethods: Object.entries(BOOKING_METHOD_IDS).map(([name, id]) => ({ id, name })),
        visaCategories: Object.entries(GREEN_TAX_CATEGORY_LABELS).map(([id, name]) => ({ id: Number(id), name })),
      },
    });
  } catch (error) {
    return greenTaxError(error);
  }
}
