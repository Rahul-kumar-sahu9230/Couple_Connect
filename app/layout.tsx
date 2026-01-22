import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CoupleConnect - Video & Screen Sharing",
  description: "Connect with your partner using a unique pairing code",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
