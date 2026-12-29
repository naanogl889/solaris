import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  const placeId = (request.nextUrl.searchParams.get("placeId") || "").trim();
  if (!placeId || placeId.length > 512) {
    return NextResponse.json({ error: "Falta el identificador del lugar." }, { status: 400 });
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "La búsqueda de Google Places no está configurada." }, { status: 503 });
  }

  try {
    const response = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
      {
        headers: {
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "id,displayName,formattedAddress,location,types"
        },
        signal: AbortSignal.timeout(9000),
        cache: "no-store"
      }
    );

    if (!response.ok) {
      return NextResponse.json({ error: "Google Places no ha podido localizar el establecimiento." }, { status: 502 });
    }

    const place = await response.json() as {
      displayName?: { text?: string };
      formattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
      types?: string[];
    };

    const latitude = place.location?.latitude;
    const longitude = place.location?.longitude;
    if (typeof latitude !== "number" || typeof longitude !== "number") {
      return NextResponse.json({ error: "El establecimiento no tiene coordenadas disponibles." }, { status: 502 });
    }

    return NextResponse.json({
      lat: String(latitude),
      lon: String(longitude),
      display_name: place.formattedAddress || place.displayName?.text || "Lugar",
      mainText: place.displayName?.text || "",
      kind: (place.types || []).join(":"),
      source: "google"
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "No se ha podido consultar el detalle del lugar." }, { status: 503 });
  }
}
