import { ImageResponse } from "next/og";
import SolarisIconArt from "@/components/solaris-icon-art";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(<SolarisIconArt />, size);
}
