import { NextResponse } from "next/server";
import { sourceFieldsFromBody, defaultSourceColor } from "@/lib/source-profile";
import { PROFILE_LINK_COUNTS, sumLinks } from "@/lib/profile-links";
import { prisma } from "@/lib/db";
import { ProfileType, ProfileClassification } from "@/lib/enums";
import { requireSession, requirePermission, toErrorResponse } from "@/lib/scope";
import { isBookingMethod } from "@/lib/green-tax-sheet";
import { storedGreenTaxCategory } from "@/lib/green-tax-exemption";
import { genderForTitle, normalizeGender, normalizeTitle, normalizeIdType } from "@/lib/guest-lists";
import { logActivity } from "@/lib/activity-log";

const PROFILE_CHILD_INCLUDE = {
  communications: true,
  addresses: true,
  documents: true,
  preferences: true,
  attachments: true,
} as const;

export async function GET(request: Request) {
  try {
    const ctx = await requireSession();
    requirePermission(ctx, "PROFILES", "view");
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search"); // Used for global search
    const profileType = searchParams.get("profileType");
    // Deactivated profiles are hidden from every picker and search; Client Relations asks for them.
    const includeInactive = searchParams.get("includeInactive") === "1";

    const where = {
      enterpriseId: ctx.enterpriseId,
      ...(includeInactive ? {} : { isActive: true }),
      profileType: profileType ? profileType : undefined,
      OR: search ? [
        { firstName: { contains: search, mode: "insensitive" as const } },
        { lastName: { contains: search, mode: "insensitive" as const } },
        { companyName: { contains: search, mode: "insensitive" as const } },
        { communications: { some: { value: { contains: search, mode: "insensitive" as const } } } },
        { addresses: { some: { fullAddress: { contains: search, mode: "insensitive" as const } } } },
      ] : undefined
    };

    // The body stays a plain array (several pickers read it as one); the number of matching
    // profiles beyond the 50 returned rides in X-Total-Count so the list can say "50 of 312".
    const [profiles, total] = await Promise.all([
      prisma.profile.findMany({
        where,
        include: {
          communications: true,
          addresses: true,
          _count: { select: PROFILE_LINK_COUNTS },
        },
        orderBy: { updatedAt: 'desc' },
        take: 50 // Limit results for dashboard
      }),
      prisma.profile.count({ where }),
    ]);
    // linkCount tells the list whether a profile can still be deleted (0) or only deactivated.
    return NextResponse.json(
      profiles.map(({ _count, ...p }) => ({ ...p, linkCount: sumLinks(_count) })),
      { headers: { "X-Total-Count": String(total) } }
    );
  } catch (error) {
    const { status, body } = toErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireSession();
    requirePermission(ctx, "PROFILES", "create");

    const body = await request.json();

    if (!body.firstName && !body.companyName) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    // Set once at creation from the client's active property context — a "first seen
    // at" breadcrumb only (Profile stays enterprise-wide, never re-scoped by this).
    let originPropertyId: string | null = null;
    if (body.originPropertyId) {
      const property = await prisma.property.findUnique({ where: { id: body.originPropertyId } });
      if (property && property.enterpriseId === ctx.enterpriseId) {
        originPropertyId = property.id;
      }
    }

    // Source profiles (Agent Portal plan Phase 3): their commercial settings and marker.
    const sourceFields = sourceFieldsFromBody(body);
    if (body.profileType === "SOURCE" && !sourceFields.markerColor) {
      sourceFields.markerColor = await defaultSourceColor(ctx.enterpriseId);
      sourceFields.markerIcon = sourceFields.markerIcon ?? "Briefcase";
    }

    const newProfile = await prisma.profile.create({
      data: {
        ...sourceFields,
        enterpriseId: ctx.enterpriseId,
        profileType: body.profileType as ProfileType || ProfileType.GUEST,
        title: normalizeTitle(body.title),
        firstName: body.firstName || "",
        middleName: body.middleName || null,
        lastName: body.lastName,
        companyName: body.companyName,
        classification: body.classification as ProfileClassification || ProfileClassification.REGULAR,
        preferredLanguage: body.preferredLanguage || "en",
        dateOfBirth: body.dateOfBirth ? new Date(body.dateOfBirth) : null,
        nationality: body.nationality || null,
        anniversaryDate: body.anniversaryDate ? new Date(body.anniversaryDate) : null,
        vipLevel: body.vipLevel || null,
        photoUrl: body.photoUrl,
        iataNumber: body.iataNumber,
        tinNumber: body.tinNumber?.trim() || null,
        commissionRate: body.commissionRate ? parseFloat(body.commissionRate) : null,
        // MIRA Booking Method — only the fixed list is accepted; anything else clears it.
        bookingMethod: isBookingMethod(body.bookingMethod) ? body.bookingMethod : null,
        // Category 2 follows a Maldivian nationality; 4 is never stored (green-tax-exemption.ts).
        greenTaxCategory: storedGreenTaxCategory(body.greenTaxCategory, body.nationality || null),
        // Fixed lists; a gender left empty follows the title (Mr → Male, Mrs/Ms → Female).
        gender: normalizeGender(body.gender) ?? genderForTitle(body.title),
        membershipNumber: body.membershipNumber,
        marketingOptIn: body.marketingOptIn !== undefined ? body.marketingOptIn : false,
        isIncognito: body.isIncognito !== undefined ? body.isIncognito : false,
        arNumber: body.arNumber || null,
        creditLimit: body.creditLimit ? parseFloat(body.creditLimit) : null,
        isCreditAccount: body.isCreditAccount !== undefined ? body.isCreditAccount : false,
        originPropertyId,
        // Convenience initial rows on create only — ongoing management of these is via
        // their own dedicated endpoints (/communications, /addresses, /documents,
        // /preferences, /attachments), never a destructive replace-all from here.
        ...(Array.isArray(body.communications) && body.communications.length > 0 && {
          communications: {
            create: body.communications.map((c: { type: string; value: string; isPrimary?: boolean }) => ({
              type: c.type,
              value: c.value,
              isPrimary: !!c.isPrimary,
            })),
          },
        }),
        ...(Array.isArray(body.addresses) && body.addresses.length > 0 && {
          addresses: {
            create: body.addresses.map((a: { type: string; fullAddress: string; city?: string; stateProvince?: string; postalCode?: string; country?: string; isPrimary?: boolean }) => ({
              type: a.type,
              fullAddress: a.fullAddress || "",
              city: a.city,
              stateProvince: a.stateProvince,
              postalCode: a.postalCode,
              country: a.country,
              isPrimary: !!a.isPrimary,
            })),
          },
        }),
        ...(Array.isArray(body.documents) && body.documents.length > 0 && {
          documents: {
            create: body.documents.map((d: { documentType: string; documentNumber: string; issuingCountry?: string; expiryDate?: string; isPrimary?: boolean }) => ({
              documentType: normalizeIdType(d.documentType) ?? "OTHER",
              documentNumber: d.documentNumber,
              issuingCountry: d.issuingCountry || null,
              expiryDate: d.expiryDate ? new Date(d.expiryDate) : null,
              isPrimary: !!d.isPrimary,
            })),
          },
        }),
      },
      include: PROFILE_CHILD_INCLUDE,
    });

    await logActivity({
      ctx,
      module: "PROFILES",
      action: "CREATE",
      entityType: "Profile",
      entityId: newProfile.upid,
      description: `Created ${(newProfile.profileType || "GUEST").toLowerCase().replace("_", " ")} profile ${newProfile.companyName || `${newProfile.firstName} ${newProfile.lastName ?? ""}`.trim()}`,
    });

    return NextResponse.json(newProfile, { status: 201 });
  } catch (error) {
    const { status, body } = toErrorResponse(error);
    return NextResponse.json(body, { status });
  }
}
