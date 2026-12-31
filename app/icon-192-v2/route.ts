import { ImageResponse } from "next/og";
import { createElement } from "react";
import SolarisIconArt from "@/components/solaris-icon-art";

export const runtime = "edge";

export async function GET() {
  return new ImageResponse(createElement(SolarisIconArt), {
    width: 192,
    height: 192,
    headers: {
      "Cache-Control": "public, max-age=31536000, immutable"
    }
  });
}
