import { ImageResponse } from "next/og";
export const size = { width: 512, height: 512 };
export const contentType = "image/png";
export default function Icon() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "flex-end", background: "#284638", position: "relative" }}>
        <div style={{ position: "absolute", top: 70, width: 230, height: 230, borderRadius: "50%",
          background: "#f2b544", boxShadow: "0 0 0 18px rgba(255,217,138,.45)" }} />
        <div style={{ display: "flex", width: "100%", height: 190 }}>
          <div style={{ flex: 1, background: "#b98a6b", clipPath: "polygon(0 45%, 55% 0, 100% 45%, 100% 100%, 0 100%)" }} />
          <div style={{ flex: 1, background: "#8a5f47", clipPath: "polygon(0 35%, 55% 0, 100% 35%, 100% 100%, 0 100%)" }} />
        </div>
      </div>
    ),
    size
  );
}
