import { ImageResponse } from "next/og";
import SolarisIconArt from "@/components/solaris-icon-art";

export const runtime = "edge";

export async function GET() {
  return new ImageResponse(<SolarisIconArt />, {
    width: 192,
    height: 192
  });
}
